'use strict';
// Reseller API: a reseller manages only the hosting accounts it owns (WHM-style reseller privileges).
const express = require('express');
const db = require('../db');
const jobs = require('../lib/jobs');
const auth = require('../lib/auth');
const system = require('../lib/system');
const { ar, bad, fail, v } = require('../lib/util');
const accounts = require('../services/accounts');
const web = require('../services/webserver');
const backups = require('../services/backups');

const r = express.Router();
r.use(auth.requireAuth, (req, res, next) => (req.user.role === 'reseller' ? next() : next(fail(403, 'Reseller access required'))));
const ok = (res, x = {}) => res.json({ ok: true, ...x });
const mine = (req, id) => {
  const u = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'user' AND owner_id = ?`).get(id, req.user.id);
  if (!u) fail(404, 'Account not found');
  return u;
};
const allowedPackages = () => db.prepare('SELECT * FROM packages WHERE reseller_ok = 1 ORDER BY name').all();
const count = (req) => db.prepare(`SELECT COUNT(*) n FROM users WHERE owner_id = ? AND role = 'user'`).get(req.user.id).n;

r.get('/stats', (req, res) => {
  const ids = db.prepare(`SELECT id FROM users WHERE owner_id = ? AND role = 'user'`).all(req.user.id).map((x) => x.id);
  const inList = ids.length ? `(${ids.join(',')})` : '(0)';
  res.json({
    accounts: ids.length, max: req.user.max_accounts || 0,
    suspended: db.prepare(`SELECT COUNT(*) n FROM users WHERE id IN ${inList} AND status = 'suspended'`).get().n,
    domains: db.prepare(`SELECT COUNT(*) n FROM domains WHERE user_id IN ${inList}`).get().n,
    disk: db.prepare(`SELECT COALESCE(SUM(disk_used_mb),0) n FROM users WHERE id IN ${inList}`).get().n,
    recentJobs: jobs.list(req.user.id, 8),
  });
});
r.get('/php', (req, res) => res.json({ versions: system.phpVersions(), default: web.defaultPhp() }));
r.get('/packages', (req, res) => res.json(allowedPackages()));

r.get('/accounts', (req, res) => {
  const rows = db.prepare(`SELECT u.*, p.name AS package, (SELECT domain FROM domains d WHERE d.user_id = u.id AND d.kind = 'main') AS domain,
    (SELECT COUNT(*) FROM domains d WHERE d.user_id = u.id) AS domains FROM users u LEFT JOIN packages p ON p.id = u.package_id WHERE u.role = 'user' AND u.owner_id = ? ORDER BY u.username`).all(req.user.id);
  res.json(rows.map((u) => ({ ...accounts.publicUser(u), diskMax: accounts.getPackage(u).disk_mb })));
});
r.post('/accounts', ar(async (req, res) => {
  const b = req.body;
  if (req.user.max_accounts && count(req) >= req.user.max_accounts) fail(403, `Your reseller plan allows ${req.user.max_accounts} accounts`);
  const pkg = allowedPackages().find((p) => p.id === +b.packageId);
  if (!pkg) bad('Choose one of the packages available to resellers');
  const u = await accounts.create({ username: b.username, password: b.password, email: b.email, packageId: pkg.id, domain: b.domain, phpVersion: b.phpVersion });
  db.prepare('UPDATE users SET owner_id = ? WHERE id = ?').run(req.user.id, u.id);
  auth.audit(req, 'reseller.account.create', u.username);
  res.json(accounts.publicUser(u));
}));
r.get('/accounts/:id', (req, res) => {
  const u = mine(req, req.params.id);
  res.json({ ...accounts.publicUser(u), summary: accounts.summary(u), domains: db.prepare('SELECT id, domain, kind, type, ssl FROM domains WHERE user_id = ? ORDER BY kind, domain').all(u.id) });
});
r.put('/accounts/:id', ar(async (req, res) => {
  const u = mine(req, req.params.id);
  if (req.body.email !== undefined) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(req.body.email ? v.email(req.body.email) : null, u.id);
  if (req.body.packageId) { if (!allowedPackages().some((p) => p.id === +req.body.packageId)) bad('Package not available'); await accounts.changePackage(u, req.body.packageId); }
  if (req.body.password) await accounts.setPassword(u, req.body.password);
  if (req.body.disable2fa) db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(u.id);
  auth.audit(req, 'reseller.account.modify', u.username); ok(res);
}));
r.post('/accounts/:id/fixperms', ar(async (req, res) => { const u = mine(req, req.params.id); const out = await accounts.fixPerms(u); auth.audit(req, 'reseller.account.fixperms', u.username); res.json(out); }));
r.post('/accounts/:id/suspend', ar(async (req, res) => { const u = mine(req, req.params.id); await accounts.suspend(u, req.body.reason); auth.audit(req, 'reseller.account.suspend', u.username); ok(res); }));
r.post('/accounts/:id/unsuspend', ar(async (req, res) => { const u = mine(req, req.params.id); await accounts.unsuspend(u); ok(res); }));
r.delete('/accounts/:id', ar(async (req, res) => {
  const u = mine(req, req.params.id);
  if (req.body.confirm !== u.username) bad('Type the username to confirm');
  auth.audit(req, 'reseller.account.terminate', u.username);
  res.json({ jobId: jobs.create({ userId: req.user.id, type: 'terminate', title: `Terminate ${u.username}` }, ({ log }) => accounts.terminate(u, log)) });
}));
r.post('/accounts/:id/login', ar(async (req, res) => {
  const u = mine(req, req.params.id);
  auth.audit(req, 'reseller.account.login_as', u.username);
  auth.destroySession(req, res);
  auth.createSession(res, req, u.id, req.user.id);
  ok(res);
}));
r.post('/backups/account/:id', (req, res) => {
  const u = mine(req, req.params.id);
  res.json({ jobId: jobs.create({ userId: req.user.id, type: 'backup', title: `Backup: ${u.username}` }, ({ log }) => backups.create(u, log)) });
});
r.get('/jobs', (req, res) => res.json(jobs.list(req.user.id, 100)));
r.get('/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j || j.user_id !== req.user.id) return res.status(404).json({ error: 'Job not found' });
  res.json({ ...j, ...jobs.readLog(j.id, parseInt(req.query.offset, 10) || 0) });
});

module.exports = r;
