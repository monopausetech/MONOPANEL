'use strict';
// File Manager API. The same router serves account homes, the whole server (admin) and VPS containers.
const express = require('express');
const multer = require('multer');
const config = require('../config');
const files = require('../services/files');
const accounts = require('../services/accounts');
const { ar, bad, randomToken } = require('../lib/util');
const settings = require('../lib/settings');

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
