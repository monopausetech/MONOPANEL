'use strict';
// Domains, subdomains, aliases (parked) and their site type.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const { runAs, run, DRY } = require('../lib/exec');
const { v, bad, fail, within, bool } = require('../lib/util');
const { phpVersions } = require('../lib/system');
const web = require('./webserver');
const accounts = require('./accounts');

const lazy = (m) => require(`./${m}`);
const TYPES = ['php', 'laravel', 'static', 'node', 'python', 'proxy', 'vps', 'redirect'];

function list(user) {
  return db.prepare(`SELECT d.*, p.domain AS parent_domain FROM domains d LEFT JOIN domains p ON p.id = d.parent_id
    WHERE d.user_id = ? ORDER BY CASE d.kind WHEN 'main' THEN 0 WHEN 'addon' THEN 1 WHEN 'sub' THEN 2 ELSE 3 END, d.domain`).all(user.id)
    .map(redact);
}
function redact(d) { return { ...d, git_token: d.git_token ? '••••' : null }; }
function get(user, id) {
  const d = db.prepare('SELECT * FROM domains WHERE id = ?').get(id);
  if (!d || (user.role !== 'admin' && d.user_id !== user.id)) fail(404, 'Domain not found');
  return d;
}
function byName(name) { return db.prepare('SELECT * FROM domains WHERE domain = ?').get(name); }

function resolveDocRoot(user, input, fallback) {
  const home = accounts.home(user.linux_user);
  let p = String(input || '').trim() || fallback;
  if (!p.startsWith('/')) p = `${home}/${p}`;
  const abs = within(home, p.slice(home.length));
  if (abs === home) bad('Document root cannot be the home directory itself');
  return abs;
}

function nextAppPort() {
  const used = new Set(db.prepare('SELECT app_port FROM domains WHERE app_port IS NOT NULL').all().map((r) => r.app_port));
  for (let p = config.appPortStart; p < config.appPortStart + 9000; p++) if (!used.has(p)) return p;
  bad('No free application ports');
}

