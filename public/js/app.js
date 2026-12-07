import { state, api, GET, POST, esc, icon, $, $$, route, resolve, clearRoutes, toastErr } from './core.js';
import * as home from './views/home.js';
import * as filesV from './views/files.js';
import * as termV from './views/terminal.js';
import * as domainsV from './views/domains.js';
import * as emailV from './views/email.js';
import * as dbV from './views/databases.js';
import * as softV from './views/software.js';
import * as secV from './views/security.js';
import * as advV from './views/advanced.js';
import * as vpsV from './views/vps.js';
import * as adminV from './views/admin.js';
import * as mailV from './views/mailmore.js';
import * as webV from './views/webtools.js';

// ---------- Tool catalogue (cPanel-style home groups) ----------
export const USER_GROUPS = [
  { id: 'files', title: 'Files', colors: ['#2f80ed', '#1c9ad6', '#3c6fd8', '#14a39a', '#5b5fc7'], tools: [
    ['File Manager', 'folder-open', '#/files'], ['Disk Usage', 'hard-drive', '#/disk'], ['FTP Accounts', 'server', '#/ftp'],
    ['Backup', 'database-backup', '#/backups'], ['Git™ Version Control', 'git-branch', '#/git']] },
  { id: 'databases', title: 'Databases', colors: ['#f2994a', '#e07b24', '#d66b1e', '#c45c1a'], tools: [
    ['MySQL® Databases', 'database', '#/databases'], ['MySQL® Database Wizard', 'wand-sparkles', '#/db-wizard'],
    ['phpMyAdmin', 'table-2', '@phpmyadmin', true], ['Remote MySQL®', 'network', '#/remote-mysql']] },
  { id: 'domains', title: 'Domains', colors: ['#27ae60', '#1f9d55', '#2c9f6b', '#178a64'], tools: [
    ['Domains', 'globe', '#/domains'], ['Redirects', 'arrow-right-left', '#/redirects'], ['Zone Editor', 'list', '#/zone-editor'], ['Subdomains', 'git-fork', '#/domains?add=sub'], ['Aliases', 'link', '#/domains?add=alias']] },
  { id: 'email', title: 'Email', colors: ['#eb5757', '#d64545', '#e0663f', '#c9474f', '#b9415f'], tools: [
    ['Email Accounts', 'mail', '#/email'], ['Forwarders', 'forward', '#/forwarders'], ['Email Routing', 'route', '#/email-routing'], ['Autoresponders', 'message-square-reply', '#/autoresponders'],
    ['Email Filters', 'filter', '#/email-filters'], ['Spam Filters', 'shield-ban', '#/spam'], ['Track Delivery', 'mail-search', '#/track-delivery'], ['Email Deliverability', 'mail-check', '#/deliverability'], ['Webmail', 'inbox', '@webmail', true]] },
  { id: 'metrics', title: 'Metrics', colors: ['#9b51e0', '#8a44d1', '#7b3fc4', '#6c3bb5'], tools: [
    ['Visitors', 'users', '#/visitors'], ['Errors', 'triangle-alert', '#/errors'], ['Bandwidth', 'chart-column', '#/bandwidth'], ['Raw Access', 'file-down', '#/raw-access'], ['Resource Usage', 'gauge', '#/resources']] },
  { id: 'security', title: 'Security', colors: ['#2d9cdb', '#2386c0', '#1f77ab', '#1b6a99', '#175b85'], tools: [
    ['SSL/TLS Status', 'shield-check', '#/ssl'], ['SSH Access', 'key-round', '#/ssh'], ['IP Blocker', 'ban', '#/ipblocker'],
    ['Directory Privacy', 'lock', '#/privacy'], ['Hotlink Protection', 'link-2-off', '#/hotlink'], ['Two-Factor Authentication', 'fingerprint', '#/2fa']] },
  { id: 'software', title: 'Software', colors: ['#0f9d8a', '#13897a', '#2b8a6e', '#3b7f5f', '#4a7451', '#16766b'], tools: [
    ['MultiPHP Manager', 'layers', '#/multiphp'], ['MultiPHP INI Editor', 'sliders-horizontal', '#/phpini'], ['Setup Node.js App', 'hexagon', '#/apps/node'],
    ['Setup Python App', 'code', '#/apps/python'], ['Laravel Manager', 'flame', '#/laravel'], ['WordPress Installer', 'rocket', '#/wordpress']] },
  { id: 'vps', title: 'VPS Servers', colors: ['#334e8c', '#28407a'], tools: [['VPS Manager', 'boxes', '#/vps'], ['Create a VPS', 'circle-plus', '#/vps?create=1']] },
  { id: 'advanced', title: 'Advanced', colors: ['#4f5d75', '#5b6b84', '#475569', '#3f4b5e'], tools: [
    ['Terminal', 'terminal', '#/terminal'], ['Cron Jobs', 'calendar-clock', '#/cron'], ['Indexes', 'list-tree', '#/indexes'], ['Error Pages', 'file-warning', '#/error-pages'], ['Process Manager', 'cpu', '#/processes'], ['Jobs & Logs', 'list-checks', '#/jobs']] },
  { id: 'prefs', title: 'Preferences', colors: ['#6b7280', '#64748b'], tools: [['Password & Security', 'lock-keyhole', '#/password'], ['Contact Information', 'at-sign', '#/contact']] },
];

