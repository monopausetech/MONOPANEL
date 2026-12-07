'use strict';
// MonoPanel configuration. Values come from /etc/monopanel/panel.env (loaded by systemd)
// or the process environment. Runtime-editable settings live in the database (see lib/settings.js).
const fs = require('fs');
const path = require('path');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnvFile(process.env.MP_ENV_FILE || '/etc/monopanel/panel.env');

const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const ROOT = path.resolve(__dirname, '..');

const config = {
  root: ROOT,
  version: require(path.join(ROOT, 'package.json')).version,
  host: env('MP_HOST', '127.0.0.1'),
  port: parseInt(env('PORT', env('MP_PORT', '7080')), 10),
  dataDir: path.resolve(env('MP_DATA_DIR', '/var/lib/monopanel')),
  etcDir: env('MP_ETC_DIR', '/etc/monopanel'),
  dryRun: env('MP_DRY_RUN', '0') === '1',
  // Web server layout (Ubuntu defaults)
  nginxAvailable: '/etc/nginx/sites-available',
  nginxEnabled: '/etc/nginx/sites-enabled',
  nginxLogDir: '/var/log/nginx/mp',
  apacheAvailable: '/etc/apache2/sites-available',
  apacheEnabled: '/etc/apache2/sites-enabled',
  apachePort: parseInt(env('MP_APACHE_PORT', '8081'), 10),
  phpDir: '/etc/php',
  acmeRoot: env('MP_ACME_ROOT', '/var/www/monopanel-acme'),
  homeBase: env('MP_HOME_BASE', '/home'),
  bindDir: '/etc/bind/monopanel',
  dkimDir: env('MP_DKIM_DIR', '/etc/monopanel/dkim'),
  postfixDir: '/etc/postfix/monopanel',
  dovecotPasswd: '/etc/dovecot/monopanel/passwd',
  pureftpdPasswd: '/etc/pure-ftpd/pureftpd.passwd',
  pureftpdDb: '/etc/pure-ftpd/pureftpd.pdb',
  incus: env('MP_INCUS_BIN', 'incus'),
  appPortStart: 10000,
  vpsPortStart: 22000,
  vpsLocalPortStart: 31000,
  sessionHours: parseInt(env('MP_SESSION_HOURS', '12'), 10),
  trustProxy: env('MP_TRUST_PROXY', '1') === '1',
};

config.dbFile = path.join(config.dataDir, 'monopanel.db');
config.jobsDir = path.join(config.dataDir, 'jobs');
config.backupDir = path.join(config.dataDir, 'backups');
config.importDir = path.join(config.dataDir, 'imports');
config.uploadDir = env('MP_UPLOAD_DIR', `${config.dataDir}-uploads`); // must be traversable (711) by account users
config.incomingDir = env('MP_INCOMING_DIR', `${config.dataDir}-incoming`); // FTP drop-box for cPanel transfers
config.tmpDir = path.join(config.dataDir, 'tmp');
config.dryRoot = path.join(config.dataDir, 'dry-root');

module.exports = config;
