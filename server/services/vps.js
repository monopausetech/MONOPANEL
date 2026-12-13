'use strict';
// VPS spaces: Incus system containers with their own root, systemd, SSH, resource limits and snapshots.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const { run, DRY } = require('../lib/exec');
const { v, bad, fail, sleep, randomPassword, bool } = require('../lib/util');
const accounts = require('./accounts');

const INCUS = () => config.incus;
const inc = (args, opts = {}) => run(INCUS(), args, { timeout: 900000, ...opts });

const TEMPLATES = {
  clean: { label: 'Clean OS (SSH only)', nesting: false },
  lemp: { label: 'LEMP — Nginx, PHP, MariaDB, Composer (Laravel ready)', nesting: false },
  node: { label: 'Node.js 20 + PM2', nesting: false },
  docker: { label: 'Docker Engine + Compose', nesting: true },
  monopanel: { label: 'MonoPanel inside (its own full control panel)', nesting: true },
};

const BASE_SCRIPT = `set -e
export DEBIAN_FRONTEND=noninteractive
for i in $(seq 1 60); do getent hosts deb.debian.org >/dev/null 2>&1 && break; sleep 2; done
apt-get update -qq
apt-get install -y -qq openssh-server curl wget nano vim git unzip zip ca-certificates htop cron >/dev/null
mkdir -p /root/.ssh && chmod 700 /root/.ssh
systemctl enable --now ssh >/dev/null 2>&1 || systemctl enable --now sshd >/dev/null 2>&1 || true
`;
const STACKS = {
  clean: '',
  lemp: `apt-get install -y -qq nginx mariadb-server php-fpm php-cli php-mysql php-curl php-mbstring php-xml php-zip php-gd php-bcmath php-intl php-sqlite3 >/dev/null
curl -fsSL https://getcomposer.org/installer | php -- --install-dir=/usr/local/bin --filename=composer >/dev/null
systemctl enable --now nginx mariadb >/dev/null 2>&1 || true
`,
  node: `curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
apt-get install -y -qq nodejs >/dev/null
npm install -g pm2 >/dev/null 2>&1
`,
  docker: `apt-get install -y -qq docker.io docker-compose-v2 >/dev/null 2>&1 || apt-get install -y -qq docker.io docker-compose >/dev/null
systemctl enable --now docker >/dev/null 2>&1 || true
`,
  monopanel: '', // handled separately (copies this panel in and runs its installer)
};

function images() { try { return JSON.parse(settings.get('vps_images')); } catch (_) { return ['images:ubuntu/24.04']; } }

function owned(user, id) {
  const s = db.prepare('SELECT * FROM vps WHERE id = ?').get(id);
  if (!s || (user.role !== 'admin' && s.user_id !== user.id)) fail(404, 'VPS not found');
  return s;
}

async function incusList() {
  if (DRY) return [];
  const r = await inc(['list', '--format', 'json'], { allowFail: true, timeout: 30000 }).catch(() => ({ stdout: '[]' }));
  try { return JSON.parse(r.stdout || '[]'); } catch (_) { return []; }
}

// Disk used by each container's root disk, in bytes ({ name: bytes }).
async function diskByName() {
  const out = {};
  for (const c of await incusList()) {
    const d = c && c.state && c.state.disk;
    const root = d && (d.root || Object.values(d)[0]);
    if (root && root.usage) out[c.name] = Number(root.usage) || 0;
  }
  return out;
}

const cpuSamples = new Map();
function enrich(row, info) {
  if (!info) return { ...row, state: DRY ? 'Stopped' : row.status === 'creating' ? 'Creating' : 'Missing' };
  const st = info.state || {};
  const ips = [];
  for (const [nic, n] of Object.entries(st.network || {})) {
    if (nic === 'lo' || /^(docker|br-|veth)/.test(nic)) continue;
    for (const a of n.addresses || []) if (a.family === 'inet' && a.scope === 'global') ips.push(a.address);
  }
  let cpuPct = null;
  const usage = st.cpu ? st.cpu.usage : null;
  if (usage != null) {
    const prev = cpuSamples.get(row.name);
    const now = Date.now();
    if (prev) cpuPct = Math.max(0, Math.min(100 * row.cpu, ((usage - prev.usage) / 1e6 / (now - prev.t)) * 100 / (row.cpu || 1)));
    cpuSamples.set(row.name, { usage, t: now });
  }
  return {
    ...row, state: info.status, ips,
    memory: st.memory ? { used: st.memory.usage, limit: (row.ram_mb || 0) * 1048576 } : null,
    disk: st.disk && st.disk.root ? { used: st.disk.root.usage, limit: (row.disk_gb || 0) * 1073741824 } : null,
    cpuPct: cpuPct == null ? null : Math.round(cpuPct * 10) / 10,
    processes: st.processes,
  };
}