const USER_NAV = [
  ['Tools', 'layout-grid', '#/'], ['File Manager', 'folder-open', '#/files'], ['Domains', 'globe', '#/domains'], ['Email Accounts', 'mail', '#/email'],
  ['Databases', 'database', '#/databases'], ['SSL/TLS', 'shield-check', '#/ssl'], ['VPS Manager', 'boxes', '#/vps'], ['Terminal', 'terminal', '#/terminal'], ['Jobs & Logs', 'list-checks', '#/jobs'],
];
export const ADMIN_NAV = [
  ['Server', [['Dashboard', 'gauge', '#/'], ['Service Manager', 'server-cog', '#/services'], ['Terminal', 'terminal', '#/terminal'], ['File Manager', 'folder-tree', '#/files']]],
  ['Accounts', [['List Accounts', 'users', '#/accounts'], ['Create Account', 'user-plus', '#/accounts/new'], ['Packages', 'package', '#/packages'], ['Resellers', 'briefcase', '#/resellers'], ['cPanel Transfer', 'cloud-download', '#/transfer']]],
  ['VPS', [['VPS Servers', 'boxes', '#/vps']]],
  ['DNS', [['DNS Zones', 'list', '#/dns']]],
  ['Security', [['Firewall', 'shield', '#/firewall'], ['API Tokens', 'key', '#/tokens'], ['Administrators', 'user-cog', '#/admins'], ['Activity Log', 'history', '#/audit']]],
  ['Backup', [['Backups', 'database-backup', '#/backups']]],
  ['Panel', [['Server Settings', 'settings', '#/settings'], ['Updates', 'refresh-cw', '#/updates'], ['Jobs', 'list-checks', '#/jobs'], ['Password & 2FA', 'lock-keyhole', '#/password']]],
];

function applyBrand() {
  if (state.meta && state.meta.brand) document.documentElement.style.setProperty('--brand', state.meta.brand);
  document.title = state.meta ? state.meta.name : 'MonoPanel';
}
const logoHtml = () => (state.meta.logo ? `<img src="${esc(state.meta.logo)}" alt="">` : `<div class="logo">${esc((state.meta.name || 'M')[0])}</div><span>${esc(state.meta.name)}</span>`);

// ---------- Login ----------
function renderLogin(need2fa = false, saved = {}) {
  document.body.innerHTML = `<div class="login-page"><div><form class="login-box" autocomplete="on">
    <div class="lb-brand">${state.meta.logo ? `<img src="${esc(state.meta.logo)}" style="max-height:44px">` : `<div class="logo">${esc(state.meta.name[0])}</div>${esc(state.meta.name)}`}</div>
    <div class="lb-sub">${need2fa ? 'Enter the 6-digit code from your authenticator app' : 'Log in to manage your hosting'}</div>
    <div class="form">
      ${need2fa ? `<div class="field"><label>Security code</label><input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required></div>`
        : `<div class="field"><label>Username</label><input type="text" name="username" autocomplete="username" required value="${esc(saved.username || '')}"></div>
           <div class="field"><label>Password</label><input type="password" name="password" autocomplete="current-password" required></div>`}
      <div class="notice danger hidden" data-err></div>
      <button class="btn" type="submit">${icon('log-in', 'sm')} ${need2fa ? 'Verify' : 'Log in'}</button>
    </div></form>
    <div class="login-foot">${esc(state.meta.hostname)} · ${esc(state.meta.name)} ${esc(state.meta.version)}</div></div></div>`;
  const form = $('form');
  setTimeout(() => $('input', form).focus(), 30);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = need2fa ? { ...saved, code: form.code.value } : { username: form.username.value, password: form.password.value };
    const btn = $('button', form); btn.disabled = true;
    try {
      const r = await api('POST', '/api/login', data);
      if (r.need2fa) return renderLogin(true, data);
      location.hash = '#/'; boot();
    } catch (err) { const n = $('[data-err]'); n.textContent = err.message; n.classList.remove('hidden'); btn.disabled = false; }
  };
}

