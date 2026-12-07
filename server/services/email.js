'use strict';
// Email: Postfix (SMTP) + Dovecot (IMAP/POP3, LMTP) + OpenDKIM, with cPanel-compatible mail layout ~/mail/<domain>/<user>.
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const { run, runAs, writeFile, readFile, exists, mkdirp, service, DRY } = require('../lib/exec');
const { v, bad, fail } = require('../lib/util');
const auth = require('../lib/auth');
const accounts = require('./accounts');

const PF = config.postfixDir;
const DK = config.dkimDir;
const lazy = (m) => require(`./${m}`);

function mailDomains(userId) {
  const q = `SELECT d.*, u.linux_user, u.uid, u.gid, u.status FROM domains d JOIN users u ON u.id = d.user_id WHERE d.kind IN ('main','addon','alias')`;
  return userId ? db.prepare(q + ' AND d.user_id = ? ORDER BY d.domain').all(userId) : db.prepare(q).all();
}
function mailboxPath(linuxUser, domain, local) { return `${accounts.home(linuxUser)}/mail/${domain}/${local}`; }

let syncing = Promise.resolve();
function sync() { syncing = syncing.then(doSync, doSync); return syncing; }

async function doSync() {
  if (!settings.bool('mail_enabled')) return;
  const domains = mailDomains().filter((d) => d.mail_routing !== 'remote');
  const boxes = db.prepare(`SELECT e.*, d.domain, u.linux_user, u.uid, u.gid, u.status FROM email_accounts e JOIN domains d ON d.id = e.domain_id JOIN users u ON u.id = e.user_id`).all();
  const fwds = db.prepare(`SELECT f.*, d.domain FROM email_forwarders f JOIN domains d ON d.id = f.domain_id`).all();
  const localDomains = new Set(domains.map((d) => d.domain));
  const boxSet = new Set(boxes.map((b) => `${b.local}@${b.domain}`));

  const vdomains = domains.map((d) => `${d.domain} OK`).join('\n');
  const vmailbox = boxes.filter((b) => localDomains.has(b.domain)).map((b) => `${b.local}@${b.domain} OK`).join('\n');
  const aliasMap = new Map();
  for (const f of fwds) {
    const src = f.source === '*' ? `@${f.domain}` : `${f.source}@${f.domain}`;
    if (!aliasMap.has(src)) aliasMap.set(src, new Set(src.startsWith('@') || !boxSet.has(src) ? [] : [src]));
    for (const dest of f.destination.split(',')) aliasMap.get(src).add(dest.trim());
  }
  const valias = [...aliasMap].map(([src, dests]) => `${src} ${[...dests].join(',')}`).join('\n');
  const senders = boxes.map((b) => `${b.local}@${b.domain} ${b.local}@${b.domain}`).join('\n');
  const passwd = boxes.filter((b) => b.status === 'active' && !b.suspended).map((b) => {
    const scheme = b.password_hash.startsWith('{') ? '' : b.password_hash.startsWith('$1$') ? '{MD5-CRYPT}' : b.password_hash.startsWith('$5$') ? '{SHA256-CRYPT}' : b.password_hash.startsWith('$2') ? '{BLF-CRYPT}' : '{SHA512-CRYPT}';
    const quota = b.quota_mb ? ` userdb_quota_rule=*:storage=${b.quota_mb}M` : '';
    return `${b.local}@${b.domain}:${scheme}${b.password_hash}:${b.uid}:${b.gid}::${mailboxPath(b.linux_user, b.domain, b.local)}::${quota.trim()}`;
  }).join('\n');

  const files = { vdomains, vmailbox, valias, senders };
  for (const [name, content] of Object.entries(files)) {
    writeFile(`${PF}/${name}`, `# Managed by MonoPanel\n${content}\n`, { mode: 0o644 });
    await run('postmap', [`${PF}/${name}`], { allowFail: true });
  }
  writeFile(config.dovecotPasswd, passwd + '\n', { mode: 0o640 });
  if (!DRY) { try { const gid = Number((await run('id', ['-g', 'dovecot'])).stdout.trim()); require('fs').chownSync(config.dovecotPasswd, 0, gid); } catch (_) {} }

  // OpenDKIM tables
  const signing = mailDomains().filter((d) => exists(`${DK}/keys/${d.domain}/default.private`));
  writeFile(`${DK}/KeyTable`, signing.map((d) => `default._domainkey.${d.domain} ${d.domain}:default:${DK}/keys/${d.domain}/default.private`).join('\n') + '\n');
  writeFile(`${DK}/SigningTable`, signing.map((d) => `*@${d.domain} default._domainkey.${d.domain}`).join('\n') + '\n');
  writeFile(`${DK}/TrustedHosts`, '127.0.0.1\n::1\nlocalhost\n');
  await service('reload', 'postfix', { allowFail: true });
  await service('restart', 'opendkim', { allowFail: true });
  await require('./mailextras').spamSync().catch(() => {});
}