async function list(user) {
  const rows = user.role === 'admin'
    ? db.prepare('SELECT v.*, u.username FROM vps v JOIN users u ON u.id = v.user_id ORDER BY v.id DESC').all()
    : db.prepare('SELECT * FROM vps WHERE user_id = ? ORDER BY id DESC').all(user.id);
  const live = new Map((await incusList()).map((i) => [i.name, i]));
  return rows.map((r) => enrich(r, live.get(r.name)));
}
async function get(user, id) {
  const s = owned(user, id);
  const live = (await incusList()).find((i) => i.name === s.name);
  const ports = db.prepare('SELECT * FROM vps_ports WHERE vps_id = ? ORDER BY host_port').all(s.id);
  const domains = db.prepare(`SELECT id, domain, vps_port, ssl FROM domains WHERE vps_id = ? AND type = 'vps'`).all(s.id);
  return { ...enrich(s, live), ports, domains, host: settings.get('server_ip') };
}

function nextPort(start, end = start + 8999) {
  const used = new Set(db.prepare('SELECT host_port FROM vps_ports').all().map((r) => r.host_port));
  for (let p = start; p < end; p++) if (!used.has(p)) return p;
  bad('No free ports available');
}

async function addProxy(s, { hostPort, guestPort, protocol = 'tcp', listen = '0.0.0.0', purpose = 'custom' }) {
  const dev = `mp${purpose === 'domain' ? 'web' : 'fw'}${hostPort}${protocol === 'udp' ? 'u' : ''}`;
  await inc(['config', 'device', 'add', s.name, dev, 'proxy', `listen=${protocol}:${listen}:${hostPort}`, `connect=${protocol}:127.0.0.1:${guestPort}`]);
  db.prepare('INSERT INTO vps_ports (vps_id, host_port, guest_port, protocol, listen, purpose) VALUES (?,?,?,?,?,?)').run(s.id, hostPort, guestPort, protocol, listen, purpose);
  if (listen === '0.0.0.0') await run('ufw', ['allow', `${hostPort}/${protocol}`], { allowFail: true });
}
async function removeProxy(s, portRow) {
  const dev = `mp${portRow.purpose === 'domain' ? 'web' : 'fw'}${portRow.host_port}${portRow.protocol === 'udp' ? 'u' : ''}`;
  await inc(['config', 'device', 'remove', s.name, dev], { allowFail: true });
  db.prepare('DELETE FROM vps_ports WHERE id = ?').run(portRow.id);
  if (portRow.listen === '0.0.0.0') await run('ufw', ['delete', 'allow', `${portRow.host_port}/${portRow.protocol}`], { allowFail: true });
}

function limitsFor(user, { cpu, ramMb, diskGb }) {
  const pkg = accounts.getPackage(user);
  const max = user.role === 'admin' ? { cpu: 64, ram: 262144, disk: 4096 } : { cpu: pkg.vps_cpu || 1, ram: pkg.vps_ram_mb || 512, disk: pkg.vps_disk_gb || 5 };
  return {
    cpu: v.int(cpu || 1, 1, max.cpu, 'CPU cores'),
    ramMb: v.int(ramMb || 1024, 256, max.ram, 'RAM (MB)'),
    diskGb: v.int(diskGb || 10, 3, max.disk, 'Disk (GB)'),
  };
}

