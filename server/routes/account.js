'use strict';
// Account (cPanel-side) API — everything a hosting account manages for itself.
const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const auth = require('../lib/auth');
const system = require('../lib/system');
const { run, runAs } = require('../lib/exec');
const { ar, bad, fail, v, bool, randomPassword, randomToken } = require('../lib/util');
const accounts = require('../services/accounts');
const domains = require('../services/domains');
const web = require('../services/webserver');
const apps = require('../services/apps');
const ssl = require('../services/ssl');
const git = require('../services/git');
const dbs = require('../services/databases');
const email = require('../services/email');
const dns = require('../services/dns');
const ftp = require('../services/ftp');
const cron = require('../services/cron');
const backups = require('../services/backups');
const files = require('../services/files');
const mx = require('../services/mailextras');
const pma = require('../services/pma');
const filesRouter = require('./files');

const r = express.Router();
r.use(auth.requireAuth, auth.requireAccount);

// Feature Manager enforcement: map API paths to package features.
const FEATURE_PATHS = [
  [/^\/files(\/|$)/, 'filemanager'], [/^\/ftp(\/|$)/, 'ftp'], [/^\/(email|forwarders|autoresponders|spam|filters|lists)(\/|$)/, 'email'],
  [/^\/(databases|dbusers|dbgrants|dbremote)(\/|$)/, 'databases'], [/^\/phpmyadmin$/, 'phpmyadmin'], [/^\/dns(\/|$)/, 'dns'],
  [/^\/ssl(\/|$)/, 'ssl'], [/^\/backups(\/|$)/, 'backups'], [/^\/(git(\/|$)|domains\/\d+\/git)/, 'git'], [/^\/domains\/\d+\/wordpress$/, 'wordpress'],
  [/^\/cron(\/|$)|^\/cron-email$/, 'cron'], [/^\/sshkeys(\/|$)/, 'ssh'], [/^\/tokens(\/|$)/, 'api'], [/^\/ai(\/|$)/, 'ai'], [/^\/(metrics|insights)(\/|$)/, 'metrics'],
];
r.use((req, res, next) => {
  const off = accounts.disabledFeatures(req.account);
  if (!off.length) return next();
  for (const [rx, f] of FEATURE_PATHS) if (rx.test(req.path) && off.includes(f)) return next(fail(403, `${accounts.FEATURES[f]} is not included in your hosting package`));
  if (off.includes('apps') && ['POST', 'PUT'].includes(req.method) && /^\/domains(\/\d+)?$/.test(req.path) && ['node', 'python'].includes(req.body && req.body.type)) return next(fail(403, 'Node.js & Python apps are not included in your hosting package'));
  next();
});
const U = (req) => accounts.getUser(req.account.id);
const ok = (res, extra = {}) => res.json({ ok: true, ...extra });
const log = (req, action, detail) => auth.audit(req, action, detail);

r.get('/summary', (req, res) => res.json(accounts.summary(U(req))));
r.get('/php', (req, res) => res.json({ versions: system.phpVersions(), default: web.defaultPhp(), iniKeys: web.INI_KEYS }));
r.get('/php/extensions', ar(async (req, res) => res.json(await require('../services/php').loadedByVersion())));

