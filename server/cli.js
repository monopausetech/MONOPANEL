'use strict';
// MonoPanel CLI — run as root on the server.
//   npm run admin -- create-admin <username> <password>
//   npm run admin -- reset-password <username> <password>
//   npm run admin -- disable-2fa <username>
//   npm run admin -- set <setting> <value>
//   npm run admin -- rebuild
//   npm run admin -- provision <setup.json> [result.json]   (setup.bat / one-click scripts: see provision() below)
//   npm run admin -- records <domain>          DNS records to add at an outside DNS host (e.g. Cloudflare)
process.env.MP_CLI = '1';   // tells shared modules they run beside a live panel, not as the panel
const db = require('./db');
const auth = require('./lib/auth');
const settings = require('./lib/settings');

// Stream a background job's log to the console until it finishes; returns 'success' or 'failed'.
async function waitJob(id, indent = '    ') {
  const jobs = require('./lib/jobs');
  let off = 0;
  const flush = () => {
    const r = jobs.readLog(id, off);
    if (r.log) { process.stdout.write(r.log.replace(/^(?=.)/gm, indent)); off = r.size; }
  };
  for (;;) {
    flush();
    const j = jobs.get(id);
    if (j && (j.status === 'success' || j.status === 'failed')) { flush(); return j.status; }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

// Create everything described in a setup file (idempotent: existing items are skipped, so it is safe to re-run).
// { panel: { ns1, ns2, default_ui, accent_color }, relay: { host, port, user, pass },
//   packages: [{ name, disk_mb, bandwidth_mb, max_domains, max_dbs, max_emails, max_ftp, max_vps, vps_cpu, vps_ram_mb, vps_disk_gb, shell }],
//   accounts: [{ username, password, email, domain, package, mailboxes: [{ local, password, quotaMb }],
//                databases: [{ name, user, password }],
//                vps: [{ name, template, image, cpu, ramMb, diskGb }],          built now (waits, shows progress)
//                usage_paths: ['/var/www/app'],   extra folders counted in the account's disk use
//                sites: [{ domain, type: 'vps', vps: '<vps name>', port: 80, create: true }] }],
//                       point a domain at a VPS (create: add the domain to the account first if it is not there)
//                or { domain, type: 'redirect', to: 'https://main.example', create: true }   301 to another address
//                or { domain, type: 'proxy', to: 'http://127.0.0.1:8095', create: true }      served by a local app
//   mailboxes may name a domain of the account: { local, password, domain }
//   ssl: { hostname: true, domains: ['example.com'] } }                        issue certificates now
// The optional result file gets VPS names, SSH ports, root passwords and SSL results (root-only).
async function provision(file, resultFile) {
  if (!file) throw new Error('Usage: provision <file.json> [result.json]');
  const jobs = require('./lib/jobs');
  const vpsSvc = require('./services/vps');
  const domainsSvc = require('./services/domains');
  const sslSvc = require('./services/ssl');
  const result = { accounts: {}, vps: {}, sites: {}, ssl: {}, hostnameSsl: null };
  const spec = JSON.parse(require('fs').readFileSync(file, 'utf8'));
  const accounts = require('./services/accounts');
  const email = require('./services/email');
  const dbs = require('./services/databases');
  const out = [];
  const say = (m) => { console.log(m); out.push(m); };
  const step = async (label, fn) => { try { const r = await fn(); say(`  ✔ ${label}${r ? ` — ${r}` : ''}`); return true; } catch (e) { say(`  ! ${label}: ${e.message}`); return false; } };
  const PKG_COLS = ['disk_mb', 'bandwidth_mb', 'max_domains', 'max_dbs', 'max_emails', 'max_ftp', 'max_vps', 'vps_cpu', 'vps_ram_mb', 'vps_disk_gb', 'shell'];
  for (const pk of spec.packages || []) {
    const name = String(pk.name || '').trim();
    if (!name) continue;
    const cols = PKG_COLS.filter((c) => pk[c] !== undefined && Number.isFinite(+pk[c]));
    const row = db.prepare('SELECT id FROM packages WHERE lower(name) = lower(?)').get(name);
    if (row) {
      if (cols.length) db.prepare(`UPDATE packages SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => +pk[c]), row.id);
      say(`  ✔ Package ${name} updated`);
    } else {
      db.prepare(`INSERT INTO packages (name${cols.map((c) => `, ${c}`).join('')}) VALUES (?${cols.map(() => ', ?').join('')})`).run(name, ...cols.map((c) => +pk[c]));
      say(`  ✔ Package ${name} created`);
    }
  }
  const p = spec.panel || {};
  for (const k of ['ns1', 'ns2', 'default_ui', 'accent_color']) if (p[k]) { settings.set(k, String(p[k])); say(`  ✔ ${k} = ${p[k]}`); }
  if (p.ns1 || p.ns2) await step('DNS zones updated for the new nameservers', async () => { await require('./services/dns').rewriteAll(); });
  const relay = spec.relay || {};
  if (relay.host) {
    await step(`Outgoing mail relay ${relay.host}:${relay.port || 587}`, async () => {
      settings.set('mail_relay_host', String(relay.host)); settings.set('mail_relay_port', String(relay.port || 587));
      settings.set('mail_relay_user', String(relay.user || '')); if (relay.pass) settings.set('mail_relay_pass', String(relay.pass));
      await email.applyRelay();
    });
  }
  for (const a of spec.accounts || []) {
    const username = String(a.username || '').toLowerCase();
    let user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (user) say(`  • Account ${username} already exists — kept`);
    else {
      const pkg = a.package ? db.prepare('SELECT id FROM packages WHERE lower(name) = lower(?)').get(String(a.package)) : null;
      const okAcc = await step(`Hosting account ${username}${a.domain ? ` (${a.domain})` : ''}`, async () => {
        await accounts.create({ username, password: a.password, email: a.email || undefined, packageId: pkg ? pkg.id : undefined, domain: a.domain || undefined });
      });
      if (!okAcc) continue;
      user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
      await jobs.idle();   // let the automatic SSL attempt for the new domain finish (certbot allows one run at a time)
    }
    result.accounts[username] = { domain: a.domain || null };
    if (Array.isArray(a.usage_paths)) accounts.setUsagePaths(user.id, a.usage_paths);
    const main = db.prepare(`SELECT * FROM domains WHERE user_id = ? AND kind = 'main'`).get(user.id);
    const laterBoxes = [];
    // A mailbox on the account's main domain, or on the domain it names (m.domain).
    const mailbox = async (m) => {
      const md = m.domain ? db.prepare('SELECT * FROM domains WHERE domain = ? AND user_id = ?').get(String(m.domain).toLowerCase(), user.id) : main;
      if (!md) { say(`  ! Mailbox ${m.local}@${m.domain || '?'}: that domain is not in ${username}`); return; }
      const exists = db.prepare('SELECT 1 FROM email_accounts WHERE domain_id = ? AND local = ?').get(md.id, String(m.local).toLowerCase());
      if (exists) { say(`  • Mailbox ${m.local}@${md.domain} already exists — kept`); return; }
      await step(`Mailbox ${m.local}@${md.domain}`, () => email.create(user, { domainId: md.id, local: m.local, password: m.password, quotaMb: m.quotaMb || 0 }).then(() => ''));
    };
    for (const m of a.mailboxes || []) {
      if (m.domain && !db.prepare('SELECT 1 FROM domains WHERE domain = ? AND user_id = ?').get(String(m.domain).toLowerCase(), user.id)) { laterBoxes.push(m); continue; }
      await mailbox(m);
    }
    for (const d of a.databases || []) {
      let dbName = `${user.username}_${d.name}`, dbUser = d.user ? `${user.username}_${d.user}` : null;
      if (db.prepare('SELECT 1 FROM databases WHERE name = ?').get(dbName)) say(`  • Database ${dbName} already exists — kept`);
      else if (!(await step(`Database ${dbName}`, async () => { dbName = await dbs.createDatabase(user, d.name); }))) dbName = null;
      if (dbUser && d.password) {
        if (db.prepare('SELECT 1 FROM db_users WHERE name = ?').get(dbUser)) say(`  • Database user ${dbUser} already exists — kept`);
        else if (!(await step(`Database user ${dbUser}`, async () => { dbUser = await dbs.createUser(user, d.user, d.password); }))) dbUser = null;
        if (dbName && dbUser) await step(`All privileges for ${dbUser} on ${dbName}`, () => dbs.grant(user, dbUser, dbName, ['ALL']).then(() => ''));
      }
    }
    for (const vs of a.vps || []) {
      const label = String(vs.name || '').toLowerCase();
      const name = `${user.linux_user}-${label}`.slice(0, 60);
      let row = db.prepare('SELECT * FROM vps WHERE name = ?').get(name);
      if (row && row.status !== 'ready') {
        const mapped = db.prepare('SELECT COUNT(*) n FROM domains WHERE vps_id = ?').get(row.id).n;
        if (mapped) { say(`  ! VPS ${name} is "${row.status}" and has domains pointing at it — fix it in the panel`); result.vps[label] = { name, error: row.status }; continue; }
        say(`  • VPS ${name} was left "${row.status}" by an earlier run — building it again`);
        await vpsSvc.destroy(row);
        row = null;
      }
      if (row) {
        say(`  • VPS ${name} already exists — kept`);
        result.vps[label] = { name, id: row.id, sshPort: row.ssh_port, existing: true };
        continue;
      }
      say(`  … Building VPS ${name}: ${vs.cpu || 1} CPU, ${vs.ramMb || 1024} MB RAM, ${vs.diskGb || 10} GB disk (5-15 minutes)`);
      let r;
      try {
        r = await vpsSvc.create(user, { name: label, template: vs.template, image: vs.image, cpu: vs.cpu, ramMb: vs.ramMb, diskGb: vs.diskGb });
      } catch (e) { say(`  ! VPS ${name}: ${e.message}`); result.vps[label] = { name, error: e.message }; continue; }
      const st = await waitJob(r.jobId);
      row = db.prepare('SELECT * FROM vps WHERE id = ?').get(r.id);
      if (st !== 'success' || !row || row.status !== 'ready') {
        const err = (jobs.get(r.jobId) || {}).error || 'build failed';
        say(`  ! VPS ${name} could not be built: ${err}`);
        result.vps[label] = { name, error: err };
        continue;
      }
      say(`  ✔ VPS ${name} ready — SSH port ${row.ssh_port}`);
      result.vps[label] = { name, id: row.id, sshPort: row.ssh_port, rootPassword: r.rootPassword };
    }
    for (const site of a.sites || []) {
      const dname = String(site.domain || '').toLowerCase();
      if (site.type === 'redirect' || site.type === 'proxy') {
        // redirect: a second name for a site — the domain (and www) answers with a 301 to `to`, keeping the path
        // proxy: the domain is served by an app listening at `to` (e.g. http://127.0.0.1:8095), with SSL here
        const to = String(site.to || '').trim();
        const d = db.prepare('SELECT * FROM domains WHERE domain = ? AND user_id = ?').get(dname, user.id);
        const fields = site.type === 'redirect' ? { type: 'redirect', redirectUrl: to, redirectCode: 301, redirectKeepPath: true } : { type: 'proxy', proxyTarget: to };
        const verb = site.type === 'redirect' ? 'redirecting to' : 'served by';
        const current = site.type === 'redirect' ? d && d.redirect_url : d && d.proxy_target;
        let okR;
        if (!d) {
          if (!site.create) { say(`  ! ${dname} is not a domain of ${username}`); result.sites[dname] = 'missing'; continue; }
          if (db.prepare('SELECT 1 FROM domains WHERE domain = ?').get(dname)) { say(`  ! ${dname} already belongs to another account on this server`); result.sites[dname] = 'taken'; continue; }
          okR = await step(`Domain ${dname} added to ${username}, ${verb} ${to}`, () => domainsSvc.create(user, { domain: dname, kind: 'addon', ...fields }).then(() => ''));
        } else if (d.type === site.type && String(current || '').replace(/\/$/, '') === to.replace(/\/$/, '')) {
          say(`  • ${dname} already ${verb} ${to}`); okR = true;
        } else {
          okR = await step(`${dname} now ${verb} ${to}`, () => domainsSvc.update(user, d, fields).then(() => ''));
        }
        result.sites[dname] = okR ? 'ok' : 'failed';
        continue;
      }
      if (site.type !== 'vps') continue;
      const d = db.prepare('SELECT * FROM domains WHERE domain = ? AND user_id = ?').get(dname, user.id);
      const vrow = db.prepare('SELECT * FROM vps WHERE name = ?').get(`${user.linux_user}-${String(site.vps || '').toLowerCase()}`);
      if (!vrow || vrow.status !== 'ready') { say(`  ! ${dname}: VPS ${site.vps} is not ready, so the domain was not pointed at it`); result.sites[dname] = 'vps not ready'; continue; }
      const port = +site.port || 80;
      if (!d) {
        if (!site.create) { say(`  ! ${dname} is not a domain of ${username}`); result.sites[dname] = 'missing'; continue; }
        if (db.prepare('SELECT 1 FROM domains WHERE domain = ?').get(dname)) { say(`  ! ${dname} already belongs to another account on this server`); result.sites[dname] = 'taken'; continue; }
        const okNew = await step(`Domain ${dname} added to ${username}, pointing to VPS ${vrow.name} (port ${port})`,
          () => domainsSvc.create(user, { domain: dname, kind: 'addon', type: 'vps', vpsId: vrow.id, vpsPort: port }).then(() => ''));
        result.sites[dname] = okNew ? 'ok' : 'failed';
        continue;
      }
      if (d.type === 'vps' && d.vps_id === vrow.id && d.vps_port === port && d.local_port) { say(`  • ${dname} already points to VPS ${vrow.name}`); result.sites[dname] = 'ok'; continue; }
      const okSite = await step(`${dname} → VPS ${vrow.name} (port ${port})`, () => domainsSvc.update(user, d, { type: 'vps', vpsId: vrow.id, vpsPort: port }).then(() => ''));
      result.sites[dname] = okSite ? 'ok' : 'failed';
    }
    for (const m of laterBoxes) await mailbox(m);
  }
  const sslSpec = spec.ssl || {};
  await jobs.idle();
  try { await accounts.refreshUsage(); } catch (_) {}   // the account list shows real disk use right away
  if (sslSpec.hostname) {
    const host = settings.get('hostname');
    if (require('fs').existsSync('/etc/letsencrypt/live/monopanel-hostname/fullchain.pem')) {
      say(`  • SSL for ${host} already installed`); result.hostnameSsl = 'ok';
    } else {
      try { await sslSvc.issueHostname((m) => console.log(`    ${m}`)); say(`  ✔ SSL for ${host} (panel, mail, FTP)`); result.hostnameSsl = 'ok'; }
      catch (e) { say(`  ! SSL for ${host}: ${e.message}`); result.hostnameSsl = e.message; }
    }
  }
  for (const name of sslSpec.domains || []) {
    const d = db.prepare('SELECT * FROM domains WHERE domain = ?').get(String(name).toLowerCase());
    if (!d) { result.ssl[name] = 'domain missing'; continue; }
    if (d.ssl) { say(`  • SSL for ${name} already installed`); result.ssl[name] = 'ok'; continue; }
    try { await sslSvc.issue(d.id, (m) => console.log(`    ${m}`)); say(`  ✔ SSL for ${name}`); result.ssl[name] = 'ok'; }
    catch (e) { say(`  ! SSL for ${name}: ${e.message}`); result.ssl[name] = e.message; }
  }
  if (resultFile) require('fs').writeFileSync(resultFile, JSON.stringify(result, null, 2), { mode: 0o600 });
  return out;
}

// DNS records for a domain hosted here, for adding at an outside DNS host such as Cloudflare.
function records(domain) {
  if (!domain) throw new Error('Usage: records <domain>');
  domain = String(domain).toLowerCase();
  if (!db.prepare('SELECT 1 FROM domains WHERE domain = ?').get(domain)) throw new Error(`${domain} is not hosted on this server`);
  const ns = [settings.get('ns1'), settings.get('ns2')];
  const fq = (n) => (n === '@' ? domain : `${n}.${domain}`);
  const strip = (val) => String(val).replace(/\.$/, '');
  const rows = require('./services/dns').defaultRecords(domain)
    .filter((r) => r.type !== 'NS' && !(r.type === 'A' && ns.includes(fq(r.name))))
    .map((r) => {
      const name = fq(r.name);
      const web = (r.type === 'A' || r.type === 'CNAME') && (r.name === '@' || r.name === 'www');
      const proxy = r.type === 'A' || r.type === 'CNAME' ? (web ? 'DNS only (may proxy after SSL works)' : 'DNS only') : '';
      return { type: r.type, name, content: strip(r.value), priority: r.priority, proxy };
    });
  for (const r of rows) {
    console.log(`  ${r.type.padEnd(6)} ${r.name.padEnd(34)} ${r.type === 'MX' ? `${r.content}  (priority ${r.priority || 0})` : r.content}${r.proxy ? `   [${r.proxy}]` : ''}`);
  }
}

(async () => {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'create-admin') {
      if (!a || !b || b.length < 10) throw new Error('Usage: create-admin <username> <password (10+ chars)>');
      const u = a.toLowerCase();
      if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(u)) throw new Error('User exists');
      db.prepare(`INSERT INTO users (username, password_hash, role) VALUES (?,?, 'admin')`).run(u, await auth.hashPassword(b));
      console.log(`Admin "${u}" created.`);
    } else if (cmd === 'reset-password') {
      const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(a).toLowerCase());
      if (!user || !b) throw new Error('Usage: reset-password <username> <password>');
      if (user.role === 'user') await require('./services/accounts').setPassword(user, b);
      else db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await auth.hashPassword(b), user.id);
      console.log('Password updated.');
    } else if (cmd === 'disable-2fa') {
      db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE username = ?').run(String(a).toLowerCase());
      console.log('2FA disabled.');
    } else if (cmd === 'set') {
      if (!a) throw new Error('Usage: set <key> <value>');
      settings.set(a, b || ''); console.log(`${a} = ${b || ''}`);
    } else if (cmd === 'get') {
      console.log(a ? settings.get(a) : settings.all());
    } else if (cmd === 'rebuild') {
      await require('./services/webserver').ensureGlobal();
      for (const u of db.prepare(`SELECT id FROM users WHERE role = 'user'`).all()) await require('./services/webserver').rebuildUser(u.id);
      await require('./services/email').sync();
      await require('./services/dns').rewriteAll();
      await require('./services/ftp').sync();
      console.log('Rebuilt web, mail, DNS and FTP configuration.');
    } else if (cmd === 'provision') {
      await provision(a, b);
    } else if (cmd === 'records') {
      records(a);
    } else if (cmd === 'zonefile') {
      // zonefile <domain> [--bind]: the zone as a file for Cloudflare's "Import DNS records" (or plain BIND)
      const z = db.prepare('SELECT id FROM dns_zones WHERE zone = ?').get(String(a || '').toLowerCase());
      if (!z) throw new Error(`No DNS zone for ${a} on this server`);
      process.stdout.write(require('./services/dns').exportZone({ role: 'admin' }, z.id, { format: b === '--bind' ? 'bind' : 'cloudflare' }).text);
    } else if (cmd === 'siteroot') {
      // siteroot <domain> [--apply]: find where a site's home page really is (fixes "403 Forbidden") and point the domain there
      const domains = require('./services/domains');
      const d = db.prepare('SELECT * FROM domains WHERE domain = ?').get(String(a || '').toLowerCase());
      if (!d) throw new Error(`No domain named ${a}`);
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(d.user_id);
      const r = b === '--apply' ? await domains.fixSite(u, d, { log: (t) => console.log(`  ${t}`) }) : await domains.checkSite(u, d);
      if (r.ok && !r.changed) console.log(`${d.domain}: OK — home page ${r.homePage || ''} in ${r.docRoot}`);
      else if (r.changed) console.log(`${d.domain}: fixed — ${r.reason}${r.extracted ? ` (extracted ${r.extracted})` : ''}; now served from ${r.docRoot}${r.type === 'laravel' ? ' as a Laravel app' : ''}${r.fix && r.fix.note ? `\n  Note: ${r.fix.note}` : ''}`);
      else console.log(`${d.domain}: ${r.reason || 'not a file-based site'}${r.fix ? ` — run with --apply to fix` : r.candidates && r.candidates.length ? `\n  Pick one in Domains → ${d.domain} → Settings → Document root:\n  ${r.candidates.join('\n  ')}` : ''}`);
    } else if (cmd === 'laravel') {
      // laravel <domain>: set up / repair a Laravel site (composer, .env, APP_KEY, JS build, storage link, caches, DB check)
      const d = db.prepare(`SELECT * FROM domains WHERE domain = ? AND type = 'laravel'`).get(String(a || '').toLowerCase());
      if (!d) throw new Error(`No Laravel site named ${a}`);
      await require('./services/apps').laravelSetup(d, (t) => console.log(t));
    } else if (cmd === 'fixperms') {
      // fixperms [username]: make site files readable by the web server again (fixes "403 Forbidden" on uploaded files)
      const accounts = require('./services/accounts');
      const rows = a ? db.prepare('SELECT * FROM users WHERE username = ?').all(String(a).toLowerCase()) : db.prepare(`SELECT * FROM users WHERE role = 'user' AND linux_user IS NOT NULL ORDER BY username`).all();
      if (a && !rows.length) throw new Error(`No account named ${a}`);
      for (const u of rows) {
        const r = await accounts.fixPerms(u);
        console.log(`${u.username}: ${r.fixed ? `${r.fixed} file(s)/folder(s) made readable by the web server` : 'permissions OK'}`);
      }
    } else if (cmd === 'usage') {
      // usage [username]: count disk use now (home + extra folders + databases + VPS disks) and print it
      const accounts = require('./services/accounts');
      const u = a ? db.prepare('SELECT id FROM users WHERE username = ?').get(String(a).toLowerCase()) : null;
      if (a && !u) throw new Error(`No account named ${a}`);
      await accounts.refreshUsage(u ? u.id : undefined);
      for (const r of db.prepare(`SELECT username, disk_used_mb FROM users WHERE role = 'user'${u ? ' AND id = ?' : ''} ORDER BY username`).all(...(u ? [u.id] : []))) {
        const mb = Number(r.disk_used_mb) || 0;
        console.log(`${r.username}: ${mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(mb * 1024)} KB`}`);
      }
    } else {
      console.log('Commands: create-admin, reset-password, disable-2fa, set, get, rebuild, provision, records, zonefile, usage, fixperms, siteroot, laravel');
    }
    // Background jobs started by this command (e.g. AutoSSL) run in this process: let them finish first.
    if (require.cache[require.resolve('./lib/jobs')]) await require('./lib/jobs').idle();
    process.exit(0);
  } catch (e) { console.error('Error:', e.message); process.exit(1); }
})();