const PLACEHOLDER = (domain, panel) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${domain}</title>
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f6f9;color:#243447;display:flex;min-height:100vh;align-items:center;justify-content:center}
.c{text-align:center;padding:40px}h1{font-size:28px;margin:0 0 8px}p{color:#5b6b7c}</style></head>
<body><div class="c"><h1>${domain}</h1><p>This site is hosted with ${panel}. Upload your files to get started.</p></div></body></html>
`;

async function prepareDocRoot(user, docRoot, domain) {
  await runAs(user.linux_user, 'mkdir', ['-p', '--', docRoot]);
  const r = await runAs(user.linux_user, 'find', [docRoot, '-mindepth', '1', '-maxdepth', '1', '-print', '-quit'], { allowFail: true });
  if (!DRY && !r.stdout.trim()) {
    await runAs(user.linux_user, 'tee', [`${docRoot}/index.html`], { input: PLACEHOLDER(domain, settings.get('panel_name')) });
  }
}

function normalizeTypeFields(user, type, input, existing = {}) {
  const f = {};
  if (!TYPES.includes(type)) bad('Unknown site type');
  if (type === 'proxy') f.proxy_target = v.url(input.proxyTarget !== undefined ? input.proxyTarget : existing.proxy_target);
  if (type === 'redirect') {
    f.redirect_url = v.url(input.redirectUrl !== undefined ? input.redirectUrl : existing.redirect_url);
    f.redirect_code = [301, 302, 307, 308].includes(+input.redirectCode) ? +input.redirectCode : existing.redirect_code || 301;
    f.redirect_keep_path = input.redirectKeepPath !== undefined ? (bool(input.redirectKeepPath) ? 1 : 0) : existing.redirect_keep_path ?? 1;
  }
  if (type === 'node' || type === 'python') {
    f.app_port = existing.app_port || nextAppPort();
    const cmd = input.appCmd !== undefined ? input.appCmd : existing.app_cmd;
    f.app_cmd = v.noNewline(cmd || (type === 'node' ? 'npm start' : 'venv/bin/gunicorn --bind 127.0.0.1:$PORT app:app'), 'Start command', 500);
  }
  if (type === 'vps') {
    const vpsId = input.vpsId !== undefined ? input.vpsId : existing.vps_id;
    const s = db.prepare('SELECT * FROM vps WHERE id = ?').get(vpsId);
    if (!s || (user.role !== 'admin' && s.user_id !== user.id)) bad('Choose one of your VPS servers');
    f.vps_id = s.id;
    f.vps_port = v.port(input.vpsPort !== undefined ? input.vpsPort : existing.vps_port || 80);
  }
  return f;
}

async function create(user, input) {
  const kind = ['main', 'addon', 'sub', 'alias'].includes(input.kind) ? input.kind : 'addon';
  let domain;
  let parent = null;
  if (kind === 'sub') {
    parent = input.parentId ? get(user, input.parentId) : byName(v.domain(input.parentDomain));
    if (!parent || parent.user_id !== user.id) bad('Choose one of your domains for the subdomain');
    const label = String(input.subdomain || '').trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(label)) bad('Invalid subdomain');
    domain = v.domain(`${label}.${parent.domain}`);
  } else domain = v.domain(input.domain);
  if (byName(domain)) bad(`${domain} already exists on this server`);
  if (kind !== 'alias' && kind !== 'main') accounts.checkLimit(user, 'domains');

  if (kind === 'alias') {
    const target = get(user, input.parentId);
    if (target.kind === 'alias') bad('Cannot alias an alias');
    const id = db.prepare(`INSERT INTO domains (user_id, domain, kind, parent_id, type) VALUES (?,?,?,?,?)`).run(user.id, domain, 'alias', target.id, target.type).lastInsertRowid;
    await afterCreate(user, db.prepare('SELECT * FROM domains WHERE id = ?').get(id), input);
    return get(user, id);
  }

  const type = input.type || 'php';
  const home = accounts.home(user.linux_user);
  const defaultRoot = kind === 'main' ? `${home}/public_html` : `${home}/${domain}`;
  let docRoot = resolveDocRoot(user, input.docRoot, defaultRoot);
  let appRoot = null;
  if (type === 'laravel') {
    appRoot = docRoot.replace(/\/public$/, '');
    if (!docRoot.endsWith('/public')) docRoot = `${docRoot}/public`;
  } else if (type === 'node' || type === 'python') appRoot = docRoot;
  const vers = phpVersions();
  const php = input.phpVersion && vers.includes(input.phpVersion) ? input.phpVersion : web.defaultPhp();
  const typeFields = normalizeTypeFields(user, type, input);
  const row = {
    user_id: user.id, domain, kind, parent_id: parent ? parent.id : null, type, doc_root: docRoot, app_root: appRoot,
    php_version: php, htaccess: bool(input.htaccess) ? 1 : 0, www: input.www === undefined ? 1 : (bool(input.www) ? 1 : 0),
    app_env: '{}', ...typeFields,
  };
  const cols = Object.keys(row);
  const id = db.prepare(`INSERT INTO domains (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c])).lastInsertRowid;
  const d = db.prepare('SELECT * FROM domains WHERE id = ?').get(id);
  try {
    if (!['proxy', 'vps', 'redirect'].includes(type)) await prepareDocRoot(user, type === 'laravel' ? appRoot : docRoot, domain);
    if (type === 'laravel') await runAs(user.linux_user, 'mkdir', ['-p', '--', docRoot]);
    await afterCreate(user, d, input);
  } catch (e) {
    db.prepare('DELETE FROM domains WHERE id = ?').run(id);
    await web.removeDomainConfig(domain).catch(() => {});
    throw e;
  }
  return get(user, id);
}

async function afterCreate(user, d, input = {}) {
  await web.applyDomain(d.id);
  if (d.type === 'node' || d.type === 'python') await lazy('apps').writeUnit(d);
  if (d.type === 'vps') await lazy('vps').mapDomain(d);
  const dns = lazy('dns');
  if (d.kind === 'sub') await dns.addHostRecords(user, d.domain).catch(() => {});
  else if (!input.skipDns) await dns.createZone(user, d.domain).catch(() => {});
  if (d.kind !== 'sub') await lazy('email').addDomain(d).catch(() => {});
  if (settings.bool('autossl') && !input.skipSsl) lazy('ssl').queueIssue(user, d.kind === 'alias' ? d.parent_id : d.id, { quiet: true });
}

