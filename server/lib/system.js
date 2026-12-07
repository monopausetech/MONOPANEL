'use strict';
const fs = require('fs');
const os = require('os');
const config = require('../config');
const { run, service, DRY } = require('./exec');

let lastCpu = null, lastNet = null;
const history = []; // [{t, cpu, mem, rx, tx}]

function readCpu() {
  const line = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].split(/\s+/).slice(1).map(Number);
  const idle = line[3] + (line[4] || 0);
  const total = line.reduce((a, b) => a + b, 0);
  return { idle, total };
}
function readNet() {
  let rx = 0, tx = 0;
  for (const l of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
    const [name, rest] = l.split(':'); if (!rest || name.trim() === 'lo' || /^(veth|incusbr|lxdbr|docker)/.test(name.trim())) continue;
    const f = rest.trim().split(/\s+/).map(Number); rx += f[0]; tx += f[8];
  }
  return { rx, tx, t: Date.now() };
}
function memInfo() {
  const m = {};
  for (const l of fs.readFileSync('/proc/meminfo', 'utf8').split('\n')) {
    const x = /^(\w+):\s+(\d+)/.exec(l); if (x) m[x[1]] = Number(x[2]) * 1024;
  }
  return { total: m.MemTotal, used: m.MemTotal - (m.MemAvailable || m.MemFree), swapTotal: m.SwapTotal, swapUsed: m.SwapTotal - m.SwapFree };
}
function diskInfo(p = '/') {
  try { const s = fs.statfsSync(p); return { total: s.blocks * s.bsize, used: (s.blocks - s.bfree) * s.bsize, free: s.bavail * s.bsize }; }
  catch (_) { return { total: 0, used: 0, free: 0 }; }
}

function sample() {
  try {
    const cpu = readCpu(); const net = readNet();
    let cpuPct = 0, rxRate = 0, txRate = 0;
    if (lastCpu) { const dt = cpu.total - lastCpu.total; cpuPct = dt > 0 ? Math.round((1 - (cpu.idle - lastCpu.idle) / dt) * 1000) / 10 : 0; }
    if (lastNet) { const s = (net.t - lastNet.t) / 1000 || 1; rxRate = Math.max(0, (net.rx - lastNet.rx) / s); txRate = Math.max(0, (net.tx - lastNet.tx) / s); }
    lastCpu = cpu; lastNet = net;
    const mem = memInfo();
    history.push({ t: Date.now(), cpu: cpuPct, mem: Math.round((mem.used / mem.total) * 1000) / 10, rx: Math.round(rxRate), tx: Math.round(txRate) });
    if (history.length > 120) history.shift();
  } catch (_) {}
}
sample();
setInterval(sample, 5000).unref();

function stats() {
  const last = history[history.length - 1] || { cpu: 0, rx: 0, tx: 0 };
  let osName = 'Linux';
  try { osName = /PRETTY_NAME="([^"]+)"/.exec(fs.readFileSync('/etc/os-release', 'utf8'))[1]; } catch (_) {}
  return {
    hostname: os.hostname(), os: osName, kernel: os.release(), uptime: os.uptime(), cpus: os.cpus().length,
    cpuModel: (os.cpus()[0] || {}).model, load: os.loadavg(), cpu: last.cpu, mem: memInfo(), disk: diskInfo('/'),
    net: { rx: last.rx, tx: last.tx }, history, panelVersion: config.version, dryRun: DRY,
  };
}

function phpVersions() {
  try {
    return fs.readdirSync(config.phpDir).filter((v) => /^\d\.\d$/.test(v) && fs.existsSync(`${config.phpDir}/${v}/fpm`))
      .sort((a, b) => parseFloat(a) - parseFloat(b));
  } catch (_) { return DRY ? ['8.1', '8.2', '8.3'] : []; }
}

function servicesList() {
  const list = [
    { name: 'nginx', label: 'Nginx web server' },
    { name: 'apache2', label: 'Apache (.htaccess sites)' },
    ...phpVersions().map((v) => ({ name: `php${v}-fpm`, label: `PHP ${v} FPM` })),
    { name: 'mariadb', label: 'MariaDB (MySQL)' },
    { name: 'postfix', label: 'Postfix (SMTP)' },
    { name: 'dovecot', label: 'Dovecot (IMAP/POP3)' },
    { name: 'opendkim', label: 'OpenDKIM' },
    { name: 'rspamd', label: 'Rspamd (spam filter)' },
    { name: 'redis-server', label: 'Redis' },
    { name: 'named', label: 'BIND DNS server' },
    { name: 'pure-ftpd', label: 'Pure-FTPd' },
    { name: 'incus', label: 'Incus (VPS)' },
    { name: 'cron', label: 'Cron' },
    { name: 'ssh', label: 'OpenSSH' },
  ];
  return list;
}
async function servicesStatus() {
  const out = [];
  for (const s of servicesList()) {
    const r = await service('is-active', s.name, { allowFail: true });
    out.push({ ...s, active: r.stdout.trim() === 'active' });
  }
  return out;
}

async function userProcesses(linuxUser) {
  const r = await run('ps', ['-u', linuxUser, '-o', 'pid=,pcpu=,pmem=,etimes=,rss=,args='], { allowFail: true });
  return r.stdout.split('\n').filter(Boolean).map((l) => {
    const m = /^\s*(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m && { pid: +m[1], cpu: +m[2], mem: +m[3], elapsed: +m[4], rss: +m[5] * 1024, command: m[6] };
  }).filter(Boolean);
}
function processOwnerUid(pid) {
  try { return Number(/^Uid:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]); } catch (_) { return -1; }
}

module.exports = { stats, phpVersions, servicesList, servicesStatus, userProcesses, processOwnerUid, diskInfo };