async function create(owner, input) {
  if (owner.role !== 'admin') accounts.checkLimit(owner, 'vps');
  const label = String(input.name || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(label)) bad('VPS name: 3-32 chars, lowercase letters, digits and dashes');
  const prefix = owner.role === 'admin' ? 'adm' : owner.linux_user;
  const name = `${prefix}-${label}`.slice(0, 60);
  if (db.prepare('SELECT 1 FROM vps WHERE name = ?').get(name)) bad('You already have a VPS with that name');
  const image = images().includes(input.image) ? input.image : images()[0];
  const template = TEMPLATES[input.template] ? input.template : 'clean';
  const lim = limitsFor(owner, input);
  const rootPassword = input.rootPassword ? v.password(input.rootPassword) : randomPassword(16);
  const sshKey = String(input.sshKey || '').trim();
  if (sshKey && !/^(ssh-(rsa|ed25519)|ecdsa-sha2-nistp\d+) [A-Za-z0-9+\/=]+( .*)?$/.test(sshKey)) bad('That does not look like an SSH public key');
  const sshPort = nextPort(config.vpsPortStart, config.vpsPortStart + 999);
  const id = db.prepare('INSERT INTO vps (user_id, name, label, image, template, cpu, ram_mb, disk_gb, ssh_port, status) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(owner.id, name, label, image, template, lim.cpu, lim.ramMb, lim.diskGb, sshPort, 'creating').lastInsertRowid;
  const jobId = jobs.create({ userId: owner.role === 'admin' ? null : owner.id, type: 'vps', title: `Create VPS ${name}` }, async ({ log }) => {
    const s = db.prepare('SELECT * FROM vps WHERE id = ?').get(id);
    try {
      await build(s, { rootPassword, sshKey, log });
      db.prepare(`UPDATE vps SET status = 'ready' WHERE id = ?`).run(id);
      log(`VPS ready. SSH: ssh root@${settings.get('server_ip')} -p ${sshPort}`);
      log(`Root password: ${rootPassword}`);
    } catch (e) {
      db.prepare(`UPDATE vps SET status = 'error' WHERE id = ?`).run(id);
      throw e;
    }
  });
  return { id, name, jobId, rootPassword };
}

async function build(s, { rootPassword, sshKey, log, rebuild = false }) {
  const tpl = TEMPLATES[s.template] || TEMPLATES.clean;
  if (!rebuild) {
    log(`Creating container ${s.name} from ${s.image} (${s.cpu} CPU, ${s.ram_mb} MB RAM, ${s.disk_gb} GB disk)…`);
    await inc(['init', s.image, s.name, '-c', `limits.cpu=${s.cpu}`, '-c', `limits.memory=${s.ram_mb}MiB`, '-c', 'boot.autostart=true',
      ...(tpl.nesting ? ['-c', 'security.nesting=true', '-c', 'security.syscalls.intercept.mknod=true', '-c', 'security.syscalls.intercept.setxattr=true'] : []),
      '-d', `root,size=${s.disk_gb}GiB`], { log, timeout: 1800000 });
    await addProxy(s, { hostPort: s.ssh_port, guestPort: 22, purpose: 'ssh' }).catch((e) => log(`SSH port forward: ${e.message}`));
  }
  await inc(['start', s.name], { log, allowFail: rebuild });
  log('Waiting for the network…');
  for (let i = 0; i < 30; i++) {
    const r = await inc(['exec', s.name, '--', 'sh', '-c', 'ip -4 route | grep -q default && echo ok'], { allowFail: true, timeout: 15000 });
    if (r.stdout.includes('ok') || DRY) break;
    await sleep(2000);
  }
  log('Installing base system (SSH, tools)…');
  await inc(['exec', s.name, '--', 'bash', '-s'], { input: BASE_SCRIPT, log, timeout: 1800000 });
  await inc(['exec', s.name, '--', 'chpasswd'], { input: `root:${rootPassword}\n` });
  const sshd = sshKey ? 'PermitRootLogin prohibit-password' : 'PermitRootLogin yes';
  await inc(['exec', s.name, '--', 'bash', '-s'], {
    input: `mkdir -p /etc/ssh/sshd_config.d\nprintf '%s\\nPasswordAuthentication ${sshKey ? 'no' : 'yes'}\\n' '${sshd}' > /etc/ssh/sshd_config.d/10-monopanel.conf\nsystemctl restart ssh 2>/dev/null || systemctl restart sshd 2>/dev/null || true\n`,
  });
  if (sshKey) await inc(['exec', s.name, '--', 'bash', '-c', 'cat >> /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys'], { input: sshKey + '\n' });
  if (s.template === 'monopanel') await installPanelInside(s, log);
  else if (STACKS[s.template]) {
    log(`Installing stack: ${tpl.label}…`);
    await inc(['exec', s.name, '--', 'bash', '-s'], { input: 'set -e\nexport DEBIAN_FRONTEND=noninteractive\n' + STACKS[s.template], log, timeout: 3600000 });
  }
}

async function installPanelInside(s, log) {
  log('Copying MonoPanel into the VPS…');
  const tar = path.join(config.tmpDir, `panel-${s.id}.tar.gz`);
  await run('tar', ['-czf', tar, '--exclude=node_modules', '--exclude=data', '--exclude=.git', '-C', path.dirname(config.root), path.basename(config.root)]);
  try {
    await inc(['file', 'push', tar, `${s.name}/root/monopanel.tar.gz`]);
  } finally { fs.rm(tar, { force: true }, () => {}); }
  const repo = settings.get('update_repo');
  log('Running the MonoPanel installer inside the VPS (10-20 minutes)…');
  await inc(['exec', s.name, '--', 'bash', '-c', `set -e; mkdir -p /opt && tar -xzf /root/monopanel.tar.gz -C /opt && rm -f /root/monopanel.tar.gz && [ -d /opt/monopanel ] || mv /opt/${path.basename(config.root)} /opt/monopanel; cd /opt/monopanel && MP_NESTED=1 MP_NONINTERACTIVE=1 ${repo ? `MP_UPDATE_REPO='${repo.replace(/'/g, '')}'` : ''} bash install.sh`], { log, timeout: 5400000 });
  for (const port of [2083, 2087, 2096]) {
    const hp = nextPort(config.vpsPortStart + 1000, config.vpsPortStart + 4999);
    await addProxy(s, { hostPort: hp, guestPort: port, purpose: 'custom' });
    log(`Panel port ${port} → https://${settings.get('server_ip')}:${hp}`);
  }
}

async function power(s, action) {
  if (!['start', 'stop', 'restart'].includes(action)) bad('Invalid action');
  const args = action === 'stop' ? ['stop', s.name, '--timeout', '30'] : action === 'restart' ? ['restart', s.name, '--timeout', '30'] : ['start', s.name];
  const r = await inc(args, { allowFail: true, timeout: 120000 });
  if (r.code !== 0 && action !== 'start') await inc([action === 'stop' ? 'stop' : 'restart', s.name, '--force'], { timeout: 60000 });
  else if (r.code !== 0) bad(r.stderr.trim() || 'Could not start');
}

async function resize(user, s, input) {
  const lim = limitsFor(user.role === 'admin' ? user : accounts.getUser(s.user_id), input);
  await inc(['config', 'set', s.name, `limits.cpu=${lim.cpu}`, `limits.memory=${lim.ramMb}MiB`]);
  if (lim.diskGb !== s.disk_gb) {
    const r = await inc(['config', 'device', 'set', s.name, 'root', `size=${lim.diskGb}GiB`], { allowFail: true });
    if (r.code !== 0) await inc(['config', 'device', 'override', s.name, 'root', `size=${lim.diskGb}GiB`]);
  }
  db.prepare('UPDATE vps SET cpu = ?, ram_mb = ?, disk_gb = ? WHERE id = ?').run(lim.cpu, lim.ramMb, lim.diskGb, s.id);
}

function queueRebuild(user, s, input) {
  const image = images().includes(input.image) ? input.image : s.image;
  const template = TEMPLATES[input.template] ? input.template : s.template;
  const rootPassword = input.rootPassword ? v.password(input.rootPassword) : randomPassword(16);
  db.prepare(`UPDATE vps SET image = ?, template = ?, status = 'creating' WHERE id = ?`).run(image, template, s.id);
  return jobs.create({ userId: s.user_id, type: 'vps', title: `Rebuild VPS ${s.name}` }, async ({ log }) => {
    log(`Rebuilding ${s.name} with ${image} — all data inside will be erased`);
    await inc(['stop', s.name, '--force'], { allowFail: true });
    await inc(['rebuild', image, s.name, '--force'], { log, timeout: 1800000 });
    if (TEMPLATES[template].nesting) await inc(['config', 'set', s.name, 'security.nesting=true'], { allowFail: true });
    await build({ ...s, image, template }, { rootPassword, sshKey: input.sshKey, log, rebuild: true });
    db.prepare(`UPDATE vps SET status = 'ready' WHERE id = ?`).run(s.id);
    log(`Root password: ${rootPassword}`);
  });
}

async function destroy(s) {
  for (const p of db.prepare('SELECT * FROM vps_ports WHERE vps_id = ?').all(s.id)) {
    if (p.listen === '0.0.0.0') await run('ufw', ['delete', 'allow', `${p.host_port}/${p.protocol}`], { allowFail: true });
  }
  await inc(['delete', s.name, '--force'], { allowFail: true, timeout: 300000 });
  for (const d of db.prepare(`SELECT * FROM domains WHERE vps_id = ?`).all(s.id)) {
    const user = accounts.getUser(d.user_id);
    await require('./domains').remove(user, d, { force: d.kind !== 'main' }).catch(() => {});
  }
  db.prepare('DELETE FROM vps WHERE id = ?').run(s.id);
}

// Port forwards
async function addPort(s, { hostPort, guestPort, protocol }) {
  protocol = protocol === 'udp' ? 'udp' : 'tcp';
  const hp = hostPort ? v.int(hostPort, 1024, 65535, 'Public port') : nextPort(config.vpsPortStart + 1000, config.vpsPortStart + 7999);
  if ([2083, 2087, 2096, 3306, config.port, config.apachePort].includes(hp)) bad('That port is reserved by the panel');
  if (db.prepare('SELECT 1 FROM vps_ports WHERE host_port = ? AND protocol = ?').get(hp, protocol)) bad('That public port is already in use');
  await addProxy(s, { hostPort: hp, guestPort: v.port(guestPort), protocol, purpose: 'custom' });
  return hp;
}
async function removePort(s, portId) {
  const p = db.prepare('SELECT * FROM vps_ports WHERE id = ? AND vps_id = ?').get(portId, s.id);
  if (!p) fail(404, 'Port not found');
  if (p.purpose === 'ssh') bad('The SSH port cannot be removed');
  if (p.purpose === 'domain') bad('This port belongs to a domain. Remove the domain instead.');
  await removeProxy(s, p);
}

// Domain → VPS mapping: a loopback proxy device that nginx forwards to.
async function mapDomain(d, prev = null) {
  if (prev && prev.type === 'vps' && prev.local_port && (d.type !== 'vps' || prev.vps_id !== d.vps_id || prev.vps_port !== d.vps_port)) await unmapDomain(prev);
  if (d.type !== 'vps') return;
  const s = db.prepare('SELECT * FROM vps WHERE id = ?').get(d.vps_id);
  if (!s) bad('VPS not found');
  let row = d.local_port && db.prepare('SELECT * FROM vps_ports WHERE vps_id = ? AND host_port = ?').get(s.id, d.local_port);
  if (!row) {
    const lp = nextPort(config.vpsLocalPortStart, config.vpsLocalPortStart + 8999);
    await addProxy(s, { hostPort: lp, guestPort: d.vps_port, listen: '127.0.0.1', purpose: 'domain' });
    db.prepare('UPDATE domains SET local_port = ? WHERE id = ?').run(lp, d.id);
    await require('./webserver').applyDomain(d.id);
  }
}
async function unmapDomain(d) {
  if (!d.local_port) return;
  const p = db.prepare('SELECT * FROM vps_ports WHERE host_port = ? AND purpose = ?').get(d.local_port, 'domain');
  const s = p && db.prepare('SELECT * FROM vps WHERE id = ?').get(p.vps_id);
  if (p && s) await removeProxy(s, p);
  db.prepare('UPDATE domains SET local_port = NULL WHERE id = ?').run(d.id);
}

// Snapshots
async function snapshots(s) {
  if (DRY) return [];
  const r = await inc(['query', `/1.0/instances/${s.name}/snapshots?recursion=1`], { allowFail: true, timeout: 30000 }).catch(() => ({ stdout: '[]' }));
  try { return JSON.parse(r.stdout || '[]').map((x) => ({ name: x.name, created: x.created_at, size: x.size })); } catch (_) { return []; }
}
const snapName = (n) => { n = String(n || '').trim(); if (!/^[A-Za-z0-9_-]{1,40}$/.test(n)) bad('Snapshot name: letters, digits, - and _'); return n; };
async function snapshotCreate(s, name) { await inc(['snapshot', 'create', s.name, snapName(name || `snap-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`)], { timeout: 1800000 }); }
async function snapshotRestore(s, name) { await inc(['snapshot', 'restore', s.name, snapName(name)], { timeout: 1800000 }); }
async function snapshotDelete(s, name) { await inc(['snapshot', 'delete', s.name, snapName(name)], { timeout: 600000 }); }

async function info() {
  const r = await inc(['version'], { allowFail: true, timeout: 10000 }).catch(() => ({ code: 127, stdout: '' }));
  return { available: !DRY && r.code === 0, version: r.stdout.trim(), images: images(), templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, label: t.label })) };
}

module.exports = { diskByName, list, get, owned, create, power, resize, queueRebuild, destroy, addPort, removePort, mapDomain, unmapDomain, snapshots, snapshotCreate, snapshotRestore, snapshotDelete, info, TEMPLATES };
