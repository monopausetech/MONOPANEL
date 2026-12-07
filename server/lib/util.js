'use strict';
const crypto = require('crypto');
const path = require('path');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const bad = (message) => fail(400, message);

const RESERVED_USERS = new Set(['root', 'admin', 'administrator', 'www', 'www-data', 'mail', 'mysql', 'nginx', 'apache',
  'postfix', 'dovecot', 'bind', 'named', 'ftp', 'nobody', 'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'news',
  'uucp', 'proxy', 'backup', 'list', 'irc', 'gnats', 'systemd', 'syslog', 'messagebus', 'sshd', 'ubuntu', 'debian',
  'opendkim', 'incus', 'lxd', 'monopanel', 'mpimport', 'test', 'user', 'all', 'cpanel', 'whm', 'webmail', 'mailman']);

const v = {
  username(u) {
    u = String(u || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9]{1,15}$/.test(u)) bad('Username must be 2-16 lowercase letters/digits and start with a letter');
    if (RESERVED_USERS.has(u)) bad(`"${u}" is a reserved username`);
    return u;
  },
  domain(d) {
    d = String(d || '').trim().toLowerCase().replace(/\.$/, '');
    if (d.startsWith('www.')) d = d.slice(4);
    if (d.length > 253 || !/^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z][a-z0-9-]{0,62}[a-z0-9]$/.test(d)) bad(`Invalid domain name: ${d}`);
    return d;
  },
  hostname(h) {
    h = String(h || '').trim().toLowerCase();
    if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(h)) bad(`Invalid hostname: ${h}`);
    return h;
  },
  email(e) {
    e = String(e || '').trim().toLowerCase();
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e)) bad(`Invalid email address: ${e}`);
    return e;
  },
  localPart(l) {
    l = String(l || '').trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9._+-]{0,62}[a-z0-9])?$/.test(l)) bad('Invalid email username');
    return l;
  },
  password(p, min = 8) {
    p = String(p || '');
    if (p.length < min) bad(`Password must be at least ${min} characters`);
    if (p.length > 128) bad('Password too long');
    if (/[\x00-\x1f\x7f]/.test(p)) bad('Password contains invalid characters');
    return p;
  },
  ident(s, label = 'Name', max = 48) {
    s = String(s || '').trim().toLowerCase();
    if (!new RegExp(`^[a-z0-9_]{1,${max}}$`).test(s)) bad(`${label} may only contain a-z, 0-9 and _ (max ${max})`);
    return s;
  },
  port(p) {
    const n = parseInt(p, 10);
    if (!Number.isInteger(n) || n < 1 || n > 65535) bad('Invalid port');
    return n;
  },
  int(n, min, max, label = 'Value') {
    const x = parseInt(n, 10);
    if (!Number.isInteger(x) || x < min || x > max) bad(`${label} must be between ${min} and ${max}`);
    return x;
  },
  ip(ip) {
    ip = String(ip || '').trim();
    const v4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/([12]?\d|3[0-2]))?$/;
    const v6 = /^[0-9a-f:]+(\/\d{1,3})?$/i;
    if (!v4.test(ip) && !(ip.includes(':') && v6.test(ip))) bad(`Invalid IP address: ${ip}`);
    return ip;
  },
  phpVersion(ver) {
    ver = String(ver || '').trim();
    if (!/^\d\.\d$/.test(ver)) bad('Invalid PHP version');
    return ver;
  },
  url(u, protocols = ['http:', 'https:']) {
    let parsed;
    try { parsed = new URL(String(u || '').trim()); } catch (_) { bad('Invalid URL'); }
    if (!protocols.includes(parsed.protocol)) bad(`URL must use ${protocols.join(' or ')}`);
    if (/[\s"'`;{}\\]/.test(parsed.href)) bad('URL contains invalid characters');
    return parsed.href;
  },
  noNewline(s, label = 'Value', max = 2000) {
    s = String(s || '');
    if (/[\r\n\x00]/.test(s)) bad(`${label} must be a single line`);
    if (s.length > max) bad(`${label} is too long`);
    return s;
  },
  relPath(p) {
    p = String(p || '').replace(/\\/g, '/');
    if (p.includes('\0')) bad('Invalid path');
    return p;
  },
};

// Resolve a path that must stay inside base. Returns the absolute path.
function within(base, rel) {
  const abs = path.resolve(base, '.' + path.posix.normalize('/' + String(rel || '')));
  if (base !== '/' && abs !== base && !abs.startsWith(base.replace(/\/$/, '') + '/')) bad('Path is outside the allowed directory');
  return abs;
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
function randomPassword(len = 16) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#%+=';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  if (!/\d/.test(out)) out = out.slice(0, -1) + '7';
  return out;
}

const ar = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function bool(x) { return x === true || x === 1 || x === '1' || x === 'true' || x === 'on'; }
function now() { return new Date().toISOString().replace('T', ' ').slice(0, 19); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function pick(obj, keys) { const o = {}; for (const k of keys) if (obj[k] !== undefined) o[k] = obj[k]; return o; }
function shQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

module.exports = { HttpError, fail, bad, v, within, randomToken, sha256, randomPassword, ar, bool, now, sleep, pick, shQuote, RESERVED_USERS };