// ---------- Shell ----------
function renderShell() {
  const me = state.me.user;
  const isAdmin = me.role === 'admin' || me.role === 'reseller';
  const NAV = me.role === 'reseller' ? RESELLER_NAV : ADMIN_NAV;
  const navHtml = isAdmin
    ? `<div class="side-search"><input type="search" placeholder="Search functions…" data-navsearch></div>` + NAV.map(([sec, items]) => `<div class="sec">${sec}</div>` + items.map(([l, ic, h]) => `<a href="${h}" data-nav="${h}">${icon(ic)}<span>${l}</span></a>`).join('')).join('')
    : USER_NAV.map(([l, ic, h]) => `<a href="${h}" data-nav="${h}">${icon(ic)}<span>${l}</span></a>`).join('');
  document.body.innerHTML = `<div id="app">
    <aside class="sidebar"><a class="brand" href="#/">${logoHtml()}</a><nav>${navHtml}</nav><div class="foot">${esc(state.meta.name)} v${esc(state.meta.version)}${me.role === 'admin' ? ' · Admin' : me.role === 'reseller' ? ' · Reseller' : ''}</div></aside>
    <div class="main">
      ${state.me.impersonator ? `<div class="impersonate">${icon('user-check')} You are logged in as <b>${esc(me.username)}</b> (from admin ${esc(state.me.impersonator.username)}). <button class="btn sm" data-return>Return to Admin</button></div>` : ''}
      <header class="topbar">
        <button class="burger" data-burger>${icon('menu')}</button>
        <div class="search">${icon('search')}<input type="search" placeholder="${isAdmin ? 'Search admin functions' : 'Search Tools'} (/)" data-search><div class="search-results hidden"></div></div>
        <div class="usermenu"><button data-um><div class="avatar">${esc(me.username[0].toUpperCase())}</div><span>${esc(me.username)}</span>${icon('chevron-down', 'sm')}</button>
          <div class="dropdown hidden">
            <a href="#/password">${icon('lock-keyhole', 'sm')} Password &amp; Security</a>
            ${isAdmin ? '' : `<a href="#/contact">${icon('at-sign', 'sm')} Contact Information</a>`}
            <a href="#/2fa">${icon('fingerprint', 'sm')} Two-Factor Authentication</a>
            <button data-logout>${icon('log-out', 'sm')} Log out</button>
          </div></div>
        <button class="logout" data-logout2>${icon('log-out', 'sm')} Log out</button>
      </header>
      <section class="content" id="view"></section>
    </div></div>`;
  document.body.classList.toggle('imp', !!state.me.impersonator);
  $('[data-burger]').onclick = () => { if (window.innerWidth < 760) document.body.classList.toggle('mobile-open'); else { document.body.classList.toggle('collapsed'); localStorage.setItem('mp_collapsed', document.body.classList.contains('collapsed') ? '1' : ''); } };
  try { if (localStorage.getItem('mp_collapsed')) document.body.classList.add('collapsed'); } catch (_) {}
  const um = $('.usermenu .dropdown');
  $('[data-um]').onclick = (e) => { e.stopPropagation(); um.classList.toggle('hidden'); };
  document.addEventListener('click', () => um.classList.add('hidden'));
  const logout = async () => { await POST('/api/logout'); state.me = null; location.hash = '#/login'; boot(); };
  $('[data-logout]').onclick = logout; $('[data-logout2]').onclick = logout;
  const ret = $('[data-return]'); if (ret) ret.onclick = async () => { await POST('/api/me/return'); location.hash = '#/accounts'; boot(); };
  setupSearch(isAdmin ? NAV : null);
  const ns = $('[data-navsearch]');
  if (ns) ns.oninput = () => { const q = ns.value.toLowerCase(); $$('.sidebar nav a').forEach((a) => a.classList.toggle('hidden', !!q && !a.textContent.toLowerCase().includes(q))); };
}