async function update(user, d, input) {
  if (d.kind === 'alias') bad('Aliases follow their main domain. Edit that domain instead.');
  const changes = {};
  const type = input.type || d.type;
  if (input.type && input.type !== d.type) {
    Object.assign(changes, { type }, normalizeTypeFields(user, type, input, d));
    if (type === 'laravel' && !String(input.docRoot || d.doc_root).endsWith('/public')) {
      changes.app_root = String(input.docRoot || d.doc_root).replace(/\/$/, '');
      changes.doc_root = `${changes.app_root}/public`;
    } else if (type === 'node' || type === 'python') changes.app_root = d.app_root || d.doc_root;
  } else Object.assign(changes, normalizeTypeFields(user, type, input, d));
  if (input.docRoot !== undefined) {
    changes.doc_root = resolveDocRoot(user, input.docRoot, d.doc_root);
    if (type === 'laravel') changes.app_root = changes.doc_root.replace(/\/public$/, '');
    if (type === 'node' || type === 'python') changes.app_root = changes.doc_root;
  }
  if (input.appRoot !== undefined && input.appRoot) changes.app_root = resolveDocRoot(user, input.appRoot, d.app_root);
  if (input.phpVersion !== undefined) {
    if (!phpVersions().includes(input.phpVersion)) bad('That PHP version is not installed');
    changes.php_version = input.phpVersion;
  }
  for (const [k, col] of [['htaccess', 'htaccess'], ['forceHttps', 'force_https'], ['www', 'www'], ['appEnabled', 'app_enabled'],
    ['laravelQueue', 'laravel_queue'], ['laravelScheduler', 'laravel_scheduler']]) {
    if (input[k] !== undefined) changes[col] = bool(input[k]) ? 1 : 0;
  }
  if (changes.force_https && !d.ssl) bad('Install an SSL certificate before forcing HTTPS');
  if (input.appEnv !== undefined) {
    const env = typeof input.appEnv === 'string' ? JSON.parse(input.appEnv || '{}') : input.appEnv;
    for (const [k, val] of Object.entries(env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) bad(`Invalid variable name: ${k}`);
      v.noNewline(val, `Value of ${k}`);
    }
    changes.app_env = JSON.stringify(env);
  }
  if (input.mailRouting !== undefined) changes.mail_routing = input.mailRouting === 'remote' ? 'remote' : 'local';
  if (!Object.keys(changes).length) return get(user, d.id);
  const prev = { ...d };
  const sets = Object.keys(changes).map((k) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE domains SET ${sets} WHERE id = ?`).run(...Object.values(changes), d.id);
  try {
    const nd = db.prepare('SELECT * FROM domains WHERE id = ?').get(d.id);
    if (nd.doc_root !== prev.doc_root && !['proxy', 'vps', 'redirect'].includes(nd.type)) await runAs(user.linux_user, 'mkdir', ['-p', '--', nd.doc_root]);
    await web.applyDomain(d.id);
    await web.syncPools(accounts.getUser(user.id));
    await lazy('apps').syncDomain(nd, prev);
    if (nd.type === 'vps' || prev.type === 'vps') await lazy('vps').mapDomain(nd, prev);
    if (changes.laravel_scheduler !== undefined) await lazy('cron').sync(user.id);
    if (changes.mail_routing !== undefined) { await lazy('email').sync(); await lazy('dns').syncMailRecords(user, nd).catch(() => {}); }
  } catch (e) {
    const cols = Object.keys(changes);
    db.prepare(`UPDATE domains SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((k) => prev[k]), d.id);
    await web.applyDomain(d.id).catch(() => {});
    throw e;
  }
  return get(user, d.id);
}