async function ensureDkim(domain) {
  const dir = `${DK}/keys/${domain}`;
  if (exists(`${dir}/default.private`)) return;
  mkdirp(dir, 0o750);
  await run('opendkim-genkey', ['-b', '2048', '-D', dir, '-d', domain, '-s', 'default']);
  await run('chown', ['-R', 'opendkim:opendkim', dir], { allowFail: true });
  await run('chmod', ['600', `${dir}/default.private`], { allowFail: true });
}
function dkimRecord(domain) {
  const txt = readFile(`${DK}/keys/${domain}/default.txt`);
  if (!txt) return null;
  return (txt.match(/"([^"]*)"/g) || []).map((s) => s.slice(1, -1)).join('').replace(/\s+/g, ' ').trim();
}

async function addDomain(d) {
  if (!settings.bool('mail_enabled')) return;
  await ensureDkim(d.domain).catch(() => {});
  await sync();
  await lazy('dns').syncMailRecords({ id: d.user_id }, d).catch(() => {});
}
async function removeDomain(d) {
  await run('rm', ['-rf', '--', `${DK}/keys/${d.domain}`], { allowFail: true });
  await sync();
}

function ownedMailDomain(user, domainId) {
  const d = db.prepare('SELECT * FROM domains WHERE id = ?').get(domainId);
  if (!d || d.user_id !== user.id || !['main', 'addon', 'alias'].includes(d.kind)) fail(404, 'Mail domain not found');
  return d;
}

async function list(user) {
  const boxes = db.prepare(`SELECT e.id, e.local, e.quota_mb, e.created_at, e.suspended, d.domain, e.domain_id FROM email_accounts e JOIN domains d ON d.id = e.domain_id WHERE e.user_id = ? ORDER BY d.domain, e.local`).all(user.id);
  for (const b of boxes) {
    const r = await run('du', ['-sb', mailboxPath(user.linux_user, b.domain, b.local)], { allowFail: true });
    b.used = parseInt(r.stdout, 10) || 0;
    b.address = `${b.local}@${b.domain}`;
  }
  return { accounts: boxes, domains: mailDomains(user.id).map((d) => ({ id: d.id, domain: d.domain, mail_routing: d.mail_routing })) };
}

async function create(user, { domainId, local, password, quotaMb }) {
  accounts.checkLimit(user, 'emails');
  const d = ownedMailDomain(user, domainId);
  local = v.localPart(local);
  v.password(password);
  if (db.prepare('SELECT 1 FROM email_accounts WHERE domain_id = ? AND local = ?').get(d.id, local)) bad('That email address already exists');
  const hash = await auth.cryptSha512(password);
  const quota = Math.max(0, parseInt(quotaMb, 10) || 0);
  db.prepare('INSERT INTO email_accounts (user_id, domain_id, local, password_hash, quota_mb) VALUES (?,?,?,?,?)').run(user.id, d.id, local, hash, quota);
  await runAs(user.linux_user, 'mkdir', ['-p', '--', `${mailboxPath(user.linux_user, d.domain, local)}/cur`, `${mailboxPath(user.linux_user, d.domain, local)}/new`, `${mailboxPath(user.linux_user, d.domain, local)}/tmp`]);
  await sync();
  return `${local}@${d.domain}`;
}
function ownedBox(user, id) {
  const b = db.prepare('SELECT e.*, d.domain FROM email_accounts e JOIN domains d ON d.id = e.domain_id WHERE e.id = ?').get(id);
  if (!b || b.user_id !== user.id) fail(404, 'Email account not found');
  return b;
}
async function setPassword(user, id, password) {
  ownedBox(user, id); v.password(password);
  db.prepare('UPDATE email_accounts SET password_hash = ? WHERE id = ?').run(await auth.cryptSha512(password), id);
  await sync();
}
async function setQuota(user, id, quotaMb) {
  ownedBox(user, id);
  db.prepare('UPDATE email_accounts SET quota_mb = ? WHERE id = ?').run(Math.max(0, parseInt(quotaMb, 10) || 0), id);
  await sync();
}
async function remove(user, id, { deleteFiles = true } = {}) {
  const b = ownedBox(user, id);
  db.prepare('DELETE FROM email_accounts WHERE id = ?').run(id);
  await sync();
  if (deleteFiles) await runAs(user.linux_user, 'rm', ['-rf', '--', mailboxPath(user.linux_user, b.domain, b.local)], { allowFail: true });
}

