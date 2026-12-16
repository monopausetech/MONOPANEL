'use strict';
// PHP versions and extensions — WHM → PHP Versions & Extensions (like EasyApache in WHM).
// Extensions are switched on or off per PHP version for the whole server, for websites (PHP-FPM) and the command
// line together, so composer, artisan and cron see the same extensions as the site. Users pick a version per
// domain in MultiPHP Manager and can see which extensions each version has.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const db = require('../db');
const { run, service, DRY } = require('../lib/exec');
const { bad } = require('../lib/util');
const { phpVersions } = require('../lib/system');

const KNOWN_VERSIONS = ['7.4', '8.0', '8.1', '8.2', '8.3', '8.4', '8.5'];
// Modules most sites, phpMyAdmin and webmail rely on: they can't be switched off from the panel.
const PROTECTED = ['mysqli', 'mysqlnd', 'pdo', 'pdo_mysql', 'mbstring', 'xml', 'dom', 'simplexml', 'xmlreader', 'xmlwriter', 'curl', 'ctype',
  'fileinfo', 'tokenizer', 'iconv', 'zip', 'intl', 'sqlite3', 'pdo_sqlite', 'opcache', 'phar', 'posix', 'exif', 'gettext', 'sockets'];
// Packages that make PHP work at all (or the panel's own tools): never removed from the panel.
const CORE_PKGS = ['cli', 'fpm', 'common', 'mysql', 'xml', 'mbstring', 'curl', 'opcache', 'readline', 'zip', 'intl', 'sqlite3'];
// php<v>-<x> packages that are not extensions
const NOT_EXT = new Set(['cli', 'fpm', 'cgi', 'common', 'dev', 'phpdbg', 'embed', 'dbg', 'litespeed', 'apache2', 'xsl', 'json']);
const APT = ['-y', '-q', '-o', 'DPkg::Lock::Timeout=300', '-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold'];
const APT_ENV = { DEBIAN_FRONTEND: 'noninteractive' };
const SETUP = path.join(config.root, 'scripts', 'setup-php.sh');

const ver = (v) => { const s = String(v || ''); if (!/^\d\.\d$/.test(s)) bad('Bad PHP version'); return s; };
const installedVer = (v) => { const s = ver(v); if (!phpVersions().includes(s)) bad(`PHP ${s} is not installed`); return s; };
const pkgName = (v, p) => { const s = String(p || '').trim(); if (!new RegExp(`^php${v.replace('.', '\\.')}-[a-z0-9][a-z0-9.+-]*$`).test(s)) bad(`Bad package name: ${s}`); return s; };
const lazyWeb = () => require('./webserver');

async function reloadFpm(v) { await service('reload', `php${v}-fpm`).catch(() => service('restart', `php${v}-fpm`).catch(() => {})); }

// Installed php<v>-* packages.
async function installedPackages(v) {
  const r = await run('dpkg-query', ['-W', '-f=${Package} ${Status}\\n', `php${v}-*`], { allowFail: true });
  return String(r.stdout || '').split('\n').filter((l) => / install ok installed$/.test(l)).map((l) => l.split(' ')[0]);
}

async function extensionDir(v) {
  const r = await run(`/usr/bin/php${v}`, ['-n', '-r', 'echo ini_get("extension_dir");'], { allowFail: true, timeout: 20000 });
  return String(r.stdout || '').trim();
}
// module → package suffix, from the package that owns <extension_dir>/<module>.so (dpkg -S)
async function moduleOwners(v, extDir, names) {
  const out = {};
  const files = names.map((n) => `${extDir}/${n}.so`).filter((f) => fs.existsSync(f));
  if (!files.length) return out;
  const r = await run('dpkg', ['-S', ...files], { allowFail: true, timeout: 30000 });
  for (const line of String(r.stdout || '').split('\n')) {
    const m = line.match(/^(php\d\.\d-[^:,\s]+)(?:[^:]*)?: (\S+)\.so$/);
    if (m) out[path.basename(m[2])] = m[1].slice(`php${v}-`.length);
  }
  return out;
}

function enabledIn(v, sapi) {
  const s = new Set();
  try { for (const f of fs.readdirSync(`${config.phpDir}/${v}/${sapi}/conf.d`)) { const m = f.match(/^\d+-(.+)\.ini$/); if (m) s.add(m[1]); } } catch (_) {}
  return s;
}

// Modules PHP reports as loaded (`php -m`), lower-case, without the Zend section.
async function loadedModules(v) {
  if (DRY) return ['bcmath', 'core', 'curl', 'gmp', 'mbstring', 'mysqli', 'openssl', 'pdo_mysql'];
  const r = await run(`/usr/bin/php${v}`, ['-m'], { allowFail: true, timeout: 30000 });
  const out = String(r.stdout || '');
  const php = out.split('[Zend Modules]')[0].replace('[PHP Modules]', '');
  return [...new Set(php.split('\n').map((l) => l.trim().toLowerCase().replace(/^zend opcache$/, 'opcache')).filter(Boolean))].sort();
}

