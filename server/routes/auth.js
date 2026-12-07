'use strict';
const express = require('express');
const QRCode = require('qrcode');
const db = require('../db');
const settings = require('../lib/settings');
const auth = require('../lib/auth');
const accounts = require('../services/accounts');
const { ar, bad, fail, v, now } = require('../lib/util');

const r = express.Router();

r.get('/meta', (req, res) => {
  res.json({
    name: settings.get('panel_name'), brand: settings.get('brand_color'), logo: settings.get('logo_url'),
    hostname: settings.get('hostname'), version: require('../config').version,
    portal: req.headers['x-mp-portal'] || null, defaultUi: settings.get('default_ui') || 'meridian', accent: settings.get('accent_color') || '#f26b1d', ai: settings.get('ai_enabled') === '1' && !!settings.get('ai_api_key'), uploadLimitMb: parseInt(settings.get('upload_limit_mb'), 10) || 256, setup: !db.prepare(`SELECT 1 FROM users WHERE role = 'admin'`).get(),
  });
});

r.post('/login', ar(async (req, res) => {
  const { username, password, code } = req.body || {};
  if (!username || !password) bad('Enter your username and password');
  auth.checkThrottle(req.ip, username);
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim().toLowerCase());
  const ok = user && (await auth.verifyPassword(String(password), user.password_hash));
  if (!ok) { auth.recordFail(req.ip, username); fail(401, 'Invalid username or password'); }
  if (user.status === 'suspended') fail(403, `This account is suspended${user.suspend_reason ? `: ${user.suspend_reason}` : ''}`);
  if (user.totp_enabled) {
    if (!code) return res.json({ need2fa: true });
    if (!auth.totpVerify(user.totp_secret, code)) { auth.recordFail(req.ip, username); fail(401, 'Invalid two-factor code'); }
  }
  auth.clearFails(req.ip, username);
  if (!user.password_hash.startsWith('$2')) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await auth.hashPassword(String(password)), user.id);
  db.prepare('UPDATE users SET last_login_at = ?, last_login_ip = ? WHERE id = ?').run(now(), req.ip, user.id);
  auth.createSession(res, req, user.id);
  req.user = user;
  auth.audit(req, 'login', `from ${req.ip}`);
  res.json({ ok: true, role: user.role });
}));

r.post('/logout', (req, res) => { auth.destroySession(req, res); res.json({ ok: true }); });

r.get('/me', auth.requireAuth, (req, res) => {
  const u = req.user;
  const imp = req.session.impersonator_id ? db.prepare('SELECT id, username FROM users WHERE id = ?').get(req.session.impersonator_id) : null;
  const out = { user: accounts.publicUser(u), impersonator: imp, prefs: uiPrefs(u), ui: { default: settings.get('default_ui') || 'meridian', allowSwitch: settings.get('ui_allow_switch') !== '0', accent: settings.get('accent_color') || '#f26b1d' } };
  if (u.role === 'user') out.features = accounts.disabledFeatures(u);
  if (u.role === 'reseller') out.reseller = { maxAccounts: u.max_accounts || 0 };
  if (u.role === 'user') {
    out.summary = accounts.summary(u);
    out.info = { home: accounts.home(u.linux_user), ip: settings.get('server_ip'), hostname: settings.get('hostname'),
      mainDomain: (db.prepare(`SELECT domain FROM domains WHERE user_id = ? AND kind = 'main'`).get(u.id) || {}).domain,
      lastLogin: u.last_login_at, lastIp: u.last_login_ip, nameservers: [settings.get('ns1'), settings.get('ns2')],
      webmail: `https://${settings.get('hostname')}:${settings.get('port_webmail')}` };
  }
  res.json(out);
});

r.post('/me/return', auth.requireAuth, ar(async (req, res) => {
  if (!req.session.impersonator_id) bad('Not impersonating');
  const admin = db.prepare(`SELECT * FROM users WHERE id = ? AND role IN ('admin','reseller')`).get(req.session.impersonator_id);
  if (!admin) fail(403, 'Admin session not found');
  auth.destroySession(req, res);
  auth.createSession(res, req, admin.id);
  res.json({ ok: true });
}));

r.post('/me/password', auth.requireAuth, ar(async (req, res) => {
  const { current, password } = req.body || {};
  if (req.session.impersonator_id == null && !(await auth.verifyPassword(String(current || ''), req.user.password_hash))) bad('Current password is incorrect');
  if (req.user.role === 'user') await accounts.setPassword(req.user, password);
  else db.prepare(`UPDATE users SET password_hash = ?, password_changed_at = datetime('now') WHERE id = ?`).run(await auth.hashPassword(v.password(password, 10)), req.user.id);
  auth.audit(req, 'password.change');
  res.json({ ok: true });
}));

// UI preferences: theme (meridian|classic), display mode, dismissed suggestions, collapsed sidebar.
function uiPrefs(u) { try { return JSON.parse(u.ui_prefs || '{}') || {}; } catch (_) { return {}; } }
r.put('/me/prefs', auth.requireAuth, ar(async (req, res) => {
  const cur = uiPrefs(req.user);
  const b = req.body || {};
  if (b.theme !== undefined) {
    if (!['meridian', 'classic'].includes(b.theme)) bad('Unknown theme');
    if (settings.get('ui_allow_switch') === '0' && req.user.role === 'user') bad('Your provider has disabled theme switching');
    cur.theme = b.theme;
  }
  if (b.mode !== undefined) { if (!['light', 'dark', 'system'].includes(b.mode)) bad('Unknown display mode'); cur.mode = b.mode; }
  if (b.collapsed !== undefined) cur.collapsed = !!b.collapsed;
  if (Array.isArray(b.dismissed)) cur.dismissed = b.dismissed.filter((x) => /^[a-z0-9-]{1,40}$/.test(x)).slice(0, 50);
  db.prepare('UPDATE users SET ui_prefs = ? WHERE id = ?').run(JSON.stringify(cur), req.user.id);
  res.json(cur);
}));

r.put('/me/contact', auth.requireAuth, ar(async (req, res) => {
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(req.body.email ? v.email(req.body.email) : null, req.user.id);
  res.json({ ok: true });
}));

r.post('/me/2fa/setup', auth.requireAuth, ar(async (req, res) => {
  const secret = auth.totpSecret();
  const label = encodeURIComponent(`${settings.get('panel_name')}:${req.user.username}`);
  const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(settings.get('panel_name'))}`;
  const svg = await QRCode.toString(uri, { type: 'svg', margin: 1, width: 200 });
  res.json({ secret, uri, svg });
}));
r.post('/me/2fa/enable', auth.requireAuth, ar(async (req, res) => {
  const { secret, code } = req.body || {};
  if (!/^[A-Z2-7]{32}$/.test(String(secret))) bad('Invalid secret');
  if (!auth.totpVerify(secret, code)) bad('That code is not valid. Check the time on your phone and try again.');
  db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 1 WHERE id = ?').run(secret, req.user.id);
  auth.audit(req, '2fa.enable');
  res.json({ ok: true });
}));
r.post('/me/2fa/disable', auth.requireAuth, ar(async (req, res) => {
  if (!(await auth.verifyPassword(String(req.body.password || ''), req.user.password_hash))) bad('Password is incorrect');
  db.prepare('UPDATE users SET totp_secret = NULL, totp_enabled = 0 WHERE id = ?').run(req.user.id);
  auth.audit(req, '2fa.disable');
  res.json({ ok: true });
}));

module.exports = r;
