'use strict';
// WHM-compatible JSON API (subset) so billing systems built for WHM can provision MonoPanel accounts.
// Auth: "Authorization: whm <admin>:<token>" or "Authorization: Bearer <token>" (create tokens in Admin → API Tokens).
const express = require('express');
const db = require('../db');
const config = require('../config');
const jobs = require('../lib/jobs');
const { userFromApiToken, audit } = require('../lib/auth');
const accounts = require('../services/accounts');
const { HttpError } = require('../lib/util');

const r = express.Router();
const reply = (res, data, reason = 'OK') => res.json({ metadata: { result: 1, reason, version: 1, command: res.locals.fn }, data });
const failure = (res, reason, status = 200) => res.status(status).json({ metadata: { result: 0, reason, version: 1, command: res.locals.fn } });

r.use((req, res, next) => {
  res.locals.fn = req.path.replace(/^\//, '');
  const user = userFromApiToken(req.headers);
  if (!user) return failure(res, 'Access denied: invalid API token', 403);
  req.user = user; req.session = null;
  next();
});
const P = (req) => ({ ...req.query, ...(req.body || {}) });
const byUser = (name) => { const u = accounts.byUsername(name); if (!u || u.role !== 'user') throw new HttpError(404, `Account "${name}" does not exist`); return u; };
const pkgByName = (name) => db.prepare('SELECT * FROM packages WHERE lower(name) = lower(?)').get(String(name || ''));
const handle = (fn) => async (req, res) => {
  try { await fn(req, res, P(req)); } catch (e) { failure(res, e.message || 'Error'); }
};

r.all('/version', handle(async (req, res) => reply(res, { version: config.version, product: 'MonoPanel' })));
r.all('/listaccts', handle(async (req, res, p) => {
  let rows = db.prepare(`SELECT u.*, p.name pkg, (SELECT domain FROM domains d WHERE d.user_id = u.id AND d.kind = 'main') domain FROM users u LEFT JOIN packages p ON p.id = u.package_id WHERE u.role = 'user'`).all();
  if (p.search) rows = rows.filter((u) => (p.searchtype === 'domain' ? u.domain : u.username || '').includes(p.search));
  reply(res, { acct: rows.map((u) => ({ user: u.username, domain: u.domain, plan: u.pkg, email: u.email, suspended: u.status === 'suspended' ? 1 : 0, suspendreason: u.suspend_reason || 'not suspended', diskused: `${u.disk_used_mb}M`, startdate: u.created_at })) });
}));
r.all('/accountsummary', handle(async (req, res, p) => {
  const u = byUser(p.user); const s = accounts.summary(u);
  reply(res, { acct: [{ user: u.username, email: u.email, plan: s.package, suspended: u.status === 'suspended' ? 1 : 0, diskused: `${s.disk.used}M`, disklimit: s.disk.max ? `${s.disk.max}M` : 'unlimited' }] });
}));
r.all('/listpkgs', handle(async (req, res) => reply(res, { pkg: db.prepare('SELECT * FROM packages').all().map((k) => ({ name: k.name, QUOTA: k.disk_mb || 'unlimited', BWLIMIT: k.bandwidth_mb || 'unlimited', MAXADDON: k.max_domains || 'unlimited', MAXSQL: k.max_dbs || 'unlimited', MAXPOP: k.max_emails || 'unlimited', MAXFTP: k.max_ftp || 'unlimited' })) })));
r.all('/createacct', handle(async (req, res, p) => {
  const pkg = p.plan || p.pkgname ? pkgByName(p.plan || p.pkgname) : null;
  if ((p.plan || p.pkgname) && !pkg) throw new Error(`Package "${p.plan || p.pkgname}" does not exist`);
  const u = await accounts.create({ username: p.username, password: p.password, email: p.contactemail, packageId: pkg && pkg.id, domain: p.domain });
  audit(req, 'api.createacct', u.username);
  reply(res, { user: u.username, domain: p.domain, ip: require('../lib/settings').get('server_ip'), nameserver: require('../lib/settings').get('ns1'), nameserver2: require('../lib/settings').get('ns2') }, 'Account Creation Ok');
}));
r.all('/suspendacct', handle(async (req, res, p) => { await accounts.suspend(byUser(p.user), p.reason || ''); audit(req, 'api.suspendacct', p.user); reply(res, {}, `${p.user} account has been suspended`); }));
r.all('/unsuspendacct', handle(async (req, res, p) => { await accounts.unsuspend(byUser(p.user)); audit(req, 'api.unsuspendacct', p.user); reply(res, {}, `${p.user} account is now active`); }));
r.all('/removeacct', handle(async (req, res, p) => {
  const u = byUser(p.user || p.username);
  const id = jobs.create({ type: 'terminate', title: `Terminate ${u.username} (API)` }, ({ log }) => accounts.terminate(u, log));
  audit(req, 'api.removeacct', u.username);
  reply(res, { job: id }, `${u.username} account removal started`);
}));
r.all('/changepackage', handle(async (req, res, p) => {
  const pkg = pkgByName(p.pkg); if (!pkg) throw new Error('Package does not exist');
  await accounts.changePackage(byUser(p.user), pkg.id); audit(req, 'api.changepackage', `${p.user} → ${pkg.name}`);
  reply(res, {}, `Account upgraded/downgraded to ${pkg.name}`);
}));
r.all('/passwd', handle(async (req, res, p) => { await accounts.setPassword(byUser(p.user), p.password); audit(req, 'api.passwd', p.user); reply(res, {}, 'Password changed'); }));
r.all('/:fn', (req, res) => failure(res, `Unknown function: ${req.params.fn}`, 404));

module.exports = r;