async function remove(user, d, { force = false } = {}) {
  if (d.kind === 'main' && !force) bad('The main domain cannot be removed. Ask your host to change it.');
  for (const a of db.prepare(`SELECT * FROM domains WHERE parent_id = ? AND kind = 'alias'`).all(d.id)) await remove(user, a, { force: true });
  if (d.kind === 'sub') {
    for (const s of db.prepare(`SELECT * FROM domains WHERE parent_id = ? AND kind = 'sub'`).all(d.id)) await remove(user, s, { force: true });
  } else {
    for (const s of db.prepare(`SELECT * FROM domains WHERE parent_id = ? AND kind = 'sub'`).all(d.id)) db.prepare('UPDATE domains SET parent_id = NULL WHERE id = ?').run(s.id);
  }
  await lazy('apps').removeDomain(d).catch(() => {});
  if (d.type === 'vps') await lazy('vps').unmapDomain(d).catch(() => {});
  db.prepare('DELETE FROM domains WHERE id = ?').run(d.id);
  if (d.kind === 'alias') await web.applyDomain(d.parent_id).catch(() => {});
  else await web.removeDomainConfig(d.domain);
  if (d.kind === 'sub') await lazy('dns').removeHostRecords(user, d.domain).catch(() => {});
  else await lazy('dns').deleteZone(d.domain).catch(() => {});
  await lazy('email').removeDomain(d).catch(() => {});
  if (d.ssl && d.ssl_source !== 'custom') await run('certbot', ['delete', '--non-interactive', '--cert-name', d.domain], { allowFail: true });
  await lazy('cron').sync(user.id);
  await web.syncPools(accounts.getUser(user.id));
}

// Redirects (path-level)
function listRedirects(user) {
  return db.prepare('SELECT r.*, d.domain FROM redirects r JOIN domains d ON d.id = r.domain_id WHERE d.user_id = ? ORDER BY d.domain, r.path').all(user.id);
}
async function addRedirect(user, { domainId, path, target, code }) {
  const d = get(user, domainId);
  path = String(path || '').trim();
  if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]*$/.test(path) || /[\s"{};]/.test(path)) bad('Path must start with / and contain no spaces');
  target = v.url(target);
  code = [301, 302, 307, 308].includes(+code) ? +code : 301;
  const id = db.prepare('INSERT INTO redirects (domain_id, path, target, code) VALUES (?,?,?,?)').run(d.id, path, target, code).lastInsertRowid;
  try { await web.applyDomain(d.id); } catch (e) { db.prepare('DELETE FROM redirects WHERE id = ?').run(id); throw e; }
}
async function deleteRedirect(user, id) {
  const r = db.prepare('SELECT r.*, d.user_id FROM redirects r JOIN domains d ON d.id = r.domain_id WHERE r.id = ?').get(id);
  if (!r || r.user_id !== user.id) fail(404, 'Redirect not found');
  db.prepare('DELETE FROM redirects WHERE id = ?').run(id);
  await web.applyDomain(r.domain_id);
}

