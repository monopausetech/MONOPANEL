'use strict';
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db');
const config = require('../config');
const { run } = require('./exec');
const { HttpError, randomToken, sha256, now } = require('./util');

const COOKIE = 'mp_sid';

// ---------- Passwords ----------
async function hashPassword(pw) { return bcrypt.hash(pw, 11); }

// crypt(3) SHA-512 hash ("$6$salt$hash"), used for Dovecot, Pure-FTPd and Linux accounts.
async function cryptSha512(pw) {
  const salt = crypto.randomBytes(12).toString('base64').replace(/[^A-Za-z0-9./]/g, '').slice(0, 16);
  const r = await run('openssl', ['passwd', '-6', '-salt', salt, '-stdin'], { input: pw + '\n', dryStdout: `$6$${salt}$dryrunhash` });
  return r.stdout.trim();
}
async function verifyCrypt(pw, hash) {
  const m = /^\$(1|5|6)\$(rounds=\d+\$)?([^$]+)\$/.exec(hash);
  if (!m) return false;
  const flag = { 1: '-1', 5: '-5', 6: '-6' }[m[1]];
  const salt = (m[2] || '') + m[3];
  const r = await run('openssl', ['passwd', flag, '-salt', salt, '-stdin'], { input: pw + '\n', allowFail: true });
  const out = r.stdout.trim();
  return out.length === hash.length && crypto.timingSafeEqual(Buffer.from(out), Buffer.from(hash));
}
async function verifyPassword(pw, hash) {
  if (!hash) return false;
  if (hash.startsWith('$2')) return bcrypt.compare(pw, hash);
  if (/^\$[156]\$/.test(hash)) return verifyCrypt(pw, hash); // imported from cPanel
  return false;
}

// ---------- TOTP (RFC 6238) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = str.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0, value = 0; const out = [];
  for (const c of clean) {
    const idx = B32.indexOf(c); if (idx < 0) continue;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpCode(secret, counter) {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}
function totpVerify(secret, code) {
  code = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return false;
  const c = Math.floor(Date.now() / 30000);
  return [-1, 0, 1].some((d) => totpCode(secret, c + d) === code);
}
const totpSecret = () => base32Encode(crypto.randomBytes(20));

// ---------- Login throttling ----------
const attempts = new Map();
function throttleKey(ip, user) { return `${ip}|${String(user).toLowerCase()}`; }
function checkThrottle(ip, user) {
  const a = attempts.get(throttleKey(ip, user)) || attempts.get(ip + '|*');
  if (a && a.count >= 10 && Date.now() - a.first < 15 * 60000) throw new HttpError(429, 'Too many failed logins. Try again in 15 minutes.');
}
// Failed panel logins go to a log fail2ban watches (jail "monopanel"), so repeat offenders get firewalled.
const AUTH_LOG = '/var/log/monopanel-auth.log';
function logFailure(ip, user) {
  try { require('fs').appendFileSync(AUTH_LOG, `${new Date().toISOString()} MonoPanel login failed user=${String(user || '').replace(/[^A-Za-z0-9_.@-]/g, '?').slice(0, 64)} ip=${ip}\n`); } catch (_) {}
}
function recordFail(ip, user) {
  logFailure(ip, user);
  for (const k of [throttleKey(ip, user), ip + '|*']) {
    const a = attempts.get(k);
    if (!a || Date.now() - a.first > 15 * 60000) attempts.set(k, { count: 1, first: Date.now() });
    else a.count++;
  }
}
function clearFails(ip, user) { attempts.delete(throttleKey(ip, user)); }

// ---------- Sessions ----------
function createSession(res, req, userId, impersonatorId = null) {
  const token = randomToken(32);
  const ttl = config.sessionHours * 3600 * 1000;
  db.prepare('INSERT INTO sessions (id, user_id, impersonator_id, created_at, expires_at, ip, ua) VALUES (?,?,?,?,?,?,?)')
    .run(sha256(token), userId, impersonatorId, Date.now(), Date.now() + ttl, req.ip, String(req.headers['user-agent'] || '').slice(0, 200));
  setCookie(res, req, token, ttl);
  return token;
}
function setCookie(res, req, token, ttl) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ttl / 1000)}${secure ? '; Secure' : ''}`);
}
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionFromHeaders(headers) {
  const token = parseCookies(headers.cookie)[COOKIE];
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sha256(token));
  if (!s || s.expires_at < Date.now()) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
  if (!user) return null;
  // sliding expiry
  if (s.expires_at - Date.now() < (config.sessionHours * 3600 * 1000) / 2) {
    db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(Date.now() + config.sessionHours * 3600 * 1000, s.id);
  }
  return { session: s, user };
}
function destroySession(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256(token));
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

// ---------- API tokens ----------
function tokenUser(headers) {
  const h = String(headers.authorization || '');
  let token = null;
  let m = /^Bearer\s+(\S+)$/i.exec(h);
  if (m) token = m[1];
  m = /^whm\s+([^:\s]+):(\S+)$/i.exec(h); // WHM API compatibility: "Authorization: whm root:TOKEN"
  if (m) token = m[2];
  if (!token) return null;
  const row = db.prepare('SELECT * FROM api_tokens WHERE token_hash = ?').get(sha256(token));
  if (!row) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return null;
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now(), row.id);
  return db.prepare(`SELECT * FROM users WHERE id = ? AND status != 'suspended'`).get(row.user_id) || null;
}
// WHM JSON API: administrator tokens only.
function adminFromApiToken(headers) {
  const u = tokenUser(headers);
  return u && u.role === 'admin' ? u : null;
}

// ---------- Middleware ----------
function authenticate(req, res, next) {
  const ctx = sessionFromHeaders(req.headers);
  if (ctx) { req.user = ctx.user; req.session = ctx.session; }
  else if (req.headers.authorization) {
    // API tokens (cPanel-style "Manage API Tokens"): Authorization: Bearer <token>
    const u = tokenUser(req.headers);
    if (u) { req.user = u; req.session = { id: null, impersonator_id: null }; req.viaToken = true; }
  }
  next();
}
function requireAuth(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Please log in'));
  if (req.method !== 'GET' && !req.viaToken && req.headers['x-requested-with'] !== 'MonoPanel') return next(new HttpError(403, 'Missing request header'));
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return next(new HttpError(403, 'Administrator access required'));
  next();
}
// Account-scoped routes: a hosting account (user role), possibly an admin impersonating it.
function requireAccount(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Please log in'));
  if (req.user.role !== 'user') return next(new HttpError(403, 'Open an account from Admin → Accounts → Log in to use this tool'));
  if (req.user.status === 'suspended') return next(new HttpError(403, 'This account is suspended'));
  req.account = req.user;
  next();
}

function audit(req, action, detail = '') {
  try {
    db.prepare('INSERT INTO audit (user_id, actor_id, action, detail, ip) VALUES (?,?,?,?,?)').run(
      req.user ? req.user.id : null, req.session ? req.session.impersonator_id || (req.user && req.user.id) : (req.user && req.user.id),
      action, typeof detail === 'string' ? detail.slice(0, 1000) : JSON.stringify(detail).slice(0, 1000), req.ip);
  } catch (_) {}
}

module.exports = {
  hashPassword, verifyPassword, cryptSha512, totpSecret, totpVerify, base32Encode,
  checkThrottle, recordFail, clearFails, createSession, destroySession, sessionFromHeaders, userFromApiToken: adminFromApiToken, tokenUser,
  authenticate, requireAuth, requireAdmin, requireAccount, audit, parseCookies,
};