function listForwarders(user) {
  return db.prepare(`SELECT f.*, d.domain FROM email_forwarders f JOIN domains d ON d.id = f.domain_id WHERE f.user_id = ? AND COALESCE(f.kind,'forward') = 'forward' ORDER BY d.domain, f.source`).all(user.id)
    .map((f) => ({ ...f, address: f.source === '*' ? `*@${f.domain} (catch-all)` : `${f.source}@${f.domain}` }));
}
async function addForwarder(user, { domainId, source, destination }) {
  const d = ownedMailDomain(user, domainId);
  source = source === '*' ? '*' : v.localPart(source);
  const dests = String(destination || '').split(/[,\s]+/).filter(Boolean).map(v.email);
  if (!dests.length) bad('Enter at least one destination address');
  if (source === '*') db.prepare(`DELETE FROM email_forwarders WHERE domain_id = ? AND source = '*'`).run(d.id);
  db.prepare('INSERT INTO email_forwarders (user_id, domain_id, source, destination) VALUES (?,?,?,?)').run(user.id, d.id, source, dests.join(','));
  await sync();
}
async function removeForwarder(user, id) {
  const f = db.prepare('SELECT * FROM email_forwarders WHERE id = ?').get(id);
  if (!f || f.user_id !== user.id || f.kind === 'list') fail(404, 'Forwarder not found');
  db.prepare('DELETE FROM email_forwarders WHERE id = ?').run(id);
  await sync();
}

// ---------- Mailing lists (distribution lists: one address delivers to every member) ----------
function listLists(user) {
  return db.prepare(`SELECT f.id, f.source, f.destination, f.label, f.domain_id, d.domain FROM email_forwarders f JOIN domains d ON d.id = f.domain_id WHERE f.user_id = ? AND f.kind = 'list' ORDER BY d.domain, f.source`).all(user.id)
    .map((l) => ({ ...l, address: `${l.source}@${l.domain}`, members: l.destination.split(',').filter(Boolean) }));
}
const memberList = (members) => [...new Set((Array.isArray(members) ? members : String(members || '').split(/[,\s]+/)).map((m) => String(m).trim().toLowerCase()).filter(Boolean).map(v.email))];
async function createList(user, { domainId, name, label, members }) {
  const d = ownedMailDomain(user, domainId);
  const local = v.localPart(name);
  if (db.prepare('SELECT 1 FROM email_accounts WHERE domain_id = ? AND local = ?').get(d.id, local)) bad('An email account with that address already exists');
  if (db.prepare('SELECT 1 FROM email_forwarders WHERE domain_id = ? AND source = ?').get(d.id, local)) bad('That address is already used by a forwarder or list');
  const m = memberList(members);
  if (m.length > 2000) bad('Lists are limited to 2000 members');
  db.prepare(`INSERT INTO email_forwarders (user_id, domain_id, source, destination, kind, label) VALUES (?,?,?,?, 'list', ?)`).run(user.id, d.id, local, m.join(','), label ? v.noNewline(label, 'Description', 120) : null);
  await sync();
  return `${local}@${d.domain}`;
}
async function updateList(user, id, { members, label }) {
  const f = db.prepare(`SELECT * FROM email_forwarders WHERE id = ? AND kind = 'list'`).get(id);
  if (!f || f.user_id !== user.id) fail(404, 'Mailing list not found');
  const m = members === undefined ? f.destination.split(',').filter(Boolean) : memberList(members);
  if (m.length > 2000) bad('Lists are limited to 2000 members');
  db.prepare('UPDATE email_forwarders SET destination = ?, label = ? WHERE id = ?').run(m.join(','), label === undefined ? f.label : (label ? v.noNewline(label, 'Description', 120) : null), f.id);
  await sync();
}
async function removeList(user, id) {
  const f = db.prepare(`SELECT * FROM email_forwarders WHERE id = ? AND kind = 'list'`).get(id);
  if (!f || f.user_id !== user.id) fail(404, 'Mailing list not found');
  db.prepare('DELETE FROM email_forwarders WHERE id = ?').run(f.id);
  await sync();
}

