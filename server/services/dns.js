'use strict';
// DNS Zone Editor backed by BIND9 (authoritative). Records live in the database; zone files are generated.
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const { run, writeFile, removeFile, exists, service, DRY } = require('../lib/exec');
const { v, bad, fail } = require('../lib/util');

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'CAA'];
const zoneFile = (zone) => `${config.bindDir}/zones/${zone}.db`;
const lazy = (m) => require(`./${m}`);

function zoneFor(fqdn) {
  const zones = db.prepare('SELECT * FROM dns_zones').all().filter((z) => fqdn === z.zone || fqdn.endsWith('.' + z.zone));
  return zones.sort((a, b) => b.zone.length - a.zone.length)[0] || null;
}
function relName(fqdn, zone) { return fqdn === zone ? '@' : fqdn.slice(0, -(zone.length + 1)); }

function defaultRecords(zone, userId) {
  const ip = settings.get('server_ip');
  const d = db.prepare('SELECT * FROM domains WHERE domain = ?').get(zone);
  const local = !d || d.mail_routing !== 'remote';
  const recs = [
    { name: '@', type: 'NS', value: settings.get('ns1') + '.' },
    { name: '@', type: 'NS', value: settings.get('ns2') + '.' },
    { name: '@', type: 'A', value: ip },
    { name: 'www', type: 'CNAME', value: `${zone}.` },
    { name: 'mail', type: 'A', value: ip },
    { name: 'ftp', type: 'A', value: ip },
    { name: 'webmail', type: 'A', value: ip },
    { name: '@', type: 'TXT', value: `v=spf1 +a +mx +ip4:${ip} ~all` },
    { name: '_dmarc', type: 'TXT', value: `v=DMARC1; p=none; rua=mailto:postmaster@${zone}` },
  ];
  if (local) recs.push({ name: '@', type: 'MX', priority: 0, value: `mail.${zone}.` });
  // Glue for the panel's own nameservers when they live inside this zone
  for (const ns of [settings.get('ns1'), settings.get('ns2')]) {
    if (ns.endsWith('.' + zone)) recs.push({ name: relName(ns, zone), type: 'A', value: ip });
  }
  const dkim = lazy('email').dkimRecord(zone);
  if (dkim) recs.push({ name: 'default._domainkey', type: 'TXT', value: dkim });
  return recs;
}

