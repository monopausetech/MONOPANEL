'use strict';
// phpMyAdmin single sign-on: like cPanel, clicking phpMyAdmin logs the account straight in with a short-lived
// MySQL user that can see only that account's databases.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const { run, DRY } = require('../lib/exec');
const { randomToken, randomPassword, bad } = require('../lib/util');
const dbs = require('./databases');

const PMA = '/usr/share/monopanel/phpmyadmin';
const TOKENS = `${config.dataDir}-pma`;

const SIGNON = `<?php
// Managed by MonoPanel — phpMyAdmin single sign-on from the control panel.
$t = isset($_GET['token']) ? $_GET['token'] : '';
if (!preg_match('/^[A-Za-z0-9_-]{20,80}$/', $t)) { http_response_code(400); exit('Invalid sign-on link. Open phpMyAdmin from your control panel.'); }
$f = '${TOKENS}/' . $t;
$d = is_file($f) ? json_decode(file_get_contents($f), true) : null;
@unlink($f);
if (!$d || $d['expires'] < time()) { http_response_code(403); exit('This sign-on link has expired. Open phpMyAdmin again from your control panel.'); }
session_set_cookie_params(0, '/phpmyadmin/', '', true, true);
session_name('MonoPanelPMA');
session_start();
$_SESSION['PMA_single_signon_user'] = $d['user'];
$_SESSION['PMA_single_signon_password'] = $d['password'];
$_SESSION['PMA_single_signon_host'] = 'localhost';
session_write_close();
header('Location: index.php?server=1');
`;

function configFile(secret) {
  return `<?php
// Managed by MonoPanel
$cfg['blowfish_secret'] = '${secret}';
$i = 1; // server 1: single sign-on from MonoPanel
$cfg['Servers'][$i]['auth_type'] = 'signon';
$cfg['Servers'][$i]['SignonSession'] = 'MonoPanelPMA';
$cfg['Servers'][$i]['SignonURL'] = 'mp-signon.php';
$cfg['Servers'][$i]['LogoutURL'] = 'index.php?server=2';
$cfg['Servers'][$i]['host'] = 'localhost';
$cfg['Servers'][$i]['verbose'] = 'MonoPanel login';
$i = 2; // server 2: normal login with a database user's credentials
$cfg['Servers'][$i]['auth_type'] = 'cookie';
$cfg['Servers'][$i]['host'] = 'localhost';
$cfg['Servers'][$i]['verbose'] = 'Database user login';
$cfg['Servers'][$i]['AllowRoot'] = false;
$cfg['Servers'][$i]['AllowNoPassword'] = false;
$cfg['ServerDefault'] = 2;
$cfg['TempDir'] = '${config.dataDir}-pma-tmp';
$cfg['LoginCookieValidity'] = 7200;
$cfg['VersionCheck'] = false;
`;
}

async function ensure() {
  if (DRY || !fs.existsSync(PMA)) return;
  fs.mkdirSync(TOKENS, { recursive: true });
  const gid = Number((await run('id', ['-g', 'www-data'], { allowFail: true })).stdout.trim()) || 33;
  fs.chownSync(TOKENS, 0, gid); fs.chmodSync(TOKENS, 0o770);
  fs.writeFileSync(path.join(PMA, 'mp-signon.php'), SIGNON);
  const cfgPath = path.join(PMA, 'config.inc.php');
  const cur = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '';
  const secret = (/blowfish_secret'\]\s*=\s*'([^']{32,})'/.exec(cur) || [])[1] || randomToken(24).slice(0, 32);
  const next = configFile(secret);
  if (cur !== next) fs.writeFileSync(cfgPath, next);
}

async function createSession(user) {
  if (!DRY && !fs.existsSync(PMA)) bad('phpMyAdmin is not installed on this server');
  const names = db.prepare('SELECT name FROM databases WHERE user_id = ?').all(user.id).map((r) => r.name);
  const dbUser = `mpses_${user.linux_user}_${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, 'x')}`.slice(0, 64);
  const pw = randomPassword(24).replace(/[^A-Za-z0-9]/g, 'x');
  await dbs.sql(`CREATE USER '${dbUser}'@'localhost' IDENTIFIED BY '${pw}'`);
  for (const n of names) await dbs.sql(`GRANT ALL PRIVILEGES ON \`${dbs.likeEsc(n)}\`.* TO '${dbUser}'@'localhost'`);
  db.prepare('INSERT INTO pma_sessions (user_id, db_user, created_at) VALUES (?,?,?)').run(user.id, dbUser, Date.now());
  const token = randomToken(30);
  if (!DRY) {
    const f = path.join(TOKENS, token);
    fs.writeFileSync(f, JSON.stringify({ user: dbUser, password: pw, expires: Math.floor(Date.now() / 1000) + 120 }), { mode: 0o640 });
    const gid = Number((await run('id', ['-g', 'www-data'], { allowFail: true })).stdout.trim()) || 33;
    fs.chownSync(f, 0, gid);
  }
  return `/phpmyadmin/mp-signon.php?token=${token}`;
}

// Drop session users after 3 hours and stale tokens after 5 minutes.
async function cleanup() {
  for (const s of db.prepare('SELECT * FROM pma_sessions WHERE created_at < ?').all(Date.now() - 3 * 3600 * 1000)) {
    await dbs.sql(`DROP USER IF EXISTS '${dbs.esc(s.db_user)}'@'localhost'`, { allowFail: true });
    db.prepare('DELETE FROM pma_sessions WHERE id = ?').run(s.id);
  }
  try { for (const f of fs.readdirSync(TOKENS)) { const p = path.join(TOKENS, f); if (Date.now() - fs.statSync(p).mtimeMs > 300000) fs.unlinkSync(p); } } catch (_) {}
}

module.exports = { ensure, createSession, cleanup };
