'use strict';
// Hosting accounts: one panel user = one Linux user with its own home, PHP-FPM pool, crontab, mailboxes.
const fs = require('fs');
const db = require('../db');
const config = require('../config');
const path = require('path');
const { run, runAs, mkdirp, service, DRY } = require('../lib/exec');
const { v, bad, fail, HttpError } = require('../lib/util');
const auth = require('../lib/auth');
const jail = require('../lib/jail');

const lazy = (m) => require(`./${m}`);
const home = (u) => `${config.homeBase}/${u}`;

function getPackage(user) {
  return (user.package_id && db.prepare('SELECT * FROM packages WHERE id = ?').get(user.package_id)) || {
    name: 'None', disk_mb: 0, bandwidth_mb: 0, max_domains: 0, max_dbs: 0, max_emails: 0, max_ftp: 0, max_vps: 0, vps_cpu: 1, vps_ram_mb: 1024, vps_disk_gb: 10, shell: 0,
  };
}

const COUNTERS = {
  domains: (uid) => db.prepare(`SELECT COUNT(*) n FROM domains WHERE user_id = ? AND kind IN ('main','addon','sub')`).get(uid).n,
  dbs: (uid) => db.prepare('SELECT COUNT(*) n FROM databases WHERE user_id = ?').get(uid).n,
  emails: (uid) => db.prepare('SELECT COUNT(*) n FROM email_accounts WHERE user_id = ?').get(uid).n,
  ftp: (uid) => db.prepare('SELECT COUNT(*) n FROM ftp_accounts WHERE user_id = ? AND system = 0').get(uid).n,
  vps: (uid) => db.prepare('SELECT COUNT(*) n FROM vps WHERE user_id = ?').get(uid).n,
};
const LIMIT_COL = { domains: 'max_domains', dbs: 'max_dbs', emails: 'max_emails', ftp: 'max_ftp', vps: 'max_vps' };
const LABEL = { domains: 'domains', dbs: 'databases', emails: 'email accounts', ftp: 'FTP accounts', vps: 'VPS servers' };

// 0 = unlimited, except VPS where 0 = not allowed.
function checkLimit(user, what) {
  const pkg = getPackage(user);
  const max = pkg[LIMIT_COL[what]];
  if (what === 'vps' && !max) fail(403, 'Your hosting package does not include VPS servers');
  if (max && COUNTERS[what](user.id) >= max) fail(403, `Package limit reached: ${max} ${LABEL[what]}`);
}
function checkDisk(user) {
  const pkg = getPackage(user);
  if (pkg.disk_mb && user.disk_used_mb > pkg.disk_mb) fail(403, `Disk quota exceeded (${user.disk_used_mb} MB of ${pkg.disk_mb} MB)`);
}

async function linuxIds(u) {
  if (DRY) return { uid: 1000 + Math.floor(Math.random() * 1000), gid: 1000 };
  const uid = Number((await run('id', ['-u', u])).stdout.trim());
  const gid = Number((await run('id', ['-g', u])).stdout.trim());
  return { uid, gid };
}
async function linuxUserExists(u) {
  if (DRY) return false;
  return (await run('id', ['-u', u], { allowFail: true })).code === 0;
}

async function setLinuxPassword(u, password) {
  await run('chpasswd', [], { input: `${u}:${password}\n` });
}
async function setLinuxPasswordHash(u, hash) {
  await run('usermod', ['-p', hash, u]);
}

// Create the Linux side of an account.
async function provisionLinux(u, { shell, password }) {
  // A leftover group from an earlier account with the same name (e.g. kept because www-data was a member) is reused.
  const grp = await run('getent', ['group', u], { allowFail: true });
  await run('useradd', ['-m', '-d', home(u), '-s', jail.loginShell(shell), ...(grp.code === 0 && grp.stdout.trim() ? ['-g', u] : ['-U']), '-K', 'UMASK=027', u]);
  await run('chmod', ['750', home(u)]);
  await run('usermod', ['-aG', u, 'www-data']);
  if (password) await setLinuxPassword(u, password);
  const ids = await linuxIds(u);
  for (const [dir, mode] of [['public_html', 0o755], ['logs', 0o750], ['tmp', 0o700], ['mail', 0o750], ['.ssh', 0o700], ['.monopanel', 0o700]]) {
    mkdirp(`${home(u)}/${dir}`, mode, ids.uid, ids.gid);
  }
  return ids;
}

