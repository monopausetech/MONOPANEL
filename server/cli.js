'use strict';
// MonoPanel CLI — run as root on the server.
//   npm run admin -- create-admin <username> <password>
//   npm run admin -- reset-password <username> <password>
//   npm run admin -- disable-2fa <username>
//   npm run admin -- set <setting> <value>
//   npm run admin -- rebuild
//   npm run admin -- provision <setup.json>   (used by setup.bat: relay, nameservers, accounts, mailboxes, databases)
const db = require('./db');
const auth = require('./lib/auth');
const settings = require('./lib/settings');

// Create everything described in a setup file (idempotent: existing items are skipped).
// { panel: { ns1, ns2, default_ui, accent_color }, relay: { host, port, user, pass },
//   accounts: [{ username, password, email, domain, package, mailboxes: [{ local, password, quotaMb }],
//                databases: [{ name, user, password }] }] }
async function provision(file) {
  if (!file) throw new Error('Usage: provision <file.json>');
  const spec = JSON.parse(require('fs').readFileSync(file, 'utf8'));
  const accounts = require('./services/accounts');
  const email = require('./services/email');
  const dbs = require('./services/databases');
  const out = [];
  const say = (m) => { console.log(m); out.push(m); };
  const step = async (label, fn) => { try { const r = await fn(); say(`  ✔ ${label}${r ? ` — ${r}` : ''}`); return true; } catch (e) { say(`  ! ${label}: ${e.message}`); return false; } };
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
    }
    const main = db.prepare(`SELECT * FROM domains WHERE user_id = ? AND kind = 'main'`).get(user.id);
    for (const m of a.mailboxes || []) {
      if (!main) { say('  ! Mailboxes need a primary domain'); break; }
      const exists = db.prepare('SELECT 1 FROM email_accounts WHERE domain_id = ? AND local = ?').get(main.id, String(m.local).toLowerCase());
      if (exists) { say(`  • Mailbox ${m.local}@${main.domain} already exists — kept`); continue; }
      await step(`Mailbox ${m.local}@${main.domain}`, () => email.create(user, { domainId: main.id, local: m.local, password: m.password, quotaMb: m.quotaMb || 0 }).then(() => ''));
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
  }
  return out;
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
      await provision(a);
    } else {
      console.log('Commands: create-admin, reset-password, disable-2fa, set, get, rebuild, provision');
    }
    process.exit(0);
  } catch (e) { console.error('Error:', e.message); process.exit(1); }
})();
