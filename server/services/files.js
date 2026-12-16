'use strict';
// File Manager. Every operation runs as the owning Linux user (or root for the admin / inside a VPS),
// so normal Unix permissions apply and symlinks cannot be used to escape the account.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');
const { run, runAs, spawnAs, DRY } = require('../lib/exec');
const { bad, within, randomToken } = require('../lib/util');

const MAX_EDIT = 5 * 1024 * 1024;

function scopeForUser(user) { return { kind: 'user', base: `${config.homeBase}/${user.linux_user}`, runUser: user.linux_user, trash: true }; }
function scopeRoot() { return { kind: 'root', base: '/', runUser: 'root', trash: false }; }
function scopeVps(name) { return { kind: 'vps', base: '/', vps: name, trash: false }; }

function x(scope, cmd, args, opts = {}) {
  if (scope.kind === 'vps') return run(config.incus, ['exec', scope.vps, ...(opts.cwd ? ['--cwd', opts.cwd] : []), '--', cmd, ...args], { ...opts, cwd: undefined });
  if (scope.kind === 'user') return runAs(scope.runUser, cmd, args, opts);
  return run(cmd, args, opts);
}
function spawnIn(scope, cmd, args) {
  if (scope.kind === 'vps') return DRY ? spawn('printf', ['dry-run']) : spawn(config.incus, ['exec', scope.vps, '--', cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  return spawnAs(scope.kind === 'user' ? scope.runUser : 'root', cmd, args);
}
const abs = (scope, rel) => within(scope.base, rel);
const relOf = (scope, p) => (scope.base === '/' ? p : '/' + path.relative(scope.base, p));
function safeName(n) {
  n = String(n || '').trim();
  if (!n || n === '.' || n === '..' || n.includes('/') || n.includes('\0') || n.length > 255) bad('Invalid file name');
  return n;
}

async function list(scope, rel) {
  const dir = abs(scope, rel);
  const r = await x(scope, 'find', [dir, '-mindepth', '1', '-maxdepth', '1', '-printf', '%y\t%Y\t%s\t%T@\t%m\t%u\t%g\t%l\t%f\\0'], { allowFail: true });
  if (r.code !== 0 && !r.stdout) bad((r.stderr || 'Cannot open folder').replace(/^find: /, '').split('\n')[0]);
  const items = r.stdout.split('\0').filter(Boolean).map((line) => {
    const [t, tt, size, mtime, mode, owner, group, target, ...name] = line.split('\t');
    return {
      name: name.join('\t'), type: t === 'd' ? 'dir' : t === 'l' ? (tt === 'd' ? 'linkdir' : 'link') : 'file',
      size: +size, mtime: Math.floor(+mtime), mode, owner, group, target: target || undefined,
    };
  });
  items.sort((a, b) => (/dir/.test(b.type) - /dir/.test(a.type)) || a.name.localeCompare(b.name));
  return { path: relOf(scope, dir), base: scope.base, items };
}

async function tree(scope, rel) {
  const dir = abs(scope, rel);
  const r = await x(scope, 'find', [dir, '-mindepth', '1', '-maxdepth', '1', '(', '-type', 'd', '-o', '-xtype', 'd', ')', '-printf', '%f\\0'], { allowFail: true });
  return r.stdout.split('\0').filter(Boolean).sort((a, b) => a.localeCompare(b));
}

async function read(scope, rel) {
  const file = abs(scope, rel);
  const r = await x(scope, 'head', ['-c', String(MAX_EDIT + 1), '--', file], { maxBuffer: MAX_EDIT + 2 });
  if (r.stdout.length > MAX_EDIT) bad('File is too large to edit in the browser (5 MB max). Download it instead.');
  if (r.stdout.slice(0, 8000).includes('\0')) bad('This looks like a binary file. Download it instead.');
  return { path: relOf(scope, file), content: r.stdout };
}

async function write(scope, rel, content) {
  const file = abs(scope, rel);
  if (Buffer.byteLength(String(content)) > MAX_EDIT * 2) bad('File too large');
  await x(scope, 'dd', [`of=${file}`, 'status=none'], { input: String(content) });
}

async function exists(scope, p) { return (await x(scope, 'test', ['-e', p], { allowFail: true })).code === 0 || (await x(scope, 'test', ['-L', p], { allowFail: true })).code === 0; }

async function createFile(scope, rel, name) {
  const p = path.join(abs(scope, rel), safeName(name));
  if (await exists(scope, p)) bad('A file with that name already exists');
  await x(scope, 'touch', ['--', p]);
}
async function createFolder(scope, rel, name) {
  const p = path.join(abs(scope, rel), safeName(name));
  if (await exists(scope, p)) bad('A file or folder with that name already exists');
  await x(scope, 'mkdir', ['-p', '--', p]);
}
async function rename(scope, rel, newName) {
  const src = abs(scope, rel);
  const dst = path.join(path.dirname(src), safeName(newName));
  if (await exists(scope, dst)) bad('A file with that name already exists');
  await x(scope, 'mv', ['-n', '--', src, dst]);
}
function resolveItems(scope, dirRel, names) {
  if (!Array.isArray(names) || !names.length) bad('Select at least one item');
  const dir = abs(scope, dirRel);
  return names.map((n) => path.join(dir, safeName(n)));
}
async function copy(scope, dirRel, names, destRel) {
  const items = resolveItems(scope, dirRel, names);
  const dest = abs(scope, destRel);
  await x(scope, 'cp', ['-a', '--', ...items, dest + '/']);
}
async function move(scope, dirRel, names, destRel) {
  const items = resolveItems(scope, dirRel, names);
  const dest = abs(scope, destRel);
  for (const i of items) if (dest === i || dest.startsWith(i + '/')) bad('Cannot move a folder into itself');
  await x(scope, 'mv', ['--', ...items, dest + '/']);
}

// ---- Trash (user scope) ----
const trashDir = (scope) => `${scope.base}/.trash`;
async function trashIndex(scope) {
  const r = await x(scope, 'cat', ['--', `${trashDir(scope)}/.mp-index.json`], { allowFail: true });
  try { return JSON.parse(r.stdout || '[]'); } catch (_) { return []; }
}
async function saveTrashIndex(scope, idx) { await x(scope, 'dd', [`of=${trashDir(scope)}/.mp-index.json`, 'status=none'], { input: JSON.stringify(idx) }); }

async function remove(scope, dirRel, names, { permanent = false } = {}) {
  const items = resolveItems(scope, dirRel, names);
  for (const i of items) if (i === scope.base || (scope.base === '/' && i.split('/').length < 3)) bad('Refusing to delete a top-level folder');
  if (!scope.trash || permanent || items.some((i) => i.startsWith(trashDir(scope) + '/'))) {
    await x(scope, 'rm', ['-rf', '--', ...items]);
    return;
  }
  await x(scope, 'mkdir', ['-p', '--', trashDir(scope)]);
  const idx = await trashIndex(scope);
  for (const i of items) {
    const tname = `${Date.now()}_${randomToken(3)}_${path.basename(i)}`.slice(0, 250);
    await x(scope, 'mv', ['--', i, `${trashDir(scope)}/${tname}`]);
    idx.push({ name: tname, from: relOf(scope, i), at: new Date().toISOString() });
  }
  await saveTrashIndex(scope, idx);
}
async function listTrash(scope) {
  const idx = await trashIndex(scope);
  const present = new Set((await list(scope, '/.trash').catch(() => ({ items: [] }))).items.map((i) => i.name));
  return idx.filter((e) => present.has(e.name));
}
async function restore(scope, names) {
  const idx = await trashIndex(scope);
  for (const n of names) {
    const e = idx.find((t) => t.name === n);
    if (!e) continue;
    let dest = abs(scope, e.from);
    if (await exists(scope, dest)) dest += `.restored-${Date.now()}`;
    await x(scope, 'mkdir', ['-p', '--', path.dirname(dest)]);
    await x(scope, 'mv', ['--', `${trashDir(scope)}/${safeName(n)}`, dest]);
    idx.splice(idx.indexOf(e), 1);
  }
  await saveTrashIndex(scope, idx);
}
async function emptyTrash(scope) {
  await x(scope, 'rm', ['-rf', '--', trashDir(scope)]);
}

async function chmod(scope, dirRel, names, mode, recursive = false) {
  if (!/^[0-7]{3,4}$/.test(String(mode))) bad('Permissions must be octal, e.g. 644 or 755');
  const items = resolveItems(scope, dirRel, names);
  await x(scope, 'chmod', [...(recursive ? ['-R'] : []), String(mode), '--', ...items]);
}

async function compress(scope, dirRel, names, archive, format = 'zip') {
  const dir = abs(scope, dirRel);
  const items = resolveItems(scope, dirRel, names).map((i) => './' + path.basename(i));
  const ext = { zip: '.zip', 'tar.gz': '.tar.gz', tar: '.tar' }[format];
  if (!ext) bad('Unknown archive format');
  let name = safeName(archive || `archive-${Date.now()}`);
  if (!name.endsWith(ext)) name += ext;
  const out = path.join(dir, name);
  if (await exists(scope, out)) bad('An archive with that name already exists');
  if (format === 'zip') await x(scope, 'zip', ['-r', '-q', '-y', name, ...items], { cwd: dir, timeout: 1800000 });
  else await x(scope, 'tar', [format === 'tar.gz' ? '-czf' : '-cf', name, ...items], { cwd: dir, timeout: 1800000 });
  return name;
}

async function extract(scope, rel, destRel) {
  const file = abs(scope, rel);
  const dest = destRel ? abs(scope, destRel) : path.dirname(file);
  await x(scope, 'mkdir', ['-p', '--', dest]);
  const lower = file.toLowerCase();
  if (lower.endsWith('.zip')) await x(scope, 'unzip', ['-o', '-q', file, '-d', dest], { timeout: 1800000 });
  else if (/\.(tar\.gz|tgz)$/.test(lower)) await x(scope, 'tar', ['-xzf', file, '-C', dest], { timeout: 1800000 });
  else if (/\.(tar\.bz2|tbz2?)$/.test(lower)) await x(scope, 'tar', ['-xjf', file, '-C', dest], { timeout: 1800000 });
  else if (/\.(tar\.xz|txz)$/.test(lower)) await x(scope, 'tar', ['-xJf', file, '-C', dest], { timeout: 1800000 });
  else if (lower.endsWith('.tar')) await x(scope, 'tar', ['-xf', file, '-C', dest], { timeout: 1800000 });
  else if (lower.endsWith('.gz')) await x(scope, 'gunzip', ['-k', '-f', file], { timeout: 1800000 });
  else bad('Unsupported archive type (zip, tar, tar.gz, tar.bz2, tar.xz, gz)');
  // Archives can carry private (600) files; inside a site folder the web server must be able to read them.
  if (scope.kind === 'user') {
    try {
      const db = require('../db');
      const u = db.prepare('SELECT * FROM users WHERE linux_user = ?').get(scope.runUser);
      if (u) await require('./accounts').fixPerms(u, { under: dest });
    } catch (_) {}
  }
}

// Place an uploaded temp file (already on disk) into the scope.
async function uploadExists(scope, dirRel, filename) { return exists(scope, path.join(abs(scope, dirRel), safeName(filename))); }

// Upload pieces (and multer temp files) left behind by uploads that never finished: removed after a day.
function sweepUploads(maxAgeMs = 24 * 3600 * 1000) {
  let names = [];
  try { names = fs.readdirSync(config.uploadDir); } catch (_) { return; }
  const cutoff = Date.now() - maxAgeMs;
  for (const n of names) {
    if (!/^(part|up)-/.test(n)) continue;
    const p = path.join(config.uploadDir, n);
    try { if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true }); } catch (_) {}
  }
}