function searchIndex(nav) {
  if (nav) return nav.flatMap(([sec, items]) => items.map(([l, ic, h]) => ({ label: l, icon: ic, href: h, group: sec })));
  return USER_GROUPS.flatMap((g) => g.tools.map(([l, ic, h]) => ({ label: l, icon: ic, href: h, group: g.title })));
}
function setupSearch(nav) {
  const input = $('[data-search]'); const box = $('.search-results');
  const idx = searchIndex(nav);
  let sel = 0, items = [];
  const render = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) return box.classList.add('hidden');
    items = idx.filter((t) => t.label.toLowerCase().includes(q) || t.group.toLowerCase().includes(q)).slice(0, 10);
    box.innerHTML = items.length ? items.map((t, i) => `<a href="${t.href}" class="${i === sel ? 'sel' : ''}">${icon(t.icon, 'sm')} ${esc(t.label)} <span class="muted small" style="margin-left:auto">${esc(t.group)}</span></a>`).join('') : '<div class="muted small" style="padding:10px">No matching tools</div>';
    box.classList.remove('hidden');
  };
  input.oninput = () => { sel = 0; render(); };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter' && items[sel]) { openTool(items[sel].href); input.value = ''; box.classList.add('hidden'); }
    else if (e.key === 'Escape') { input.value = ''; box.classList.add('hidden'); }
  };
  box.onclick = (e) => { const a = e.target.closest('a'); if (a) { e.preventDefault(); openTool(a.getAttribute('href')); input.value = ''; box.classList.add('hidden'); } };
  input.onblur = () => setTimeout(() => box.classList.add('hidden'), 150);
  document.addEventListener('keydown', (e) => { if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !document.activeElement.closest('.xterm, .CodeMirror')) { e.preventDefault(); input.focus(); } });
}
export const RESELLER_NAV = [
  ['Reseller', [['Dashboard', 'gauge', '#/'], ['List Accounts', 'users', '#/accounts'], ['Create Account', 'user-plus', '#/accounts/new'], ['Jobs', 'list-checks', '#/jobs'], ['Password & 2FA', 'lock-keyhole', '#/password']]],
];
export async function openPma() {
  const w = window.open('about:blank', '_blank');
  try { const r = await POST('/api/u/phpmyadmin'); if (w) w.location = r.url; else location.href = r.url; }
  catch (e) { if (w) w.close(); toastErr(e); }
}
export function openTool(href) {
  if (href === '@phpmyadmin') return openPma();
  if (href === '@webmail') return window.open(state.me.info.webmail, '_blank');
  if (!href.startsWith('#')) return window.open(href, '_blank');
  location.hash = href;
}

// ---------- Routes ----------
function registerUserRoutes() {
  route('/', home.render);
  route('/files', (el, p) => filesV.render(el, { ...p, base: '/api/u/files', label: 'Home' }));
  route('/disk', advV.diskUsage);
  route('/ftp', advV.ftp);
  route('/backups', advV.backups);
  route('/git', softV.git);
  route('/databases', dbV.databases);
  route('/db-wizard', dbV.wizard);
  route('/remote-mysql', dbV.remote);
  route('/domains', domainsV.list);
  route('/domains/:id', domainsV.detail);
  route('/redirects', domainsV.redirects);
  route('/zone-editor', (el, p) => domainsV.zones(el, { ...p, base: '/api/u/dns' }));
  route('/zone-editor/:id', (el, p) => domainsV.zone(el, { ...p, base: '/api/u/dns' }));
  route('/email', emailV.accounts);
  route('/forwarders', emailV.forwarders);
  route('/email-routing', emailV.routing);
  route('/deliverability', emailV.deliverability);
  route('/visitors', advV.visitors);
  route('/errors', advV.errors);
  route('/bandwidth', advV.bandwidth);
  route('/resources', advV.resources);
  route('/processes', advV.resources);
  route('/ssl', domainsV.ssl);
  route('/ssh', secV.ssh);
  route('/ipblocker', secV.ipBlocker);
  route('/privacy', secV.privacy);
  route('/2fa', secV.twofa);
  route('/password', secV.password);
  route('/contact', secV.contact);
  route('/spam', mailV.spam);
  route('/autoresponders', mailV.autoresponders);
  route('/email-filters', mailV.filters);
  route('/track-delivery', mailV.track);
  route('/error-pages', webV.errorPages);
  route('/indexes', webV.indexes);
  route('/hotlink', webV.hotlink);
  route('/raw-access', webV.rawAccess);
  route('/multiphp', softV.multiphp);
  route('/phpini', softV.phpini);
  route('/apps/:type', softV.apps);
  route('/laravel', softV.laravel);
  route('/wordpress', softV.wordpress);
  route('/terminal', (el, p) => termV.render(el, { ...p, target: 'shell' }));
  route('/cron', advV.cron);
  route('/jobs', (el, p) => advV.jobs(el, { ...p, base: '/api/u/jobs' }));
  route('/vps', vpsV.list);
  route('/vps/:id', vpsV.detail);
}
function registerAdminRoutes() {
  route('/', adminV.dashboard);
  route('/services', adminV.services);
  route('/terminal', (el, p) => termV.render(el, { ...p, target: 'shell', admin: true }));
  route('/files', (el, p) => filesV.render(el, { ...p, base: '/api/admin/files', label: 'Server /' }));
  route('/accounts', adminV.accounts);
  route('/accounts/new', adminV.createAccount);
  route('/accounts/:id', adminV.account);
  route('/packages', adminV.packages);
  route('/resellers', adminV.resellers);
  route('/transfer', adminV.transfer);
  route('/vps', vpsV.list);
  route('/vps/:id', vpsV.detail);
  route('/dns', (el, p) => domainsV.zones(el, { ...p, base: '/api/admin/dns', admin: true }));
  route('/dns/:id', (el, p) => domainsV.zone(el, { ...p, base: '/api/admin/dns', admin: true }));
  route('/firewall', adminV.firewall);
  route('/tokens', adminV.tokens);
  route('/admins', adminV.admins);
  route('/audit', adminV.audit);
  route('/backups', adminV.backups);
  route('/settings', adminV.settings);
  route('/updates', adminV.updates);
  route('/jobs', (el, p) => advV.jobs(el, { ...p, base: '/api/admin/jobs', admin: true }));
  route('/password', secV.password);
  route('/2fa', secV.twofa);
}

