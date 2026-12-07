'use strict';
// MonoPanel CLI — run as root on the server.
//   npm run admin -- create-admin <username> <password>
//   npm run admin -- reset-password <username> <password>
//   npm run admin -- disable-2fa <username>
//   npm run admin -- set <setting> <value>
//   npm run admin -- rebuild
const db = require('./db');
const auth = require('./lib/auth');
const settings = require('./lib/settings');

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
    } else {
      console.log('Commands: create-admin, reset-password, disable-2fa, set, get, rebuild');
    }
    process.exit(0);
  } catch (e) { console.error('Error:', e.message); process.exit(1); }
})();
