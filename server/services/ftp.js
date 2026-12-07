'use strict';
// FTP accounts (Pure-FTPd virtual users). Each login is chrooted to a folder inside the account home.
const db = require('../db');
const config = require('../config');
const { run, writeFile, runAs, DRY } = require('../lib/exec');
const { v, bad, fail, within } = require('../lib/util');
const auth = require('../lib/auth');
const accounts = require('./accounts');

let importIds = null;
async function importUserIds() {
  if (!importIds) importIds = DRY ? { uid: 999, gid: 999 } : await accounts.linuxIds('mpimport').catch(() => ({ uid: 65534, gid: 65534 }));
  return importIds;
}

let chain = Promise.resolve();
function sync() { chain = chain.then(doSync, doSync); return chain; }
async function doSync() {
  const rows = db.prepare(`SELECT f.*, u.uid, u.gid, u.status FROM ftp_accounts f JOIN users u ON u.id = f.user_id`).all();
  const lines = [];
  for (const f of rows) {
    if (!f.system && f.status !== 'active') continue;
    const ids = f.system ? await importUserIds() : { uid: f.uid, gid: f.gid };
    const tail = ['', '', '', '', '', '', f.quota_mb ? String(f.quota_mb * 1048576) : '', '', '', '', '', ''];
    lines.push([f.login, f.password_hash, ids.uid, ids.gid, '', `${f.dir}/./`, ...tail].join(':'));
  }
  writeFile(config.pureftpdPasswd, lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600 });
  await run('pure-pw', ['mkdb', config.pureftpdDb, '-f', config.pureftpdPasswd], { allowFail: true });
}

function list(user) {
  return db.prepare('SELECT id, login, dir, quota_mb, created_at FROM ftp_accounts WHERE user_id = ? AND system = 0 ORDER BY login').all(user.id);
}

async function create(user, { login, domainId, password, dir, quotaMb }) {
  accounts.checkLimit(user, 'ftp');
  const d = db.prepare('SELECT * FROM domains WHERE id = ? AND user_id = ?').get(domainId, user.id);
  if (!d) bad('Choose one of your domains');
  const name = `${v.localPart(login)}@${d.domain}`;
  if (db.prepare('SELECT 1 FROM ftp_accounts WHERE login = ?').get(name)) bad('That FTP account already exists');
  v.password(password);
  const home = accounts.home(user.linux_user);
  const abs = within(home, String(dir || `public_ftp/${login}`).replace(new RegExp(`^${home}/?`), ''));
  await runAs(user.linux_user, 'mkdir', ['-p', '--', abs]);
  db.prepare('INSERT INTO ftp_accounts (user_id, login, password_hash, dir, quota_mb) VALUES (?,?,?,?,?)')
    .run(user.id, name, await auth.cryptSha512(password), abs, Math.max(0, parseInt(quotaMb, 10) || 0));
  await sync();
  return name;
}
function owned(user, id) {
  const f = db.prepare('SELECT * FROM ftp_accounts WHERE id = ? AND system = 0').get(id);
  if (!f || f.user_id !== user.id) fail(404, 'FTP account not found');
  return f;
}
async function update(user, id, { password, quotaMb, dir }) {
  const f = owned(user, id);
  if (password) db.prepare('UPDATE ftp_accounts SET password_hash = ? WHERE id = ?').run(await auth.cryptSha512(v.password(password)), f.id);
  if (quotaMb !== undefined) db.prepare('UPDATE ftp_accounts SET quota_mb = ? WHERE id = ?').run(Math.max(0, parseInt(quotaMb, 10) || 0), f.id);
  if (dir) {
    const home = accounts.home(user.linux_user);
    const abs = within(home, String(dir).replace(new RegExp(`^${home}/?`), ''));
    await runAs(user.linux_user, 'mkdir', ['-p', '--', abs]);
    db.prepare('UPDATE ftp_accounts SET dir = ? WHERE id = ?').run(abs, f.id);
  }
  await sync();
}
async function remove(user, id) {
  owned(user, id);
  db.prepare('DELETE FROM ftp_accounts WHERE id = ?').run(id);
  await sync();
}

// Temporary FTP drop-box used by the cPanel transfer tool.
async function createTemp(adminId, login, password, dir) {
  db.prepare('DELETE FROM ftp_accounts WHERE login = ?').run(login);
  db.prepare('INSERT INTO ftp_accounts (user_id, login, password_hash, dir, quota_mb, system) VALUES (?,?,?,?,0,1)').run(adminId, login, await auth.cryptSha512(password), dir);
  await sync();
}
async function removeTemp(login) {
  db.prepare('DELETE FROM ftp_accounts WHERE login = ? AND system = 1').run(login);
  await sync();
}

module.exports = { sync, list, create, update, remove, createTemp, removeTemp, importUserIds };
