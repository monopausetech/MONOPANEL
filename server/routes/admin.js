'use strict';
// Admin (WHM-side) API.
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const auth = require('../lib/auth');
const system = require('../lib/system');
const { service, dryLog, DRY } = require('../lib/exec');
const { ar, bad, fail, v, bool, randomToken, sha256 } = require('../lib/util');
const accounts = require('../services/accounts');
const web = require('../services/webserver');
const dns = require('../services/dns');
const email = require('../services/email');
const ssl = require('../services/ssl');
const dbs = require('../services/databases');
const firewall = require('../services/firewall');
const backups = require('../services/backups');
const importer = require('../services/importer');
const updater = require('../services/updater');
const files = require('../services/files');
const filesRouter = require('./files');

const r = express.Router();
r.use(auth.requireAuth, auth.requireAdmin);
const ok = (res, x = {}) => res.json({ ok: true, ...x });
const acct = (id) => { const u = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'user'`).get(id); if (!u) fail(404, 'Account not found'); return u; };

r.get('/stats', ar(async (req, res) => {
  const c = (sql) => db.prepare(sql).get().n;
  res.json({
    system: system.stats(),
    counts: {
      accounts: c(`SELECT COUNT(*) n FROM users WHERE role = 'user'`), suspended: c(`SELECT COUNT(*) n FROM users WHERE role = 'user' AND status = 'suspended'`),
      domains: c('SELECT COUNT(*) n FROM domains'), databases: c('SELECT COUNT(*) n FROM databases'), emails: c('SELECT COUNT(*) n FROM email_accounts'),
      vps: c('SELECT COUNT(*) n FROM vps'), jobsRunning: c(`SELECT COUNT(*) n FROM jobs WHERE status IN ('queued','running')`),
    },
    recentJobs: jobs.list(null, 8),
    dryLog: DRY ? dryLog.slice(-30) : undefined,
  });
}));

// ---------- Accounts ----------
r.get('/accounts', (req, res) => {
  const rows = db.prepare(`SELECT u.*, p.name AS package, (SELECT username FROM users o WHERE o.id = u.owner_id) AS owner, (SELECT domain FROM domains d WHERE d.user_id = u.id AND d.kind = 'main') AS domain,
    (SELECT COUNT(*) FROM domains d WHERE d.user_id = u.id) AS domains FROM users u LEFT JOIN packages p ON p.id = u.package_id WHERE u.role = 'user' ORDER BY u.username`).all();
  res.json(rows.map((u) => ({ ...accounts.publicUser(u), diskMax: accounts.getPackage(u).disk_mb })));
});
r.post('/accounts', ar(async (req, res) => {
  const b = req.body;
  const u = await accounts.create({ username: b.username, password: b.password, email: b.email, packageId: b.packageId, domain: b.domain, phpVersion: b.phpVersion });
  auth.audit(req, 'account.create', u.username); res.json(accounts.publicUser(u));
}));
r.get('/accounts/:id', (req, res) => {
  const u = acct(req.params.id);
  res.json({ ...accounts.publicUser(u), summary: accounts.summary(u), domains: db.prepare('SELECT id, domain, kind, type, ssl FROM domains WHERE user_id = ? ORDER BY kind, domain').all(u.id) });
});
r.put('/accounts/:id', ar(async (req, res) => {
  const u = acct(req.params.id);
  if (req.body.email !== undefined) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(req.body.email ? v.email(req.body.email) : null, u.id);
  if (req.body.packageId) await accounts.changePackage(u, req.body.packageId);
  if (req.body.password) await accounts.setPassword(u, req.body.password);
  if (req.body.disable2fa) db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(u.id);
  if (req.body.ownerId !== undefined) {
    const owner = req.body.ownerId ? db.prepare(`SELECT id FROM users WHERE id = ? AND role = 'reseller'`).get(req.body.ownerId) : null;
    if (req.body.ownerId && !owner) bad('Unknown reseller');
    db.prepare('UPDATE users SET owner_id = ? WHERE id = ?').run(owner ? owner.id : null, u.id);
  }
  auth.audit(req, 'account.modify', u.username); ok(res);
}));
r.post('/accounts/:id/fixperms', ar(async (req, res) => { const u = acct(req.params.id); const out = await accounts.fixPerms(u); auth.audit(req, 'account.fixperms', u.username); res.json(out); }));
r.post('/accounts/:id/suspend', ar(async (req, res) => { const u = acct(req.params.id); await accounts.suspend(u, req.body.reason); auth.audit(req, 'account.suspend', u.username); ok(res); }));
r.post('/accounts/:id/unsuspend', ar(async (req, res) => { const u = acct(req.params.id); await accounts.unsuspend(u); auth.audit(req, 'account.unsuspend', u.username); ok(res); }));
r.delete('/accounts/:id', ar(async (req, res) => {
  const u = acct(req.params.id);
  if (req.body.confirm !== u.username) bad('Type the username to confirm');
  auth.audit(req, 'account.terminate', u.username);
  res.json({ jobId: jobs.create({ type: 'terminate', title: `Terminate ${u.username}` }, ({ log }) => accounts.terminate(u, log)) });
}));
r.post('/accounts/:id/login', ar(async (req, res) => {
  const u = acct(req.params.id);
  auth.audit(req, 'account.login_as', u.username);
  auth.destroySession(req, res);
  auth.createSession(res, req, u.id, req.user.id);
  ok(res);
}));

// ---------- Packages ----------
const PKG_FIELDS = ['disk_mb', 'bandwidth_mb', 'max_domains', 'max_dbs', 'max_emails', 'max_ftp', 'max_vps', 'vps_cpu', 'vps_ram_mb', 'vps_disk_gb'];
function pkgInput(b) {
  const o = { name: v.noNewline(String(b.name || '').trim(), 'Name', 60) };
  if (!o.name) bad('Package name is required');
  for (const f of PKG_FIELDS) o[f] = v.int(b[f] ?? 0, 0, 10000000, f);
  o.shell = b.shell === true || b.shell === 'true' ? 1 : v.int(b.shell ?? 0, 0, 2, 'Shell access');
  o.reseller_ok = b.reseller_ok === undefined ? 1 : (bool(b.reseller_ok) ? 1 : 0);
  if (b.features !== undefined) { // Feature Manager: list of DISABLED features
    const list = Array.isArray(b.features) ? b.features : String(b.features || '').split(',');
    o.features = JSON.stringify([...new Set(list.map((x) => String(x).trim()).filter((x) => accounts.FEATURES[x]))]);
  }
  return o;
}
r.get('/features', (req, res) => res.json(accounts.FEATURES));
r.put('/packages/:id/features', ar(async (req, res) => {
  const pkg = db.prepare('SELECT * FROM packages WHERE id = ?').get(req.params.id);
  if (!pkg) bad('Unknown package');
  const list = (Array.isArray(req.body.disabled) ? req.body.disabled : []).map(String).filter((x) => accounts.FEATURES[x]);
  db.prepare('UPDATE packages SET features = ? WHERE id = ?').run(JSON.stringify([...new Set(list)]), pkg.id);
  auth.audit(req, 'package.features', `${pkg.name}: ${list.join(',') || 'all on'}`); ok(res);
}));
r.get('/packages', (req, res) => res.json(db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM users u WHERE u.package_id = p.id) AS accounts FROM packages p ORDER BY p.name`).all()));
r.post('/packages', ar(async (req, res) => {
  const p = pkgInput(req.body);
  const cols = Object.keys(p);
  db.prepare(`INSERT INTO packages (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(p));
  ok(res);
}));
r.put('/packages/:id', ar(async (req, res) => {
  const p = pkgInput(req.body);
  db.prepare(`UPDATE packages SET ${Object.keys(p).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(p), req.params.id);
  for (const u of db.prepare('SELECT * FROM users WHERE package_id = ?').all(req.params.id)) await accounts.changePackage(u, req.params.id).catch(() => {});
  ok(res);
}));
r.delete('/packages/:id', (req, res) => {
  if (db.prepare('SELECT 1 FROM users WHERE package_id = ?').get(req.params.id)) return res.status(400).json({ error: 'Package is in use by accounts' });
  db.prepare('DELETE FROM packages WHERE id = ?').run(req.params.id); ok(res);
});

// ---------- Services ----------
r.get('/services', ar(async (req, res) => res.json(await system.servicesStatus())));
r.post('/services/:name/:action', ar(async (req, res) => {
  const s = system.servicesList().find((x) => x.name === req.params.name);
  if (!s || !['start', 'stop', 'restart', 'reload'].includes(req.params.action)) bad('Invalid service action');
  await service(req.params.action, s.name); auth.audit(req, 'service', `${req.params.action} ${s.name}`); ok(res);
}));
r.get('/php', (req, res) => res.json({ versions: system.phpVersions(), default: web.defaultPhp() }));
// WHM → PHP Versions & Extensions
const phpSvc = require('../services/php');
r.get('/php/versions', ar(async (req, res) => res.json(await phpSvc.versions())));
r.post('/php/versions/:v/install', ar(async (req, res) => { auth.audit(req, 'php.install', req.params.v); res.json({ jobId: jobs.create({ type: 'php', title: `Install PHP ${req.params.v}` }, ({ log }) => phpSvc.installVersion(req.params.v, log)) }); }));
r.post('/php/versions/:v/remove', ar(async (req, res) => { phpSvc.checkRemoveVersion(req.params.v); auth.audit(req, 'php.remove', req.params.v); res.json({ jobId: jobs.create({ type: 'php', title: `Remove PHP ${req.params.v}` }, ({ log }) => phpSvc.removeVersion(req.params.v, log)) }); }));
r.get('/php/:v/extensions', ar(async (req, res) => res.json(await phpSvc.extensions(req.params.v))));
r.post('/php/:v/extensions/:name', ar(async (req, res) => { await phpSvc.setModule(req.params.v, req.params.name, !!req.body.on); auth.audit(req, 'php.extension', `${req.params.v} ${req.params.name} ${req.body.on ? 'on' : 'off'}`); ok(res); }));
r.post('/php/:v/packages', ar(async (req, res) => { const list = [].concat(req.body.packages || []); if (!list.length) fail(400, 'Choose an extension to install'); auth.audit(req, 'php.package.install', `${req.params.v} ${list.join(' ')}`); res.json({ jobId: jobs.create({ type: 'php', title: `PHP ${req.params.v}: install ${list.join(', ')}` }, ({ log }) => phpSvc.installPackages(req.params.v, list, log)) }); }));
r.post('/php/:v/packages/remove', ar(async (req, res) => { phpSvc.checkRemovePackage(req.params.v, req.body.package); auth.audit(req, 'php.package.remove', `${req.params.v} ${req.body.package}`); res.json({ jobId: jobs.create({ type: 'php', title: `PHP ${req.params.v}: remove ${req.body.package}` }, ({ log }) => phpSvc.removePackage(req.params.v, req.body.package, log)) }); }));

// ---------- Firewall ----------
r.get('/firewall', ar(async (req, res) => res.json(await firewall.status())));
r.post('/firewall', ar(async (req, res) => { await firewall.addRule(req.body); auth.audit(req, 'firewall.add', JSON.stringify(req.body)); ok(res); }));
r.delete('/firewall/:num', ar(async (req, res) => { await firewall.deleteRule(req.params.num); ok(res); }));
r.post('/firewall/enable', ar(async (req, res) => { await firewall.setEnabled(bool(req.body.on)); ok(res); }));

// ---------- Settings ----------
const SETTING_KEYS = ['panel_name', 'brand_color', 'logo_url', 'hostname', 'server_ip', 'acme_email', 'ns1', 'ns2', 'dns_enabled', 'mail_enabled', 'spam_enabled',
  'autossl', 'default_php', 'backup_schedule', 'backup_hour', 'backup_retention', 'upload_limit_mb', 'vps_images',
  'default_ui', 'ui_allow_switch', 'accent_color', 'ai_enabled', 'ai_provider', 'ai_model', 'ai_base_url'];
r.get('/settings', (req, res) => {
  const all = settings.all();
  res.json({ ...Object.fromEntries(SETTING_KEYS.map((k) => [k, all[k]])), mail_relay_host: all.mail_relay_host, mail_relay_port: all.mail_relay_port, mail_relay_user: all.mail_relay_user, mail_relay_pass: all.mail_relay_pass ? '••••' : '', remote_mysql: all.remote_mysql, ai_api_key: all.ai_api_key ? '••••' + all.ai_api_key.slice(-4) : '', php_versions: system.phpVersions() });
});
r.put('/settings', ar(async (req, res) => {
  const b = req.body;
  const before = settings.all();
  for (const k of SETTING_KEYS) {
    if (b[k] === undefined) continue;
    let val = String(b[k]).trim();
    if (k === 'hostname' || k === 'ns1' || k === 'ns2') val = v.hostname(val);
    if (k === 'server_ip') val = v.ip(val);
    if (k === 'acme_email' && val) val = v.email(val);
    if ((k === 'brand_color' || k === 'accent_color') && !/^#[0-9a-f]{6}$/i.test(val)) bad('Colours must be hex values like #1463d6');
    if (k === 'default_ui' && !['meridian', 'classic'].includes(val)) bad('Unknown theme');
    if (k === 'ai_provider' && !['anthropic', 'openai'].includes(val)) bad('Unknown AI provider');
    if (k === 'ai_base_url' && val) val = v.url(val);
    if (k === 'ai_model' && val && !/^[A-Za-z0-9._:\/-]{1,80}$/.test(val)) bad('Invalid model name');
    if (k === 'logo_url' && val) val = v.url(val);
    if (['dns_enabled', 'mail_enabled', 'autossl', 'spam_enabled', 'ui_allow_switch', 'ai_enabled'].includes(k)) val = bool(b[k]) ? '1' : '0';
    if (k === 'backup_schedule' && !['off', 'daily', 'weekly'].includes(val)) bad('Invalid backup schedule');
    if (k === 'vps_images') { const arr = JSON.parse(val); if (!Array.isArray(arr) || !arr.every((x) => /^[a-z0-9:\/._-]+$/i.test(x))) bad('Invalid image list'); }
    if (k === 'panel_name') val = v.noNewline(val, 'Panel name', 40);
    settings.set(k, val);
  }
  if (b.ai_api_key !== undefined && !String(b.ai_api_key).startsWith('••••')) settings.set('ai_api_key', String(b.ai_api_key).trim().slice(0, 300));
  if (b.upload_limit_mb !== undefined) await web.ensureGlobal();
  if (['ns1', 'ns2', 'server_ip'].some((k) => b[k] !== undefined && b[k] !== before[k])) await dns.rewriteAll().catch(() => {});
  auth.audit(req, 'settings.update'); ok(res);
}));
r.post('/settings/mail-relay', ar(async (req, res) => {
  const b = req.body;
  settings.set('mail_relay_host', b.host ? v.hostname(b.host) : '');
  settings.set('mail_relay_port', String(v.port(b.port || 587)));
  settings.set('mail_relay_user', v.noNewline(b.user || '', 'User', 200));
  if (b.pass && b.pass !== '••••') settings.set('mail_relay_pass', v.noNewline(b.pass, 'Password', 200));
  await email.applyRelay(); ok(res);
}));
r.post('/settings/remote-mysql', ar(async (req, res) => { await dbs.setRemoteAccess(bool(req.body.on)); ok(res); }));
r.post('/settings/hostname-ssl', (req, res) => res.json({ jobId: jobs.create({ type: 'ssl', title: `Hostname SSL: ${settings.get('hostname')}` }, ({ log }) => ssl.issueHostname(log)) }));
r.post('/settings/rebuild', ar(async (req, res) => {
  res.json({ jobId: jobs.create({ type: 'rebuild', title: 'Rebuild all web, mail and DNS config' }, async ({ log }) => {
    await web.ensureGlobal();
    for (const u of db.prepare(`SELECT id, username FROM users WHERE role = 'user'`).all()) { log(`Web config: ${u.username}`); await web.rebuildUser(u.id).catch((e) => log(`  ${e.message}`)); }
    log('Mail maps'); await email.sync();
    log('DNS zones'); await dns.rewriteAll();
    log('FTP'); await require('../services/ftp').sync();
  }) });
}));

// ---------- Admin users ----------
r.get('/admins', (req, res) => res.json(db.prepare(`SELECT id, username, email, totp_enabled, last_login_at, created_at FROM users WHERE role = 'admin'`).all()));
r.post('/admins', ar(async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_.-]{2,31}$/.test(username)) bad('Invalid username');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) bad('Username taken');
  db.prepare(`INSERT INTO users (username, email, password_hash, role) VALUES (?,?,?, 'admin')`).run(username, req.body.email ? v.email(req.body.email) : null, await auth.hashPassword(v.password(req.body.password, 10)));
  auth.audit(req, 'admin.create', username); ok(res);
}));
r.delete('/admins/:id', (req, res) => {
  if (+req.params.id === req.user.id) return res.status(400).json({ error: 'You cannot delete yourself' });
  db.prepare(`DELETE FROM users WHERE id = ? AND role = 'admin'`).run(req.params.id); ok(res);
});

