'use strict';
const express = require('express');
const auth = require('../lib/auth');
const vps = require('../services/vps');
const files = require('../services/files');
const accounts = require('../services/accounts');
const filesRouter = require('./files');
const { ar, fail } = require('../lib/util');

const r = express.Router();
r.use(auth.requireAuth, (req, res, next) => {
  if (req.user.role === 'user' && req.user.status !== 'active') return next(fail(403, 'Account suspended'));
  if (req.user.role === 'user' && !accounts.featureOn(req.user, 'vps')) return next(fail(403, 'VPS servers are not included in your hosting package'));
  next();
});
const owner = (req) => (req.user.role === 'admin' ? req.user : accounts.getUser(req.user.id));
const S = (req) => vps.owned(req.user, req.params.id);
const ok = (res, x = {}) => res.json({ ok: true, ...x });

r.get('/info', ar(async (req, res) => {
  const pkg = req.user.role === 'admin' ? null : accounts.getPackage(req.user);
  res.json({ ...(await vps.info()), limits: pkg ? { max: pkg.max_vps, cpu: pkg.vps_cpu, ramMb: pkg.vps_ram_mb, diskGb: pkg.vps_disk_gb } : null });
}));
r.get('/', ar(async (req, res) => res.json(await vps.list(owner(req)))));
r.post('/', ar(async (req, res) => {
  const out = await vps.create(owner(req), req.body);
  auth.audit(req, 'vps.create', out.name); res.json(out);
}));
r.get('/:id', ar(async (req, res) => res.json(await vps.get(req.user, req.params.id))));
r.post('/:id/power/:action', ar(async (req, res) => { await vps.power(S(req), req.params.action); auth.audit(req, `vps.${req.params.action}`, S(req).name); ok(res); }));
r.put('/:id/resize', ar(async (req, res) => { await vps.resize(req.user, S(req), req.body); ok(res); }));
r.post('/:id/rebuild', ar(async (req, res) => { auth.audit(req, 'vps.rebuild', S(req).name); res.json({ jobId: vps.queueRebuild(req.user, S(req), req.body) }); }));
r.delete('/:id', ar(async (req, res) => { const s = S(req); await vps.destroy(s); auth.audit(req, 'vps.delete', s.name); ok(res); }));
r.post('/:id/ports', ar(async (req, res) => ok(res, { hostPort: await vps.addPort(S(req), req.body) })));
r.delete('/:id/ports/:pid', ar(async (req, res) => { await vps.removePort(S(req), req.params.pid); ok(res); }));
r.get('/:id/snapshots', ar(async (req, res) => res.json(await vps.snapshots(S(req)))));
r.post('/:id/snapshots', ar(async (req, res) => { await vps.snapshotCreate(S(req), req.body.name); ok(res); }));
r.post('/:id/snapshots/:name/restore', ar(async (req, res) => { await vps.snapshotRestore(S(req), req.params.name); auth.audit(req, 'vps.snapshot.restore', `${S(req).name}/${req.params.name}`); ok(res); }));
r.delete('/:id/snapshots/:name', ar(async (req, res) => { await vps.snapshotDelete(S(req), req.params.name); ok(res); }));
r.use('/:id/files', filesRouter((req) => files.scopeVps(vps.owned(req.user, req.params.id).name)));

module.exports = r;