// ---------- Domains ----------
r.get('/domains', (req, res) => res.json(domains.list(U(req))));
r.post('/domains', ar(async (req, res) => {
  const b = req.body;
  const d = await domains.create(U(req), { ...b, kind: ['addon', 'sub', 'alias'].includes(b.kind) ? b.kind : 'addon' });
  log(req, 'domain.create', d.domain); res.json(domains.redact(d));
}));
r.get('/domains/:id', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  res.json({ ...domains.redact(d), status: await apps.status(d), aliases: db.prepare(`SELECT id, domain FROM domains WHERE parent_id = ? AND kind = 'alias'`).all(d.id),
    webhook: d.git_token ? `/hooks/git/${d.id}/${d.git_token}` : null, defaultScripts: git.DEFAULT_SCRIPTS });
}));
r.get('/domains/:id/site-check', ar(async (req, res) => res.json(await domains.checkSite(U(req), domains.get(U(req), req.params.id)))));
r.post('/domains/:id/site-fix', ar(async (req, res) => {
  const user = U(req); const d = domains.get(user, req.params.id);
  log(req, 'domain.site_fix', d.domain);
  res.json({ jobId: jobs.create({ userId: d.user_id, type: 'site-fix', title: `Fix site: ${d.domain}` }, ({ log: l }) => domains.fixSite(user, d, { log: l })) });
}));
r.post('/domains/:id/laravel-setup', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  if (d.type !== 'laravel') bad('This domain is not a Laravel site');
  log(req, 'domain.laravel_setup', d.domain);
  res.json({ jobId: jobs.create({ userId: d.user_id, type: 'laravel-setup', title: `Set up Laravel: ${d.domain}` }, ({ log: l }) => apps.laravelSetup(d, l)) });
}));
r.put('/domains/:id', ar(async (req, res) => {
  const d = await domains.update(U(req), domains.get(U(req), req.params.id), req.body);
  log(req, 'domain.update', d.domain); res.json(domains.redact(d));
}));
r.delete('/domains/:id', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  await domains.remove(U(req), d); log(req, 'domain.delete', d.domain); ok(res);
}));
r.post('/domains/:id/app/:action', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  if (!['node', 'python'].includes(d.type)) bad('This domain is not an application');
  await apps.control(d, req.params.action); ok(res, { status: await apps.status(db.prepare('SELECT * FROM domains WHERE id = ?').get(d.id)) });
}));
r.post('/domains/:id/install', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  res.json({ jobId: jobs.create({ userId: d.user_id, type: 'install', title: `Install dependencies: ${d.domain}` }, ({ log: l }) => apps.installDeps(d, l)) });
}));
r.get('/domains/:id/logs', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  const which = req.query.which || 'app';
  if (which === 'app' || which === 'queue') return res.json({ log: await apps.logs(d, which) });
  const file = which === 'error' ? `${config.nginxLogDir}/${d.domain}.error.log` : which === 'php' ? `${accounts.home(req.account.linux_user)}/logs/php${d.php_version}-error.log` : `${config.nginxLogDir}/${d.domain}.access.log`;
  const out = await run('tail', ['-n', String(Math.min(2000, parseInt(req.query.lines, 10) || 300)), file], { allowFail: true });
  res.json({ log: out.stdout || 'No entries yet.' });
}));
r.post('/domains/:id/artisan', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  if (d.type !== 'laravel') bad('Not a Laravel site');
  log(req, 'artisan', `${d.domain}: ${req.body.command}`);
  res.json(await apps.artisan(d, req.body.command));
}));
// MultiPHP INI editor (.user.ini in the document root)
r.get('/domains/:id/phpini', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  const out = await runAs(req.account.linux_user, 'cat', [`${d.doc_root}/.user.ini`], { allowFail: true });
  const values = {};
  for (const l of out.stdout.split('\n')) { const m = /^\s*([\w.]+)\s*=\s*"?([^"]*)"?\s*$/.exec(l); if (m && web.INI_KEYS.includes(m[1])) values[m[1]] = m[2]; }
  res.json({ values, keys: web.INI_KEYS });
}));
r.put('/domains/:id/phpini', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  const lines = ['; Managed by MonoPanel MultiPHP INI Editor'];
  for (const k of web.INI_KEYS) {
    const val = req.body[k];
    if (val === undefined || val === '') continue;
    if (!/^[A-Za-z0-9_.\/:+\-~ &|^]{1,100}$/.test(String(val))) bad(`Invalid value for ${k}`);
    lines.push(`${k} = ${/^[\w.\/-]+$/.test(val) ? val : `"${val}"`}`);
  }
  await runAs(req.account.linux_user, 'dd', [`of=${d.doc_root}/.user.ini`, 'status=none'], { input: lines.join('\n') + '\n' });
  log(req, 'phpini.update', d.domain); ok(res);
}));

