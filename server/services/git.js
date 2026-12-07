'use strict';
// Git Version Control: clone/pull a repository into a site, run its deploy script, auto-deploy via webhook.
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const { runAs, writeFile } = require('../lib/exec');
const { v, bad, randomToken, now, shQuote } = require('../lib/util');
const accounts = require('./accounts');

const DEFAULT_SCRIPTS = {
  laravel: `composer install --no-dev --optimize-autoloader --no-interaction
php artisan migrate --force
php artisan config:cache
php artisan route:cache
php artisan view:cache`,
  node: `npm ci --omit=dev || npm install --omit=dev
npm run build --if-present`,
  python: `[ -d venv ] || python3 -m venv venv
venv/bin/pip install -r requirements.txt`,
  php: `[ -f composer.json ] && composer install --no-dev --optimize-autoloader --no-interaction || true`,
  static: `[ -f package.json ] && (npm ci && npm run build) || true`,
};

const workDir = (d) => d.app_root || d.doc_root;
const userOf = (d) => db.prepare('SELECT * FROM users WHERE id = ?').get(d.user_id);

async function deployKey(user) {
  const home = accounts.home(user.linux_user);
  const key = `${home}/.ssh/id_ed25519`;
  const exists = (await runAs(user.linux_user, 'test', ['-f', key], { allowFail: true })).code === 0;
  if (!exists) await runAs(user.linux_user, 'ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', key, '-C', `${user.username}@${settings.get('hostname')}`]);
  return (await runAs(user.linux_user, 'cat', [`${key}.pub`])).stdout.trim();
}

function configure(user, d, { repo, branch, script }) {
  if (repo) {
    repo = String(repo).trim();
    if (!/^(https:\/\/[^\s'"`;]+|git@[A-Za-z0-9.-]+:[^\s'"`;]+|ssh:\/\/[^\s'"`;]+)$/.test(repo)) bad('Use an https:// or git@host:owner/repo.git URL');
  }
  if (branch !== undefined && !/^[A-Za-z0-9._\/-]{1,100}$/.test(branch)) bad('Invalid branch name');
  if (script !== undefined && String(script).length > 10000) bad('Deploy script too long');
  db.prepare('UPDATE domains SET git_repo = ?, git_branch = ?, git_script = ?, git_token = COALESCE(git_token, ?) WHERE id = ?').run(
    repo === undefined ? d.git_repo : repo || null, branch || d.git_branch || 'main', script === undefined ? d.git_script : script, randomToken(18), d.id);
  return db.prepare('SELECT * FROM domains WHERE id = ?').get(d.id);
}

async function deploy(domainId, log) {
  const d = db.prepare('SELECT * FROM domains WHERE id = ?').get(domainId);
  if (!d || !d.git_repo) bad('No repository configured');
  const user = userOf(d);
  const u = user.linux_user;
  const dir = workDir(d);
  const branch = d.git_branch || 'main';
  const env = { GIT_SSH_COMMAND: 'ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes', GIT_TERMINAL_PROMPT: '0',
    PATH: `${config.etcDir}/php-bin/${d.php_version || '8.3'}:/usr/local/bin:/usr/bin:/bin` };
  await runAs(u, 'mkdir', ['-p', '--', dir]);
  const isRepo = (await runAs(u, 'git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { allowFail: true, env })).code === 0;
  if (!isRepo) {
    log(`Initialising repository in ${dir}`);
    await runAs(u, 'git', ['-C', dir, 'init', '-q'], { env, log });
    await runAs(u, 'git', ['-C', dir, 'remote', 'add', 'origin', d.git_repo], { env, log });
  } else await runAs(u, 'git', ['-C', dir, 'remote', 'set-url', 'origin', d.git_repo], { env, log, allowFail: true });
  log(`Fetching ${branch} from ${d.git_repo}`);
  await runAs(u, 'git', ['-C', dir, 'fetch', '--depth', '50', 'origin', branch], { env, log, timeout: 900000 });
  await runAs(u, 'git', ['-C', dir, 'checkout', '-f', '-B', branch, `origin/${branch}`], { env, log });
  await runAs(u, 'git', ['-C', dir, 'submodule', 'update', '--init', '--recursive'], { env, log, allowFail: true });
  const head = (await runAs(u, 'git', ['-C', dir, 'log', '-1', '--format=%h %s'], { env })).stdout.trim();
  log(`Checked out ${head}`);
  const script = (d.git_script ?? DEFAULT_SCRIPTS[d.type] ?? '').trim();
  if (script) {
    const file = `${accounts.home(u)}/.monopanel/deploy-${d.id}.sh`;
    await runAs(u, 'mkdir', ['-p', '--', `${accounts.home(u)}/.monopanel`]);
    await runAs(u, 'dd', [`of=${file}`, 'status=none'], { input: `set -e\ncd ${shQuote(dir)}\n${script}\n` });
    log('Running deploy script…');
    await runAs(u, 'bash', [file], { cwd: dir, env, log, timeout: 1800000 });
  }
  db.prepare('UPDATE domains SET git_last_deploy = ? WHERE id = ?').run(`${now()} — ${head}`, d.id);
  const apps = require('./apps');
  if ((d.type === 'node' || d.type === 'python') && d.app_enabled) { log('Restarting app'); await apps.control(d, 'restart'); }
  if (d.type === 'laravel' && d.laravel_queue) { log('Restarting queue worker'); await apps.syncDomain(d, d); }
}

function queueDeploy(user, d) {
  return jobs.create({ userId: d.user_id, type: 'deploy', title: `Deploy: ${d.domain}` }, ({ log }) => deploy(d.id, log));
}

module.exports = { deployKey, configure, deploy, queueDeploy, DEFAULT_SCRIPTS };