function validateRecord(zone, r) {
  const type = String(r.type || '').toUpperCase();
  if (!TYPES.includes(type)) bad(`Unsupported record type ${type}`);
  let name = String(r.name || '@').trim().toLowerCase().replace(/\.$/, '');
  if (name === zone) name = '@';
  else if (name.endsWith('.' + zone)) name = name.slice(0, -(zone.length + 1));
  if (name !== '@' && !/^(\*|\*\.)?([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)?(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*$/.test(name)) bad(`Invalid record name: ${name}`);
  let value = String(r.value || '').trim();
  const ttl = r.ttl ? v.int(r.ttl, 60, 604800, 'TTL') : 14400;
  let priority = null;
  const host = (h) => { h = h.replace(/\.$/, '').toLowerCase(); if (h === '@') return '@'; v.hostname(h); return h.includes('.') ? h + '.' : h; };
  switch (type) {
    case 'A': if (!/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(value)) bad('A record needs an IPv4 address'); break;
    case 'AAAA': if (!/^[0-9a-f:]+$/i.test(value) || !value.includes(':')) bad('AAAA record needs an IPv6 address'); break;
    case 'CNAME': case 'NS': value = host(value); break;
    case 'MX': value = host(value); priority = v.int(r.priority ?? 10, 0, 65535, 'Priority'); break;
    case 'SRV': if (!/^\d+ \d+ [a-z0-9.-]+\.?$/i.test(value)) bad('SRV value must be "weight port target"'); priority = v.int(r.priority ?? 0, 0, 65535, 'Priority'); break;
    case 'TXT': value = value.replace(/^"|"$/g, ''); if (!value || value.length > 4000 || /[\r\n]/.test(value)) bad('Invalid TXT value'); break;
    case 'CAA': if (!/^\d{1,3} (issue|issuewild|iodef) "?[^"\s]+"?$/.test(value)) bad('CAA value must look like: 0 issue "letsencrypt.org"'); break;
  }
  return { name, type, ttl, priority, value };
}

function rdata(r) {
  if (r.type === 'TXT') {
    const s = r.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const chunks = s.match(/.{1,250}/g) || [''];
    return chunks.length > 1 ? `( ${chunks.map((c) => `"${c}"`).join(' ')} )` : `"${chunks[0]}"`;
  }
  if (r.type === 'MX' || r.type === 'SRV') return `${r.priority} ${r.value}`;
  if (r.type === 'CAA') { const [f, t, ...rest] = r.value.split(' '); return `${f} ${t} "${rest.join(' ').replace(/"/g, '')}"`; }
  return r.value;
}

function render(z) {
  const recs = db.prepare(`SELECT r.* FROM dns_records r WHERE r.zone_id = ? ORDER BY CASE r.type WHEN 'NS' THEN 0 WHEN 'A' THEN 1 ELSE 2 END, r.name`).all(z.id);
  const ns1 = settings.get('ns1');
  const lines = [
    `; Managed by MonoPanel — edit records in the Zone Editor`,
    `$TTL 14400`,
    `$ORIGIN ${z.zone}.`,
    `@ IN SOA ${ns1}. hostmaster.${z.zone}. ( ${z.serial} 3600 1800 1209600 86400 )`,
  ];
  for (const r of recs) lines.push(`${r.name.padEnd(24)} ${String(r.ttl).padEnd(6)} IN ${r.type.padEnd(5)} ${rdata(r)}`);
  return lines.join('\n') + '\n';
}

function bumpSerial(z) {
  const d = new Date();
  const base = Number(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}00`);
  const serial = Math.max(base, (z.serial || 0) + 1);
  db.prepare('UPDATE dns_zones SET serial = ? WHERE id = ?').run(serial, z.id);
  return { ...z, serial };
}

async function writeZone(zoneId) {
  let z = db.prepare('SELECT * FROM dns_zones WHERE id = ?').get(zoneId);
  if (!z) return;
  z = bumpSerial(z);
  if (!settings.bool('dns_enabled')) return;
  const file = zoneFile(z.zone);
  const content = render(z);
  writeFile(file + '.new', content);
  if (!DRY) {
    const r = await run('named-checkzone', [z.zone, file + '.new'], { allowFail: true });
    if (r.code !== 0) { removeFile(file + '.new'); bad(`Zone check failed: ${r.stdout.split('\n').slice(0, 3).join(' ')}`); }
  }
  writeFile(file, content);
  removeFile(file + '.new');
  const rl = await run('rndc', ['reload', z.zone], { allowFail: true });
  if (rl.code !== 0) await reconfig();
}

async function reconfig() {
  if (!settings.bool('dns_enabled')) return;
  const zones = db.prepare('SELECT zone FROM dns_zones ORDER BY zone').all();
  writeFile(`${config.bindDir}/zones.conf`, `// Managed by MonoPanel\n` + zones.map((z) =>
    `zone "${z.zone}" { type master; file "${zoneFile(z.zone)}"; allow-transfer { none; }; };`).join('\n') + '\n');
  const r = await run('rndc', ['reconfig'], { allowFail: true });
  if (r.code !== 0) await service('reload', 'named', { allowFail: true });
}

async function createZone(user, zone, records = null) {
  zone = v.domain(zone);
  if (db.prepare('SELECT 1 FROM dns_zones WHERE zone = ?').get(zone)) return;
  const id = db.prepare('INSERT INTO dns_zones (user_id, zone, serial) VALUES (?,?,0)').run(user.id, zone).lastInsertRowid;
  const ins = db.prepare('INSERT INTO dns_records (zone_id, name, type, ttl, priority, value) VALUES (?,?,?,?,?,?)');
  for (const r of records || defaultRecords(zone, user.id)) {
    try { const x = validateRecord(zone, r); ins.run(id, x.name, x.type, x.ttl, x.priority, x.value); } catch (_) {}
  }
  await writeZone(id);
  await reconfig();
}