// WordPress one-click install
r.post('/domains/:id/wordpress', ar(async (req, res) => {
  const user = U(req);
  const d = domains.get(user, req.params.id);
  if (!['php'].includes(d.type)) bad('WordPress needs a PHP site');
  const sub = String(req.body.path || '').replace(/^\/+|\/+$/g, '');
  if (sub && !/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(sub)) bad('Invalid install folder');
  const dir = sub ? `${d.doc_root}/${sub}` : d.doc_root;
  const title = v.noNewline(req.body.title || 'My WordPress Site', 'Site title', 100);
  const adminUser = v.ident(req.body.adminUser || 'admin', 'Admin username', 32);
  const adminPass = v.password(req.body.adminPassword || randomPassword(14));
  const adminEmail = v.email(req.body.adminEmail || user.email || `admin@${d.domain}`);
  accounts.checkLimit(user, 'dbs');
  const jobId = jobs.create({ userId: user.id, type: 'wordpress', title: `WordPress: ${d.domain}/${sub}` }, async ({ log: l }) => {
    const u = user.linux_user;
    const existing = await runAs(u, 'find', [dir, '-mindepth', '1', '-maxdepth', '1', '!', '-name', 'index.html', '!', '-name', '.user.ini', '-print', '-quit'], { allowFail: true });
    if (existing.stdout.trim()) throw new Error(`${dir} is not empty. Choose an empty folder.`);
    await runAs(u, 'mkdir', ['-p', '--', dir]);
    l('Downloading WordPress…');
    const tmp = `${accounts.home(u)}/tmp/wp-${Date.now()}.tar.gz`;
    await runAs(u, 'curl', ['-fsSL', '-o', tmp, 'https://wordpress.org/latest.tar.gz'], { timeout: 600000 });
    await runAs(u, 'tar', ['-xzf', tmp, '-C', dir, '--strip-components=1']);
    await runAs(u, 'rm', ['-f', tmp, `${dir}/index.html`]);
    const suffix = `wp${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 7);
    const dbName = await dbs.createDatabase(user, suffix);
    const dbPass = randomPassword(20).replace(/['\\]/g, 'x');
    const dbUser = await dbs.createUser(user, suffix, dbPass);
    await dbs.grant(user, dbUser, dbName, ['ALL']);
    l(`Database ${dbName} / user ${dbUser} created`);
    const sample = (await runAs(u, 'cat', [`${dir}/wp-config-sample.php`])).stdout;
    let cfg = sample.replace("'database_name_here'", `'${dbName}'`).replace("'username_here'", `'${dbUser}'`).replace("'password_here'", `'${dbPass}'`);
    cfg = cfg.replace(/'put your unique phrase here'/g, () => `'${randomToken(48).replace(/'/g, '')}'`);
    await runAs(u, 'dd', [`of=${dir}/wp-config.php`, 'status=none'], { input: cfg });
    await runAs(u, 'chmod', ['640', `${dir}/wp-config.php`]);
    const proto = d.ssl ? 'https' : 'http';
    const url = `${proto}://${d.domain}${sub ? '/' + sub : ''}`;
    l('Running WordPress installer (WP-CLI)…');
    const cli = `${accounts.home(u)}/tmp/wp-cli.phar`;
    await runAs(u, 'curl', ['-fsSL', '-o', cli, 'https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar'], { timeout: 300000, allowFail: true });
    const php = `/usr/bin/php${d.php_version}`;
    const inst = await runAs(u, php, [cli, 'core', 'install', `--path=${dir}`, `--url=${url}`, `--title=${title}`, `--admin_user=${adminUser}`, `--admin_password=${adminPass}`, `--admin_email=${adminEmail}`, '--skip-email'], { allowFail: true, log: l });
    await runAs(u, 'rm', ['-f', cli], { allowFail: true });
    if (inst.code === 0) { l(`WordPress installed at ${url}`); l(`Admin: ${url}/wp-admin  user: ${adminUser}  password: ${adminPass}`); }
    else l(`Files and database are ready. Finish setup in your browser: ${url}/wp-admin/install.php`);
  });
  res.json({ jobId });
}));

// ---------- Git ----------
r.get('/git/key', ar(async (req, res) => res.json({ key: await git.deployKey(U(req)) })));
r.put('/domains/:id/git', ar(async (req, res) => {
  const d = git.configure(U(req), domains.get(U(req), req.params.id), req.body);
  res.json({ webhook: `/hooks/git/${d.id}/${d.git_token}` });
}));
r.post('/domains/:id/git/deploy', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  log(req, 'git.deploy', d.domain); res.json({ jobId: git.queueDeploy(U(req), d) });
}));

// ---------- Redirects ----------
r.get('/redirects', (req, res) => res.json(domains.listRedirects(U(req))));
r.post('/redirects', ar(async (req, res) => { await domains.addRedirect(U(req), req.body); ok(res); }));
r.delete('/redirects/:id', ar(async (req, res) => { await domains.deleteRedirect(U(req), req.params.id); ok(res); }));

// ---------- SSL ----------
r.get('/ssl', (req, res) => res.json(db.prepare(`SELECT id, domain, kind, ssl, ssl_source, ssl_expires, ssl_error, ssl_last_attempt, force_https FROM domains WHERE user_id = ? AND kind != 'alias' ORDER BY domain`).all(req.account.id)));
r.post('/ssl/:id/issue', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  res.json({ jobId: ssl.queueIssue(U(req), d.id, { force: bool(req.body.force) }) });
}));
r.post('/ssl/:id/custom', ar(async (req, res) => { await ssl.installCustom(domains.get(U(req), req.params.id), req.body); log(req, 'ssl.custom', req.params.id); ok(res); }));
r.delete('/ssl/:id', ar(async (req, res) => { await ssl.removeCert(domains.get(U(req), req.params.id)); ok(res); }));

// ---------- Databases ----------
r.get('/databases', ar(async (req, res) => res.json(await dbs.list(U(req)))));
r.post('/databases', ar(async (req, res) => { const n = await dbs.createDatabase(U(req), req.body.name); log(req, 'db.create', n); ok(res, { name: n }); }));
r.delete('/databases/:name', ar(async (req, res) => { await dbs.dropDatabase(U(req), req.params.name); log(req, 'db.drop', req.params.name); ok(res); }));
r.post('/dbusers', ar(async (req, res) => { const n = await dbs.createUser(U(req), req.body.name, req.body.password); log(req, 'dbuser.create', n); ok(res, { name: n }); }));
r.put('/dbusers/:name/password', ar(async (req, res) => { await dbs.setPassword(U(req), req.params.name, req.body.password); ok(res); }));
r.delete('/dbusers/:name', ar(async (req, res) => { await dbs.dropUser(U(req), req.params.name); ok(res); }));
r.get('/dbgrants', ar(async (req, res) => res.json({ privileges: await dbs.userPrivileges(U(req), req.query.user, req.query.db) })));
r.post('/dbgrants', ar(async (req, res) => { await dbs.grant(U(req), req.body.user, req.body.db, req.body.privileges); ok(res); }));
r.post('/dbgrants/revoke', ar(async (req, res) => { await dbs.revoke(U(req), req.body.user, req.body.db); ok(res); }));
r.post('/dbremote', ar(async (req, res) => { await dbs.addRemoteHost(U(req), req.body.host); ok(res); }));
r.delete('/dbremote/:id', ar(async (req, res) => { await dbs.removeRemoteHost(U(req), req.params.id); ok(res); }));

