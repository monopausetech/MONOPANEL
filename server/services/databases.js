'use strict';
// MySQL / MariaDB: databases, users, privileges, remote hosts. Root connects over the unix socket.
const db = require('../db');
const settings = require('../lib/settings');
const { run, writeFile, service } = require('../lib/exec');
const { v, bad, fail } = require('../lib/util');
const accounts = require('./accounts');

const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'INDEX', 'ALTER', 'CREATE TEMPORARY TABLES', 'LOCK TABLES',
  'EXECUTE', 'CREATE VIEW', 'SHOW VIEW', 'CREATE ROUTINE', 'ALTER ROUTINE', 'EVENT', 'TRIGGER', 'REFERENCES'];

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const likeEsc = (name) => name.replace(/_/g, '\\_'); // escape wildcard in GRANT ... ON `db`.*

async function sql(query, opts = {}) {
  const r = await run('mysql', ['-N', '-B', '-r', '-e', query], opts);
  return r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
}

function prefixed(user, suffix, label) {
  const s = v.ident(suffix, label, 48);
  const name = s.startsWith(`${user.linux_user}_`) ? s : `${user.linux_user}_${s}`;
  if (name.length > 64) bad(`${label} is too long`);
  return name;
}
function owns(user, table, name) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE name = ?`).get(name);
  if (!row || row.user_id !== user.id) fail(404, `${table === 'databases' ? 'Database' : 'Database user'} not found`);
  return row;
}
function hostsFor(user) {
  return ['localhost', ...db.prepare('SELECT host FROM db_remote_hosts WHERE user_id = ?').all(user.id).map((r) => r.host)];
}

async function list(user) {
  const dbs = db.prepare('SELECT * FROM databases WHERE user_id = ? ORDER BY name').all(user.id);
  const users = db.prepare('SELECT * FROM db_users WHERE user_id = ? ORDER BY name').all(user.id);
  const sizes = {}, grants = {};
  if (dbs.length) {
    for (const [name, size] of await sql(`SELECT table_schema, COALESCE(SUM(data_length + index_length),0) FROM information_schema.tables WHERE table_schema IN (${dbs.map((d) => `'${esc(d.name)}'`).join(',')}) GROUP BY table_schema`, { allowFail: true })) sizes[name] = +size;
  }
  if (users.length) {
    for (const [u, dbName] of await sql(`SELECT User, Db FROM mysql.db WHERE Host = 'localhost' AND User IN (${users.map((x) => `'${esc(x.name)}'`).join(',')})`, { allowFail: true })) {
      (grants[dbName.replace(/\\_/g, '_')] ||= []).push(u);
    }
  }
  return {
    databases: dbs.map((d) => ({ ...d, size: sizes[d.name] || 0, users: grants[d.name] || [] })),
    users: users.map((u) => ({ ...u, databases: Object.entries(grants).filter(([, us]) => us.includes(u.name)).map(([dbn]) => dbn) })),
    remoteHosts: db.prepare('SELECT * FROM db_remote_hosts WHERE user_id = ?').all(user.id),
    privileges: PRIVS,
    prefix: `${user.linux_user}_`,
  };
}

async function createDatabase(user, suffix) {
  accounts.checkLimit(user, 'dbs');
  const name = prefixed(user, suffix, 'Database name');
  if (db.prepare('SELECT 1 FROM databases WHERE name = ?').get(name)) bad('That database already exists');
  await sql(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  db.prepare('INSERT INTO databases (user_id, name) VALUES (?,?)').run(user.id, name);
  return name;
}

async function dropDatabase(user, name) {
  owns(user, 'databases', name);
  await sql(`DROP DATABASE IF EXISTS \`${name}\``);
  await sql(`DELETE FROM mysql.db WHERE Db = '${esc(likeEsc(name))}' OR Db = '${esc(name)}'; FLUSH PRIVILEGES`, { allowFail: true });
  db.prepare('DELETE FROM databases WHERE name = ?').run(name);
}

async function createUser(user, suffix, password) {
  const name = prefixed(user, suffix, 'Username');
  if (name.length > 80) bad('Username too long');
  v.password(password);
  if (db.prepare('SELECT 1 FROM db_users WHERE name = ?').get(name)) bad('That database user already exists');
  for (const h of hostsFor(user)) await sql(`CREATE USER '${esc(name)}'@'${esc(h)}' IDENTIFIED BY '${esc(password)}'`);
  db.prepare('INSERT INTO db_users (user_id, name) VALUES (?,?)').run(user.id, name);
  return name;
}

// Create a user from an existing mysql_native_password hash (used by cPanel import).
async function createUserWithHash(user, name, hash) {
  if (!/^\*[0-9A-F]{40}$/i.test(hash)) bad('Unsupported password hash');
  for (const h of hostsFor(user)) await sql(`CREATE USER IF NOT EXISTS '${esc(name)}'@'${esc(h)}' IDENTIFIED BY PASSWORD '${esc(hash)}'`);
  if (!db.prepare('SELECT 1 FROM db_users WHERE name = ?').get(name)) db.prepare('INSERT INTO db_users (user_id, name) VALUES (?,?)').run(user.id, name);
}

async function setPassword(user, name, password) {
  owns(user, 'db_users', name);
  v.password(password);
  for (const h of hostsFor(user)) await sql(`ALTER USER '${esc(name)}'@'${esc(h)}' IDENTIFIED BY '${esc(password)}'`, { allowFail: true });
}

