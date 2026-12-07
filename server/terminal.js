'use strict';
// Browser terminal: WebSocket <-> pseudo-terminal. Root shell for admins, the account's own shell for users
// (when their package allows it), and a root console inside VPS containers.
const { WebSocketServer } = require('ws');
const config = require('./config');
const db = require('./db');
const { sessionFromHeaders, audit } = require('./lib/auth');
const accounts = require('./services/accounts');
const jail = require('./lib/jail');

let pty = null;
try { pty = require('node-pty'); } catch (_) { /* optional in dev */ }

const active = new Map(); // userId -> count

function resolveTarget(user, url) {
  const target = url.searchParams.get('target') || 'shell';
  if (target === 'vps') {
    const s = db.prepare('SELECT * FROM vps WHERE id = ?').get(url.searchParams.get('id'));
    if (!s || (user.role !== 'admin' && s.user_id !== user.id)) throw new Error('VPS not found');
    if (user.role !== 'admin' && !accounts.featureOn(user, 'vps')) throw new Error('VPS servers are not included in your hosting package');
    return { file: config.incus, args: ['exec', s.name, '--env', 'TERM=xterm-256color', '--', 'su', '-l'], label: `vps:${s.name}`, cwd: '/' };
  }
  if (user.role === 'admin') return { file: '/bin/bash', args: ['-l'], label: 'root', cwd: '/root', env: { HOME: '/root', USER: 'root' } };
  const mode = accounts.getPackage(user).shell;
  if (!mode || !accounts.featureOn(user, 'terminal')) throw new Error('Terminal access is not included in your hosting package');
  if (user.status !== 'active') throw new Error('Account suspended');
  const home = accounts.home(user.linux_user);
  if (+mode === 1 && jail.available()) {
    return { file: 'runuser', args: ['-u', user.linux_user, '--', jail.JAIL], label: `${user.linux_user} (jailed)`, cwd: home, env: { HOME: home, USER: user.linux_user, LOGNAME: user.linux_user } };
  }
  return { file: 'runuser', args: ['-l', user.linux_user, '-s', '/bin/bash'], label: user.linux_user, cwd: home };
}

function attach(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws/terminal') return socket.destroy();
    const ctx = sessionFromHeaders(req.headers);
    const origin = req.headers.origin;
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    if (!ctx || (origin && new URL(origin).host !== host)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => open(ws, ctx, url, req));
  });
}

function open(ws, ctx, url, req) {
  const user = ctx.user;
  const send = (s) => { try { ws.send(s); } catch (_) {} };
  if (!pty) { send('\r\nTerminal unavailable: node-pty is not installed.\r\n'); return ws.close(); }
  let target;
  try { target = resolveTarget(user, url); } catch (e) { send(`\r\n\x1b[31m${e.message}\x1b[0m\r\n`); return ws.close(); }
  if ((active.get(user.id) || 0) >= 6) { send('\r\nToo many open terminals.\r\n'); return ws.close(); }
  active.set(user.id, (active.get(user.id) || 0) + 1);
  audit({ user, session: ctx.session, ip: req.socket.remoteAddress }, 'terminal.open', target.label);
  const cols = Math.min(500, parseInt(url.searchParams.get('cols'), 10) || 120);
  const rows = Math.min(200, parseInt(url.searchParams.get('rows'), 10) || 32);
  let term;
  try {
    term = pty.spawn(target.file, target.args, {
      name: 'xterm-256color', cols, rows, cwd: target.cwd,
      env: { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', TERM: 'xterm-256color', LANG: 'C.UTF-8', COLORTERM: 'truecolor', ...(target.env || {}) },
    });
  } catch (e) { send(`\r\nFailed to start shell: ${e.message}\r\n`); active.set(user.id, active.get(user.id) - 1); return ws.close(); }
  let idle = Date.now();
  const timer = setInterval(() => { if (Date.now() - idle > 2 * 3600 * 1000) ws.close(); }, 60000);
  term.onData((d) => send(d));
  term.onExit(() => { send('\r\n\x1b[90m[session ended]\x1b[0m\r\n'); ws.close(); });
  ws.on('message', (raw) => {
    idle = Date.now();
    let m; try { m = JSON.parse(raw); } catch (_) { return; }
    if (m.t === 'i' && typeof m.d === 'string') term.write(m.d);
    else if (m.t === 'r') { try { term.resize(Math.max(10, Math.min(500, m.c | 0)), Math.max(5, Math.min(200, m.r | 0))); } catch (_) {} }
  });
  ws.on('close', () => {
    clearInterval(timer);
    active.set(user.id, Math.max(0, (active.get(user.id) || 1) - 1));
    try { term.kill(); } catch (_) {}
  });
}

module.exports = { attach };