async function create({ username, password, email, packageId, domain, phpVersion, passwordHash, shellOverride, skipDomain = false }) {
  username = v.username(username);
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) bad('An account with that username already exists');
  if (await linuxUserExists(username)) bad(`A Linux user named "${username}" already exists on this server`);
  if (!passwordHash) v.password(password);
  if (email) email = v.email(email);
  const pkg = packageId ? db.prepare('SELECT * FROM packages WHERE id = ?').get(packageId) : null;
  if (packageId && !pkg) bad('Unknown package');
  if (domain) domain = v.domain(domain);
  if (domain && db.prepare('SELECT 1 FROM domains WHERE domain = ?').get(domain)) bad('That domain already exists on this server');
  const shell = shellOverride !== undefined ? +shellOverride : (pkg ? pkg.shell : 0);
  const ids = await provisionLinux(username, { shell, password });
  if (passwordHash && /^\$[156]\$/.test(passwordHash)) await setLinuxPasswordHash(username, passwordHash);
  const hash = passwordHash || (await auth.hashPassword(password));
  const id = db.prepare(`INSERT INTO users (username, email, password_hash, role, package_id, linux_user, uid, gid, status)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(username, email || null, hash, 'user', pkg ? pkg.id : null, username, ids.uid, ids.gid, 'active').lastInsertRowid;
  try {
    await lazy('cron').sync(id);
    if (domain && !skipDomain) await lazy('domains').create(getUser(id), { domain, kind: 'main', type: 'php', phpVersion, docRoot: `${home(username)}/public_html` });
  } catch (e) {
    e.message = `Account created but main domain setup failed: ${e.message}`;
    throw e;
  }
  setTimeout(() => refreshUsage(id).catch(() => {}), 3000).unref();   // show real disk use shortly after creation
  return getUser(id);
}

function getUser(id) { return db.prepare('SELECT * FROM users WHERE id = ?').get(id); }
function byUsername(u) { return db.prepare('SELECT * FROM users WHERE username = ?').get(String(u || '').toLowerCase()); }

async function setPassword(user, password) {
  v.password(password);
  db.prepare(`UPDATE users SET password_hash = ?, password_changed_at = datetime('now') WHERE id = ?`).run(await auth.hashPassword(password), user.id);
  if (user.linux_user) await setLinuxPassword(user.linux_user, password);
}

async function changePackage(user, packageId) {
  const pkg = db.prepare('SELECT * FROM packages WHERE id = ?').get(packageId);
  if (!pkg) bad('Unknown package');
  db.prepare('UPDATE users SET package_id = ? WHERE id = ?').run(pkg.id, user.id);
  if (user.linux_user) await run('usermod', ['-s', jail.loginShell(pkg.shell), user.linux_user]);
  await lazy('cron').sync(user.id);
}

async function refreshServices(userId) {
  await lazy('webserver').rebuildUser(userId);
  await lazy('cron').sync(userId);
  await lazy('email').sync();
  await lazy('ftp').sync();
  await lazy('apps').syncUser(userId);
}

async function suspend(user, reason = '') {
  if (user.role !== 'user') bad('Only hosting accounts can be suspended');
  db.prepare(`UPDATE users SET status = 'suspended', suspend_reason = ? WHERE id = ?`).run(String(reason).slice(0, 300), user.id);
  await run('usermod', ['-L', '--expiredate', '1', user.linux_user], { allowFail: true });
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND impersonator_id IS NULL').run(user.id);
  await refreshServices(user.id);
  for (const s of db.prepare('SELECT * FROM vps WHERE user_id = ?').all(user.id)) await lazy('vps').power(s, 'stop').catch(() => {});
  await run('pkill', ['-KILL', '-u', user.linux_user], { allowFail: true });
}

async function unsuspend(user) {
  db.prepare(`UPDATE users SET status = 'active', suspend_reason = NULL WHERE id = ?`).run(user.id);
  await run('usermod', ['-U', '--expiredate', '', user.linux_user], { allowFail: true });
  await refreshServices(user.id);
}

async function terminate(user, log = () => {}) {
  if (user.role !== 'user') bad('Only hosting accounts can be terminated');
  const u = user.linux_user;
  log(`Terminating account ${user.username}`);
  for (const s of db.prepare('SELECT * FROM vps WHERE user_id = ?').all(user.id)) {
    log(`Deleting VPS ${s.name}`); await lazy('vps').destroy(s).catch((e) => log(`  ${e.message}`));
  }
  const domains = db.prepare(`SELECT * FROM domains WHERE user_id = ? ORDER BY CASE kind WHEN 'alias' THEN 0 WHEN 'sub' THEN 1 WHEN 'addon' THEN 2 ELSE 3 END`).all(user.id);
  for (const d of domains) {
    log(`Removing domain ${d.domain}`); await lazy('domains').remove(user, d, { force: true }).catch((e) => log(`  ${e.message}`));
  }
  for (const d of db.prepare('SELECT * FROM databases WHERE user_id = ?').all(user.id)) {
    log(`Dropping database ${d.name}`); await lazy('databases').dropDatabase(user, d.name).catch((e) => log(`  ${e.message}`));
  }
  for (const d of db.prepare('SELECT * FROM db_users WHERE user_id = ?').all(user.id)) {
    await lazy('databases').dropUser(user, d.name).catch((e) => log(`  ${e.message}`));
  }
  await run('crontab', ['-u', u, '-r'], { allowFail: true });
  await run('pkill', ['-KILL', '-u', u], { allowFail: true });
  await lazy('webserver').removeAllPools(u);
  for (const b of db.prepare('SELECT file FROM backups WHERE user_id = ?').all(user.id)) { try { fs.unlinkSync(b.file); } catch (_) {} }
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  await lazy('email').sync();
  await lazy('ftp').sync();
  await lazy('dns').reconfig().catch(() => {});
  await run('gpasswd', ['-d', 'www-data', u], { allowFail: true });
  await run('userdel', ['-r', '-f', u], { allowFail: true });
  await run('groupdel', [u], { allowFail: true }); // userdel keeps the group while www-data is a member
  log('Account removed');
}

// Site files must be readable by the web server: www-data is in each account's group and the home folder is 0750,
// so group read (and group enter on folders) is what nginx needs. Files saved private (600) by older uploads,
// archives or FTP clients answer "403 Forbidden". This adds group read/enter in the account's site folders and
// never removes a permission. It runs as the account's own user, so it can only touch that account's files.
// { under }: only that folder (and only if it lies in a site folder). Returns { fixed, folders }.
async function fixPerms(u, { under } = {}) {
  if (!u || !u.linux_user) return { fixed: 0, folders: [] };
  const lu = u.linux_user;
  const h = home(lu);
  const roots = new Set([`${h}/public_html`]);
  for (const d of db.prepare('SELECT doc_root FROM domains WHERE user_id = ? AND doc_root IS NOT NULL').all(u.id)) roots.add(path.resolve(String(d.doc_root)));
  let folders = [...roots].filter((r) => r.startsWith(h + '/') && (DRY || fs.existsSync(r)));
  if (under) {
    const want = path.resolve(String(under));
    folders = folders.some((r) => want === r || want.startsWith(r + '/')) ? [want] : [];
  }
  if (!folders.length) return { fixed: 0, folders };
  // the web server must be in the account's group
  const g = await run('id', ['-nG', 'www-data'], { allowFail: true });
  if (!DRY && !String(g.stdout || '').split(/\s+/).includes(lu)) {
    await run('usermod', ['-aG', lu, 'www-data'], { allowFail: true });
    await service('reload', 'nginx').catch(() => {});
  }
  let fixed = 0;
  for (const f of folders) {
    // every folder from the home down to the site folder must be enterable by the group
    for (let p = f; p.startsWith(h + '/') || p === h; p = path.dirname(p)) {
      await runAs(lu, 'chmod', ['g+x', '--', p], { allowFail: true });
      if (p === h) break;
    }
    const r = await runAs(lu, 'find', [f, '-xdev', '-user', lu,
      '(', '-type', 'd', '!', '-perm', '-g=rx', '-print', '-exec', 'chmod', 'g+rx', '{}', '+', ')', '-o',
      '(', '-type', 'f', '!', '-perm', '-g=r', '-print', '-exec', 'chmod', 'g+r', '{}', '+', ')'],
    { allowFail: true, timeout: 600000 });
    fixed += String(r.stdout || '').split('\n').filter(Boolean).length;
  }
  return { fixed, folders };
}

// Extra folders counted in an account's disk use (absolute paths, e.g. an app installed in /var/www).
function usagePaths(u) {
  try { return JSON.parse(u.usage_paths || '[]').filter((p) => typeof p === 'string' && /^\/[^\0]+$/.test(p) && !p.includes('..')); } catch (_) { return []; }
}
function setUsagePaths(userId, paths) {
  const clean = [...new Set((paths || []).map((p) => String(p).trim().replace(/\/+$/, '')).filter((p) => /^\/[^\0]+$/.test(p) && !p.includes('..')))];
  db.prepare('UPDATE users SET usage_paths = ? WHERE id = ?').run(JSON.stringify(clean), userId);
  return clean;
}

// Disk use = home folder (sites, mail, files) + extra folders + databases + the disks of the account's VPSes.
// Stored in MB with 2 decimals, so small sites show their real size instead of 0.
async function refreshUsage(onlyId) {
  const users = db.prepare(`SELECT * FROM users WHERE role = 'user' AND linux_user IS NOT NULL${onlyId ? ' AND id = ?' : ''}`).all(...(onlyId ? [onlyId] : []));
  if (!users.length) return;
  const vpsRows = db.prepare('SELECT user_id, name FROM vps').all();
  let vpsDisk = {};
  if (vpsRows.length) { try { vpsDisk = await lazy('vps').diskByName(); } catch (_) { vpsDisk = {}; } }
  for (const u of users) {
    let bytes = 0;
    for (const dir of [home(u.linux_user), ...usagePaths(u)]) {
      if (!fs.existsSync(dir)) continue;
      const r = await run('du', ['-sb', dir], { allowFail: true, timeout: 300000 });
      bytes += parseInt(r.stdout, 10) || 0;
    }
    try { bytes += await lazy('databases').totalSize(u); } catch (_) {}
    for (const s of vpsRows) if (s.user_id === u.id) bytes += Number(vpsDisk[s.name]) || 0;
    db.prepare('UPDATE users SET disk_used_mb = ? WHERE id = ?').run(Math.round(bytes / 10485.76) / 100, u.id);
  }
}

function bandwidthUsed(userId, month = new Date().toISOString().slice(0, 7)) {
  const r = db.prepare(`SELECT COALESCE(SUM(b.bytes),0) bytes FROM bandwidth b JOIN domains d ON (b.domain = d.domain OR b.domain = 'www.' || d.domain) WHERE d.user_id = ? AND b.month = ?`).get(userId, month);
  return r.bytes;
}

function summary(user) {
  const pkg = getPackage(user);
  return {
    package: pkg.name,
    disk: { used: user.disk_used_mb, max: pkg.disk_mb },
    bandwidth: { used: Math.round(bandwidthUsed(user.id) / 1048576), max: pkg.bandwidth_mb },
    domains: { used: COUNTERS.domains(user.id), max: pkg.max_domains },
    dbs: { used: COUNTERS.dbs(user.id), max: pkg.max_dbs },
    emails: { used: COUNTERS.emails(user.id), max: pkg.max_emails },
    ftp: { used: COUNTERS.ftp(user.id), max: pkg.max_ftp },
    vps: { used: COUNTERS.vps(user.id), max: pkg.max_vps },
    shell: !!pkg.shell, shellMode: pkg.shell || 0,
  };
}

// Feature Manager: a package can switch individual tools off.
const FEATURES = {
  filemanager: 'File Manager', ftp: 'FTP / File Transfer accounts', email: 'Email', databases: 'Databases', phpmyadmin: 'phpMyAdmin',
  dns: 'Zone Editor (DNS)', ssl: 'SSL/TLS', backups: 'Backups', git: 'Git™ Version Control', apps: 'Node.js & Python apps', wordpress: 'WordPress installer',
  cron: 'Cron jobs', terminal: 'Terminal', ssh: 'SSH access & keys', vps: 'VPS servers', api: 'API tokens', ai: 'AI Assistant', metrics: 'Metrics & logs',
};
function disabledFeatures(user) {
  const pkg = getPackage(user);
  try { return (JSON.parse(pkg.features || '[]') || []).filter((f) => FEATURES[f]); } catch (_) { return []; }
}
function featureOn(user, f) { return !disabledFeatures(user).includes(f); }

function publicUser(u) {
  if (!u) return null;
  const { password_hash, totp_secret, ...rest } = u;
  return rest;
}

module.exports = {
  FEATURES, disabledFeatures, featureOn,
  create, getUser, byUsername, setPassword, changePackage, suspend, unsuspend, terminate, refreshUsage, setUsagePaths, fixPerms, summary,
  getPackage, checkLimit, checkDisk, publicUser, home, linuxIds, provisionLinux, setLinuxPasswordHash, bandwidthUsed,
};