// ---------- Resellers ----------
r.get('/resellers', (req, res) => res.json(db.prepare(`SELECT r.id, r.username, r.email, r.max_accounts, r.status, r.created_at, r.last_login_at,
  (SELECT COUNT(*) FROM users u WHERE u.owner_id = r.id AND u.role = 'user') AS accounts FROM users r WHERE r.role = 'reseller' ORDER BY r.username`).all()));
r.post('/resellers', ar(async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_.-]{2,31}$/.test(username)) bad('Invalid username');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) bad('Username taken');
  db.prepare(`INSERT INTO users (username, email, password_hash, role, max_accounts) VALUES (?,?,?, 'reseller', ?)`)
    .run(username, req.body.email ? v.email(req.body.email) : null, await auth.hashPassword(v.password(req.body.password, 10)), v.int(req.body.maxAccounts ?? 0, 0, 100000, 'Max accounts'));
  auth.audit(req, 'reseller.create', username); ok(res);
}));
r.put('/resellers/:id', ar(async (req, res) => {
  const rs = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'reseller'`).get(req.params.id);
  if (!rs) fail(404, 'Reseller not found');
  if (req.body.maxAccounts !== undefined) db.prepare('UPDATE users SET max_accounts = ? WHERE id = ?').run(v.int(req.body.maxAccounts, 0, 100000, 'Max accounts'), rs.id);
  if (req.body.email !== undefined) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(req.body.email ? v.email(req.body.email) : null, rs.id);
  if (req.body.password) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await auth.hashPassword(v.password(req.body.password, 10)), rs.id);
  if (req.body.status) { db.prepare('UPDATE users SET status = ? WHERE id = ?').run(req.body.status === 'suspended' ? 'suspended' : 'active', rs.id); if (req.body.status === 'suspended') db.prepare('DELETE FROM sessions WHERE user_id = ?').run(rs.id); }
  ok(res);
}));
r.delete('/resellers/:id', (req, res) => {
  db.prepare(`UPDATE users SET owner_id = NULL WHERE owner_id = ?`).run(req.params.id);
  db.prepare(`DELETE FROM users WHERE id = ? AND role = 'reseller'`).run(req.params.id);
  auth.audit(req, 'reseller.delete', req.params.id); ok(res);
});

// ---------- API tokens ----------
r.get('/tokens', (req, res) => res.json(db.prepare('SELECT id, name, created_at, last_used_at FROM api_tokens WHERE user_id = ?').all(req.user.id)));
r.post('/tokens', (req, res) => {
  const token = `mp_${randomToken(30)}`;
  db.prepare('INSERT INTO api_tokens (user_id, name, token_hash) VALUES (?,?,?)').run(req.user.id, String(req.body.name || 'API token').slice(0, 60), sha256(token));
  auth.audit(req, 'token.create', req.body.name);
  res.json({ token });
});
r.delete('/tokens/:id', (req, res) => { db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id); ok(res); });

// ---------- Activity & jobs ----------
r.get('/audit', (req, res) => res.json(db.prepare(`SELECT a.*, u.username, x.username AS actor FROM audit a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN users x ON x.id = a.actor_id ORDER BY a.id DESC LIMIT ?`).all(Math.min(2000, parseInt(req.query.limit, 10) || 300))));
r.get('/jobs', (req, res) => res.json(jobs.list(null, 200)));
r.get('/jobs/:id', (req, res) => { const j = jobs.get(req.params.id); if (!j) return res.status(404).json({ error: 'Not found' }); res.json({ ...j, ...jobs.readLog(j.id, parseInt(req.query.offset, 10) || 0) }); });

// ---------- DNS (all zones) ----------
r.get('/dns', (req, res) => res.json(dns.listZones(req.user)));
r.get('/dns/:zoneId', (req, res) => res.json(dns.records(req.user, req.params.zoneId)));
r.get('/dns/:zoneId/export', (req, res) => {
  const out = dns.exportZone(req.user, req.params.zoneId, { format: req.query.format === 'bind' ? 'bind' : 'cloudflare' });
  res.type('text/plain; charset=utf-8').attachment(out.filename).send(out.text);
});
r.post('/dns/:zoneId/records', ar(async (req, res) => { await dns.addRecord(req.user, req.params.zoneId, req.body); ok(res); }));
r.put('/dns/:zoneId/records/:rid', ar(async (req, res) => { await dns.updateRecord(req.user, req.params.zoneId, req.params.rid, req.body); ok(res); }));
r.delete('/dns/:zoneId/records/:rid', ar(async (req, res) => { await dns.deleteRecord(req.user, req.params.zoneId, req.params.rid); ok(res); }));

// ---------- Backups ----------
r.get('/backups', (req, res) => res.json(backups.listAll()));
r.post('/backups/run-all', (req, res) => {
  const ids = db.prepare(`SELECT * FROM users WHERE role = 'user' AND status = 'active'`).all().map((u) => backups.queue(u));
  res.json({ jobs: ids.length });
});
r.post('/backups/account/:id', (req, res) => res.json({ jobId: backups.queue(acct(req.params.id)) }));
r.get('/backups/:id/download', ar(async (req, res) => { const b = backups.owned(req.user, req.params.id); res.download(b.file, path.basename(b.file)); }));
r.post('/backups/:id/restore', ar(async (req, res) => res.json({ jobId: backups.queueRestore(req.user, req.params.id, req.body.parts) })));
r.delete('/backups/:id', (req, res) => { backups.remove(req.user, req.params.id); ok(res); });

// ---------- cPanel import / transfer ----------
const importUpload = multer({ dest: path.join(config.importDir, 'uploads'), limits: { fileSize: 200 * 1024 * 1024 * 1024 } });
const importOpts = (b) => ({ packageId: b.packageId ? +b.packageId : null, username: b.username ? v.username(b.username) : undefined, password: b.password || undefined });
r.post('/import/upload', importUpload.single('archive'), ar(async (req, res) => {
  if (!req.file) bad('Choose a backup file');
  const dest = path.join(config.importDir, `${Date.now()}-${req.file.originalname.replace(/[^A-Za-z0-9._-]/g, '_')}`);
  fs.renameSync(req.file.path, dest);
  auth.audit(req, 'import.upload', req.file.originalname);
  res.json({ jobId: importer.queueImportFile(dest, { ...importOpts(req.body), deleteAfter: true }) });
}));
r.post('/import/url', ar(async (req, res) => res.json({ jobId: importer.queueImportUrl(req.body.url, importOpts(req.body)) })));
r.post('/import/path', ar(async (req, res) => {
  const p = path.resolve(String(req.body.path || ''));
  if (!/\.(tar\.gz|tgz|tar)$/.test(p) || !fs.existsSync(p)) bad('File not found on this server (must be .tar.gz or .tar)');
  res.json({ jobId: importer.queueImportFile(p, importOpts(req.body)) });
}));
r.post('/import/remote/list', ar(async (req, res) => res.json(await importer.listRemoteAccounts(req.body))));
r.post('/import/remote/start', ar(async (req, res) => {
  auth.audit(req, 'import.remote', `${req.body.host}: ${(req.body.accounts || []).join(',')}`);
  res.json({ jobIds: importer.queueRemoteTransfer(req.user, req.body) });
}));

// ---------- Updates ----------
r.get('/updates', ar(async (req, res) => res.json({ ...(await updater.status()), token: settings.get('update_token') ? '••••' : '' })));
r.put('/updates', ar(async (req, res) => { updater.configure(req.body); ok(res); }));
r.post('/updates/check', ar(async (req, res) => res.json(await updater.check())));
r.post('/updates/apply', (req, res) => { auth.audit(req, 'panel.update'); res.json({ jobId: updater.queueUpdate() }); });
r.post('/updates/rollback', ar(async (req, res) => { auth.audit(req, 'panel.rollback'); res.json({ jobId: updater.queueRollback() }); }));

// ---------- Server file manager ----------
r.use('/files', filesRouter(() => files.scopeRoot()));


// ---------- Server tools (WHM) ----------
const sa = require('../services/serveradmin');
r.get('/processes', ar(async (req, res) => res.json(await sa.processes())));
r.post('/processes/:pid/kill', ar(async (req, res) => { await sa.killProcess(req.params.pid, req.body.signal || 'TERM'); auth.audit(req, 'process.kill', req.params.pid); ok(res); }));
r.get('/mailqueue', ar(async (req, res) => res.json(await sa.mailQueue())));
r.get('/mailqueue/:id', ar(async (req, res) => res.json({ message: await sa.queueMessage(req.params.id) })));
r.post('/mailqueue/:action', ar(async (req, res) => { await sa.queueAction(req.params.action, req.body.id); auth.audit(req, `mailqueue.${req.params.action}`, req.body.id || ''); ok(res); }));
r.get('/bruteforce', ar(async (req, res) => res.json(await sa.bruteForce())));
r.post('/bruteforce/unban', ar(async (req, res) => { await sa.unban(req.body.jail, req.body.ip); auth.audit(req, 'bruteforce.unban', `${req.body.jail} ${req.body.ip}`); ok(res); }));
r.post('/bruteforce/ban', ar(async (req, res) => { await sa.ban(req.body.jail || 'monopanel', req.body.ip); auth.audit(req, 'bruteforce.ban', req.body.ip); ok(res); }));
r.put('/bruteforce/whitelist', ar(async (req, res) => { const ips = await sa.setWhitelist(req.body.ips); auth.audit(req, 'bruteforce.whitelist'); ok(res, { ips }); }));
r.get('/mysql/processes', ar(async (req, res) => res.json(await sa.mysqlProcesses())));
r.post('/mysql/processes/:id/kill', ar(async (req, res) => { await sa.mysqlKill(req.params.id); ok(res); }));
r.get('/diskusage', ar(async (req, res) => res.json(await sa.diskUsage())));
r.post('/power/:action', ar(async (req, res) => { auth.audit(req, `power.${req.params.action}`); await sa.power(req.params.action); ok(res); }));
r.post('/ai', ar(async (req, res) => res.json(await require('../services/assistant').ask(req.user, req.body || {}))));

module.exports = r;
