'use strict';
// cPanel migration + MonoPanel backup restore.
// Accepts cPanel full backups (backup-*.tar.gz / cpmove-*.tar.gz), MonoPanel backups, and can pull
// backups straight from a remote cPanel or WHM server through their API (pushed to us over FTP).
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const { run, runAs, mkdirp, DRY } = require('../lib/exec');
const { v, bad, randomToken, randomPassword, sleep } = require('../lib/util');
const accounts = require('./accounts');
const domainsSvc = require('./domains');
const dbs = require('./databases');
const dns = require('./dns');
const email = require('./email');
const ftp = require('./ftp');
const cron = require('./cron');
const ssl = require('./ssl');
const web = require('./webserver');
const { phpVersions } = require('../lib/system');

// ---------- helpers ----------
function readIf(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } }
function ls(p) { try { return fs.readdirSync(p); } catch (_) { return []; } }

// Tiny YAML reader for cPanel userdata files (flat keys, one level of lists/maps).
function parseYaml(text) {
  const out = {}; let key = null;
  for (const raw of String(text || '').split('\n')) {
    if (!raw.trim() || raw.startsWith('---') || raw.trim().startsWith('#')) continue;
    const unq = (s) => s.trim().replace(/^['"]|['"]$/g, '');
    if (/^\S/.test(raw)) {
      const m = /^([^:]+):\s*(.*)$/.exec(raw); if (!m) continue;
      key = unq(m[1]);
      const val = m[2].trim();
      out[key] = val === '' ? null : val === '[]' ? [] : val === '{}' ? {} : unq(val);
    } else if (key) {
      const t = raw.trim();
      if (t.startsWith('- ')) { if (!Array.isArray(out[key])) out[key] = []; out[key].push(unq(t.slice(2))); }
      else { const m = /^([^:]+):\s*(.*)$/.exec(t); if (m) { if (!out[key] || typeof out[key] !== 'object' || Array.isArray(out[key])) out[key] = {}; out[key][unq(m[1])] = unq(m[2]); } }
    }
  }
  return out;
}
function parseKv(text) {
  const o = {};
  for (const l of String(text || '').split('\n')) { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  return o;
}

function pipeFileTo(cmd, args, file) {
  return new Promise((resolve, reject) => {
    if (DRY) return resolve();
    const p = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-400) || `${cmd} exit ${code}`))));
    fs.createReadStream(file).pipe(p.stdin);
  });
}

function findTop(work) {
  const isTop = (d) => ['mp.json', 'homedir', 'homedir.tar', 'cp', 'userdata', 'mysql'].some((f) => fs.existsSync(path.join(d, f)));
  if (isTop(work)) return work;
  for (const a of ls(work)) {
    const p = path.join(work, a);
    if (fs.statSync(p).isDirectory() && isTop(p)) return p;
  }
  bad('This does not look like a cPanel or MonoPanel backup archive');
}

function mapPhp(ver) {
  const m = /(\d)(\d)$/.exec(String(ver || '')) || /(\d)\.(\d)/.exec(String(ver || ''));
  const have = phpVersions();
  if (m && have.includes(`${m[1]}.${m[2]}`)) return `${m[1]}.${m[2]}`;
  return web.defaultPhp();
}