// ---------- Email ----------
r.get('/email', ar(async (req, res) => res.json({ ...(await email.list(U(req))), client: email.clientSettings(), enabled: settings.bool('mail_enabled') })));
r.post('/email', ar(async (req, res) => { const a = await email.create(U(req), req.body); log(req, 'email.create', a); ok(res, { address: a }); }));
r.put('/email/:id/password', ar(async (req, res) => { await email.setPassword(U(req), req.params.id, req.body.password); ok(res); }));
r.put('/email/:id/quota', ar(async (req, res) => { await email.setQuota(U(req), req.params.id, req.body.quotaMb); ok(res); }));
r.delete('/email/:id', ar(async (req, res) => { await email.remove(U(req), req.params.id, { deleteFiles: req.query.keep !== '1' }); ok(res); }));
r.get('/forwarders', (req, res) => res.json(email.listForwarders(U(req))));
r.post('/forwarders', ar(async (req, res) => { await email.addForwarder(U(req), req.body); ok(res); }));
r.delete('/forwarders/:id', ar(async (req, res) => { await email.removeForwarder(U(req), req.params.id); ok(res); }));
r.get('/email/deliverability/:domainId', ar(async (req, res) => res.json(await email.deliverability(U(req), req.params.domainId))));
r.post('/email/routing/:domainId', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.domainId);
  await domains.update(U(req), d, { mailRouting: req.body.routing }); ok(res);
}));
r.post('/email/repair/:domainId', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.domainId);
  await email.ensureDkim(d.domain); await email.sync(); await dns.syncMailRecords(U(req), d); ok(res);
}));

// Spam filters, autoresponders, email filters, track delivery
r.get('/spam', (req, res) => res.json(mx.spamGet(U(req))));
r.put('/spam', ar(async (req, res) => { await mx.spamUpdate(U(req), req.body); log(req, 'spam.update'); ok(res); }));
r.post('/spam/lists', ar(async (req, res) => { await mx.spamListAdd(U(req), req.body.kind, req.body.entry); ok(res); }));
r.delete('/spam/lists/:id', ar(async (req, res) => { await mx.spamListRemove(U(req), req.params.id); ok(res); }));
r.get('/autoresponders', (req, res) => res.json(mx.listAutoresponders(U(req))));
r.post('/autoresponders', ar(async (req, res) => { await mx.saveAutoresponder(U(req), req.body); log(req, 'autoresponder.save', req.body.emailId); ok(res); }));
r.delete('/autoresponders/:id', ar(async (req, res) => { await mx.deleteAutoresponder(U(req), req.params.id); ok(res); }));
r.get('/email/:id/filters', (req, res) => res.json(mx.listFilters(U(req), req.params.id)));
r.post('/email/:id/filters', ar(async (req, res) => { await mx.addFilter(U(req), { ...req.body, emailId: req.params.id }); ok(res); }));
r.delete('/filters/:id', ar(async (req, res) => { await mx.deleteFilter(U(req), req.params.id); ok(res); }));
r.get('/email/track', ar(async (req, res) => res.json(await mx.trackDelivery(U(req), req.query.q))));

// phpMyAdmin single sign-on
r.post('/phpmyadmin', ar(async (req, res) => { log(req, 'phpmyadmin.login'); res.json({ url: await pma.createSession(U(req)) }); }));

// Error pages (custom <code>.html in the document root)
const ERROR_CODES = ['400', '401', '403', '404', '500', '502', '503'];
r.get('/domains/:id/errorpages', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  const enabled = JSON.parse(d.error_pages || '{}');
  const pages = {};
  for (const c of ERROR_CODES) pages[c] = (await runAs(req.account.linux_user, 'cat', [`${d.doc_root}/${c}.html`], { allowFail: true })).stdout;
  res.json({ codes: ERROR_CODES, enabled, pages, supported: !['proxy', 'vps', 'redirect', 'node', 'python'].includes(d.type) });
}));
r.put('/domains/:id/errorpages/:code', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.id);
  const code = req.params.code;
  if (!ERROR_CODES.includes(code)) bad('Unsupported status code');
  if (['proxy', 'vps', 'redirect', 'node', 'python'].includes(d.type)) bad('Custom error pages apply to PHP, Laravel and static sites');
  const content = String(req.body.content || '');
  if (content.length > 200000) bad('Page too large');
  const enabled = JSON.parse(d.error_pages || '{}');
  if (content.trim()) { await runAs(req.account.linux_user, 'dd', [`of=${d.doc_root}/${code}.html`, 'status=none'], { input: content }); enabled[code] = true; }
  else { await runAs(req.account.linux_user, 'rm', ['-f', '--', `${d.doc_root}/${code}.html`], { allowFail: true }); delete enabled[code]; }
  db.prepare('UPDATE domains SET error_pages = ? WHERE id = ?').run(JSON.stringify(enabled), d.id);
  await web.applyDomain(d.id); ok(res);
}));