// ---- versions ----
async function versions() {
  const installed = phpVersions();
  const def = lazyWeb().defaultPhp();
  const used = {};
  for (const r of db.prepare(`SELECT php_version AS v, COUNT(*) AS n FROM domains WHERE type IN ('php', 'laravel') AND kind != 'alias' GROUP BY php_version`).all()) used[r.v] = r.n;
  const cand = {};
  const r = await run('apt-cache', ['policy', ...KNOWN_VERSIONS.map((v) => `php${v}-fpm`)], { allowFail: true, timeout: 60000 });
  let cur = null;
  for (const line of String(r.stdout || '').split('\n')) {
    const m = line.match(/^php(\d\.\d)-fpm:/);
    if (m) { cur = m[1]; continue; }
    const c = cur && line.match(/Candidate:\s*(\S+)/);
    if (c) cand[cur] = c[1] !== '(none)' ? c[1] : null;
  }
  const all = [...new Set([...KNOWN_VERSIONS, ...installed])].sort((a, b) => parseFloat(a) - parseFloat(b));
  return all.map((v) => ({ version: v, installed: installed.includes(v), installable: !installed.includes(v) && !!cand[v], package: cand[v] || null, default: v === def, domains: used[v] || 0 }))
    .filter((x) => x.installed || x.installable);
}

async function installVersion(v, log = () => {}) {
  v = ver(v);
  if (phpVersions().includes(v)) bad(`PHP ${v} is already installed`);
  log(`Installing PHP ${v} with the standard extensions…`);
  const r = await run('bash', [SETUP, v], { log, allowFail: true, timeout: 3600000, env: APT_ENV });
  if (!fs.existsSync(`${config.phpDir}/${v}/fpm`)) throw new Error(`PHP ${v} could not be installed${r.stderr ? `: ${String(r.stderr).trim().slice(-300)}` : ''}`);
  log(`PHP ${v} installed. Pick it per domain in MultiPHP Manager.`);
}

function checkRemoveVersion(v) {
  v = installedVer(v);
  const web = lazyWeb();
  if (v === web.defaultPhp()) bad(`PHP ${v} is the server default (used by phpMyAdmin and webmail)`);
  const n = db.prepare(`SELECT COUNT(*) AS n FROM domains WHERE php_version = ? AND type IN ('php', 'laravel') AND kind != 'alias'`).get(v).n;
  if (n) bad(`${n} site(s) still use PHP ${v}: switch them to another version in MultiPHP Manager first`);
  if (phpVersions().length < 2) bad('This is the only PHP version');
  return v;
}
function checkRemovePackage(v, pkg) {
  v = installedVer(v);
  const p = pkgName(v, pkg);
  if (CORE_PKGS.includes(p.slice(`php${v}-`.length))) bad(`${p} is part of PHP itself and stays installed (switch single extensions off instead)`);
  return p;
}

async function removeVersion(v, log = () => {}) {
  v = checkRemoveVersion(v);
  const web = lazyWeb();
  if (v === web.defaultPhp()) bad(`PHP ${v} is the server default (used by phpMyAdmin and webmail)`);
  const n = db.prepare(`SELECT COUNT(*) AS n FROM domains WHERE php_version = ? AND type IN ('php', 'laravel') AND kind != 'alias'`).get(v).n;
  if (n) bad(`${n} site(s) still use PHP ${v}: switch them to another version in MultiPHP Manager first`);
  if (phpVersions().length < 2) bad('This is the only PHP version');
  const pkgs = await installedPackages(v);
  log(`Removing ${pkgs.length} package(s) of PHP ${v}…`);
  if (pkgs.length) await run('apt-get', ['purge', ...APT, ...pkgs], { log, timeout: 1800000, env: APT_ENV });
  // pools the panel wrote are not package files: remove what is left of /etc/php/<v>
  if (!DRY && /^\d\.\d$/.test(v)) fs.rmSync(`${config.phpDir}/${v}`, { recursive: true, force: true });
  log(`PHP ${v} removed.`);
}

