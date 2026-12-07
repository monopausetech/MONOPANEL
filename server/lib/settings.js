'use strict';
const os = require('os');
const db = require('../db');
const { randomToken } = require('./util');

function detectIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
}

const DEFAULTS = {
  panel_name: 'MonoPanel',
  brand_color: '#1463d6',
  logo_url: '',
  hostname: os.hostname(),
  server_ip: '',
  acme_email: '',
  ns1: '',
  ns2: '',
  dns_enabled: '1',
  mail_enabled: '1',
  spam_enabled: '1',
  autossl: '1',
  default_php: '',
  backup_schedule: 'daily',
  backup_hour: '2',
  backup_retention: '3',
  mail_relay_host: '',
  mail_relay_port: '587',
  mail_relay_user: '',
  mail_relay_pass: '',
  update_repo: '',
  update_branch: 'main',
  update_token: '',
  auto_update: '0',
  update_secret: '',
  vps_images: JSON.stringify(['images:ubuntu/24.04', 'images:ubuntu/22.04', 'images:debian/12']),
  port_user: '2083',
  port_admin: '2087',
  port_webmail: '2096',
  remote_mysql: '0',
  upload_limit_mb: '256',
  default_ui: 'meridian',
  ui_allow_switch: '1',
  accent_color: '#f26b1d',
  ai_enabled: '0',
  ai_provider: 'anthropic',
  ai_model: '',
  ai_base_url: '',
  ai_api_key: '',
};

const getStmt = db.prepare('SELECT value FROM settings WHERE key = ?');
const setStmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

function get(key) {
  const row = getStmt.get(key);
  if (row) return row.value;
  if (key === 'server_ip') return detectIp();
  if (key === 'ns1' || key === 'ns2') {
    const host = get('hostname');
    const base = host.split('.').length > 2 ? host.split('.').slice(1).join('.') : host;
    return `${key}.${base}`;
  }
  return DEFAULTS[key] !== undefined ? DEFAULTS[key] : '';
}
function set(key, value) { setStmt.run(key, value === undefined || value === null ? '' : String(value)); }
function all() {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = get(k);
  return out;
}
function bool(key) { return get(key) === '1'; }

if (!getStmt.get('update_secret')) set('update_secret', randomToken(24));

module.exports = { get, set, all, bool, DEFAULTS };