// Indexes (directory listing)
r.get('/indexes', (req, res) => res.json(db.prepare('SELECT x.*, d.domain FROM dir_indexes x JOIN domains d ON d.id = x.domain_id WHERE d.user_id = ? ORDER BY d.domain, x.path').all(req.account.id)));
r.post('/indexes', ar(async (req, res) => {
  const d = domains.get(U(req), req.body.domainId);
  let p = String(req.body.path || '').trim(); if (!p.startsWith('/')) p = '/' + p;
  if (!/^\/[A-Za-z0-9._~\/-]*$/.test(p) || p.includes('..') || p === '/') bad('Enter a folder path such as /downloads');
  if (db.prepare('SELECT 1 FROM dir_indexes WHERE domain_id = ? AND path = ?').get(d.id, p)) bad('Already enabled for that folder');
  const id = db.prepare('INSERT INTO dir_indexes (domain_id, path) VALUES (?,?)').run(d.id, p).lastInsertRowid;
  try { await web.applyDomain(d.id); } catch (e) { db.prepare('DELETE FROM dir_indexes WHERE id = ?').run(id); throw e; }
  ok(res);
}));
r.delete('/indexes/:id', ar(async (req, res) => {
  const x = db.prepare('SELECT x.*, d.user_id FROM dir_indexes x JOIN domains d ON d.id = x.domain_id WHERE x.id = ?').get(req.params.id);
  if (!x || x.user_id !== req.account.id) fail(404, 'Not found');
  db.prepare('DELETE FROM dir_indexes WHERE id = ?').run(x.id); await web.applyDomain(x.domain_id); ok(res);
}));

// Hotlink protection
r.get('/hotlink', (req, res) => res.json({ exts: 'jpg,jpeg,gif,png,bmp,webp', allowEmpty: true, extra: [], enabled: false, ...JSON.parse(U(req).hotlink || '{}'),
  domains: db.prepare('SELECT domain FROM domains WHERE user_id = ?').all(req.account.id).map((d) => d.domain) }));