// ---- extensions ----
async function extensions(v) {
  v = installedVer(v);
  const fpm = enabledIn(v, 'fpm');
  const cli = enabledIn(v, 'cli');
  let names = [];
  try { names = fs.readdirSync(`${config.phpDir}/${v}/mods-available`).filter((f) => f.endsWith('.ini')).map((f) => f.slice(0, -4)); } catch (_) {}
  // a removed package leaves its .ini behind: only list modules whose library is still there
  const extDir = await extensionDir(v);
  if (extDir && !DRY) names = names.filter((n) => fs.existsSync(`${extDir}/${n}.so`));
  const owners = DRY ? {} : await moduleOwners(v, extDir, names);
  const modules = names.sort().map((name) => ({
    name, on: fpm.has(name), cli: cli.has(name), package: owners[name] ? `php${v}-${owners[name]}` : null,
    protected: PROTECTED.includes(name), removable: !!owners[name] && !CORE_PKGS.includes(owners[name]) && owners[name] !== 'common',
  }));
  const loaded = await loadedModules(v);
  const builtin = loaded.filter((m) => !names.includes(m));
  const broken = new Map((await brokenModules(v)).map((b) => [b.name, b.why]));
  for (const m of modules) if (broken.has(m.name)) m.broken = broken.get(m.name);
  const installed = await installedPackages(v);
  const r = await run('apt-cache', ['pkgnames', `php${v}-`], { allowFail: true, timeout: 60000 });
  const available = [...new Set(String(r.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean))]
    .filter((p) => !installed.includes(p) && !NOT_EXT.has(p.slice(`php${v}-`.length)) && !/-(dbgsym|dev)$/.test(p))
    .sort();
  return { version: v, modules, builtin, available };
}

async function setModule(v, name, on) {
  v = installedVer(v);
  if (!/^[a-z0-9_]+$/.test(String(name))) bad('Bad extension name');
  if (!fs.existsSync(`${config.phpDir}/${v}/mods-available/${name}.ini`)) bad(`${name} is not installed for PHP ${v}`);
  if (!on && PROTECTED.includes(name)) bad(`${name} is needed by most sites and the panel's tools, so it stays on`);
  const tool = on ? 'phpenmod' : 'phpdismod';
  for (const sapi of ['fpm', 'cli']) await run(tool, ['-v', v, '-s', sapi, name], { timeout: 60000 });
  await reloadFpm(v);
}

// Extensions that are switched on but fail to load ("Unable to load dynamic library 'x.so'"): a package built for
// another PHP build. They print a warning on every PHP command, so they are switched off and reported.
async function brokenModules(v) {
  if (DRY) return [];
  const r = await run(`/usr/bin/php${v}`, ['-m'], { allowFail: true, timeout: 30000 });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  const bad = new Map();
  for (const m of out.matchAll(/Unable to load dynamic library '([^']+?)(?:\.so)?'[^\n]*?\(([^\n]*)/g)) bad.set(path.basename(m[1]).replace(/\.so$/, ''), m[2].replace(/\)+ in Unknown.*$/, '').slice(0, 200));
  return [...bad].map(([name, why]) => ({ name, why }));
}
async function disableBroken(v, log = () => {}) {
  const broken = await brokenModules(v);
  for (const b of broken) {
    if (!/^[a-z0-9_]+$/.test(b.name) || PROTECTED.includes(b.name)) continue;
    for (const sapi of ['fpm', 'cli']) await run('phpdismod', ['-v', v, '-s', sapi, b.name], { allowFail: true });
    log(`! ${b.name} does not work with this PHP ${v} build, so it was switched off (${b.why})`);
  }
  return broken;
}

async function installPackages(v, packages, log = () => {}) {
  v = installedVer(v);
  const list = [...new Set((Array.isArray(packages) ? packages : [packages]).map((p) => pkgName(v, p)))];
  if (!list.length) bad('Choose an extension to install');
  log(`Installing ${list.join(', ')}…`);
  await run('apt-get', ['install', ...APT, ...list], { log, timeout: 1800000, env: APT_ENV });
  const broken = await disableBroken(v, log);
  await reloadFpm(v);
  log(broken.length ? 'Done. The other new extensions are on for websites and the command line.' : 'Done. New extensions are switched on for websites and the command line.');
}

async function removePackage(v, pkg, log = () => {}) {
  const p = checkRemovePackage(v, pkg);
  v = String(v);
  log(`Removing ${p}…`);
  await run('apt-get', ['remove', ...APT, p], { log, timeout: 1800000, env: APT_ENV });
  await reloadFpm(v);
  log('Done.');
}

// For users: the extensions each installed version has (what their sites can use).
let loadedCache = { at: 0, data: null };
async function loadedByVersion() {
  if (loadedCache.data && Date.now() - loadedCache.at < 60000) return loadedCache.data;
  const data = {};
  for (const v of phpVersions()) data[v] = await loadedModules(v);
  loadedCache = { at: Date.now(), data };
  return data;
}

module.exports = { disableBroken, checkRemoveVersion, checkRemovePackage, versions, installVersion, removeVersion, extensions, setModule, installPackages, removePackage, loadedByVersion, PROTECTED };
