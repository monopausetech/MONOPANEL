'use strict';
// File Manager API. The same router serves account homes, the whole server (admin) and VPS containers.
const express = require('express');
const multer = require('multer');
const config = require('../config');
const files = require('../services/files');
const accounts = require('../services/accounts');
const { ar, bad, randomToken } = require('../lib/util');
const settings = require('../lib/settings');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Uploads arrive in pieces (8 MB from the File Manager), so a slow or unstable line never has to hold one huge
// request open, a failed piece is simply sent again, and Cloudflare's 100 MB request limit doesn't matter.
const CHUNK_MAX = 32 * 1048576;
const rawChunk = express.raw({ type: () => true, limit: CHUNK_MAX });

const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (req, file, cb) => cb(null, `up-${Date.now()}-${randomToken(9)}`),
  }),
  limits: { fileSize: (parseInt(settings.get('upload_limit_mb'), 10) || 256) * 1048576, files: 50 },
});

// getScope(req) -> scope object (see services/files.js)
module.exports = function filesRouter(getScope) {
  const r = express.Router({ mergeParams: true });
  const S = (req) => getScope(req);

  r.get('/list', ar(async (req, res) => res.json(await files.list(S(req), req.query.path || '/'))));
  r.get('/tree', ar(async (req, res) => res.json(await files.tree(S(req), req.query.path || '/'))));
  r.get('/read', ar(async (req, res) => res.json(await files.read(S(req), req.query.path))));
  r.post('/write', ar(async (req, res) => { await files.write(S(req), req.body.path, req.body.content ?? ''); res.json({ ok: true }); }));
  r.post('/create-file', ar(async (req, res) => { await files.createFile(S(req), req.body.dir, req.body.name); res.json({ ok: true }); }));
  r.post('/create-folder', ar(async (req, res) => { await files.createFolder(S(req), req.body.dir, req.body.name); res.json({ ok: true }); }));
  r.post('/rename', ar(async (req, res) => { await files.rename(S(req), req.body.path, req.body.name); res.json({ ok: true }); }));
  r.post('/copy', ar(async (req, res) => { await files.copy(S(req), req.body.dir, req.body.names, req.body.dest); res.json({ ok: true }); }));
  r.post('/move', ar(async (req, res) => { await files.move(S(req), req.body.dir, req.body.names, req.body.dest); res.json({ ok: true }); }));
  r.post('/delete', ar(async (req, res) => { await files.remove(S(req), req.body.dir, req.body.names, { permanent: !!req.body.permanent }); res.json({ ok: true }); }));
  r.post('/chmod', ar(async (req, res) => { await files.chmod(S(req), req.body.dir, req.body.names, req.body.mode, !!req.body.recursive); res.json({ ok: true }); }));
  r.post('/compress', ar(async (req, res) => res.json({ name: await files.compress(S(req), req.body.dir, req.body.names, req.body.archive, req.body.format) })));
  r.post('/extract', ar(async (req, res) => { await files.extract(S(req), req.body.path, req.body.dest); res.json({ ok: true }); }));
  r.get('/trash', ar(async (req, res) => res.json(await files.listTrash(S(req)))));
  r.post('/restore', ar(async (req, res) => { await files.restore(S(req), req.body.names || []); res.json({ ok: true }); }));
  r.post('/empty-trash', ar(async (req, res) => { await files.emptyTrash(S(req)); res.json({ ok: true }); }));
  r.get('/du', ar(async (req, res) => res.json(await files.diskUsage(S(req), req.query.path || '/'))));
  r.get('/search', ar(async (req, res) => res.json(await files.search(S(req), req.query.path || '/', req.query.q))));

  r.post('/upload', upload.array('files', 50), ar(async (req, res) => {
    const scope = S(req);
    if (scope.kind === 'user') accounts.checkDisk(accounts.getUser(req.user.id));
    const dir = req.body.dir || '/';
    const done = [];
    for (const f of req.files || []) {
      const rel = (req.body[`path_${f.fieldname}_${done.length}`] || '').replace(/^\/+/, '');
      let target = dir;
      const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      if (relDir) { target = `${dir.replace(/\/$/, '')}/${relDir}`; await files.exec(scope, 'mkdir', ['-p', '--', require('../lib/util').within(scope.base, target)]); }
      await files.placeUpload(scope, f.path, target, f.originalname.split('/').pop(), { overwrite: req.body.overwrite !== '0', uid: req.user.uid, gid: req.user.gid });
      done.push(f.originalname);
    }
    res.json({ uploaded: done });
  }));

  // POST /upload-chunk?id=&name=&size=&offset=&dir=&rel=&overwrite=   body = the bytes of this piece
  // Answers { received } until the last piece, then { received, done: true } once the file is in place.
  // 409 { received } when the server holds fewer bytes than the offset (the client then resumes from there).
  r.post('/upload-chunk', rawChunk, ar(async (req, res) => {
    const scope = S(req);
    const q = req.query;
    const id = String(q.id || '');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) bad('Bad upload id');
    const name = String(q.name || '').split('/').pop();
    if (!name) bad('File name missing');
    const limitMb = parseInt(settings.get('upload_limit_mb'), 10) || 256;
    const size = Number(q.size);
    const offset = Number(q.offset);
    if (!Number.isSafeInteger(size) || size < 0) bad('Bad file size');
    if (size > limitMb * 1048576) { const e = new Error(`Files up to ${limitMb} MB can be uploaded (ask the admin to raise the limit)`); e.status = 413; throw e; }
    if (!Buffer.isBuffer(req.body) && Number(req.headers['content-length']) > 0) bad('Send each piece as application/octet-stream');
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + body.length > size) bad('Bad piece offset');
    const dir = String(q.dir || '/');
    const rel = String(q.rel || '').replace(/^\/+/, '');
    const overwrite = q.overwrite !== '0';
    const key = crypto.createHash('sha1').update(`${req.user.id}|${scope.kind}|${scope.vps || ''}|${scope.base}|${id}`).digest('hex').slice(0, 24);
    const part = path.join(config.uploadDir, `part-${key}`);
    let have = 0;
    try { have = fs.statSync(part).size; } catch (_) {}
    if (offset > have) return res.status(409).json({ error: 'Upload piece missing on the server', received: have });
    if (offset === 0) {
      if (scope.kind === 'user') accounts.checkDisk(accounts.getUser(req.user.id));
      const relDir0 = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      const target0 = relDir0 ? `${dir.replace(/\/$/, '')}/${relDir0}` : dir;
      if (!overwrite && (await files.uploadExists(scope, target0, name))) bad(`${name} already exists`);
    }
    const fd = fs.openSync(part, have || offset ? 'r+' : 'w', 0o600);
    try {
      if (body.length) fs.writeSync(fd, body, 0, body.length, offset);
      fs.ftruncateSync(fd, offset + body.length);
    } finally { fs.closeSync(fd); }
    const received = offset + body.length;
    if (received < size) return res.json({ received });
    // last piece: put the file in place (same rules as a normal upload)
    let target = dir;
    const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    if (relDir) { target = `${dir.replace(/\/$/, '')}/${relDir}`; await files.exec(scope, 'mkdir', ['-p', '--', require('../lib/util').within(scope.base, target)]); }
    await files.placeUpload(scope, part, target, name, { overwrite, uid: req.user.uid, gid: req.user.gid });
    res.json({ received, done: true });
  }));

  r.get('/download', ar(async (req, res) => {
    const scope = S(req);
    const folder = req.query.folder === '1';
    const { proc, name } = folder ? files.downloadFolderStream(scope, req.query.path) : files.downloadStream(scope, req.query.path);
    let started = false; let err = '';
    proc.stderr.on('data', (d) => { err += d; });
    const headers = () => {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/["\\\r\n]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    };
    proc.stdout.once('data', (chunk) => { started = true; headers(); res.write(chunk); proc.stdout.pipe(res); });
    proc.on('close', (code) => {
      if (started || res.headersSent) return;
      if (code === 0) { headers(); return res.end(); }
      res.status(404).json({ error: err.trim().split('\n')[0] || 'File not found' });
    });
    req.on('close', () => { try { proc.kill(); } catch (_) {} });
  }));

  return r;
};