r.put('/hotlink', ar(async (req, res) => {
  const b = req.body;
  const exts = String(b.exts || 'jpg,jpeg,gif,png,bmp,webp').split(',').map((e) => e.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
  if (!exts.length || exts.some((e) => !/^[a-z0-9]{1,8}$/.test(e))) bad('Extensions: comma-separated, e.g. jpg,png,gif');
  const extra = String(b.extra || '').split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  for (const x of extra) if (!/^(\*\.)?[a-z0-9.-]+\.[a-z]{2,}$/.test(x)) bad(`Invalid domain: ${x}`);
  const prev = U(req).hotlink;
  db.prepare('UPDATE users SET hotlink = ? WHERE id = ?').run(JSON.stringify({ enabled: bool(b.enabled), exts: exts.join(','), extra, allowEmpty: b.allowEmpty === undefined ? true : bool(b.allowEmpty) }), req.account.id);
  try { await web.rebuildUser(req.account.id); } catch (e) { db.prepare('UPDATE users SET hotlink = ? WHERE id = ?').run(prev, req.account.id); await web.rebuildUser(req.account.id).catch(() => {}); throw e; }
  ok(res);
}));

// Raw access logs
r.get('/metrics/raw/:domainId', ar(async (req, res) => {
  const d = domains.get(U(req), req.params.domainId);
  const rotated = req.query.rotated === '1';
  const file = `${config.nginxLogDir}/${d.domain}.access.log${rotated ? '.1' : ''}`;
  if (!fs.existsSync(file)) fail(404, 'No log file yet');
  res.download(file, `${d.domain}${rotated ? '-previous' : ''}-access.log`);
}));

// ---------- DNS ----------
r.get('/dns', (req, res) => res.json(dns.listZones(U(req))));
r.get('/dns/:zoneId', (req, res) => res.json(dns.records(U(req), req.params.zoneId)));
r.get('/dns/:zoneId/export', (req, res) => {
  const out = dns.exportZone(U(req), req.params.zoneId, { format: req.query.format === 'bind' ? 'bind' : 'cloudflare' });
  res.type('text/plain; charset=utf-8').attachment(out.filename).send(out.text);
});
r.post('/dns/:zoneId/records', ar(async (req, res) => { await dns.addRecord(U(req), req.params.zoneId, req.body); ok(res); }));
r.put('/dns/:zoneId/records/:rid', ar(async (req, res) => { await dns.updateRecord(U(req), req.params.zoneId, req.params.rid, req.body); ok(res); }));
r.delete('/dns/:zoneId/records/:rid', ar(async (req, res) => { await dns.deleteRecord(U(req), req.params.zoneId, req.params.rid); ok(res); }));
r.post('/dns/:zoneId/reset', ar(async (req, res) => { await dns.resetZone(U(req), req.params.zoneId); ok(res); }));

// ---------- FTP ----------
r.get('/ftp', (req, res) => res.json({ accounts: ftp.list(U(req)), host: settings.get('hostname'), mainLogin: req.account.linux_user }));
r.post('/ftp', ar(async (req, res) => { const l = await ftp.create(U(req), req.body); ok(res, { login: l }); }));
r.put('/ftp/:id', ar(async (req, res) => { await ftp.update(U(req), req.params.id, req.body); ok(res); }));
r.delete('/ftp/:id', ar(async (req, res) => { await ftp.remove(U(req), req.params.id); ok(res); }));

// ---------- Cron ----------
r.get('/cron', (req, res) => res.json({ jobs: cron.list(U(req)), email: U(req).cron_email }));
r.post('/cron', ar(async (req, res) => { await cron.add(U(req), req.body); ok(res); }));
r.put('/cron/:id', ar(async (req, res) => { await cron.update(U(req), req.params.id, req.body); ok(res); }));
r.delete('/cron/:id', ar(async (req, res) => { await cron.remove(U(req), req.params.id); ok(res); }));
r.put('/cron-email', ar(async (req, res) => { await cron.setEmail(U(req), req.body.email); ok(res); }));

// ---------- Backups ----------
r.get('/backups', (req, res) => res.json(backups.list(U(req))));
r.post('/backups', (req, res) => res.json({ jobId: backups.queue(U(req)) }));
r.post('/backups/:id/restore', ar(async (req, res) => { log(req, 'backup.restore', req.params.id); res.json({ jobId: backups.queueRestore(U(req), req.params.id, req.body.parts) }); }));
r.delete('/backups/:id', ar(async (req, res) => { backups.remove(U(req), req.params.id); ok(res); }));
r.get('/backups/:id/download', ar(async (req, res) => { const b = backups.owned(U(req), req.params.id); res.download(b.file, path.basename(b.file)); }));

// ---------- Security ----------
r.get('/ipblocks', (req, res) => res.json(db.prepare('SELECT * FROM ip_blocks WHERE user_id = ? ORDER BY id DESC').all(req.account.id)));
r.post('/ipblocks', ar(async (req, res) => {
  const ip = v.ip(req.body.ip);
  db.prepare('INSERT INTO ip_blocks (user_id, ip) VALUES (?,?)').run(req.account.id, ip);
  await web.rebuildUser(req.account.id); log(req, 'ipblock.add', ip); ok(res);
}));
r.delete('/ipblocks/:id', ar(async (req, res) => {
  db.prepare('DELETE FROM ip_blocks WHERE id = ? AND user_id = ?').run(req.params.id, req.account.id);
  await web.rebuildUser(req.account.id); ok(res);
}));

r.get('/privacy', (req, res) => res.json(db.prepare('SELECT p.*, d.domain FROM dir_privacy p JOIN domains d ON d.id = p.domain_id WHERE d.user_id = ?').all(req.account.id)
  .map((p) => ({ ...p, users: JSON.parse(p.users || '[]').map((x) => x.u) }))));
r.post('/privacy', ar(async (req, res) => {
  const d = domains.get(U(req), req.body.domainId);
  let p = String(req.body.path || '').trim();
  if (!p.startsWith('/')) p = '/' + p;
  if (!/^\/[A-Za-z0-9._~\/-]*$/.test(p) || p.includes('..')) bad('Invalid folder path');
  const id = db.prepare('INSERT INTO dir_privacy (domain_id, path, label, users) VALUES (?,?,?,?)').run(d.id, p, v.noNewline(req.body.label || 'Restricted', 'Label', 60), '[]').lastInsertRowid;
  await web.writeHtpasswd(db.prepare('SELECT * FROM dir_privacy WHERE id = ?').get(id));
  try { await web.applyDomain(d.id); } catch (e) { db.prepare('DELETE FROM dir_privacy WHERE id = ?').run(id); throw e; }
  ok(res, { id });
}));
function ownedPrivacy(req) {
  const p = db.prepare('SELECT p.*, d.user_id FROM dir_privacy p JOIN domains d ON d.id = p.domain_id WHERE p.id = ?').get(req.params.id);
  if (!p || p.user_id !== req.account.id) fail(404, 'Not found');
  return p;
}
r.post('/privacy/:id/users', ar(async (req, res) => {
  const p = ownedPrivacy(req);
  const u = String(req.body.username || '').trim();
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(u)) bad('Invalid username');
  const users = JSON.parse(p.users || '[]').filter((x) => x.u !== u);
  users.push({ u, hash: await web.apr1(v.password(req.body.password, 6)) });
  db.prepare('UPDATE dir_privacy SET users = ? WHERE id = ?').run(JSON.stringify(users), p.id);
  await web.writeHtpasswd({ ...p, users: JSON.stringify(users) }); ok(res);
}));
r.delete('/privacy/:id/users/:u', ar(async (req, res) => {
  const p = ownedPrivacy(req);
  const users = JSON.parse(p.users || '[]').filter((x) => x.u !== req.params.u);
  db.prepare('UPDATE dir_privacy SET users = ? WHERE id = ?').run(JSON.stringify(users), p.id);
  await web.writeHtpasswd({ ...p, users: JSON.stringify(users) }); ok(res);
}));
r.delete('/privacy/:id', ar(async (req, res) => {
  const p = ownedPrivacy(req);
  db.prepare('DELETE FROM dir_privacy WHERE id = ?').run(p.id);
  await web.applyDomain(p.domain_id); fs.rm(web.htpasswdFile(p.id), { force: true }, () => {}); ok(res);
}));

