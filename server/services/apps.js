'use strict';
const path = require('path');
const fs = require('fs');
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

// Set up or repair an uploaded Laravel app (runs as the account user, idempotent):
// storage folders a zip leaves out, composer packages, .env + APP_KEY, APP_URL off localhost, the JS/CSS build
// (Vite or Mix), storage link, caches made on another computer, a database check, then a test request.
// Never runs migrations or touches the database: it reports what is left to do.
async function laravelSetup(d, log = () => {}) {
  const user = userOf(d);
  const lu = user.linux_user;
  const app = (d.app_root || String(d.doc_root || '').replace(/\/public$/, '')).replace(/\/+$/, '');
  const php = `/usr/bin/php${d.php_version}`;
  const has = (p) => fs.existsSync(path.join(app, p));
  const home = require('./accounts').home(lu);
  const as = (cmd, args, extra = {}) => runAs(lu, cmd, args, { cwd: app, allowFail: true, log, timeout: 1800000, ...extra,
    env: { npm_config_cache: `${home}/.npm`, npm_config_update_notifier: 'false', COMPOSER_HOME: `${home}/.composer`, ...(extra.env || {}) } });
  // the first real message in artisan/composer output ("In Foo.php line 12:" headers and blank lines skipped)
  const firstError = (out) => {
    const sql = String(out).match(/SQLSTATE\[[^\]]+\][^\n]*/);
    if (sql) return sql[0].trim();
    const lines = String(out).split('\n').map((l) => l.trim()).filter((l) => l && !/^In \S+ line \d+:$/.test(l) && !/^[-=]+$/.test(l));
    return (lines.find((l) => /error|exception|not found|does not exist|denied|refused|unknown|failed|missing/i.test(l)) || lines[0] || '').slice(0, 220);
  };
  const quiet = (cmd, args) => as(cmd, args, { log: undefined, timeout: 120000 });
  if (!has('artisan')) bad(`No Laravel app (artisan file) in ${app}`);
  log(`Laravel app in ${app} · PHP ${d.php_version}`);
  const todo = [];

  await quiet('mkdir', ['-p', 'storage/app/public', 'storage/framework/cache/data', 'storage/framework/sessions', 'storage/framework/views', 'storage/logs', 'bootstrap/cache']);
  log('✔ storage/ and bootstrap/cache folders in place');
  // Cached config/routes/package lists made on another computer point at its paths and packages and stop
  // every artisan command from starting ("Class \"view\" does not exist" and similar). Laravel rebuilds them itself.
  const stale = (await quiet('find', ['bootstrap/cache', '-maxdepth', '1', '-name', '*.php', '-print', '-delete'])).stdout || '';
  if (stale.trim()) log(`✔ Removed cached files copied from another computer: ${stale.trim().split('\n').map((f) => path.basename(f)).join(', ')}`);

  if (has('vendor/autoload.php')) log('✔ PHP packages present (vendor/)');
  else if (!has('composer.json')) { log('! No vendor/ folder and no composer.json'); todo.push('Upload the vendor folder (or composer.json) of the app'); }
  else {
    log('→ Installing PHP packages: composer install (a few minutes)…');
    const composer = fs.existsSync('/usr/local/bin/composer') ? '/usr/local/bin/composer' : '/usr/bin/composer';
    const r = await as(php, [composer, 'install', '--no-dev', '--optimize-autoloader', '--no-interaction', '--no-progress']);
    if (r.code === 0) log('✔ PHP packages installed'); else { log('! composer install failed (see above)'); todo.push('Fix the composer install error above (often a missing PHP extension), then run this again'); }
  }

  if (!has('.env')) {
    if (has('.env.example')) { await quiet('cp', ['.env.example', '.env']); log('✔ Created .env from .env.example'); todo.push('Put your database details in .env (DB_DATABASE, DB_USERNAME, DB_PASSWORD)'); }
    else { log('! No .env file'); todo.push('Create the app\'s .env file'); }
  } else log('✔ .env present');
  const readEnv = () => { try { return fs.readFileSync(path.join(app, '.env'), 'utf8'); } catch (_) { return ''; } };
  if (has('.env') && !/^APP_KEY=\S+/m.test(readEnv()) && has('vendor/autoload.php')) {
    const r = await quiet(php, ['artisan', 'key:generate', '--force', '--no-interaction']);
    log(r.code === 0 ? '✔ Generated APP_KEY' : `! Could not generate APP_KEY: ${firstError(`${r.stdout}\n${r.stderr}`)}`);
  }
  if (/^APP_URL=.*(localhost|127\.0\.0\.1)/m.test(readEnv())) {
    const url = `${d.ssl ? 'https' : 'http'}://${d.domain}`;
    await quiet('sed', ['-i', `s#^APP_URL=.*#APP_URL=${url}#`, '.env']);
    log(`✔ APP_URL was localhost: set to ${url}`);
  }

  const vite = ['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vite.config.mts'].some(has);
  const mix = has('webpack.mix.js');
  if (has('package.json') && (vite || mix)) {
    const built = vite ? (has('public/build/manifest.json') || has('public/build/.vite/manifest.json')) : has('public/mix-manifest.json');
    if (built) log(`✔ JS/CSS already built (${vite ? 'Vite' : 'Mix'})`);
    else {
      log(`→ Building JS/CSS with ${vite ? 'Vite' : 'Mix'}: npm install + build (a few minutes)…`);
      let i = await as('npm', has('package-lock.json') ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund']);
      if (i.code !== 0 && has('package-lock.json')) i = await as('npm', ['install', '--no-audit', '--no-fund']);
      if (i.code !== 0) { log('→ Retrying with --legacy-peer-deps (packages that disagree about versions)…'); i = await as('npm', ['install', '--no-audit', '--no-fund', '--legacy-peer-deps']); }
      let script = 'build';
      if (!vite) { try { const s = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')).scripts || {}; script = s.production ? 'production' : s.prod ? 'prod' : 'build'; } catch (_) {} }
      const b = i.code === 0 ? await as('npm', ['run', script]) : { code: 1 };
      if (b.code === 0) log('✔ JS/CSS built'); else { log('! The JS/CSS build failed (see above)'); todo.push('Fix the npm build error above, or upload the built public/build folder from your computer'); }
    }
  } else if (has('package.json')) log('✔ No Vite/Mix build needed');

  if (has('vendor/autoload.php')) {
    if (!has('public/storage')) { const r = await quiet(php, ['artisan', 'storage:link', '--no-interaction']); if (r.code === 0) log('✔ Linked public/storage'); }
    const c = await quiet(php, ['artisan', 'optimize:clear', '--no-interaction']);
    if (c.code === 0) log('✔ Cleared cached config/routes/views');
    else {
      // optimize:clear also empties the cache store, which needs the database on Laravel 11+; clear the file caches one by one
      let n = 0;
      for (const k of ['config:clear', 'route:clear', 'view:clear', 'event:clear']) if ((await quiet(php, ['artisan', k, '--no-interaction'])).code === 0) n++;
      log(n ? '✔ Cleared cached config/routes/views (the cache store is cleared once the database works)' : `! Could not clear caches: ${firstError(`${c.stdout}\n${c.stderr}`)}`);
    }
    const m = await quiet(php, ['artisan', 'migrate:status', '--no-interaction']);
    const mout = `${m.stdout || ''}\n${m.stderr || ''}`;
    if (m.code !== 0) {
      const why = firstError(mout);
      if (/SQLSTATE|database|connection|could not find driver|Access denied|refused/i.test(mout)) {
        log(`! Database not reachable${why ? `: ${why}` : ''}`);
        todo.push('Create the database and its user in Databases, put them in .env (DB_HOST=127.0.0.1), then run "migrate --force" in Laravel → Artisan (or import your .sql in phpMyAdmin)');
      } else { log(`! artisan could not start${why ? `: ${why}` : ''}`); todo.push(`Fix: ${why || 'the artisan error above'}`); }
    } else {
      const pending = (mout.match(/\bPending\b/g) || []).length;
      log(pending ? `! Database connected; ${pending} migration(s) not run yet` : '✔ Database connected, migrations up to date');
      if (pending) todo.push('Run "migrate --force" in Laravel → Artisan (or import your .sql in phpMyAdmin)');
    }
  }

  await require('./accounts').fixPerms(user).catch(() => {});
  const r = await run('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '30', '-H', `Host: ${d.domain}`, 'http://127.0.0.1/'], { allowFail: true });
  const code = String(r.stdout || '').trim();
  if (/^[23]/.test(code)) log(`✔ ${d.domain} answers (HTTP ${code})`);
  else {
    let err = '';
    try {
      const logs = fs.readdirSync(path.join(app, 'storage/logs')).filter((f) => f.endsWith('.log')).map((f) => path.join(app, 'storage/logs', f))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      if (logs[0]) { const t = fs.readFileSync(logs[0], 'utf8').slice(-60000); const all = t.match(/\.(?:ERROR|CRITICAL|EMERGENCY): [^\n]{0,300}/g); if (all) err = all[all.length - 1].replace(/^\.\w+: /, '').replace(/ \{"(exception|userId)".*$/, '').slice(0, 260); }
    } catch (_) {}
    log(`! ${d.domain} answers HTTP ${code || 'nothing'}${err ? ` — Laravel says: ${err}` : ''}`);
  }
  if (todo.length) { log('\nStill to do:'); for (const t of todo) log(`  • ${t}`); }
  return { code, todo };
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

module.exports = { writeUnit, control, status, logs, syncDomain, removeDomain, syncUser, installDeps, laravelSetup, artisan, appUnit, queueUnit };