// ---------- main entry ----------
async function importArchive(file, opts = {}, log = () => {}) {
  if (!fs.existsSync(file) && !DRY) bad(`Archive not found: ${file}`);
  const work = path.join(config.importDir, `work-${Date.now()}-${randomToken(4)}`);
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  try {
    log(`Extracting ${path.basename(file)}…`);
    const flag = /\.(tar\.gz|tgz)$/i.test(file) ? '-xzf' : /\.tar$/i.test(file) ? '-xf' : '-xaf';
    await run('tar', [flag, file, '-C', work, '--no-same-owner'], { timeout: 6 * 3600000 });
    const top = findTop(work);
    if (fs.existsSync(path.join(top, 'mp.json'))) return await importNative(top, opts, log);
    if (opts.restoreInto) bad('This is not a MonoPanel backup');
    return await importCpanel(top, opts, log);
  } finally {
    log('Cleaning up temporary files…');
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function restoreHome(top, user, oldUser, log) {
  const home = accounts.home(user.linux_user);
  if (fs.existsSync(path.join(top, 'homedir.tar'))) {
    log('Restoring home directory (homedir.tar)…');
    await run('tar', ['-xf', path.join(top, 'homedir.tar'), '-C', home], { timeout: 6 * 3600000 });
  } else if (fs.existsSync(path.join(top, 'homedir'))) {
    log('Restoring home directory…');
    await run('cp', ['-a', '--', path.join(top, 'homedir') + '/.', home + '/'], { timeout: 6 * 3600000 });
  }
  await run('chown', ['-R', '--no-dereference', `${user.linux_user}:${user.linux_user}`, home], { timeout: 3600000 });
  await run('chmod', ['750', home]);
  for (const d of ['public_html', 'logs', 'tmp', 'mail', '.ssh', '.monopanel']) await runAs(user.linux_user, 'mkdir', ['-p', '--', `${home}/${d}`], { allowFail: true });
}

async function importDatabases(top, user, rename, log, { replace = false } = {}) {
  const imported = [];
  const mysqlDir = path.join(top, 'mysql');
  for (const f of ls(mysqlDir).filter((x) => x.endsWith('.sql'))) {
    const oldName = f.slice(0, -4);
    const name = rename(oldName);
    if (!/^[a-z0-9_]{1,64}$/i.test(name)) { log(`  Skipping database with unsupported name: ${oldName}`); continue; }
    const exists = db.prepare('SELECT user_id FROM databases WHERE name = ?').get(name);
    if (exists && exists.user_id !== user.id) { log(`  Database ${name} belongs to another account — skipped`); continue; }
    log(`Importing database ${oldName}${name !== oldName ? ` → ${name}` : ''}`);
    if (replace) await dbs.sql(`DROP DATABASE IF EXISTS \`${name}\``);
    await dbs.sql(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    if (!exists) db.prepare('INSERT INTO databases (user_id, name) VALUES (?,?)').run(user.id, name);
    try { await pipeFileTo('mysql', ['--default-character-set=utf8mb4', name], path.join(mysqlDir, f)); }
    catch (e) { log(`  WARNING: import errors in ${name}: ${e.message}`); }
    imported.push({ oldName, name });
  }
  return imported;
}

async function importGrants(top, user, rename, imported, log) {
  const text = readIf(path.join(top, 'mysql.sql')) || '';
  const users = new Map();
  for (const stmt of text.split(/;\s*\n/)) {
    const m = /GRANT\s+(.+?)\s+ON\s+(\S+)\s+TO\s+'([^']+)'@'([^']+)'/i.exec(stmt);
    if (!m || m[4] !== 'localhost') continue;
    const name = rename(m[3]);
    const u = users.get(name) || { name, hash: null, grants: [] };
    const h = /IDENTIFIED BY PASSWORD '(\*[0-9A-F]{40})'/i.exec(stmt) || /AS '(\*[0-9A-F]{40})'/i.exec(stmt);
    if (h) u.hash = h[1];
    const target = m[2].replace(/`/g, '').replace(/\\_/g, '_').replace(/\.\*$/, '');
    if (target !== '*' && target !== '*.*') u.grants.push({ db: rename(target), privs: m[1] });
    users.set(name, u);
  }
  const dbNames = new Set(imported.map((i) => i.name));
  for (const u of users.values()) {
    if (!u.name.startsWith(`${user.linux_user}_`) && u.name !== user.linux_user) continue;
    if (db.prepare('SELECT user_id FROM db_users WHERE name = ?').get(u.name)) { log(`  DB user ${u.name} already exists — grants refreshed`); }
    else if (u.hash) { await dbs.createUserWithHash(user, u.name, u.hash); log(`Database user ${u.name} (password kept)`); }
    else {
      const pw = randomPassword(18);
      await dbs.sql(`CREATE USER IF NOT EXISTS '${dbs.esc(u.name)}'@'localhost' IDENTIFIED BY '${dbs.esc(pw)}'`);
      db.prepare('INSERT INTO db_users (user_id, name) VALUES (?,?)').run(user.id, u.name);
      log(`Database user ${u.name} — original password format not supported, NEW PASSWORD: ${pw} (update your app config)`);
    }
    for (const g of u.grants) {
      if (!dbNames.has(g.db)) continue;
      const privs = /ALL PRIVILEGES/i.test(g.privs) ? ['ALL'] : g.privs.split(',').map((p) => p.trim().toUpperCase()).filter((p) => dbs.PRIVS.includes(p));
      await dbs.grant(user, u.name, g.db, privs.length ? privs : ['ALL']).catch((e) => log(`  grant failed: ${e.message}`));
    }
  }
}

async function importDkim(top, domain) {
  const key = readIf(path.join(top, 'domainkeys', 'private', domain));
  if (!key || !/PRIVATE KEY/.test(key)) return false;
  const dir = `${config.dkimDir}/keys/${domain}`;
  mkdirp(dir, 0o750);
  fs.writeFileSync(`${dir}/default.private`, key, { mode: 0o600 });
  const pub = await run('openssl', ['rsa', '-in', `${dir}/default.private`, '-pubout'], { allowFail: true });
  const p = pub.stdout.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  if (!p) return false;
  fs.writeFileSync(`${dir}/default.txt`, `default._domainkey IN TXT ( "v=DKIM1; k=rsa; " "p=${p}" )\n`);
  await run('chown', ['-R', 'opendkim:opendkim', dir], { allowFail: true });
  return true;
}

// ---------- cPanel ----------
async function importCpanel(top, opts, log) {
  const cpFiles = ls(path.join(top, 'cp'));
  const cpData = cpFiles.length ? parseKv(readIf(path.join(top, 'cp', cpFiles[0]))) : {};
  const oldUser = cpFiles[0] || (/(?:cpmove-|_)([a-z0-9]+)$/.exec(path.basename(top)) || [])[1];
  if (!oldUser) bad('Could not determine the cPanel username from the archive');
  const newUser = v.username(opts.username || oldUser);
  log(`cPanel account: ${oldUser}${newUser !== oldUser ? ` → ${newUser}` : ''}`);
  const main = parseYaml(readIf(path.join(top, 'userdata', 'main')));
  const mainDomain = v.domain(main.main_domain || cpData.DNS);
  const ud = (name) => parseYaml(readIf(path.join(top, 'userdata', name)));
  const mainUd = ud(mainDomain);
  const oldHome = mainUd.homedir || `/home/${oldUser}`;
  const newHome = accounts.home(newUser);
  const remap = (p) => (p && p.startsWith(oldHome) ? newHome + p.slice(oldHome.length) : p);
  const rename = (name) => (name === oldUser ? newUser : name.startsWith(`${oldUser}_`) ? `${newUser}_${name.slice(oldUser.length + 1)}` : name);
  const oldIp = mainUd.ip || cpData.IP;

  // 1. Account
  const pkg = (cpData.PLAN && db.prepare('SELECT * FROM packages WHERE lower(name) = lower(?)').get(cpData.PLAN)) || (opts.packageId && db.prepare('SELECT * FROM packages WHERE id = ?').get(opts.packageId));
  const shadow = (readIf(path.join(top, 'shadow')) || '').trim();
  const keepHash = !opts.password && /^\$[156]\$/.test(shadow) ? shadow : null;
  const password = opts.password || (keepHash ? null : randomPassword(14));
  let contact = null; try { contact = cpData.CONTACTEMAIL ? v.email(cpData.CONTACTEMAIL.split(',')[0]) : null; } catch (_) {}
  log(`Creating account ${newUser} (package: ${pkg ? pkg.name : 'none'})`);
  const user = await accounts.create({ username: newUser, password: password || randomPassword(20), passwordHash: keepHash || undefined, email: contact, packageId: pkg ? pkg.id : null, skipDomain: true });
  if (keepHash) log('Account password kept from cPanel (same login password as before).');
  else log(`Account password: ${password}`);

  // 2. Files
  await restoreHome(top, user, oldUser, log);

  // 3. Domains
  const created = [];
  const mk = async (input, label) => {
    try {
      const d = await domainsSvc.create(user, { htaccess: 1, skipSsl: true, skipDns: true, ...input });
      created.push(d); log(`Domain ${d.domain} (${label}) → ${d.doc_root || ''}`);
      return d;
    } catch (e) { log(`  WARNING: ${input.domain || input.subdomain}: ${e.message}`); return null; }
  };
  const mainD = await mk({ domain: mainDomain, kind: 'main', type: 'php', docRoot: remap(mainUd.documentroot) || `${newHome}/public_html`, phpVersion: mapPhp(mainUd.phpversion || main.phpversion) }, 'main');
  const addonSubs = new Set();
  for (const [addon, sub] of Object.entries(main.addon_domains || {})) {
    addonSubs.add(sub);
    const sud = ud(sub);
    await mk({ domain: addon, kind: 'addon', type: 'php', docRoot: remap(sud.documentroot) || `${newHome}/${addon}`, phpVersion: mapPhp(sud.phpversion) }, 'addon');
  }
  for (const sub of main.sub_domains || []) {
    if (addonSubs.has(sub)) continue;
    const parent = created.filter((d) => sub.endsWith('.' + d.domain)).sort((a, b) => b.domain.length - a.domain.length)[0];
    const sud = ud(sub);
    if (parent) await mk({ kind: 'sub', parentId: parent.id, subdomain: sub.slice(0, -(parent.domain.length + 1)), type: 'php', docRoot: remap(sud.documentroot), phpVersion: mapPhp(sud.phpversion) }, 'subdomain');
    else await mk({ domain: sub, kind: 'addon', type: 'php', docRoot: remap(sud.documentroot), phpVersion: mapPhp(sud.phpversion) }, 'subdomain as addon');
  }
  for (const parked of main.parked_domains || []) {
    if (mainD) await mk({ domain: parked, kind: 'alias', parentId: mainD.id }, 'alias');
  }
  for (const d of created) {
    const ht = await runAs(user.linux_user, 'grep', ['-rlE', '^\\s*php_(value|flag|admin_value)', '--include=.htaccess', d.doc_root || newHome], { allowFail: true, timeout: 60000 });
    if (ht.stdout.trim()) log(`  NOTE: ${d.domain}: .htaccess uses php_value/php_flag (mod_php only). Move those settings to MultiPHP INI Editor: ${ht.stdout.trim().split('\n')[0]}`);
  }

  // 4. Databases
  const imported = await importDatabases(top, user, rename, log);
  await importGrants(top, user, rename, imported, log);
  if (newUser !== oldUser && imported.some((i) => i.name !== i.oldName)) log('  NOTE: database names were renamed with the new username prefix — update your app config files.');

  // 5. Email accounts + forwarders
  const domainIds = new Map(db.prepare('SELECT id, domain FROM domains WHERE user_id = ?').all(user.id).map((d) => [d.domain, d.id]));
  for (const dom of ls(path.join(top, 'homedir', 'etc')).concat(ls(path.join(newHome, 'etc')))) {
    if (!domainIds.has(dom)) continue;
    const etc = fs.existsSync(path.join(newHome, 'etc', dom)) ? path.join(newHome, 'etc', dom) : path.join(top, 'homedir', 'etc', dom);
    const quotas = Object.fromEntries((readIf(path.join(etc, 'quota')) || '').split('\n').filter(Boolean).map((l) => l.split(':')).map(([u, b]) => [u, Math.round((+b || 0) / 1048576)]));
    for (const line of (readIf(path.join(etc, 'shadow')) || '').split('\n').filter(Boolean)) {
      const [local, hash] = line.split(':');
      if (!local || !hash || db.prepare('SELECT 1 FROM email_accounts WHERE domain_id = ? AND local = ?').get(domainIds.get(dom), local)) continue;
      db.prepare('INSERT INTO email_accounts (user_id, domain_id, local, password_hash, quota_mb) VALUES (?,?,?,?,?)').run(user.id, domainIds.get(dom), local, hash, quotas[local] || 0);
      log(`Email ${local}@${dom} (password kept)`);
    }
  }
  for (const dom of ls(path.join(top, 'va'))) {
    if (!domainIds.has(dom)) continue;
    for (const line of (readIf(path.join(top, 'va', dom)) || '').split('\n')) {
      const i = line.indexOf(':'); if (i < 0) continue;
      const src = line.slice(0, i).trim(); const dests = line.slice(i + 1).split(',').map((s) => s.trim()).filter((s) => /^[^@\s|:"]+@[^@\s]+\.[a-z]{2,}$/i.test(s));
      if (!dests.length) continue;
      const source = src === '*' ? '*' : src.split('@')[0].toLowerCase();
      db.prepare('INSERT INTO email_forwarders (user_id, domain_id, source, destination) VALUES (?,?,?,?)').run(user.id, domainIds.get(dom), source, dests.join(','));
      log(`Forwarder ${src} → ${dests.join(', ')}`);
    }
  }
  for (const d of created) if (d.kind !== 'sub') await importDkim(top, d.domain).then((ok) => ok && log(`DKIM key kept for ${d.domain}`)).catch(() => {});
  await email.sync();

  // 6. DNS zones
  for (const d of created.filter((x) => x.kind !== 'sub')) {
    const zt = readIf(path.join(top, 'dnszones', `${d.domain}.db`));
    let records = null;
    if (zt) {
      const ip = settings.get('server_ip');
      records = dns.parseZoneFile(zt, d.domain).filter((r) => r.type !== 'NS').map((r) => (r.type === 'A' && oldIp && r.value === oldIp ? { ...r, value: ip } : r));
      records.unshift({ name: '@', type: 'NS', value: settings.get('ns1') + '.' }, { name: '@', type: 'NS', value: settings.get('ns2') + '.' });
      const dk = email.dkimRecord(d.domain);
      if (dk) { records = records.filter((r) => r.name !== 'default._domainkey'); records.push({ name: 'default._domainkey', type: 'TXT', value: dk }); }
    }
    await dns.createZone(user, d.domain, records).then(() => log(`DNS zone ${d.domain}${zt ? ' (records imported, old IP replaced)' : ' (defaults)'}`)).catch((e) => log(`  DNS ${d.domain}: ${e.message}`));
    await dns.syncMailRecords(user, d).catch(() => {});
  }
  for (const d of created.filter((x) => x.kind === 'sub')) await dns.addHostRecords(user, d.domain).catch(() => {});

  // 7. Cron
  const cronText = readIf(path.join(top, 'cron', oldUser)) || '';
  for (const line of cronText.split('\n')) {
    const l = line.trim();
    if (!l || l.startsWith('#')) continue;
    if (/^MAILTO=/.test(l)) { const e = l.slice(7).replace(/"/g, ''); if (e) { try { db.prepare('UPDATE users SET cron_email = ? WHERE id = ?').run(v.email(e), user.id); } catch (_) {} } continue; }
    if (/^[A-Z_]+=/.test(l)) continue;
    const m = /^(@\w+|(?:\S+\s+){4}\S+)\s+(.+)$/.exec(l);
    if (!m) continue;
    try {
      db.prepare('INSERT INTO cron_jobs (user_id, schedule, command, label) VALUES (?,?,?,?)').run(user.id, cron.validateSchedule(m[1]), m[2].split(oldHome).join(newHome), 'Imported from cPanel');
      log(`Cron: ${m[1]} ${m[2].slice(0, 80)}`);
    } catch (e) { log(`  Cron skipped (${e.message}): ${l.slice(0, 80)}`); }
  }
  await cron.sync(user.id);

  // 8. SSL certificates
  for (const d of created.filter((x) => x.kind !== 'alias')) {
    let pem = readIf(path.join(top, 'apache_tls', d.domain));
    if (!pem) { const c = readIf(path.join(top, 'sslcerts', `${d.domain}.crt`)); const k = ls(path.join(top, 'sslkeys')).map((f) => readIf(path.join(top, 'sslkeys', f))).find(Boolean); if (c && k) pem = c + '\n' + k; }
    if (!pem) continue;
    try { await ssl.installCustom(db.prepare('SELECT * FROM domains WHERE id = ?').get(d.id), { cert: pem, key: pem }); log(`SSL certificate installed for ${d.domain}`); }
    catch (e) { log(`  SSL for ${d.domain} not imported (${e.message}) — AutoSSL will issue a new one.`); }
  }

  // 9. FTP accounts
  for (const line of (readIf(path.join(top, 'proftpdpasswd')) || '').split('\n').filter(Boolean)) {
    const f = line.split(':');
    if (f.length < 6 || f[0] === oldUser || !f[0].includes('@') || !/^\$[156]\$/.test(f[1])) continue;
    const login = f[0].toLowerCase();
    if (db.prepare('SELECT 1 FROM ftp_accounts WHERE login = ?').get(login)) continue;
    db.prepare('INSERT INTO ftp_accounts (user_id, login, password_hash, dir, quota_mb) VALUES (?,?,?,?,0)').run(user.id, login, f[1], remap(f[5]) || newHome);
    log(`FTP account ${login} (password kept)`);
  }
  await ftp.sync();

  await web.rebuildUser(user.id);
  if (settings.bool('autossl')) for (const d of created.filter((x) => x.kind !== 'alias')) {
    const row = db.prepare('SELECT ssl FROM domains WHERE id = ?').get(d.id);
    if (row && !row.ssl) ssl.queueIssue(user, d.id, { quiet: true });
  }
  log(`Import of ${newUser} complete: ${created.length} domains, ${imported.length} databases.`);
  return user;
}

// ---------- MonoPanel native (backup restore / server-to-server move) ----------
async function importNative(top, opts, log) {
  const meta = JSON.parse(fs.readFileSync(path.join(top, 'mp.json'), 'utf8'));
  const parts = opts.parts || { home: true, databases: true, email: true, dns: true, cron: true, domains: true };
  let user = opts.restoreInto;
  const oldUser = meta.account.username;
  if (!user) {
    const newUser = v.username(opts.username || oldUser);
    const pkg = db.prepare('SELECT * FROM packages WHERE name = ?').get(meta.account.package) || (opts.packageId && db.prepare('SELECT * FROM packages WHERE id = ?').get(opts.packageId));
    log(`Creating account ${newUser}`);
    user = await accounts.create({ username: newUser, password: opts.password || randomPassword(20), passwordHash: opts.password ? undefined : meta.account.password_hash, email: meta.account.email, packageId: pkg ? pkg.id : null, skipDomain: true });
  } else log(`Restoring into existing account ${user.username}`);
  const newUser = user.linux_user;
  const oldHome = `${config.homeBase}/${oldUser}`, newHome = accounts.home(newUser);
  const remap = (p) => (p && p.startsWith(oldHome) ? newHome + p.slice(oldHome.length) : p);
  const rename = (n) => (n === oldUser ? newUser : n.startsWith(`${oldUser}_`) ? `${newUser}_${n.slice(oldUser.length + 1)}` : n);

  if (parts.home !== false) await restoreHome(top, user, oldUser, log);

  if (parts.domains !== false) {
    const byOldId = new Map();
    const order = { main: 0, addon: 1, sub: 2, alias: 3 };
    for (const d of [...meta.domains].sort((a, b) => order[a.kind] - order[b.kind])) {
      const existing = domainsSvc.byName(d.domain);
      if (existing) { if (existing.user_id === user.id) byOldId.set(d._id, existing.id); else log(`  ${d.domain} exists on another account — skipped`); continue; }
      try {
        const input = { domain: d.domain, kind: d.kind, type: d.type, docRoot: remap(d.doc_root), phpVersion: mapPhp(d.php_version), htaccess: d.htaccess, www: d.www,
          proxyTarget: d.proxy_target, redirectUrl: d.redirect_url, redirectCode: d.redirect_code, redirectKeepPath: d.redirect_keep_path, appCmd: d.app_cmd, skipSsl: true, skipDns: true };
        if (d.kind === 'alias' || d.kind === 'sub') {
          const pid = byOldId.get(d.parent_id);
          if (!pid) { input.kind = d.kind === 'sub' ? 'addon' : 'addon'; }
          else if (d.kind === 'alias') input.parentId = pid;
          else { const p = db.prepare('SELECT domain FROM domains WHERE id = ?').get(pid); input.parentId = pid; input.subdomain = d.domain.slice(0, -(p.domain.length + 1)); }
        }
        if (d.type === 'vps') { input.type = 'php'; log(`  ${d.domain} pointed to a VPS — restored as PHP site; re-link it in Domains`); }
        const nd = await domainsSvc.create(user, input);
        byOldId.set(d._id, nd.id);
        db.prepare(`UPDATE domains SET app_env = ?, laravel_queue = ?, laravel_scheduler = ?, git_repo = ?, git_branch = ?, git_script = ?, mail_routing = ?, force_https = 0 WHERE id = ?`)
          .run(d.app_env || '{}', d.laravel_queue || 0, d.laravel_scheduler || 0, d.git_repo, d.git_branch, d.git_script, d.mail_routing || 'local', nd.id);
        log(`Domain ${d.domain}`);
      } catch (e) { log(`  WARNING ${d.domain}: ${e.message}`); }
    }
    const idOf = (domain) => (db.prepare('SELECT id FROM domains WHERE domain = ? AND user_id = ?').get(domain, user.id) || {}).id;
    for (const r of meta.redirects || []) {
      const id = idOf(r.domain);
      if (id && !db.prepare('SELECT 1 FROM redirects WHERE domain_id = ? AND path = ?').get(id, r.path)) db.prepare('INSERT INTO redirects (domain_id, path, target, code) VALUES (?,?,?,?)').run(id, r.path, r.target, r.code);
    }
    for (const p of meta.dirPrivacy || []) {
      const id = idOf(p.domain);
      if (!id || db.prepare('SELECT 1 FROM dir_privacy WHERE domain_id = ? AND path = ?').get(id, p.path)) continue;
      const pid = db.prepare('INSERT INTO dir_privacy (domain_id, path, label, users) VALUES (?,?,?,?)').run(id, p.path, p.label, p.users).lastInsertRowid;
      await web.writeHtpasswd(db.prepare('SELECT * FROM dir_privacy WHERE id = ?').get(pid));
    }
    for (const b of meta.ipBlocks || []) if (!db.prepare('SELECT 1 FROM ip_blocks WHERE user_id = ? AND ip = ?').get(user.id, b.ip)) db.prepare('INSERT INTO ip_blocks (user_id, ip) VALUES (?,?)').run(user.id, b.ip);
    for (const k of meta.sshKeys || []) if (!db.prepare('SELECT 1 FROM ssh_keys WHERE user_id = ? AND key = ?').get(user.id, k.key)) db.prepare('INSERT INTO ssh_keys (user_id, name, key) VALUES (?,?,?)').run(user.id, k.name, k.key);
  }

  if (parts.databases !== false) {
    const imported = await importDatabases(top, user, rename, log, { replace: !!opts.restoreInto });
    for (const u of meta.dbUsers || []) {
      const name = rename(u.name);
      if (!db.prepare('SELECT 1 FROM db_users WHERE name = ?').get(name)) {
        if (u.hash) await dbs.createUserWithHash(user, name, u.hash).catch((e) => log(`  ${name}: ${e.message}`));
        else { const pw = randomPassword(18); await dbs.createUser(user, name, pw).catch(() => {}); log(`  DB user ${name} NEW PASSWORD: ${pw}`); }
      }
      for (const g of u.grants) {
        const m = /GRANT\s+(.+?)\s+ON\s+`([^`]+)`\.\*/i.exec(g);
        if (!m) continue;
        const dbName = rename(m[2].replace(/\\_/g, '_'));
        if (!imported.some((i) => i.name === dbName) && !db.prepare('SELECT 1 FROM databases WHERE name = ? AND user_id = ?').get(dbName, user.id)) continue;
        const privs = /ALL PRIVILEGES/.test(m[1]) ? ['ALL'] : m[1].split(',').map((p) => p.trim()).filter((p) => dbs.PRIVS.includes(p));
        await dbs.grant(user, name, dbName, privs).catch((e) => log(`  grant ${name}: ${e.message}`));
      }
    }
  }

  if (parts.email !== false) {
    for (const e of meta.emails || []) {
      const d = db.prepare('SELECT id FROM domains WHERE domain = ? AND user_id = ?').get(e.domain, user.id);
      if (!d) continue;
      db.prepare(`INSERT INTO email_accounts (user_id, domain_id, local, password_hash, quota_mb) VALUES (?,?,?,?,?)
        ON CONFLICT(domain_id, local) DO UPDATE SET password_hash = excluded.password_hash, quota_mb = excluded.quota_mb`).run(user.id, d.id, e.local, e.password_hash, e.quota_mb);
    }
    if (!opts.restoreInto) for (const f of meta.forwarders || []) {
      const d = db.prepare('SELECT id FROM domains WHERE domain = ? AND user_id = ?').get(f.domain, user.id);
      if (d) db.prepare('INSERT INTO email_forwarders (user_id, domain_id, source, destination) VALUES (?,?,?,?)').run(user.id, d.id, f.source, f.destination);
    }
    if (!opts.restoreInto) for (const f of meta.ftp || []) {
      if (!db.prepare('SELECT 1 FROM ftp_accounts WHERE login = ?').get(f.login)) db.prepare('INSERT INTO ftp_accounts (user_id, login, password_hash, dir, quota_mb) VALUES (?,?,?,?,?)').run(user.id, f.login, f.password_hash, remap(f.dir), f.quota_mb);
    }
    await email.sync(); await ftp.sync();
    log(`Email accounts restored: ${(meta.emails || []).length}`);
  }

  if (parts.dns !== false) {
    const ip = settings.get('server_ip');
    for (const z of meta.zones || []) {
      if (!db.prepare('SELECT 1 FROM domains WHERE domain = ? AND user_id = ?').get(z.zone, user.id)) continue;
      const existing = db.prepare('SELECT * FROM dns_zones WHERE zone = ?').get(z.zone);
      if (existing) { if (existing.user_id !== user.id) continue; await dns.deleteZone(z.zone); }
      const records = opts.restoreInto ? z.records : z.records.map((r) => (r.type === 'A' && r.value !== ip && /^\d/.test(r.value) && r.name !== '@' ? r : r.type === 'A' ? { ...r, value: ip } : r));
      await dns.createZone(user, z.zone, records).catch((e) => log(`  DNS ${z.zone}: ${e.message}`));
    }
  }

  if (parts.cron !== false && !opts.restoreInto) {
    for (const j of meta.cron || []) db.prepare('INSERT INTO cron_jobs (user_id, schedule, command, enabled, label) VALUES (?,?,?,?,?)').run(user.id, j.schedule, j.command.split(oldHome).join(newHome), j.enabled, j.label);
  }
  await cron.sync(user.id);
  await web.rebuildUser(user.id);
  await require('./apps').syncUser(user.id);
  log('Restore complete.');
  return user;
}

// ---------- Remote cPanel / WHM transfer ----------
function cpApi({ host, port, authHeader, insecure }, pathAndQuery) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host, port, path: pathAndQuery, method: 'GET', headers: { Authorization: authHeader }, rejectUnauthorized: !insecure, timeout: 60000 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; if (body.length > 20e6) req.destroy(); });
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error('The remote server rejected the API token (check username and token)'));
        try { resolve(JSON.parse(body)); } catch (_) { reject(new Error(`Unexpected response from ${host} (HTTP ${res.statusCode})`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Connection timed out')));
    req.on('error', (e) => reject(new Error(`${host}: ${e.message}`)));
    req.end();
  });
}
function remoteConn(r) {
  const host = v.hostname(r.host);
  const kind = r.kind === 'cpanel' ? 'cpanel' : 'whm';
  const user = String(r.username || '').trim();
  const token = String(r.token || '').trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(user) || !/^[A-Za-z0-9]+$/.test(token)) bad('Enter the remote username and API token');
  return { host, kind, port: kind === 'whm' ? 2087 : 2083, user, authHeader: `${kind} ${user}:${token}`, insecure: !!r.insecure };
}