async function writeAuthorizedKeys(user) {
  const keys = db.prepare('SELECT key FROM ssh_keys WHERE user_id = ?').all(user.id).map((k) => k.key);
  const file = `${accounts.home(user.linux_user)}/.ssh/authorized_keys`;
  await runAs(user.linux_user, 'mkdir', ['-p', '-m', '700', `${accounts.home(user.linux_user)}/.ssh`]);
  await runAs(user.linux_user, 'dd', [`of=${file}`, 'status=none'], { input: `# Managed by MonoPanel (SSH Access)\n${keys.join('\n')}\n` });
  await runAs(user.linux_user, 'chmod', ['600', file]);
}
r.get('/sshkeys', (req, res) => res.json({ keys: db.prepare('SELECT id, name, substr(key, 1, 60) AS preview, created_at FROM ssh_keys WHERE user_id = ?').all(req.account.id),
  shell: accounts.getPackage(req.account).shell > 0, shellMode: accounts.getPackage(req.account).shell, host: settings.get('hostname'), user: req.account.linux_user }));
r.post('/sshkeys', ar(async (req, res) => {
  const key = String(req.body.key || '').trim();
  if (!/^(ssh-(rsa|ed25519|dss)|ecdsa-sha2-nistp\d+|sk-\S+) [A-Za-z0-9+\/=]+( [^\r\n]*)?$/.test(key)) bad('That is not a valid SSH public key');
  db.prepare('INSERT INTO ssh_keys (user_id, name, key) VALUES (?,?,?)').run(req.account.id, v.noNewline(req.body.name || 'key', 'Name', 60), key);
  await writeAuthorizedKeys(U(req)); ok(res);
}));
r.delete('/sshkeys/:id', ar(async (req, res) => {
  db.prepare('DELETE FROM ssh_keys WHERE id = ? AND user_id = ?').run(req.params.id, req.account.id);
  await writeAuthorizedKeys(U(req)); ok(res);
}));

// ---------- Metrics ----------
r.get('/metrics/bandwidth', (req, res) => {
  const rows = db.prepare(`SELECT d.domain, b.month, SUM(b.bytes) bytes, SUM(b.hits) hits FROM domains d JOIN bandwidth b ON (b.domain = d.domain OR b.domain = 'www.' || d.domain)
    WHERE d.user_id = ? GROUP BY d.domain, b.month ORDER BY b.month DESC, bytes DESC`).all(req.account.id);
  res.json(rows);
});
r.get('/metrics/visitors', ar(async (req, res) => {
  const d = domains.get(U(req), req.query.domain);
  const out = await run('tail', ['-n', String(Math.min(2000, parseInt(req.query.lines, 10) || 500)), `${config.nginxLogDir}/${d.domain}.access.log`], { allowFail: true });
  const rx = /^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+) [^"]*" (\d{3}) (\d+) "([^"]*)" "([^"]*)"/;
  res.json(out.stdout.split('\n').reverse().map((l) => { const m = rx.exec(l); return m && { ip: m[1], time: m[2], method: m[3], path: m[4], status: +m[5], bytes: +m[6], referer: m[7], ua: m[8] }; }).filter(Boolean));
}));
r.get('/resources', ar(async (req, res) => {
  const procs = await system.userProcesses(req.account.linux_user);
  res.json({ processes: procs, summary: accounts.summary(U(req)) });
}));
r.post('/processes/:pid/kill', ar(async (req, res) => {
  const pid = v.int(req.params.pid, 2, 4194304, 'PID');
  if (system.processOwnerUid(pid) !== req.account.uid) fail(404, 'Process not found');
  await runAs(req.account.linux_user, 'kill', ['-TERM', String(pid)], { allowFail: true }); ok(res);
}));