async function deleteZone(zone) {
  const z = db.prepare('SELECT * FROM dns_zones WHERE zone = ?').get(zone);
  if (!z) return;
  db.prepare('DELETE FROM dns_zones WHERE id = ?').run(z.id);
  removeFile(zoneFile(zone));
  await reconfig();
}

async function addHostRecords(user, fqdn) {
  const z = zoneFor(fqdn);
  if (!z || z.zone === fqdn) return;
  const name = relName(fqdn, z.zone);
  const ip = settings.get('server_ip');
  if (!db.prepare('SELECT 1 FROM dns_records WHERE zone_id = ? AND name = ?').get(z.id, name)) {
    db.prepare('INSERT INTO dns_records (zone_id, name, type, ttl, value) VALUES (?,?,?,?,?)').run(z.id, name, 'A', 14400, ip);
    db.prepare('INSERT INTO dns_records (zone_id, name, type, ttl, value) VALUES (?,?,?,?,?)').run(z.id, `www.${name}`, 'CNAME', 14400, `${fqdn}.`);
  }
  await writeZone(z.id);
}
async function removeHostRecords(user, fqdn) {
  const z = zoneFor(fqdn);
  if (!z || z.zone === fqdn) return;
  const name = relName(fqdn, z.zone);
  db.prepare(`DELETE FROM dns_records WHERE zone_id = ? AND (name = ? OR name = ?)`).run(z.id, name, `www.${name}`);
  await writeZone(z.id);
}

// Keep DKIM / SPF / DMARC / MX aligned with mail settings for a domain.
async function syncMailRecords(user, d) {
  const z = db.prepare('SELECT * FROM dns_zones WHERE zone = ?').get(d.domain);
  if (!z) return;
  const dkim = lazy('email').dkimRecord(d.domain);
  const has = (name, type, prefix) => db.prepare('SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = ?').all(z.id, name, type).find((r) => !prefix || r.value.startsWith(prefix));
  const ins = db.prepare('INSERT INTO dns_records (zone_id, name, type, ttl, priority, value) VALUES (?,?,?,?,?,?)');
  if (dkim) {
    db.prepare(`DELETE FROM dns_records WHERE zone_id = ? AND name = 'default._domainkey' AND type = 'TXT'`).run(z.id);
    ins.run(z.id, 'default._domainkey', 'TXT', 14400, null, dkim);
  }
  if (!has('@', 'TXT', 'v=spf1')) ins.run(z.id, '@', 'TXT', 14400, null, `v=spf1 +a +mx +ip4:${settings.get('server_ip')} ~all`);
  if (!has('_dmarc', 'TXT', 'v=DMARC1')) ins.run(z.id, '_dmarc', 'TXT', 14400, null, `v=DMARC1; p=none; rua=mailto:postmaster@${d.domain}`);
  if (d.mail_routing !== 'remote' && !has('@', 'MX')) ins.run(z.id, '@', 'MX', 14400, 0, `mail.${d.domain}.`);
  await writeZone(z.id);
}

