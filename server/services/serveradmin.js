'use strict';
// WHM-style server tools: process manager, mail queue manager, brute-force protection (fail2ban),
// MySQL process list, disk usage, and server power actions.
const fs = require('fs');
const net = require('net');
const db = require('../db');
const { run, writeFile, service, DRY } = require('../lib/exec');
const { v, bad, fail } = require('../lib/util');

// ---------- Processes ----------
async function processes() {
  const r = await run('ps', ['-eo', 'pid=,user:32=,pcpu=,pmem=,etimes=,rss=,args='], { allowFail: true });
  const owners = new Map(db.prepare(`SELECT linux_user, username FROM users WHERE linux_user IS NOT NULL`).all().map((u) => [u.linux_user, u.username]));
  return r.stdout.split('\n').filter(Boolean).map((l) => {
    const m = /^\s*(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m && { pid: +m[1], user: m[2], account: owners.get(m[2]) || null, cpu: +m[3], mem: +m[4], elapsed: +m[5], rss: +m[6] * 1024, command: m[7].slice(0, 400) };
  }).filter((p) => p && p.pid !== process.pid).sort((a, b) => b.cpu - a.cpu || b.rss - a.rss);
}
async function killProcess(pid, signal = 'TERM') {
  pid = v.int(pid, 2, 4194304, 'PID');
  if (pid === process.pid || pid === 1) bad('That process cannot be killed from here');
  if (!['TERM', 'KILL', 'HUP'].includes(signal)) bad('Invalid signal');
  await run('kill', [`-${signal}`, String(pid)]);
}

// ---------- Mail queue (Postfix) ----------
async function mailQueue() {
  const r = await run('postqueue', ['-j'], { allowFail: true }).catch(() => ({ stdout: '' }));
  const items = r.stdout.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  return items.map((q) => ({
    id: q.queue_id, queue: q.queue_name, arrival: q.arrival_time ? new Date(q.arrival_time * 1000).toISOString() : null, size: q.message_size,
    sender: q.sender || '(bounce)', recipients: (q.recipients || []).map((x) => ({ address: x.address, reason: x.delay_reason || '' })),
  }));
}
const qid = (id) => { if (!/^[A-Za-z0-9]{6,20}$/.test(String(id))) bad('Invalid queue ID'); return String(id); };
async function queueAction(action, id) {
  if (action === 'flush') return run('postqueue', ['-f']);
  if (action === 'deleteAll') return run('postsuper', ['-d', 'ALL']);
  if (action === 'delete') return run('postsuper', ['-d', qid(id)]);
  if (action === 'hold') return run('postsuper', ['-h', qid(id)]);
  if (action === 'release') return run('postsuper', ['-H', qid(id)]);
  if (action === 'deliver') return run('postqueue', ['-i', qid(id)]);
  bad('Unknown queue action');
}
async function queueMessage(id) {
  const r = await run('postcat', ['-hq', qid(id)], { allowFail: true });
  return (r.stdout || r.stderr || 'Message not found').slice(0, 200000);
}

// ---------- Brute force protection (fail2ban) ----------
const F2B_IGNORE = '/etc/fail2ban/jail.d/monopanel-ignore.local';
async function f2bAvailable() { try { return (await run('fail2ban-client', ['ping'], { allowFail: true, timeout: 8000 })).code === 0; } catch (_) { return false; } }
async function bruteForce() {
  if (!DRY && !(await f2bAvailable())) return { available: false, jails: [], whitelist: readWhitelist() };
  const st = await run('fail2ban-client', ['status'], { allowFail: true });
  const names = ((/Jail list:\s*(.*)$/m.exec(st.stdout) || [])[1] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const jails = [];
  for (const name of names) {
    const r = await run('fail2ban-client', ['status', name], { allowFail: true });
    const num = (k) => parseInt((new RegExp(`${k}:\\s*(\\d+)`).exec(r.stdout) || [])[1], 10) || 0;
    jails.push({ name, failed: num('Currently failed'), totalFailed: num('Total failed'), banned: num('Currently banned'), totalBanned: num('Total banned'),
      ips: ((/Banned IP list:\s*(.*)$/m.exec(r.stdout) || [])[1] || '').split(/\s+/).filter(Boolean) });
  }
  return { available: true, jails, whitelist: readWhitelist() };
}
function readWhitelist() {
  try { return ((/^ignoreip\s*=\s*(.*)$/m.exec(fs.readFileSync(F2B_IGNORE, 'utf8')) || [])[1] || '').split(/\s+/).filter((x) => x && !/^127\.|^::1$/.test(x)); } catch (_) { return []; }
}
const ipOrCidr = (s) => { s = String(s || '').trim(); const [a, m] = s.split('/'); if (!net.isIP(a) || (m !== undefined && !/^\d{1,3}$/.test(m))) bad(`Invalid IP address: ${s}`); return s; };
const jailName = (s) => { if (!/^[A-Za-z0-9_.-]{1,40}$/.test(String(s))) bad('Invalid jail'); return String(s); };
async function unban(jail, ip) { await run('fail2ban-client', ['set', jailName(jail), 'unbanip', ipOrCidr(ip)]); }
async function ban(jail, ip) { await run('fail2ban-client', ['set', jailName(jail), 'banip', ipOrCidr(ip)]); }
async function setWhitelist(list) {
  const ips = [...new Set((Array.isArray(list) ? list : String(list || '').split(/[\s,]+/)).filter(Boolean).map(ipOrCidr))];
  writeFile(F2B_IGNORE, `# Managed by MonoPanel (Brute Force Protection whitelist)\n[DEFAULT]\nignoreip = 127.0.0.1/8 ::1 ${ips.join(' ')}\n`, { mode: 0o644 });
  await run('fail2ban-client', ['reload'], { allowFail: true });
  return ips;
}

// ---------- MySQL processes ----------
async function mysqlProcesses() {
  const r = await run('mysql', ['-N', '-B', '-r', '-e', 'SELECT ID, USER, HOST, DB, COMMAND, TIME, STATE, LEFT(INFO, 300) FROM information_schema.PROCESSLIST ORDER BY TIME DESC'], { allowFail: true });
  return r.stdout.split('\n').filter(Boolean).map((l) => { const [id, user, host, dbn, command, time, state, info] = l.split('\t'); return { id: +id, user, host, db: dbn === 'NULL' ? '' : dbn, command, time: +time, state: state === 'NULL' ? '' : state, info: info === 'NULL' ? '' : info }; });
}
async function mysqlKill(id) { await run('mysql', ['-e', `KILL ${v.int(id, 1, 2 ** 40, 'Process ID')}`]); }

// ---------- Disk usage ----------
async function diskUsage() {
  const r = await run('df', ['-B1', '-T', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'squashfs', '-x', 'overlay'], { allowFail: true });
  const mounts = r.stdout.split('\n').slice(1).filter(Boolean).map((l) => { const p = l.split(/\s+/); return { fs: p[0], type: p[1], size: +p[2], used: +p[3], avail: +p[4], mount: p[6] }; });
  const accounts = db.prepare(`SELECT username, linux_user, disk_used_mb FROM users WHERE role = 'user' ORDER BY disk_used_mb DESC LIMIT 50`).all();
  return { mounts, accounts };
}

// ---------- Power ----------
async function power(action) {
  if (action === 'reboot') { setTimeout(() => run('systemctl', ['reboot'], { allowFail: true }), 1500); return; }
  if (action === 'restart-panel') { setTimeout(() => process.exit(0), 800); return; } // systemd restarts the panel
  if (action === 'restart-web') { await service('reload', 'nginx', { allowFail: true }); return; }
  bad('Unknown action');
}

module.exports = { processes, killProcess, mailQueue, queueAction, queueMessage, bruteForce, unban, ban, setWhitelist, mysqlProcesses, mysqlKill, diskUsage, power, fail };
