'use strict';
// Node.js / Python apps and Laravel queue workers as systemd services running under the account's Linux user.
const db = require('../db');
const config = require('../config');
const { run, runAs, writeFile, removeFile, exists, service, hasSystemd } = require('../lib/exec');
const { shQuote, bad } = require('../lib/util');

const ETC = config.etcDir;
const appUnit = (d) => `mp-app-${d.id}`;
const queueUnit = (d) => `mp-queue-${d.id}`;
const unitPath = (name) => `/etc/systemd/system/${name}.service`;
const userOf = (d) => db.prepare('SELECT * FROM users WHERE id = ?').get(d.user_id);
const isApp = (d) => d.type === 'node' || d.type === 'python';

function envFile(d) {
  const env = { PORT: String(d.app_port || ''), HOST: '127.0.0.1', ...(d.type === 'node' ? { NODE_ENV: 'production' } : { PYTHONUNBUFFERED: '1' }), ...JSON.parse(d.app_env || '{}') };
  return Object.entries(env).map(([k, val]) => `${k}="${String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join('\n') + '\n';
}

function unitFile(name, description, user, script, envPath) {
  return `# Managed by MonoPanel
[Unit]
Description=${description}
After=network.target mariadb.service

[Service]
Type=simple
User=${user.linux_user}
Group=${user.linux_user}
${envPath ? `EnvironmentFile=-${envPath}\n` : ''}ExecStart=${script}
Restart=always
RestartSec=3
KillMode=mixed
TimeoutStopSec=20
NoNewPrivileges=true
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
`;
}

async function daemonReload() { if (hasSystemd()) await run('systemctl', ['daemon-reload'], { allowFail: true }); }

async function writeUnit(d) {
  const user = userOf(d);
  const name = appUnit(d);
  const root = d.app_root || d.doc_root;
  const script = `${ETC}/apps/${d.id}.sh`;
  const pathLine = d.type === 'node' ? '/usr/local/bin:/usr/bin:/bin' : `${root}/venv/bin:/usr/local/bin:/usr/bin:/bin`;
  writeFile(script, `#!/bin/bash\n# Managed by MonoPanel — ${d.domain}\ncd ${shQuote(root)} || exit 1\nexport PATH=${pathLine}:$PATH\nexec ${d.app_cmd}\n`, { mode: 0o755 });
  writeFile(`${ETC}/apps/${d.id}.env`, envFile(d), { mode: 0o640 });
  writeFile(unitPath(name), unitFile(name, `MonoPanel app ${d.domain}`, user, script, `${ETC}/apps/${d.id}.env`));
  await daemonReload();
  if (d.app_enabled && user.status === 'active') await control(d, 'restart');
}

async function writeQueueUnit(d) {
  const user = userOf(d);
  const root = d.app_root || d.doc_root.replace(/\/public$/, '');
  const script = `${ETC}/apps/queue-${d.id}.sh`;
  writeFile(script, `#!/bin/bash\n# Managed by MonoPanel — Laravel queue for ${d.domain}\ncd ${shQuote(root)} || exit 1\nexec /usr/bin/php${d.php_version} artisan queue:work --sleep=3 --tries=3 --max-time=3600\n`, { mode: 0o755 });
  writeFile(unitPath(queueUnit(d)), unitFile(queueUnit(d), `MonoPanel Laravel queue ${d.domain}`, user, script));
  await daemonReload();
}

async function removeUnit(name, extra = []) {
  if (exists(unitPath(name))) {
    await run('systemctl', ['disable', '--now', name], { allowFail: true });
    removeFile(unitPath(name));
    await daemonReload();
  }
  for (const f of extra) removeFile(f);
}

async function control(d, action) {
  if (!['start', 'stop', 'restart'].includes(action)) bad('Invalid action');
  const name = appUnit(d);
  if (action === 'stop') {
    await run('systemctl', ['disable', '--now', name], { allowFail: true });
    db.prepare('UPDATE domains SET app_enabled = 0 WHERE id = ?').run(d.id);
  } else {
    if (!exists(unitPath(name))) await writeUnit({ ...d, app_enabled: 0 });
    await run('systemctl', ['enable', name], { allowFail: true });
    await run('systemctl', [action, name]);
    db.prepare('UPDATE domains SET app_enabled = 1 WHERE id = ?').run(d.id);
  }
}

async function status(d) {
  const names = [];
  if (isApp(d)) names.push(['app', appUnit(d)]);
  if (d.type === 'laravel' && d.laravel_queue) names.push(['queue', queueUnit(d)]);
  const out = {};
  for (const [k, n] of names) out[k] = (await service('is-active', n, { allowFail: true })).stdout.trim() || 'inactive';
  return out;
}

async function logs(d, which = 'app', lines = 300) {
  const unit = which === 'queue' ? queueUnit(d) : appUnit(d);
  const r = await run('journalctl', ['-u', unit, '-n', String(lines), '--no-pager', '-o', 'short-iso'], { allowFail: true });
  return r.stdout || r.stderr || 'No logs yet.';
}

// Called after a domain is updated: keep units in step with type / settings.
async function syncDomain(d, prev = {}) {
  const user = userOf(d);
  if (isApp(d)) {
    await writeUnit(d);
    if (!d.app_enabled || user.status !== 'active') await run('systemctl', ['stop', appUnit(d)], { allowFail: true });
  } else if (isApp(prev)) await removeUnit(appUnit(d), [`${ETC}/apps/${d.id}.sh`, `${ETC}/apps/${d.id}.env`]);
  if (d.type === 'laravel' && d.laravel_queue && user.status === 'active') {
    await writeQueueUnit(d);
    await run('systemctl', ['enable', queueUnit(d)], { allowFail: true });
    await run('systemctl', ['restart', queueUnit(d)], { allowFail: true });
  } else await removeUnit(queueUnit(d), [`${ETC}/apps/queue-${d.id}.sh`]);
}

async function removeDomain(d) {
  await removeUnit(appUnit(d), [`${ETC}/apps/${d.id}.sh`, `${ETC}/apps/${d.id}.env`]);
  await removeUnit(queueUnit(d), [`${ETC}/apps/queue-${d.id}.sh`]);
}

async function syncUser(userId) {
  for (const d of db.prepare(`SELECT * FROM domains WHERE user_id = ? AND (type IN ('node','python') OR (type = 'laravel' AND laravel_queue = 1))`).all(userId)) {
    await syncDomain(d, d).catch(() => {});
  }
}

// Install dependencies (npm install / python venv + pip).
async function installDeps(d, log) {
  const user = userOf(d);
  const root = d.app_root || d.doc_root;
  if (d.type === 'node') {
    if ((await runAs(user.linux_user, 'test', ['-f', `${root}/package.json`], { allowFail: true })).code !== 0) bad(`package.json not found in ${root}`);
    await runAs(user.linux_user, 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: root, log, timeout: 1800000 });
  } else if (d.type === 'python') {
    await runAs(user.linux_user, 'python3', ['-m', 'venv', 'venv'], { cwd: root, log });
    await runAs(user.linux_user, `${root}/venv/bin/pip`, ['install', '--upgrade', 'pip'], { cwd: root, log, timeout: 1800000 });
    const hasReq = (await runAs(user.linux_user, 'test', ['-f', `${root}/requirements.txt`], { allowFail: true })).code === 0;
    if (hasReq) await runAs(user.linux_user, `${root}/venv/bin/pip`, ['install', '-r', 'requirements.txt'], { cwd: root, log, timeout: 1800000 });
    else log('No requirements.txt found — created an empty virtualenv.');
  }
}

// Laravel artisan runner (runs as the account user).
async function artisan(d, argsLine) {
  const user = userOf(d);
  const args = String(argsLine || '').trim().split(/\s+/).filter(Boolean);
  if (!args.length) bad('Enter an artisan command');
  if (args.some((a) => /[\r\n\0]/.test(a))) bad('Invalid characters');
  const root = d.app_root || d.doc_root.replace(/\/public$/, '');
  const r = await runAs(user.linux_user, `/usr/bin/php${d.php_version}`, ['artisan', ...args, '--no-interaction'], { cwd: root, allowFail: true, timeout: 300000 });
  return { code: r.code, output: (r.stdout + r.stderr).slice(-60000) };
}

module.exports = { writeUnit, control, status, logs, syncDomain, removeDomain, syncUser, installDeps, artisan, appUnit, queueUnit };