// ---------- Jobs ----------
r.get('/jobs', (req, res) => res.json(jobs.list(req.account.id, 100)));
r.get('/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j || j.user_id !== req.account.id) return res.status(404).json({ error: 'Job not found' });
  res.json({ ...j, ...jobs.readLog(j.id, parseInt(req.query.offset, 10) || 0) });
});

// ---------- Files ----------

// ---------- Meridian: insights ----------
const insights = require('../services/insights');
r.get('/overview', ar(async (req, res) => {
  const o = await insights.overview(U(req));
  res.json({ ...o, features: accounts.disabledFeatures(req.account), ai: require('../services/assistant').available() && accounts.featureOn(req.account, 'ai') });
}));
r.get('/insights/traffic', (req, res) => res.json(insights.traffic(U(req), /^\d{4}-\d\d$/.test(req.query.month || '') ? req.query.month : undefined)));
r.get('/insights/errors', ar(async (req, res) => res.json(await insights.recentErrors(U(req), { limit: parseInt(req.query.limit, 10) || 300, q: req.query.q }))));
r.post('/ssl/autossl', ar(async (req, res) => {
  const user = U(req);
  const ids = db.prepare(`SELECT id FROM domains WHERE user_id = ? AND kind != 'alias' AND (ssl = 0 OR ssl_expires < datetime('now', '+14 days'))`).all(user.id).map((d) => d.id);
  res.json({ jobs: ids.map((id) => ssl.queueIssue(user, id, {})), count: ids.length });
}));

// ---------- Mailing lists ----------
r.get('/lists', (req, res) => res.json(email.listLists(U(req))));
r.post('/lists', ar(async (req, res) => { const a = await email.createList(U(req), req.body); log(req, 'list.create', a); ok(res, { address: a }); }));
r.put('/lists/:id', ar(async (req, res) => { await email.updateList(U(req), req.params.id, req.body); ok(res); }));
r.delete('/lists/:id', ar(async (req, res) => { await email.removeList(U(req), req.params.id); log(req, 'list.delete', req.params.id); ok(res); }));
r.put('/email/:id/status', ar(async (req, res) => { await email.setStatus(U(req), req.params.id, bool(req.body.active)); ok(res); }));
r.post('/email/:id/purge', ar(async (req, res) => { await email.purge(U(req), req.params.id, req.body); log(req, 'email.purge', req.params.id); ok(res); }));

// ---------- API tokens (Manage API Tokens) ----------
r.get('/tokens', (req, res) => res.json(db.prepare('SELECT id, name, created_at, last_used_at, expires_at FROM api_tokens WHERE user_id = ? ORDER BY id DESC').all(req.account.id)));
r.post('/tokens', ar(async (req, res) => {
  if (req.viaToken) bad('Create API tokens from the panel, not with another token');
  const name = v.noNewline(String(req.body.name || '').trim() || 'API token', 'Name', 60);
  const days = parseInt(req.body.expiresDays, 10) || 0;
  const token = randomToken(32);
  db.prepare('INSERT INTO api_tokens (user_id, name, token_hash, expires_at) VALUES (?,?,?,?)').run(req.account.id, name, require('../lib/util').sha256(token), days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null);
  log(req, 'token.create', name);
  res.json({ token, name });
}));
r.delete('/tokens/:id', (req, res) => { db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(req.params.id, req.account.id); log(req, 'token.delete', req.params.id); ok(res); });

// ---------- DNS lookup tool (Track DNS) ----------
r.get('/tools/dns', ar(async (req, res) => {
  const host = v.hostname(String(req.query.host || '').trim().replace(/\.$/, ''));
  const types = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'SOA', 'CAA'];
  const R = new (require('dns').promises.Resolver)({ timeout: 3000, tries: 1 });
  if (req.query.server && /^[0-9a-f.:]+$/i.test(req.query.server)) R.setServers([req.query.server]);
  const out = {};
  await Promise.all(types.map(async (t) => {
    try {
      const x = await R.resolve(host, t);
      out[t] = (Array.isArray(x) ? x : [x]).map((r) => (typeof r === 'string' ? r : Array.isArray(r) ? r.join('') : t === 'MX' ? `${r.priority} ${r.exchange}` : t === 'SOA' ? `${r.nsname} ${r.hostmaster} ${r.serial}` : t === 'CAA' ? `${r.critical} ${Object.keys(r).find((k) => k !== 'critical')} "${Object.values(r)[1]}"` : JSON.stringify(r)));
    } catch (_) { out[t] = []; }
  }));
  res.json({ host, records: out });
}));

// ---------- AI Assistant ----------
r.post('/ai', ar(async (req, res) => res.json(await require('../services/assistant').ask(U(req), req.body || {}))));

r.use('/files', filesRouter((req) => files.scopeForUser(req.account)));

module.exports = r;
