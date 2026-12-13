'use strict';
const fs = require('fs');
const Database = require('better-sqlite3');
const config = require('./config');

for (const d of [config.dataDir, config.jobsDir, config.backupDir, config.importDir, config.tmpDir]) {
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
}
for (const d of [config.uploadDir, config.incomingDir]) {
  fs.mkdirSync(d, { recursive: true, mode: 0o711 });
  try { fs.chmodSync(d, 0o711); } catch (_) {}
}
try { fs.chmodSync(config.dataDir, 0o700); } catch (_) {}

const db = new Database(config.dbFile);
for (const f of ['', '-wal', '-shm']) { try { fs.chmodSync(config.dbFile + f, 0o600); } catch (_) {} }
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
  disk_mb INTEGER DEFAULT 5120, bandwidth_mb INTEGER DEFAULT 0,
  max_domains INTEGER DEFAULT 10, max_dbs INTEGER DEFAULT 10, max_emails INTEGER DEFAULT 20,
  max_ftp INTEGER DEFAULT 5, max_vps INTEGER DEFAULT 0, vps_cpu INTEGER DEFAULT 1,
  vps_ram_mb INTEGER DEFAULT 1024, vps_disk_gb INTEGER DEFAULT 10, shell INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, email TEXT, password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', package_id INTEGER REFERENCES packages(id) ON DELETE SET NULL,
  linux_user TEXT, uid INTEGER, gid INTEGER, status TEXT NOT NULL DEFAULT 'active', suspend_reason TEXT,
  totp_secret TEXT, totp_enabled INTEGER DEFAULT 0, cron_email TEXT,
  disk_used_mb INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  last_login_at TEXT, last_login_ip TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  impersonator_id INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ip TEXT, ua TEXT
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT DEFAULT CURRENT_TIMESTAMP, last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS domains (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain TEXT UNIQUE NOT NULL, kind TEXT NOT NULL DEFAULT 'addon', parent_id INTEGER REFERENCES domains(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'php', doc_root TEXT, app_root TEXT, php_version TEXT, htaccess INTEGER DEFAULT 0,
  ssl INTEGER DEFAULT 0, ssl_source TEXT, ssl_expires TEXT, ssl_last_attempt TEXT, ssl_error TEXT, force_https INTEGER DEFAULT 0,
  app_port INTEGER, app_cmd TEXT, app_env TEXT, app_enabled INTEGER DEFAULT 0,
  proxy_target TEXT, vps_id INTEGER, vps_port INTEGER, local_port INTEGER,
  redirect_url TEXT, redirect_code INTEGER DEFAULT 301, redirect_keep_path INTEGER DEFAULT 1,
  laravel_queue INTEGER DEFAULT 0, laravel_scheduler INTEGER DEFAULT 0,
  git_repo TEXT, git_branch TEXT, git_script TEXT, git_token TEXT, git_last_deploy TEXT,
  mail_routing TEXT DEFAULT 'local', www INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS redirects (
  id INTEGER PRIMARY KEY, domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  path TEXT NOT NULL, target TEXT NOT NULL, code INTEGER DEFAULT 301
);

CREATE TABLE IF NOT EXISTS ip_blocks (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, ip TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dir_privacy (
  id INTEGER PRIMARY KEY, domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  path TEXT NOT NULL, label TEXT, users TEXT DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS databases (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT UNIQUE NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS db_users (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT UNIQUE NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS db_remote_hosts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, host TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_accounts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE, local TEXT NOT NULL,
  password_hash TEXT NOT NULL, quota_mb INTEGER DEFAULT 1024, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(domain_id, local)
);
CREATE TABLE IF NOT EXISTS email_forwarders (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE, source TEXT NOT NULL, destination TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dns_zones (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  zone TEXT UNIQUE NOT NULL, serial INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dns_records (
  id INTEGER PRIMARY KEY, zone_id INTEGER NOT NULL REFERENCES dns_zones(id) ON DELETE CASCADE,
  name TEXT NOT NULL, type TEXT NOT NULL, ttl INTEGER DEFAULT 14400, priority INTEGER, value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ftp_accounts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  login TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, dir TEXT NOT NULL, quota_mb INTEGER DEFAULT 0,
  system INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cron_jobs (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  schedule TEXT NOT NULL, command TEXT NOT NULL, enabled INTEGER DEFAULT 1, label TEXT
);

CREATE TABLE IF NOT EXISTS vps (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT UNIQUE NOT NULL, label TEXT, image TEXT, template TEXT, cpu INTEGER, ram_mb INTEGER, disk_gb INTEGER,
  ssh_port INTEGER, status TEXT DEFAULT 'creating', created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS vps_ports (
  id INTEGER PRIMARY KEY, vps_id INTEGER NOT NULL REFERENCES vps(id) ON DELETE CASCADE,
  host_port INTEGER NOT NULL, guest_port INTEGER NOT NULL, protocol TEXT DEFAULT 'tcp',
  listen TEXT DEFAULT '0.0.0.0', purpose TEXT DEFAULT 'custom', UNIQUE(host_port, protocol)
);

CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file TEXT NOT NULL, size INTEGER DEFAULT 0, status TEXT DEFAULT 'running', created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bandwidth (
  domain TEXT NOT NULL, month TEXT NOT NULL, bytes INTEGER DEFAULT 0, hits INTEGER DEFAULT 0, PRIMARY KEY(domain, month)
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY, user_id INTEGER, type TEXT, title TEXT, status TEXT DEFAULT 'queued', error TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, started_at TEXT, finished_at TEXT
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, user_id INTEGER, actor_id INTEGER, action TEXT, detail TEXT, ip TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ssh_keys (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT, key TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_domains_user ON domains(user_id);
CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit(created_at);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS email_autoresponders (
  id INTEGER PRIMARY KEY, email_id INTEGER NOT NULL UNIQUE REFERENCES email_accounts(id) ON DELETE CASCADE,
  from_name TEXT, subject TEXT NOT NULL, body TEXT NOT NULL, interval_hours INTEGER DEFAULT 8,
  start_at TEXT, stop_at TEXT, enabled INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS email_filters (
  id INTEGER PRIMARY KEY, email_id INTEGER NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  name TEXT, field TEXT NOT NULL, op TEXT NOT NULL, value TEXT NOT NULL, action TEXT NOT NULL, arg TEXT, position INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS spam_lists (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, entry TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dir_indexes (
  id INTEGER PRIMARY KEY, domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE, path TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pma_sessions (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, db_user TEXT NOT NULL, created_at INTEGER NOT NULL
);
`);

// Lightweight forward migrations: add columns introduced after first install.
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
ensureColumn('users', 'cron_email', 'cron_email TEXT');
ensureColumn('users', 'spam_enabled', 'spam_enabled INTEGER DEFAULT 1');
ensureColumn('users', 'spam_score', 'spam_score REAL DEFAULT 6');
ensureColumn('users', 'spam_move', 'spam_move INTEGER DEFAULT 1');
ensureColumn('users', 'spam_delete', 'spam_delete INTEGER DEFAULT 0');
ensureColumn('users', 'spam_delete_score', 'spam_delete_score REAL DEFAULT 15');
ensureColumn('users', 'hotlink', "hotlink TEXT DEFAULT '{}'");
ensureColumn('users', 'owner_id', 'owner_id INTEGER');
ensureColumn('users', 'max_accounts', 'max_accounts INTEGER DEFAULT 0');
ensureColumn('packages', 'reseller_ok', 'reseller_ok INTEGER DEFAULT 1');
ensureColumn('domains', 'error_pages', "error_pages TEXT DEFAULT '{}'");
ensureColumn('users', 'usage_paths', "usage_paths TEXT DEFAULT '[]'");   // extra folders counted in the account's disk use (e.g. an app in /var/www)
// v1.2 — Meridian UI, user API tokens, mailing lists, feature manager, visitors
ensureColumn('users', 'ui_prefs', "ui_prefs TEXT DEFAULT '{}'");
ensureColumn('users', 'password_changed_at', 'password_changed_at TEXT');
ensureColumn('api_tokens', 'expires_at', 'expires_at TEXT');
ensureColumn('email_forwarders', 'kind', "kind TEXT DEFAULT 'forward'");
ensureColumn('email_forwarders', 'label', 'label TEXT');
ensureColumn('email_accounts', 'suspended', 'suspended INTEGER DEFAULT 0');
ensureColumn('packages', 'features', "features TEXT DEFAULT '[]'");
db.exec(`CREATE TABLE IF NOT EXISTS visitor_ips (domain TEXT NOT NULL, day TEXT NOT NULL, ip TEXT NOT NULL, PRIMARY KEY(domain, day, ip)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS visitor_days (domain TEXT NOT NULL, day TEXT NOT NULL, hits INTEGER DEFAULT 0, PRIMARY KEY(domain, day));`);

if (!db.prepare('SELECT 1 FROM packages LIMIT 1').get()) {
  const ins = db.prepare(`INSERT INTO packages (name, disk_mb, bandwidth_mb, max_domains, max_dbs, max_emails, max_ftp, max_vps, vps_cpu, vps_ram_mb, vps_disk_gb, shell)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  ins.run('Starter', 5120, 51200, 3, 5, 10, 3, 0, 1, 1024, 10, 0);
  ins.run('Business', 20480, 0, 20, 30, 100, 20, 1, 2, 2048, 30, 1);
  ins.run('Unlimited', 0, 0, 0, 0, 0, 0, 10, 8, 16384, 200, 1);
}

module.exports = db;