async function placeUpload(scope, tmpFile, dirRel, filename, { overwrite = true, uid, gid } = {}) {
  const dest = path.join(abs(scope, dirRel), safeName(filename));
  if (!overwrite && (await exists(scope, dest))) bad(`${filename} already exists`);
  try {
    if (scope.kind === 'vps') {
      await run(config.incus, ['file', 'push', tmpFile, `${scope.vps}${dest}`], { timeout: 1800000 });
    } else if (scope.kind === 'user') {
      if (!DRY) { fs.chownSync(tmpFile, uid, gid); fs.chmodSync(tmpFile, 0o600); }
      // --no-preserve=mode: the new file gets normal permissions (644), not the private temp file's 600,
      // so the web server can read it (a 600 file in a site folder answers 403 Forbidden).
      await runAs(scope.runUser, 'cp', ['--no-preserve=mode', '--', tmpFile, dest], { timeout: 1800000 });
    } else {
      await run('cp', ['--', tmpFile, dest], { timeout: 1800000 });
    }
  } finally { fs.rm(tmpFile, { force: true }, () => {}); }
  return dest;
}

function downloadStream(scope, rel) {
  const p = abs(scope, rel);
  return { proc: spawnIn(scope, 'cat', ['--', p]), name: path.basename(p) };
}
function downloadFolderStream(scope, rel) {
  const p = abs(scope, rel);
  return { proc: spawnIn(scope, 'tar', ['-czf', '-', '-C', path.dirname(p), '--', path.basename(p)]), name: `${path.basename(p) || 'root'}.tar.gz` };
}

