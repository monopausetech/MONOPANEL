'use strict';
// Full account backups (home directory + databases + configuration) in a cPanel-like layout,
// restorable here or on another MonoPanel server through the importer.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const { run, DRY } = require('../lib/exec');
const { fail } = require('../lib/util');
const accounts = require('./accounts');
const dbs = require('./databases');

function runToFile(cmd, args, file, { timeout = 3600000 } = {}) {
  return new Promise((resolve, reject) => {
    if (DRY) { fs.writeFileSync(file, '-- dry-run\n'); return resolve(); }
    const out = fs.createWriteStream(file, { mode: 0o600 });
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.pipe(out);
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => { clearTimeout(t); out.end(); code === 0 ? resolve() : reject(new Error(`${cmd} failed: ${err.slice(-500)}`)); });
  });
}

async function exportMeta(user) {
  const q = (sql, ...a) => db.prepare(sql).all(...a);
  const pkg = accounts.getPackage(user);
  const dbUsers = [];
  for (const u of q('SELECT name FROM db_users WHERE user_id = ?', user.id)) {
    const create = (await dbs.sql(`SHOW CREATE USER '${dbs.esc(u.name)}'@'localhost'`, { allowFail: true }))[0];
    const grants = (await dbs.sql(`SHOW GRANTS FOR '${dbs.esc(u.name)}'@'localhost'`, { allowFail: true })).map((r) => r[0]);
    const m = create && /PASSWORD '([^']+)'|AS '(\*[0-9A-F]{40})'/i.exec(create[0]);
    dbUsers.push({ name: u.name, hash: m ? m[1] || m[2] : null, grants });
  }
  return {
    format: 'monopanel-backup', version: 1, panelVersion: config.version, createdAt: new Date().toISOString(),
    account: { username: user.username, email: user.email, password_hash: user.password_hash, package: pkg.name, cron_email: user.cron_email },
    domains: q('SELECT * FROM domains WHERE user_id = ?', user.id).map(({ id, user_id, ...d }) => ({ ...d, _id: id })),
    redirects: q('SELECT r.*, d.domain FROM redirects r JOIN domains d ON d.id = r.domain_id WHERE d.user_id = ?', user.id),
    emails: q('SELECT e.local, e.password_hash, e.quota_mb, d.domain FROM email_accounts e JOIN domains d ON d.id = e.domain_id WHERE e.user_id = ?', user.id),
    forwarders: q('SELECT f.source, f.destination, d.domain FROM email_forwarders f JOIN domains d ON d.id = f.domain_id WHERE f.user_id = ?', user.id),
    ftp: q('SELECT login, password_hash, dir, quota_mb FROM ftp_accounts WHERE user_id = ? AND system = 0', user.id),
    cron: q('SELECT schedule, command, enabled, label FROM cron_jobs WHERE user_id = ?', user.id),
    zones: q('SELECT * FROM dns_zones WHERE user_id = ?', user.id).map((z) => ({ zone: z.zone, records: q('SELECT name, type, ttl, priority, value FROM dns_records WHERE zone_id = ?', z.id) })),
    ipBlocks: q('SELECT ip FROM ip_blocks WHERE user_id = ?', user.id),
    dirPrivacy: q('SELECT p.path, p.label, p.users, d.domain FROM dir_privacy p JOIN domains d ON d.id = p.domain_id WHERE d.user_id = ?', user.id),
    sshKeys: q('SELECT name, key FROM ssh_keys WHERE user_id = ?', user.id),
    databases: q('SELECT name FROM databases WHERE user_id = ?', user.id).map((r) => r.name),
    dbUsers,
    remoteHosts: q('SELECT host FROM db_remote_hosts WHERE user_id = ?', user.id).map((r) => r.host),
  };
}

