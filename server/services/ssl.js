'use strict';
// SSL/TLS: Let's Encrypt (AutoSSL) via certbot webroot, plus custom certificate install.
const dns = require('dns');
const fs = require('fs');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const { run, writeFile, removeFile, exists, readFile, service, DRY } = require('../lib/exec');
const { bad, now } = require('../lib/util');
const web = require('./webserver');

const ETC = config.etcDir;
const resolver = new dns.promises.Resolver({ timeout: 4000, tries: 2 });
resolver.setServers(['1.1.1.1', '8.8.8.8']);

// Cloudflare's published IPv4 ranges (https://www.cloudflare.com/ips-v4). A proxied ("orange cloud") record
// resolves to these instead of this server, but Let's Encrypt's HTTP check still reaches us through Cloudflare.
const CF_V4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14',
  '172.64.0.0/13', '131.0.72.0/22'];
const ip2n = (ip) => ip.split('.').reduce((n, o) => n * 256 + (+o), 0);
function isCloudflare(ip) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  return CF_V4.some((c) => { const [net, bits] = c.split('/'); const size = 2 ** (32 - +bits); return Math.floor(ip2n(ip) / size) === Math.floor(ip2n(net) / size); });
}
// The saved contact email, or '' when it is not a valid address (Let's Encrypt rejects the whole request then).
function acmeEmail() {
  const e = String(settings.get('acme_email') || '').trim();
  return /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(e) ? e : '';
}
async function pointsHere(name) {
  const ip = settings.get('server_ip');
  try {
    const a = await resolver.resolve4(name);
    if (a.includes(ip)) return { ok: true, records: a };
    if (a.length && a.every(isCloudflare)) return { ok: true, records: a, cloudflare: true };
    return { ok: false, records: a };
  } catch (e) { return { ok: false, records: [], error: e.code }; }
}

async function certExpiry(file) {
  const r = await run('openssl', ['x509', '-enddate', '-noout', '-in', file], { allowFail: true });
  const m = /notAfter=(.+)/.exec(r.stdout);
  return m ? new Date(m[1]).toISOString().slice(0, 10) : null;
}

async function issue(domainId, log = () => {}, { force = false } = {}) {
  const d = db.prepare('SELECT * FROM domains WHERE id = ?').get(domainId);
  if (!d) bad('Domain not found');
  db.prepare('UPDATE domains SET ssl_last_attempt = ? WHERE id = ?').run(now(), d.id);
  const names = web.serverNames(d);
  const ok = [];
  for (const n of names) {
    const r = await pointsHere(n);
    log(`${n}: ${r.records.length ? r.records.join(', ') : r.error || 'no A record'} ${r.ok ? '✓' : '✗'}${r.cloudflare ? ' (Cloudflare proxy)' : ''}`);
    if (r.ok || force) ok.push(n);
  }
  if (!ok.includes(d.domain)) {
    const msg = `${d.domain} does not point to this server (${settings.get('server_ip')}). Update its A record, then try again.`;
    db.prepare('UPDATE domains SET ssl_error = ? WHERE id = ?').run(msg, d.id);
    bad(msg);
  }
  const email = acmeEmail();
  const args = ['certonly', '--webroot', '-w', config.acmeRoot, '--cert-name', d.domain, '--non-interactive', '--agree-tos',
    '--keep-until-expiring', '--expand', ...(email ? ['-m', email] : ['--register-unsafely-without-email']), ...ok.flatMap((n) => ['-d', n])];
  log(`Requesting certificate for: ${ok.join(', ')}`);
  try {
    await run('certbot', args, { log, timeout: 300000 });
  } catch (e) {
    db.prepare('UPDATE domains SET ssl_error = ? WHERE id = ?').run(e.message.slice(0, 500), d.id);
    throw e;
  }
  const expires = DRY ? '2099-01-01' : await certExpiry(`/etc/letsencrypt/live/${d.domain}/fullchain.pem`);
  db.prepare(`UPDATE domains SET ssl = 1, ssl_source = 'le', ssl_expires = ?, ssl_error = NULL WHERE id = ?`).run(expires, d.id);
  await web.applyDomain(d.id);
  log(`Installed. Expires ${expires}. Auto-renewal is handled by certbot.`);
}

function queueIssue(user, domainId, { quiet = false, force = false } = {}) {
  const d = db.prepare('SELECT domain FROM domains WHERE id = ?').get(domainId);
  return jobs.create({ userId: user.role === 'admin' ? null : user.id, type: quiet ? 'autossl' : 'ssl', title: `${quiet ? 'AutoSSL' : 'SSL'}: ${d.domain}` },
    ({ log }) => issue(domainId, log, { force }));
}

function pemBlocks(text, type) {
  return (String(text).match(new RegExp(`-----BEGIN ${type}-----[\\s\\S]+?-----END ${type}-----`, 'g')) || []);
}