async function dropUser(user, name) {
  owns(user, 'db_users', name);
  for (const h of hostsFor(user)) await sql(`DROP USER IF EXISTS '${esc(name)}'@'${esc(h)}'`);
  db.prepare('DELETE FROM db_users WHERE name = ?').run(name);
}

async function grant(user, dbUser, dbName, privileges) {
  owns(user, 'db_users', dbUser); owns(user, 'databases', dbName);
  let privs = Array.isArray(privileges) ? privileges : ['ALL'];
  if (!privs.length || privs.includes('ALL')) privs = ['ALL PRIVILEGES'];
  else for (const p of privs) if (!PRIVS.includes(p)) bad(`Unknown privilege ${p}`);
  for (const h of hostsFor(user)) {
    await sql(`REVOKE ALL PRIVILEGES ON \`${likeEsc(dbName)}\`.* FROM '${esc(dbUser)}'@'${esc(h)}'`, { allowFail: true });
    await sql(`GRANT ${privs.join(', ')} ON \`${likeEsc(dbName)}\`.* TO '${esc(dbUser)}'@'${esc(h)}'`);
  }
}

async function revoke(user, dbUser, dbName) {
  owns(user, 'db_users', dbUser); owns(user, 'databases', dbName);
  for (const h of hostsFor(user)) await sql(`REVOKE ALL PRIVILEGES ON \`${likeEsc(dbName)}\`.* FROM '${esc(dbUser)}'@'${esc(h)}'`, { allowFail: true });
}

async function userPrivileges(user, dbUser, dbName) {
  owns(user, 'db_users', dbUser);
  const rows = await sql(`SHOW GRANTS FOR '${esc(dbUser)}'@'localhost'`, { allowFail: true });
  const line = rows.map((r) => r[0]).find((g) => g.includes(`\`${likeEsc(dbName)}\``) || g.includes(`\`${dbName}\``));
  if (!line) return [];
  if (/ALL PRIVILEGES/.test(line)) return ['ALL'];
  return PRIVS.filter((p) => new RegExp(`\\b${p}\\b`).test(line.split(' ON ')[0]));
}

// Remote MySQL: copy each DB user (with password hash and grants) to the new host.
async function addRemoteHost(user, host) {
  host = String(host || '').trim();
  if (!/^[A-Za-z0-9.%_:\/-]{1,60}$/.test(host)) bad('Enter an IP address, hostname or % wildcard');
  if (host === 'localhost') bad('localhost is always allowed');
  if (db.prepare('SELECT 1 FROM db_remote_hosts WHERE user_id = ? AND host = ?').get(user.id, host)) bad('Host already added');
  for (const u of db.prepare('SELECT name FROM db_users WHERE user_id = ?').all(user.id)) {
    const create = (await sql(`SHOW CREATE USER '${esc(u.name)}'@'localhost'`, { allowFail: true }))[0];
    const hash = create && /PASSWORD '([^']+)'/.exec(create[0]);
    if (hash) await sql(`CREATE USER IF NOT EXISTS '${esc(u.name)}'@'${esc(host)}' IDENTIFIED BY PASSWORD '${esc(hash[1])}'`);
    for (const [g] of await sql(`SHOW GRANTS FOR '${esc(u.name)}'@'localhost'`, { allowFail: true })) {
      if (/^GRANT USAGE/.test(g)) continue;
      await sql(g.replace(/'@'localhost'/, `'@'${esc(host)}'`).replace(/ IDENTIFIED BY PASSWORD '[^']*'/, ''), { allowFail: true });
    }
  }
  db.prepare('INSERT INTO db_remote_hosts (user_id, host) VALUES (?,?)').run(user.id, host);
}
async function removeRemoteHost(user, id) {
  const r = db.prepare('SELECT * FROM db_remote_hosts WHERE id = ? AND user_id = ?').get(id, user.id);
  if (!r) fail(404, 'Host not found');
  for (const u of db.prepare('SELECT name FROM db_users WHERE user_id = ?').all(user.id)) await sql(`DROP USER IF EXISTS '${esc(u.name)}'@'${esc(r.host)}'`, { allowFail: true });
  db.prepare('DELETE FROM db_remote_hosts WHERE id = ?').run(id);
}

async function totalSize(user) {
  const names = db.prepare('SELECT name FROM databases WHERE user_id = ?').all(user.id).map((d) => d.name);
  if (!names.length) return 0;
  const r = await sql(`SELECT COALESCE(SUM(data_length + index_length),0) FROM information_schema.tables WHERE table_schema IN (${names.map((n) => `'${esc(n)}'`).join(',')})`, { allowFail: true });
  return Number((r[0] || [0])[0]) || 0;
}

// Admin: allow MariaDB to listen on all interfaces (needed for Remote MySQL).
async function setRemoteAccess(enabled) {
  writeFile('/etc/mysql/mariadb.conf.d/99-monopanel.cnf', `# Managed by MonoPanel\n[mysqld]\nbind-address = ${enabled ? '0.0.0.0' : '127.0.0.1'}\n`);
  settings.set('remote_mysql', enabled ? '1' : '0');
  await service('restart', 'mariadb');
  await run('ufw', enabled ? ['allow', '3306/tcp'] : ['delete', 'allow', '3306/tcp'], { allowFail: true });
}

module.exports = { list, createDatabase, dropDatabase, createUser, createUserWithHash, setPassword, dropUser, grant, revoke, userPrivileges, addRemoteHost, removeRemoteHost, totalSize, setRemoteAccess, sql, esc, likeEsc, PRIVS };