async function create(user, log = () => {}) {
  const u = user.linux_user;
  const ts = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const top = `backup-${ts}_${u}`;
  const dir = path.join(config.backupDir, u);
  const stageRoot = path.join(config.backupDir, 'tmp', `${u}-${Date.now()}`);
  const stage = path.join(stageRoot, top);
  fs.mkdirSync(path.join(stage, 'mysql'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = path.join(dir, `${top}.tar.gz`);
  const id = db.prepare('INSERT INTO backups (user_id, file, status) VALUES (?,?,?)').run(user.id, out, 'running').lastInsertRowid;
  try {
    const meta = await exportMeta(user);
    for (const name of meta.databases) {
      log(`Dumping database ${name}`);
      await runToFile('mysqldump', ['--single-transaction', '--quick', '--routines', '--triggers', '--events', '--default-character-set=utf8mb4', name], path.join(stage, 'mysql', `${name}.sql`));
    }
    fs.writeFileSync(path.join(stage, 'mysql.sql'), meta.dbUsers.flatMap((x) => x.grants.map((g) => g + ';')).join('\n') + '\n');
    for (const z of meta.zones) {
      fs.mkdirSync(path.join(stage, 'dnszones'), { recursive: true });
      fs.writeFileSync(path.join(stage, 'dnszones', `${z.zone}.json`), JSON.stringify(z.records, null, 1));
    }
    fs.writeFileSync(path.join(stage, 'mp.json'), JSON.stringify(meta, null, 1), { mode: 0o600 });
    log('Archiving home directory…');
    const esc = u.replace(/[.]/g, '\\.');
    await run('tar', ['-czf', out, '--warning=no-file-changed', '--warning=no-file-removed', `--exclude=${u}/.trash`, `--exclude=${u}/.cache`,
      `--transform=s,^${esc}(/|$),${top}/homedir\\1,xS`, '-C', stageRoot, top, '-C', config.homeBase, u], { timeout: 6 * 3600000, allowFail: true, log: (l) => { if (/Error|Cannot/.test(l)) log(l); } })
      .then((r) => { if (r.code > 1) throw new Error(`tar failed (exit ${r.code}): ${r.stderr.slice(-300)}`); });
    const size = DRY ? 0 : fs.statSync(out).size;
    db.prepare('UPDATE backups SET status = ?, size = ? WHERE id = ?').run('complete', size, id);
    log(`Backup complete: ${path.basename(out)} (${(size / 1048576).toFixed(1)} MB)`);
    prune(user);
    return out;
  } catch (e) {
    db.prepare('UPDATE backups SET status = ? WHERE id = ?').run('failed', id);
    try { fs.unlinkSync(out); } catch (_) {}
    throw e;
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

function prune(user) {
  const keep = Math.max(1, parseInt(settings.get('backup_retention'), 10) || 3);
  const rows = db.prepare(`SELECT * FROM backups WHERE user_id = ? AND status = 'complete' ORDER BY id DESC`).all(user.id);
  for (const b of rows.slice(keep)) { try { fs.unlinkSync(b.file); } catch (_) {} db.prepare('DELETE FROM backups WHERE id = ?').run(b.id); }
}

function list(user) { return db.prepare('SELECT * FROM backups WHERE user_id = ? ORDER BY id DESC').all(user.id).map((b) => ({ ...b, name: path.basename(b.file) })); }
function listAll() { return db.prepare('SELECT b.*, u.username FROM backups b JOIN users u ON u.id = b.user_id ORDER BY b.id DESC').all().map((b) => ({ ...b, name: path.basename(b.file) })); }
function owned(user, id) {
  const b = db.prepare('SELECT * FROM backups WHERE id = ?').get(id);
  if (!b || (user.role !== 'admin' && b.user_id !== user.id)) fail(404, 'Backup not found');
  return b;
}
function remove(user, id) { const b = owned(user, id); try { fs.unlinkSync(b.file); } catch (_) {} db.prepare('DELETE FROM backups WHERE id = ?').run(b.id); }

function queue(user) {
  return jobs.create({ userId: user.id, type: 'backup', title: `Backup: ${user.username}` }, ({ log }) => create(user, log));
}
function queueRestore(user, backupId, parts) {
  const b = owned(user, backupId);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(b.user_id);
  return jobs.create({ userId: target.id, type: 'restore', title: `Restore: ${path.basename(b.file)}` },
    ({ log }) => require('./importer').importArchive(b.file, { restoreInto: target, parts }, log));
}

// Scheduler hook: runs once an hour, starts scheduled backups at the configured hour.
let lastRunKey = '';
function scheduledTick() {
  const sched = settings.get('backup_schedule');
  if (sched === 'off') return;
  const now = new Date();
  if (now.getHours() !== (parseInt(settings.get('backup_hour'), 10) || 0)) return;
  if (sched === 'weekly' && now.getDay() !== 0) return;
  const key = now.toISOString().slice(0, 10);
  if (lastRunKey === key) return;
  lastRunKey = key;
  for (const u of db.prepare(`SELECT * FROM users WHERE role = 'user' AND status = 'active'`).all()) queue(u);
}

module.exports = { create, list, listAll, owned, remove, queue, queueRestore, scheduledTick, exportMeta, runToFile };