// ---------- Mailbox maintenance ----------
async function setStatus(user, id, active) {
  const b = ownedBox(user, id);
  db.prepare('UPDATE email_accounts SET suspended = ? WHERE id = ?').run(active ? 0 : 1, b.id);
  await sync();
}
async function purge(user, id, { folder = 'INBOX', days = 30 }) {
  const b = ownedBox(user, id);
  if (!/^[A-Za-z0-9 ._*-]{1,60}$/.test(String(folder))) bad('Invalid folder');
  const n = v.int(days, 0, 3650, 'Days');
  const r = await run('doveadm', ['expunge', '-u', `${b.local}@${b.domain}`, 'mailbox', String(folder), 'savedbefore', `${n}d`], { allowFail: true });
  if (r.code !== 0 && !/doesn't exist|not found/i.test(r.stderr)) bad(`Could not clean the mailbox: ${r.stderr.trim().slice(0, 200)}`);
  await run('doveadm', ['quota', 'recalc', '-u', `${b.local}@${b.domain}`], { allowFail: true });
}

async function deliverability(user, domainId) {
  const d = ownedMailDomain(user, domainId);
  const ip = settings.get('server_ip');
  const host = settings.get('hostname');
  const dkim = dkimRecord(d.domain);
  const expected = [
    { type: 'MX', name: d.domain, value: `0 mail.${d.domain}`, purpose: 'Routes incoming mail to this server' },
    { type: 'A', name: `mail.${d.domain}`, value: ip, purpose: 'Mail server address' },
    { type: 'TXT', name: d.domain, value: `v=spf1 +a +mx +ip4:${ip} ~all`, purpose: 'SPF: authorises this server to send for the domain' },
    ...(dkim ? [{ type: 'TXT', name: `default._domainkey.${d.domain}`, value: dkim, purpose: 'DKIM: signs outgoing mail' }] : []),
    { type: 'TXT', name: `_dmarc.${d.domain}`, value: 'v=DMARC1; p=none; rua=mailto:postmaster@' + d.domain, purpose: 'DMARC policy' },
  ];
  const dnsMod = require('dns').promises;
  const r = new dnsMod.Resolver({ timeout: 3000, tries: 1 }); r.setServers(['1.1.1.1', '8.8.8.8']);
  for (const e of expected) {
    try {
      if (e.type === 'MX') e.found = (await r.resolveMx(e.name)).map((m) => `${m.priority} ${m.exchange}`);
      else if (e.type === 'A') e.found = await r.resolve4(e.name);
      else e.found = (await r.resolveTxt(e.name)).map((t) => t.join(''));
    } catch (_) { e.found = []; }
    const key = e.type === 'TXT' ? e.value.split(';')[0].split(' ')[0] : e.value.split(' ').pop();
    e.ok = e.found.some((f) => f.replace(/\.$/, '').includes(key.replace(/\.$/, '')));
  }
  let ptr = [];
  try { ptr = await dnsMod.reverse(ip); } catch (_) {}
  return { domain: d.domain, records: expected, ptr: { ip, found: ptr, expected: host, ok: ptr.includes(host) }, dnsManaged: settings.bool('dns_enabled') };
}

// Admin: smarthost relay for outbound mail (when port 25 is blocked by the provider).
async function applyRelay() {
  const host = settings.get('mail_relay_host');
  if (!host) {
    await run('postconf', ['-e', 'relayhost =', 'smtp_sasl_auth_enable = no'], { allowFail: true });
  } else {
    const port = settings.get('mail_relay_port') || '587';
    const rh = `[${host}]:${port}`;
    writeFile(`${PF}/relay_passwd`, `${rh} ${settings.get('mail_relay_user')}:${settings.get('mail_relay_pass')}\n`, { mode: 0o600 });
    await run('postmap', [`${PF}/relay_passwd`]);
    await run('postconf', ['-e', `relayhost = ${rh}`, 'smtp_sasl_auth_enable = yes', `smtp_sasl_password_maps = hash:${PF}/relay_passwd`,
      'smtp_sasl_security_options = noanonymous', 'smtp_sasl_tls_security_options = noanonymous', 'smtp_tls_security_level = encrypt']);
  }
  await service('reload', 'postfix', { allowFail: true });
}

function clientSettings() {
  const host = settings.get('hostname');
  return { incoming: host, outgoing: host, imap: 993, pop3: 995, smtp: 465, submission: 587, webmail: `https://${host}:${settings.get('port_webmail')}` };
}

module.exports = { listLists, createList, updateList, removeList, setStatus, purge, sync, addDomain, removeDomain, list, create, setPassword, setQuota, remove, listForwarders, addForwarder, removeForwarder, deliverability, applyRelay, clientSettings, dkimRecord, ensureDkim, mailboxPath };
