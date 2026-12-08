'use strict';
// Self-update from a GitHub (or any git) repository: check, update, rollback, auto-update and push webhook.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const { run } = require('../lib/exec');
const { bad, v } = require('../lib/util');

const DIR = config.root;
const isRepo = () => fs.existsSync(path.join(DIR, '.git'));

function gitArgs() {
  const token = settings.get('update_token');
  return token ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`] : [];
}
const git = (args, opts = {}) => run('git', [...gitArgs(), '-C', DIR, ...args], { env: { GIT_TERMINAL_PROMPT: '0' }, timeout: 300000, ...opts });

async function status() {
  const repo = settings.get('update_repo');
  const branch = settings.get('update_branch') || 'main';
  const out = { version: config.version, repo, branch, isRepo: isRepo(), autoUpdate: settings.bool('auto_update'), webhook: `/hooks/update/${settings.get('update_secret')}` };
  if (!out.isRepo) return out;
  out.current = (await git(['log', '-1', '--format=%h|%s|%ci'], { allowFail: true })).stdout.trim();
  out.previous = settings.get('update_previous');
  return out;
}

async function check() {
  const repo = settings.get('update_repo');
  if (!repo) bad('Set the GitHub repository URL first');
  if (!isRepo()) return { connected: false, message: 'This install is not a git checkout yet. Click "Connect & update" to switch it to the repository.' };
  const branch = settings.get('update_branch') || 'main';
  await git(['remote', 'set-url', 'origin', repo], { allowFail: true }).then(async (r) => { if (r.code) await git(['remote', 'add', 'origin', repo]); });
  await git(['fetch', 'origin', branch]);
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const remote = (await git(['rev-parse', `origin/${branch}`])).stdout.trim();
  const log = head === remote ? '' : (await git(['log', '--format=%h %s (%cr)', `HEAD..origin/${branch}`], { allowFail: true })).stdout.trim();
  return { connected: true, upToDate: head === remote, head: head.slice(0, 7), remote: remote.slice(0, 7), changes: log ? log.split('\n') : [] };
}

async function apply(log, { target } = {}) {
  const repo = settings.get('update_repo');
  const branch = settings.get('update_branch') || 'main';
  if (!repo) bad('Set the GitHub repository URL first');
  if (!isRepo()) {
    log('Connecting this install to the repository…');
    await git(['init', '-q']);
    await git(['remote', 'add', 'origin', repo], { allowFail: true });
  }
  await git(['remote', 'set-url', 'origin', repo], { allowFail: true });
  log(`Fetching ${branch} from ${repo}`);
  await git(['fetch', 'origin', branch], { log });
  const before = (await git(['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim();
  const lockBefore = fs.existsSync(path.join(DIR, 'package-lock.json')) ? fs.readFileSync(path.join(DIR, 'package-lock.json'), 'utf8') : '';
  const pkgBefore = fs.readFileSync(path.join(DIR, 'package.json'), 'utf8');
  await git(['reset', '--hard', target || `origin/${branch}`], { log });
  const after = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  if (before && before !== after) settings.set('update_previous', before);
  const lockAfter = fs.existsSync(path.join(DIR, 'package-lock.json')) ? fs.readFileSync(path.join(DIR, 'package-lock.json'), 'utf8') : '';
  if (lockBefore !== lockAfter || pkgBefore !== fs.readFileSync(path.join(DIR, 'package.json'), 'utf8') || !fs.existsSync(path.join(DIR, 'node_modules'))) {
    log('Dependencies changed — installing…');
    try {
      await run('npm', [lockAfter ? 'ci' : 'install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: DIR, log, timeout: 1800000 });
      // A Node.js / native-module mismatch crashes node on start instead of failing npm — test it now.
      const check = path.join(DIR, 'scripts', 'check-native.sh');
      if (fs.existsSync(check)) await run('bash', [check, '--fix'], { cwd: DIR, log, timeout: 900000 });
    } catch (e) {
      if (before && before !== after) {
        log(`Dependencies failed — going back to ${before.slice(0, 7)} so the panel keeps running`);
        await git(['reset', '--hard', before], { log });
        await run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: DIR, log, timeout: 1800000, allowFail: true });
        settings.set('update_previous', '');
      }
      throw e;
    }
  }
  if (fs.existsSync(path.join(DIR, 'scripts', 'post-update.sh'))) {
    log('Running scripts/post-update.sh');
    await run('bash', [path.join(DIR, 'scripts', 'post-update.sh')], { cwd: DIR, log, timeout: 1800000 });
  }
  log(before === after ? 'Already up to date.' : `Updated ${before.slice(0, 7) || '(new)'} → ${after.slice(0, 7)}. Restarting the panel…`);
  if (before !== after) setTimeout(() => process.exit(0), 1500); // systemd restarts the service
}

function queueUpdate(opts = {}) {
  return jobs.create({ type: 'update', title: opts.target ? 'Panel rollback' : 'Panel update' }, ({ log }) => apply(log, opts));
}
function queueRollback() {
  const prev = settings.get('update_previous');
  if (!prev || !/^[0-9a-f]{7,40}$/.test(prev)) bad('No previous version recorded');
  return queueUpdate({ target: prev });
}

function configure({ repo, branch, token, autoUpdate }) {
  if (repo !== undefined) settings.set('update_repo', repo ? v.url(repo, ['https:']) : '');
  if (branch !== undefined) { if (!/^[A-Za-z0-9._\/-]{1,100}$/.test(branch)) bad('Invalid branch'); settings.set('update_branch', branch); }
  if (token !== undefined && token !== '••••') settings.set('update_token', String(token).trim());
  if (autoUpdate !== undefined) settings.set('auto_update', autoUpdate ? '1' : '0');
}

async function autoTick() {
  if (!settings.bool('auto_update') || !settings.get('update_repo') || !isRepo()) return;
  try { const c = await check(); if (c.connected && !c.upToDate) queueUpdate(); } catch (_) {}
}

module.exports = { status, check, queueUpdate, queueRollback, configure, autoTick };
