'use strict';
// Every system command goes through here. Arguments are always passed as arrays (never a shell string
// built from user input). MP_DRY_RUN=1 logs commands instead of running them and redirects file writes
// into the data directory so the panel UI can be developed on any machine.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { HttpError } = require('./util');

const DRY = config.dryRun;
const dryLog = [];

function run(cmd, args = [], opts = {}) {
  const { input, cwd, env, timeout = 600000, allowFail = false, log, maxBuffer = 20 * 1024 * 1024 } = opts;
  if (DRY) {
    const line = `[dry-run] ${cmd} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
    dryLog.push(line); if (dryLog.length > 500) dryLog.shift();
    if (log) log(line);
    return Promise.resolve({ code: 0, stdout: opts.dryStdout || '', stderr: '' });
  }
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, {
        cwd, env: { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8', HOME: process.env.HOME || '/root', ...(env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) { return reject(e); }
    let stdout = '', stderr = '', killed = false;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeout);
    child.stdout.on('data', (d) => {
      if (stdout.length < maxBuffer) stdout += d;
      if (log) log(d.toString());
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < maxBuffer) stderr += d;
      if (log) log(d.toString());
    });
    child.on('error', (e) => { clearTimeout(timer); reject(new HttpError(500, `${cmd}: ${e.code === 'ENOENT' ? 'command not found' : e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const res = { code: killed ? 124 : code, stdout, stderr };
      if (code !== 0 && !allowFail) {
        const msg = (stderr || stdout || '').trim().split('\n').slice(-6).join('\n');
        const err = new HttpError(500, `${path.basename(cmd)} failed${killed ? ' (timeout)' : ''}: ${msg || 'exit code ' + code}`);
        err.result = res;
        return reject(err);
      }
      resolve(res);
    });
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

// Run a command as an unprivileged Linux user.
function runAs(user, cmd, args = [], opts = {}) {
  if (!user || user === 'root') return run(cmd, args, opts);
  const env = { HOME: `${config.homeBase}/${user}`, USER: user, LOGNAME: user, ...(opts.env || {}) };
  const envArgs = Object.entries(env).map(([k, val]) => `${k}=${val}`);
  return run('runuser', ['-u', user, '--', 'env', ...envArgs, cmd, ...args], { ...opts, env: undefined });
}

// Spawn a streaming process (for downloads); returns the ChildProcess.
function spawnAs(user, cmd, args = []) {
  if (DRY) return spawn('printf', ['dry-run']);
  if (!user || user === 'root') return spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  return spawn('runuser', ['-u', user, '--', cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
}

const realPath = (p) => (DRY ? path.join(config.dryRoot, p) : p);

function writeFile(file, content, { mode = 0o644, uid, gid } = {}) {
  const target = realPath(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.mp-tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, { mode });
  fs.chmodSync(tmp, mode);
  if (!DRY && uid !== undefined) fs.chownSync(tmp, uid, gid === undefined ? uid : gid);
  fs.renameSync(tmp, target);
}
function readFile(file, fallback = null) {
  try { return fs.readFileSync(realPath(file), 'utf8'); } catch (_) { return fallback; }
}
function exists(file) { return fs.existsSync(realPath(file)); }
function removeFile(file) { try { fs.rmSync(realPath(file), { force: true, recursive: false }); } catch (_) {} }
function mkdirp(dir, mode = 0o755, uid, gid) {
  const target = realPath(dir);
  fs.mkdirSync(target, { recursive: true, mode });
  if (!DRY && uid !== undefined) fs.chownSync(target, uid, gid === undefined ? uid : gid);
}
function symlink(target, link) {
  const l = realPath(link);
  try { fs.unlinkSync(l); } catch (_) {}
  fs.mkdirSync(path.dirname(l), { recursive: true });
  fs.symlinkSync(target, l);
}

const hasSystemd = () => !DRY && fs.existsSync('/run/systemd/system');

// Control a system service (falls back to SysV `service` on hosts without systemd).
async function service(action, name, opts = {}) {
  if (hasSystemd()) {
    if (action === 'reload') {
      const r = await run('systemctl', ['reload', name], { allowFail: true });
      if (r.code === 0) return r;
      return run('systemctl', ['restart', name], opts);
    }
    return run('systemctl', [action, name], opts);
  }
  if (action === 'is-active') {
    const r = await run('service', [name, 'status'], { allowFail: true });
    return { ...r, stdout: r.code === 0 ? 'active' : 'inactive' };
  }
  return run('service', [name, action === 'enable' ? 'start' : action === 'disable' ? 'stop' : action], { allowFail: true, ...opts });
}

module.exports = { run, runAs, spawnAs, writeFile, readFile, exists, removeFile, mkdirp, symlink, service, hasSystemd, realPath, DRY, dryLog };
