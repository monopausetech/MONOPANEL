'use strict';
// Cron jobs: the panel owns each account's crontab and regenerates it from the database.
const db = require('../db');
const config = require('../config');
const { run } = require('../lib/exec');
const { v, bad, fail } = require('../lib/util');

const FIELD = /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/;
const NAMES = /^(\*|[a-z]{3}(-[a-z]{3})?)(,[a-z]{3})*$/i;
const MACROS = ['@reboot', '@yearly', '@annually', '@monthly', '@weekly', '@daily', '@midnight', '@hourly'];

function validateSchedule(s) {
  s = String(s || '').trim().replace(/\s+/g, ' ');
  if (MACROS.includes(s)) return s;
  const parts = s.split(' ');
  if (parts.length !== 5) bad('Schedule needs 5 fields: minute hour day month weekday');
  parts.forEach((p, i) => { if (!FIELD.test(p) && !((i === 3 || i === 4) && NAMES.test(p))) bad(`Invalid schedule field: ${p}`); });
  return s;
}

async function sync(userId) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user || !user.linux_user) return;
  if (user.status !== 'active') { await run('crontab', ['-u', user.linux_user, '-r'], { allowFail: true }); return; }
  const pkg = require('./accounts').getPackage(user);
  const jail = require('../lib/jail');
  const shell = +pkg.shell === 2 || !jail.available() ? '/bin/bash' : jail.JAIL; // cron runs jailed unless the package has full shell
  const lines = ['# Managed by MonoPanel — edit in the panel (Cron Jobs). Manual changes are overwritten.', `SHELL=${shell}`,
    `PATH=${config.etcDir}/php-bin/${require('./webserver').defaultPhp()}:/usr/local/bin:/usr/bin:/bin`,
    `MAILTO="${user.cron_email || ''}"`, ''];
  for (const d of db.prepare(`SELECT * FROM domains WHERE user_id = ? AND type = 'laravel' AND laravel_scheduler = 1`).all(userId)) {
    const root = d.app_root || d.doc_root.replace(/\/public$/, '');
    lines.push(`# Laravel scheduler: ${d.domain}`, `* * * * * cd '${root.replace(/'/g, '')}' && /usr/bin/php${d.php_version} artisan schedule:run >> /dev/null 2>&1`);
  }
  for (const j of db.prepare('SELECT * FROM cron_jobs WHERE user_id = ? AND enabled = 1 ORDER BY id').all(userId)) {
    if (j.label) lines.push(`# ${j.label.replace(/[\r\n]/g, ' ')}`);
    lines.push(`${j.schedule} ${j.command}`);
  }
  await run('crontab', ['-u', user.linux_user, '-'], { input: lines.join('\n') + '\n' });
}

const list = (user) => db.prepare('SELECT * FROM cron_jobs WHERE user_id = ? ORDER BY id').all(user.id);
async function add(user, { schedule, command, label }) {
  schedule = validateSchedule(schedule);
  command = v.noNewline(command, 'Command', 1000).trim();
  if (!command) bad('Enter a command');
  db.prepare('INSERT INTO cron_jobs (user_id, schedule, command, label) VALUES (?,?,?,?)').run(user.id, schedule, command, v.noNewline(label || '', 'Label', 100));
  await sync(user.id);
}
function owned(user, id) {
  const j = db.prepare('SELECT * FROM cron_jobs WHERE id = ?').get(id);
  if (!j || j.user_id !== user.id) fail(404, 'Cron job not found');
  return j;
}
async function update(user, id, { schedule, command, label, enabled }) {
  const j = owned(user, id);
  db.prepare('UPDATE cron_jobs SET schedule = ?, command = ?, label = ?, enabled = ? WHERE id = ?').run(
    schedule !== undefined ? validateSchedule(schedule) : j.schedule,
    command !== undefined ? v.noNewline(command, 'Command', 1000).trim() : j.command,
    label !== undefined ? v.noNewline(label, 'Label', 100) : j.label,
    enabled !== undefined ? (enabled ? 1 : 0) : j.enabled, j.id);
  await sync(user.id);
}
async function remove(user, id) { owned(user, id); db.prepare('DELETE FROM cron_jobs WHERE id = ?').run(id); await sync(user.id); }
async function setEmail(user, email) {
  db.prepare('UPDATE users SET cron_email = ? WHERE id = ?').run(email ? v.email(email) : null, user.id);
  await sync(user.id);
}

module.exports = { sync, list, add, update, remove, setEmail, validateSchedule };