function registerResellerRoutes() {
  route('/', adminV.resellerDashboard);
  route('/accounts', adminV.accounts);
  route('/accounts/new', adminV.createAccount);
  route('/accounts/:id', adminV.account);
  route('/jobs', (el, p) => advV.jobs(el, { ...p, base: '/api/reseller/jobs', admin: true }));
  route('/password', secV.password);
  route('/2fa', secV.twofa);
}

let currentCleanup = null;
async function navigate() {
  if (!state.me) return;
  const old = $('#view'); if (!old) return;
  const view = old.cloneNode(false); // fresh element: drops listeners left by the previous page
  old.replaceWith(view);
  const r = resolve(location.hash || '#/');
  if (typeof currentCleanup === 'function') { try { currentCleanup(); } catch (_) {} }
  currentCleanup = null;
  document.body.classList.remove('mobile-open');
  $$('.sidebar nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === '#' + (r ? r.path : '')));
  view.scrollTop = 0;
  if (!r) { view.innerHTML = `<div class="card"><div class="body">Page not found. <a href="#/">Go home</a></div></div>`; return; }
  view.innerHTML = '<div class="loading"><span class="spin"></span></div>';
  try {
    const cleanup = await r.handler(view, { ...r.params, ...r.query, query: r.query });
    currentCleanup = cleanup;
  } catch (e) {
    view.innerHTML = `<div class="notice danger">${icon('triangle-alert')} <div>${esc(e.message)}</div></div>`;
  }
}

export async function refreshMe() { state.me = await GET('/api/me'); return state.me; }

async function boot() {
  try { state.meta = await GET('/api/meta'); } catch (e) { document.body.innerHTML = `<div class="loading">Cannot reach the panel: ${esc(e.message)}</div>`; return; }
  applyBrand();
  try { await refreshMe(); } catch (_) { state.me = null; }
  if (!state.me) { if (state.meta.setup) { document.body.innerHTML = `<div class="login-page"><div class="login-box"><div class="lb-brand">${esc(state.meta.name)}</div><p>No administrator exists yet. On the server run:</p><pre class="log">cd /opt/monopanel && npm run admin -- create-admin admin 'YourStrongPassword'</pre></div></div>`; return; } return renderLogin(); }
  if (location.hash === '#/login') location.hash = '#/';
  renderShell();
  clearRoutes();
  if (state.me.user.role === 'admin') registerAdminRoutes(); else if (state.me.user.role === 'reseller') registerResellerRoutes(); else registerUserRoutes();
  navigate();
}

window.addEventListener('hashchange', navigate);
window.addEventListener('unhandledrejection', (e) => { if (e.reason && e.reason.message) toastErr(e.reason); });
boot();