// ---- Site doctor: "403 Forbidden" on a site almost always means its folder has no home page, because the site
// was uploaded into a subfolder (zips often hold one top folder) or is a Laravel app whose page is in public/.
// checkSite finds where the site really is; fixSite points the domain there. Files are never moved or deleted.
const HOME_PAGES = ['index.php', 'index.html', 'index.htm', 'default.html', 'default.htm', 'home.html', 'home.htm'];
async function checkSite(user, d) {
  if (!['php', 'laravel', 'static'].includes(d.type) || d.kind === 'alias' || !d.doc_root) return { ok: true, applicable: false };
  const root = d.doc_root.replace(/\/+$/, '');
  const names = ['artisan', ...HOME_PAGES].flatMap((n, i) => (i ? ['-o', '-name', n] : ['-name', n]));
  const r = await runAs(user.linux_user, 'find', [root, '-maxdepth', '5',
    '(', '-name', 'node_modules', '-o', '-name', 'vendor', '-o', '-name', '.git', '-o', '-name', '.trash', ')', '-prune', '-o',
    '-type', 'f', '(', ...names, '-o', '-iname', '*.zip', '-o', '-iname', '*.tar.gz', '-o', '-iname', '*.tgz', ')', '-print'],
  { allowFail: true, timeout: 60000 });
  const found = String(r.stdout || '').split('\n').filter((p) => p.startsWith(root + '/'));
  const rel = (p) => p.slice(root.length + 1);
  const depth = (p) => rel(p).split('/').length;
  const has = (p) => found.includes(p);
  const homePage = found.find((p) => depth(p) === 1 && HOME_PAGES.includes(path.basename(p)));
  const isLaravelRoot = d.type === 'laravel' && has(`${root}/index.php`);
  if (homePage || isLaravelRoot) return { ok: true, applicable: true, docRoot: root, homePage: homePage ? path.basename(homePage) : 'index.php' };
  const out = { ok: false, applicable: true, docRoot: root, fix: null, candidates: [], archives: [] };
  // a Laravel app anywhere inside: <app>/artisan + <app>/public/index.php
  const laravel = found.filter((p) => path.basename(p) === 'artisan' && has(`${path.dirname(p)}/public/index.php`))
    .map((p) => path.dirname(p)).sort((a, b) => a.length - b.length);
  if (laravel.length) {
    const app = laravel[0];
    out.fix = { type: 'laravel', docRoot: `${app}/public`, appRoot: app, kind: 'laravel',
      note: has(`${app}/vendor/autoload.php`) || fs.existsSync(`${app}/vendor/autoload.php`) ? '' : 'The app has no vendor folder yet: run "composer install" in it (Terminal), and make sure its .env exists.' };
  }
  // folders holding a home page, shallowest first
  const dirs = [...new Set(found.filter((p) => HOME_PAGES.includes(path.basename(p)) && depth(p) > 1).map((p) => path.dirname(p)))]
    .filter((p) => !laravel.some((a) => p === `${a}/public` || p.startsWith(`${a}/`)))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  out.candidates = dirs.slice(0, 10);
  if (!out.fix && dirs.length) {
    const top = dirs.filter((p) => p.split('/').length === dirs[0].split('/').length);
    if (top.length === 1) out.fix = { docRoot: top[0], kind: 'folder' };
  }
  out.archives = found.filter((p) => depth(p) === 1 && /\.(zip|tar\.gz|tgz)$/i.test(p));
  if (!out.fix && !dirs.length && out.archives.length === 1) out.fix = { extract: out.archives[0], kind: 'archive' };
  out.reason = out.fix ? (out.fix.kind === 'laravel' ? `This is a Laravel app in ${rel(out.fix.appRoot)}/` : out.fix.kind === 'folder' ? `The site is in the subfolder ${rel(out.fix.docRoot)}/`
    : `The site is still zipped (${rel(out.fix.extract)})`) : dirs.length ? `Several subfolders have a home page: ${dirs.slice(0, 4).map(rel).join(', ')}` : 'There is no home page (index.html or index.php) in the site folder';
  return out;
}

// Apply what checkSite found: extract a lone archive, then point the domain at the folder with the home page.
async function fixSite(user, d, { depth = 0, log = () => {} } = {}) {
  const c = await checkSite(user, d);
  if (c.ok || !c.fix) { log(c.ok ? `✔ ${d.domain} has a home page (${c.homePage}) in ${c.docRoot}` : `! ${c.reason}`); return { ...c, changed: false }; }
  log(`→ ${c.reason}`);
  if (c.fix.kind === 'archive') {
    if (depth) return { ...c, changed: false };
    const filesSvc = lazy('files');
    const scope = filesSvc.scopeForUser(user);
    const home = accounts.home(user.linux_user);
    log(`→ Extracting ${path.basename(c.fix.extract)}…`);
    await filesSvc.extract(scope, c.fix.extract.slice(home.length), c.docRoot.slice(home.length) || '/');
    const after = await fixSite(user, get(user, d.id), { depth: 1, log });
    return { ...after, extracted: c.fix.extract, changed: true };
  }
  const input = c.fix.kind === 'laravel' ? { type: 'laravel', docRoot: c.fix.docRoot } : { docRoot: c.fix.docRoot };
  const nd = await update(user, d, input);
  log(`✔ ${d.domain} now opens ${nd.doc_root}${nd.type === 'laravel' ? ' (Laravel: only public/ is reachable from the web)' : ''}`);
  await accounts.fixPerms(user).catch(() => {});
  let setup = null;
  if (nd.type === 'laravel') setup = await lazy('apps').laravelSetup(get(user, d.id), log);
  return { ...c, changed: true, docRoot: nd.doc_root, type: nd.type, setup };
}

module.exports = { checkSite, fixSite, list, get, byName, create, update, remove, listRedirects, addRedirect, deleteRedirect, TYPES, resolveDocRoot, redact };