async function diskUsage(scope, rel) {
  const dir = abs(scope, rel);
  const r = await x(scope, 'du', ['-B1', '-d1', '-x', '--', dir], { allowFail: true, timeout: 120000 });
  return r.stdout.split('\n').filter(Boolean).map((l) => { const [size, ...p] = l.split('\t'); return { size: +size, path: relOf(scope, p.join('\t')) }; })
    .sort((a, b) => b.size - a.size);
}

async function search(scope, rel, q) {
  q = String(q || '').trim();
  if (q.length < 2) bad('Enter at least 2 characters');
  const r = await x(scope, 'find', [abs(scope, rel), '-maxdepth', '10', '-iname', `*${q.replace(/[\[\]*?\\]/g, '')}*`, '-printf', '%y\t%s\t%p\\0'], { allowFail: true, timeout: 20000 });
  return r.stdout.split('\0').filter(Boolean).slice(0, 300).map((l) => { const [t, s, ...p] = l.split('\t'); return { type: t === 'd' ? 'dir' : 'file', size: +s, path: relOf(scope, p.join('\t')) }; });
}

module.exports = { scopeForUser, scopeRoot, scopeVps, list, tree, read, write, createFile, createFolder, rename, copy, move, remove, listTrash, restore, emptyTrash, chmod, compress, extract, placeUpload, uploadExists, sweepUploads, downloadStream, downloadFolderStream, diskUsage, search, exec: x };