// ----- Zone editor API -----
function ownedZone(user, zoneId) {
  const z = db.prepare('SELECT * FROM dns_zones WHERE id = ?').get(zoneId);
  if (!z || (user.role !== 'admin' && z.user_id !== user.id)) fail(404, 'Zone not found');
  return z;
}
function listZones(user) {
  const q = user.role === 'admin'
    ? db.prepare('SELECT z.*, u.username, (SELECT COUNT(*) FROM dns_records r WHERE r.zone_id = z.id) records FROM dns_zones z JOIN users u ON u.id = z.user_id ORDER BY z.zone').all()
    : db.prepare('SELECT z.*, (SELECT COUNT(*) FROM dns_records r WHERE r.zone_id = z.id) records FROM dns_zones z WHERE z.user_id = ? ORDER BY z.zone').all(user.id);
  return q;
}
function records(user, zoneId) {
  const z = ownedZone(user, zoneId);
  return { zone: z, records: db.prepare('SELECT * FROM dns_records WHERE zone_id = ? ORDER BY type, name').all(z.id), types: TYPES, dnsEnabled: settings.bool('dns_enabled'), nameservers: [settings.get('ns1'), settings.get('ns2')] };
}
async function addRecord(user, zoneId, input) {
  const z = ownedZone(user, zoneId);
  const r = validateRecord(z.zone, input);
  if (r.type === 'CNAME' && db.prepare('SELECT 1 FROM dns_records WHERE zone_id = ? AND name = ?').get(z.id, r.name)) bad('A CNAME cannot share a name with other records');
  const id = db.prepare('INSERT INTO dns_records (zone_id, name, type, ttl, priority, value) VALUES (?,?,?,?,?,?)').run(z.id, r.name, r.type, r.ttl, r.priority, r.value).lastInsertRowid;
  try { await writeZone(z.id); } catch (e) { db.prepare('DELETE FROM dns_records WHERE id = ?').run(id); throw e; }
}
async function updateRecord(user, zoneId, recordId, input) {
  const z = ownedZone(user, zoneId);
  const old = db.prepare('SELECT * FROM dns_records WHERE id = ? AND zone_id = ?').get(recordId, z.id);
  if (!old) fail(404, 'Record not found');
  const r = validateRecord(z.zone, { ...old, ...input });
  db.prepare('UPDATE dns_records SET name = ?, type = ?, ttl = ?, priority = ?, value = ? WHERE id = ?').run(r.name, r.type, r.ttl, r.priority, r.value, old.id);
  try { await writeZone(z.id); } catch (e) {
    db.prepare('UPDATE dns_records SET name = ?, type = ?, ttl = ?, priority = ?, value = ? WHERE id = ?').run(old.name, old.type, old.ttl, old.priority, old.value, old.id);
    throw e;
  }
}
async function deleteRecord(user, zoneId, recordId) {
  const z = ownedZone(user, zoneId);
  db.prepare('DELETE FROM dns_records WHERE id = ? AND zone_id = ?').run(recordId, z.id);
  await writeZone(z.id);
}
async function resetZone(user, zoneId) {
  const z = ownedZone(user, zoneId);
  db.prepare('DELETE FROM dns_records WHERE zone_id = ?').run(z.id);
  const ins = db.prepare('INSERT INTO dns_records (zone_id, name, type, ttl, priority, value) VALUES (?,?,?,?,?,?)');
  for (const r of defaultRecords(z.zone, z.user_id)) { const x = validateRecord(z.zone, r); ins.run(z.id, x.name, x.type, x.ttl, x.priority, x.value); }
  await writeZone(z.id);
}
// The zone as a file for another DNS host. Cloudflare format (default): what its "Import DNS records" takes —
// full names, no SOA or apex NS (Cloudflare provides those), TXT split into plain quoted strings, and every
// A/AAAA/CNAME tagged cf-proxied:false: the import screen proxies records by default, while mail hostnames
// and Let's Encrypt validation need them DNS-only (web records can be switched to Proxied later).
// format 'bind' returns the zone exactly as this server's DNS serves it.
function exportZone(user, zoneId, { format = 'cloudflare' } = {}) {
  const z = ownedZone(user, zoneId);
  if (format === 'bind') return { zone: z.zone, filename: `${z.zone}.zone`, text: render(z) };
  const recs = db.prepare(`SELECT * FROM dns_records WHERE zone_id = ?
    ORDER BY CASE type WHEN 'A' THEN 0 WHEN 'AAAA' THEN 1 WHEN 'CNAME' THEN 2 WHEN 'MX' THEN 3 WHEN 'TXT' THEN 4 ELSE 5 END, name`).all(z.id);
  const fq = (n) => (n === '@' ? `${z.zone}.` : `${n}.${z.zone}.`);
  const abs = (h) => (h === '@' ? `${z.zone}.` : /\.$/.test(h) ? h : `${h}.${z.zone}.`);
  const lines = [
    `; ${z.zone} — DNS records exported from MonoPanel (${settings.get('hostname')}) on ${new Date().toISOString().slice(0, 10)}`,
    `; Cloudflare: DNS → Records → Import and Export → Import DNS records → choose this file.`,
    `; Every record is DNS only (grey cloud); website records can be switched to Proxied once SSL works.`,
    '',
  ];
  let n = 0;
  for (const r of recs) {
    if (r.type === 'NS' && r.name === '@') continue;
    let value = r.value;
    if (['CNAME', 'MX', 'NS'].includes(r.type)) value = abs(value);
    if (r.type === 'SRV') { const [w, p, t] = value.split(' '); value = `${w} ${p} ${abs(t)}`; }
    let rd;
    if (r.type === 'TXT') rd = (value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').match(/.{1,250}/g) || ['']).map((c) => `"${c}"`).join(' ');
    else rd = rdata({ ...r, value });
    const tag = ['A', 'AAAA', 'CNAME'].includes(r.type) ? ' ; cf_tags=cf-proxied:false' : '';
    lines.push(`${fq(r.name).padEnd(44)} ${String(r.ttl).padEnd(6)} IN ${r.type.padEnd(5)} ${rd}${tag}`);
    n++;
  }
  return { zone: z.zone, filename: `${z.zone}-cloudflare.txt`, text: lines.join('\n') + '\n', count: n };
}

async function rewriteAll() {
  for (const z of db.prepare('SELECT id FROM dns_zones').all()) await writeZone(z.id).catch(() => {});
  await reconfig();
}

// Minimal BIND zone-file parser (used by the cPanel importer).
function parseZoneFile(text, origin) {
  const out = [];
  let ttl = 14400, last = '@';
  const clean = text.replace(/;[^\n"]*$/gm, '').replace(/\(([^)]*)\)/gs, (m, inner) => inner.replace(/\n/g, ' '));
  for (let line of clean.split('\n')) {
    if (!line.trim()) continue;
    if (/^\$TTL\s+(\d+)/i.test(line)) { ttl = +RegExp.$1; continue; }
    if (/^\$/.test(line)) continue;
    const startsBlank = /^\s/.test(line);
    const tokens = line.trim().match(/"(?:[^"\\]|\\.)*"|\S+/g) || [];
    let name = startsBlank ? last : tokens.shift();
    last = name;
    let rttl = ttl;
    while (tokens.length && (/^\d+$/.test(tokens[0]) || /^(IN|CH|HS)$/i.test(tokens[0]))) { const t = tokens.shift(); if (/^\d+$/.test(t)) rttl = +t; }
    const type = (tokens.shift() || '').toUpperCase();
    if (!TYPES.includes(type)) continue;
    if (name === origin + '.' || name === '@') name = '@';
    else if (name.endsWith('.' + origin + '.')) name = name.slice(0, -(origin.length + 2));
    else if (name.endsWith('.')) continue;
    let priority = null, value;
    if (type === 'MX') { priority = +tokens.shift(); value = tokens.join(' '); }
    else if (type === 'SRV') { priority = +tokens.shift(); value = tokens.join(' '); }
    else if (type === 'TXT') value = tokens.map((t) => t.replace(/^"|"$/g, '').replace(/\\"/g, '"')).join('');
    else value = tokens.join(' ');
    out.push({ name, type, ttl: rttl, priority, value });
  }
  return out;
}

module.exports = { exportZone, createZone, deleteZone, addHostRecords, removeHostRecords, syncMailRecords, listZones, records, addRecord, updateRecord, deleteRecord, resetZone, reconfig, rewriteAll, parseZoneFile, defaultRecords, writeZone };