async function installCustom(d, { cert, key, chain }) {
  const certs = pemBlocks(cert, 'CERTIFICATE');
  const keys = [...pemBlocks(key, 'PRIVATE KEY'), ...pemBlocks(key, 'RSA PRIVATE KEY'), ...pemBlocks(key, 'EC PRIVATE KEY')];
  if (!certs.length) bad('Paste a PEM certificate (-----BEGIN CERTIFICATE-----)');
  if (!keys.length) bad('Paste the matching private key');
  const full = [...certs, ...pemBlocks(chain || '', 'CERTIFICATE')].join('\n') + '\n';
  const tmpC = `${config.tmpDir}/cert-${d.id}.pem`, tmpK = `${config.tmpDir}/key-${d.id}.pem`;
  fs.writeFileSync(tmpC, full, { mode: 0o600 }); fs.writeFileSync(tmpK, keys[0] + '\n', { mode: 0o600 });
  try {
    if (!DRY) {
      const a = await run('openssl', ['x509', '-noout', '-pubkey', '-in', tmpC]);
      const b = await run('openssl', ['pkey', '-pubout', '-in', tmpK]);
      if (a.stdout.trim() !== b.stdout.trim()) bad('The private key does not match the certificate');
    }
    const expires = DRY ? '2099-01-01' : await certExpiry(tmpC);
    if (expires && new Date(expires) < new Date()) bad(`This certificate expired on ${expires}`);
    writeFile(`${ETC}/ssl/domains/${d.domain}.crt`, full, { mode: 0o644 });
    writeFile(`${ETC}/ssl/domains/${d.domain}.key`, keys[0] + '\n', { mode: 0o600 });
    const prev = { ssl: d.ssl, ssl_source: d.ssl_source, ssl_expires: d.ssl_expires };
    db.prepare(`UPDATE domains SET ssl = 1, ssl_source = 'custom', ssl_expires = ?, ssl_error = NULL WHERE id = ?`).run(expires, d.id);
    try { await web.applyDomain(d.id); }
    catch (e) { db.prepare('UPDATE domains SET ssl = ?, ssl_source = ?, ssl_expires = ? WHERE id = ?').run(prev.ssl, prev.ssl_source, prev.ssl_expires, d.id); throw e; }
  } finally { try { fs.unlinkSync(tmpC); fs.unlinkSync(tmpK); } catch (_) {} }
}

async function removeCert(d) {
  db.prepare(`UPDATE domains SET ssl = 0, force_https = 0, ssl_source = NULL, ssl_expires = NULL WHERE id = ?`).run(d.id);
  await web.applyDomain(d.id);
  if (d.ssl_source === 'custom') { removeFile(`${ETC}/ssl/domains/${d.domain}.crt`); removeFile(`${ETC}/ssl/domains/${d.domain}.key`); }
  else await run('certbot', ['delete', '--non-interactive', '--cert-name', d.domain], { allowFail: true });
}

// Daily: refresh expiry dates and retry AutoSSL for domains without a certificate.
async function sweep() {
  for (const d of db.prepare(`SELECT * FROM domains WHERE ssl = 1`).all()) {
    const file = d.ssl_source === 'custom' ? `${ETC}/ssl/domains/${d.domain}.crt` : `/etc/letsencrypt/live/${d.domain}/fullchain.pem`;
    const exp = await certExpiry(file);
    if (exp) db.prepare('UPDATE domains SET ssl_expires = ? WHERE id = ?').run(exp, d.id);
  }
  if (!settings.bool('autossl')) return;
  const due = db.prepare(`SELECT d.* FROM domains d JOIN users u ON u.id = d.user_id WHERE d.ssl = 0 AND d.kind != 'alias' AND u.status = 'active'
    AND (d.ssl_last_attempt IS NULL OR d.ssl_last_attempt < datetime('now','-1 day'))`).all();
  for (const d of due) {
    const r = await pointsHere(d.domain);
    if (r.ok) queueIssue({ role: 'user', id: d.user_id }, d.id, { quiet: true });
    else db.prepare('UPDATE domains SET ssl_last_attempt = ? WHERE id = ?').run(now(), d.id);
  }
}

// Certificate for the server hostname (panel ports, mail, FTP).
async function issueHostname(log) {
  const host = settings.get('hostname');
  const r = await pointsHere(host);
  log(`${host}: ${r.records.join(', ') || 'no A record'}`);
  if (!r.ok) bad(`${host} must point to ${settings.get('server_ip')} before a certificate can be issued`);
  const email = acmeEmail();
  await run('certbot', ['certonly', '--webroot', '-w', config.acmeRoot, '--cert-name', 'monopanel-hostname', '--non-interactive', '--agree-tos',
    '--keep-until-expiring', ...(email ? ['-m', email] : ['--register-unsafely-without-email']), '-d', host], { log, timeout: 300000 });
  await installHostnameCert(log);
}
async function installHostnameCert(log = () => {}) {
  const live = '/etc/letsencrypt/live/monopanel-hostname';
  if (!exists(`${live}/fullchain.pem`)) return;
  writeFile(`${ETC}/ssl/panel.crt`, readFile(`${live}/fullchain.pem`), { mode: 0o644 });
  writeFile(`${ETC}/ssl/panel.key`, readFile(`${live}/privkey.pem`), { mode: 0o600 });
  writeFile('/etc/ssl/private/pure-ftpd.pem', readFile(`${live}/privkey.pem`) + readFile(`${live}/fullchain.pem`), { mode: 0o600 });
  for (const s of ['nginx', 'postfix', 'dovecot', 'pure-ftpd']) await service('reload', s, { allowFail: true });
  log('Hostname certificate installed for panel, mail and FTP.');
}

module.exports = { issue, queueIssue, installCustom, removeCert, sweep, issueHostname, installHostnameCert, pointsHere, isCloudflare };