async function listRemoteAccounts(r) {
  const c = remoteConn(r);
  if (c.kind === 'cpanel') return [{ user: c.user, domain: '', plan: '' }];
  const res = await cpApi(c, '/json-api/listaccts?api.version=1');
  if (!res.metadata || res.metadata.result !== 1) throw new Error(res.metadata ? res.metadata.reason : 'listaccts failed');
  return (res.data.acct || []).map((a) => ({ user: a.user, domain: a.domain, plan: a.plan, disk: a.diskused, suspended: !!a.suspended, email: a.email }));
}

async function transferOne(c, cpUser, opts, adminId, log) {
  const id = randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, 'x');
  const login = `mpimport_${id}`;
  const password = randomPassword(20).replace(/[^A-Za-z0-9]/g, 'x');
  const dir = path.join(config.incomingDir, id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ids = await ftp.importUserIds();
  if (!DRY) fs.chownSync(dir, ids.uid, ids.gid);
  await ftp.createTemp(adminId, login, password, dir);
  try {
    const params = new URLSearchParams({ variant: 'passive', username: login, password, host: settings.get('server_ip'), port: '21', directory: '/' });
    const url = c.kind === 'whm'
      ? `/json-api/uapi_cpanel?api.version=1&cpanel.user=${encodeURIComponent(cpUser)}&cpanel.module=Backup&cpanel.function=fullbackup_to_ftp&${params}`
      : `/execute/Backup/fullbackup_to_ftp?${params}`;
    log(`[${cpUser}] Asking ${c.host} to generate a full backup and upload it here by FTP…`);
    const res = await cpApi(c, url);
    const inner = c.kind === 'whm' ? (res.data && res.data.uapi) || res.result || res : res;
    if ((inner.status !== undefined && inner.status !== 1) || (res.metadata && res.metadata.result === 0)) {
      throw new Error(`Remote backup failed: ${(inner.errors || []).join(' ') || (res.metadata && res.metadata.reason) || 'unknown error'}`);
    }
    log(`[${cpUser}] Backup started on the remote server. Waiting for the upload (large accounts can take a while)…`);
    let lastSize = -1, stable = 0, file = null;
    const deadline = Date.now() + 8 * 3600000;
    while (Date.now() < deadline) {
      await sleep(15000);
      const f = ls(dir).find((n) => /\.tar(\.gz)?$/.test(n));
      if (!f) continue;
      const size = fs.statSync(path.join(dir, f)).size;
      if (size === lastSize && size > 0) stable++; else { stable = 0; log(`[${cpUser}] Receiving ${f}: ${(size / 1048576).toFixed(1)} MB`); }
      lastSize = size;
      if (stable >= 4) {
        const t = await run('gzip', ['-t', path.join(dir, f)], { allowFail: true, timeout: 3600000 });
        if (t.code === 0) { file = path.join(dir, f); break; }
        stable = 0;
      }
    }
    if (!file) throw new Error('Timed out waiting for the backup upload. Check that FTP (port 21 and passive ports 30000-30100) is open on this server.');
    await ftp.removeTemp(login);
    log(`[${cpUser}] Backup received. Importing…`);
    await importArchive(file, { ...opts, username: opts.renames && opts.renames[cpUser] }, log);
  } finally {
    await ftp.removeTemp(login).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function queueRemoteTransfer(admin, r) {
  const c = remoteConn(r);
  const users = (Array.isArray(r.accounts) ? r.accounts : [c.user]).map((u) => String(u).trim()).filter((u) => /^[a-z0-9]+$/i.test(u));
  if (!users.length) bad('Select at least one account to transfer');
  return users.map((cpUser) => jobs.create({ userId: null, type: 'import', title: `cPanel transfer: ${cpUser}@${c.host}` },
    ({ log }) => transferOne(c, cpUser, { packageId: r.packageId, renames: r.renames }, admin.id, log)));
}

function queueImportFile(file, opts) {
  return jobs.create({ userId: null, type: 'import', title: `Import: ${path.basename(file)}` }, async ({ log }) => {
    try { await importArchive(file, opts, log); }
    finally { if (opts.deleteAfter) fs.rm(file, { force: true }, () => {}); }
  });
}

function queueImportUrl(url, opts) {
  url = v.url(url);
  return jobs.create({ userId: null, type: 'import', title: `Import from URL` }, async ({ log }) => {
    const name = path.basename(new URL(url).pathname).replace(/[^A-Za-z0-9._-]/g, '_') || 'backup.tar.gz';
    const file = path.join(config.importDir, `${Date.now()}-${name}`);
    log(`Downloading ${url}`);
    await run('curl', ['-fL', '--retry', '3', '-o', file, url], { timeout: 8 * 3600000 });
    try { await importArchive(file, opts, log); } finally { fs.rm(file, { force: true }, () => {}); }
  });
}

module.exports = { importArchive, listRemoteAccounts, queueRemoteTransfer, queueImportFile, queueImportUrl, parseYaml };
