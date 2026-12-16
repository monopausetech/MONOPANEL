import { state, api, GET, POST, esc, icon, $, $$, route, resolve, clearRoutes, toastErr, loading } from './core.js';
import { logoSvg, markSvg } from './logo.js';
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

import * as newV from './views/newtools.js';
import * as phpV from './views/php.js';
import { USER_GROUPS, ADMIN_NAV, RESELLER_NAV } from './catalog.js';
import { applyDisplay, uiTheme, renderMeridianShell, setActive, bindPaletteKeys, switchTheme, canUse } from './meridian/shell.js';
import * as merDash from './meridian/dashboard.js';
import * as merWeb from './meridian/websites.js';
import * as merHubs from './meridian/hubs.js';

export { USER_GROUPS, ADMIN_NAV, RESELLER_NAV };

const USER_NAV = [
  ['Tools', 'layout-grid', '#/'], ['File Manager', 'folder-open', '#/files'], ['Domains', 'globe', '#/domains'], ['Email Accounts', 'mail', '#/email-accounts'],
  ['Databases', 'database', '#/databases'], ['SSL/TLS', 'shield-check', '#/ssl'], ['VPS Manager', 'boxes', '#/vps'], ['Terminal', 'terminal', '#/terminal'], ['Jobs & Logs', 'list-checks', '#/jobs'],
];

function applyBrand() {
  document.title = state.meta ? state.meta.name : 'MonoPanel';
}
// Custom logo (Settings) → that image; default name → the MonoPanel logo; another panel name → mark + name.
const isDefaultName = () => !state.meta.name || state.meta.name === 'MonoPanel';
const logoHtml = () => (state.meta.logo ? `<img src="${esc(state.meta.logo)}" alt="">`
  : isDefaultName() ? logoSvg('brand-logo') : `<span class="brand-mark">${markSvg()}</span><span>${esc(state.meta.name)}</span>`);

// ---------- Login ----------
function renderLogin(need2fa = false, saved = {}) {
  document.body.innerHTML = `<div class="login-page"><div><form class="login-box" autocomplete="on">
    <div class="lb-brand">${state.meta.logo ? `<img src="${esc(state.meta.logo)}" style="max-height:44px">` : isDefaultName() ? logoSvg('lb-logo') : `<span class="brand-mark">${markSvg()}</span>${esc(state.meta.name)}`}</div>
    <div class="lb-hi">Welcome back 👋</div>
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
    : USER_NAV.filter(([, , h]) => canUse(h)).map(([l, ic, h]) => `<a href="${h}" data-nav="${h}">${icon(ic)}<span>${l}</span></a>`).join('');
  document.body.innerHTML = `<div id="app">
    <aside class="sidebar"><a class="brand" href="#/">${logoHtml()}</a><nav>${navHtml}</nav><div class="foot">${esc(state.meta.name)} v${esc(state.meta.version)}${me.role === 'admin' ? ' · Admin' : me.role === 'reseller' ? ' · Reseller' : ''}</div></aside>
    <div class="main">
      ${state.me.impersonator ? `<div class="impersonate">${icon('user-check')} You are logged in as <b>${esc(me.username)}</b> (from admin ${esc(state.me.impersonator.username)}). <button class="btn sm" data-return>Return to Admin</button></div>` : ''}
      <header class="topbar">
        <button class="burger" data-burger>${icon('menu')}</button>
        <div class="search">${icon('search')}<input type="search" placeholder="${isAdmin ? 'Search admin functions' : 'Search Tools'} (/)" data-search><div class="search-results hidden"></div></div>
        ${(state.me.ui || {}).allowSwitch !== false || isAdmin ? `<button class="logout" data-newui title="Switch to the new Meridian interface">${icon('sparkles', 'sm')} Try the new look</button>` : ''}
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
  const nu = $('[data-newui]'); if (nu) nu.onclick = () => switchTheme('meridian');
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
function registerUserRoutes(mer) {
  if (mer) {
    route('/', merDash.dashboard);
    route('/websites', merWeb.hub);
    route('/websites/:id', merWeb.manage);
    route('/email', merHubs.emailHub);
    route('/email/:id', merHubs.emailAccount);
    route('/files', merHubs.filesHub);
    route('/databases', merHubs.databasesHub);
    route('/databases/:name', merHubs.databaseDetail);
    route('/security', merHubs.securityHub);
    route('/performance', merHubs.performanceHub);
    route('/tools', merHubs.allTools);
  } else {
    route('/', home.render);
    route('/email', emailV.accounts);
    route('/files', (el, p) => filesV.render(el, { ...p, base: '/api/u/files', label: 'Home' }));
    route('/databases', dbV.databases);
    route('/websites', merWeb.hub);
    route('/websites/:id', merWeb.manage);
    route('/security', merHubs.securityHub);
    route('/performance', merHubs.performanceHub);
    route('/tools', home.render);
  }
  route('/preferences', merHubs.preferences);
  route('/file-manager', (el, p) => filesV.render(el, { ...p, base: '/api/u/files', label: 'Home' }));
  route('/disk', advV.diskUsage);
  route('/ftp', advV.ftp);
  route('/backups', advV.backups);
  route('/git', softV.git);
  route('/db-wizard', dbV.wizard);
  route('/remote-mysql', dbV.remote);
  route('/domains', domainsV.list);
  route('/domains/:id', domainsV.detail);
  route('/redirects', domainsV.redirects);
  route('/zone-editor', (el, p) => domainsV.zones(el, { ...p, base: '/api/u/dns' }));
  route('/zone-editor/:id', (el, p) => domainsV.zone(el, { ...p, base: '/api/u/dns' }));
  route('/track-dns', newV.trackDns);
  route('/email-accounts', emailV.accounts);
  route('/forwarders', emailV.forwarders);
  route('/lists', newV.mailingLists);
  route('/email-routing', emailV.routing);
  route('/deliverability', emailV.deliverability);
  route('/address-importer', newV.addressImporter);
  route('/email-disk', newV.emailDisk);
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
  route('/tokens', newV.apiTokens);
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
  route('/php', phpV.phpAdmin);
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
  route('/processes', newV.processes);
  route('/diskusage', newV.diskUsage);
  route('/power', newV.power);
  route('/features', newV.features);
  route('/mailqueue', newV.mailQueue);
  route('/mysql', newV.mysqlProcesses);
  route('/bruteforce', newV.bruteForce);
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
let navSeq = 0;
async function navigate() {
  if (!state.me) return;
  const old = $('#view'); if (!old) return;
  const view = old.cloneNode(false); // fresh element: drops listeners left by the previous page
  old.replaceWith(view);
  const r = resolve(location.hash || '#/');
  if (typeof currentCleanup === 'function') { try { currentCleanup(); } catch (_) {} }
  currentCleanup = null;
  document.body.classList.remove('mobile-open');
  document.documentElement.classList.remove('mobile-open');
  $$('.m-drawer').forEach((d) => d.remove());
  if (document.documentElement.classList.contains('mer')) setActive(r ? r.path : '');
  else $$('.sidebar nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === '#' + (r ? r.path : '')));
  view.scrollTop = 0;
  const mm = $('.m-main'); if (mm) mm.scrollTop = 0;
  if (!r) { view.innerHTML = `<div class="card"><div class="body">Page not found. <a href="#/">Go home</a></div></div>`; return; }
  if (state.me.user.role === 'user' && !canUse('#' + r.path, document.documentElement.classList.contains('mer'))) { view.innerHTML = `<div class="notice warn">${icon('lock')} <div>This tool is not included in your hosting package.</div></div>`; return; }
  const seq = ++navSeq;
  view.innerHTML = '';
  const slow = setTimeout(() => { if (seq === navSeq && !view.firstElementChild) view.innerHTML = loading(); }, 160);
  try {
    const cleanup = await r.handler(view, { ...r.params, ...r.query, query: r.query });
    currentCleanup = cleanup;
  } catch (e) {
    if (seq === navSeq) view.innerHTML = `<div class="notice danger">${icon('triangle-alert')} <div>${esc(e.message)}</div></div>`;
  } finally {
    clearTimeout(slow);
    if (seq === navSeq && view.querySelector(':scope > .mp-load')) view.innerHTML = '';   // a page that drew nothing never keeps the loader
  }
}

export async function refreshMe() { state.me = await GET('/api/me'); return state.me; }

async function logoutNow() { await POST('/api/logout'); state.me = null; location.hash = '#/login'; boot(); }

async function boot() {
  try { state.meta = await GET('/api/meta'); } catch (e) {
    document.body.innerHTML = `<div class="mp-splash"><div class="mp-splash-in"><img src="/img/monopanel-mark.svg" alt="" class="mp-splash-mark sad"><div class="mp-splash-t">Can’t reach the panel</div><div class="mp-splash-s">${esc(e.message)}</div><button class="btn" onclick="location.reload()">Try again</button></div></div>`; return;
  }
  applyBrand();
  try { await refreshMe(); } catch (_) { state.me = null; }
  applyDisplay();
  if (!state.me) { if (state.meta.setup) { document.body.innerHTML = `<div class="login-page"><div class="login-box"><div class="lb-brand">${esc(state.meta.name)}</div><p>No administrator exists yet. On the server run:</p><pre class="log">cd /opt/monopanel && npm run admin -- create-admin admin 'YourStrongPassword'</pre></div></div>`; return; } return renderLogin(); }
  if (location.hash === '#/login') location.hash = '#/';
  applyDisplay();
  const mer = uiTheme() === 'meridian';
  if (mer) renderMeridianShell({ onLogout: logoutNow, onReturn: async () => { await POST('/api/me/return'); location.hash = '#/accounts'; boot(); } });
  else { renderShell(); applyBrand(); }
  bindPaletteKeys();
  clearRoutes();
  if (state.me.user.role === 'admin') registerAdminRoutes(); else if (state.me.user.role === 'reseller') registerResellerRoutes(); else registerUserRoutes(mer);
  navigate();
}

window.addEventListener('hashchange', navigate);
window.addEventListener('unhandledrejection', (e) => { if (e.reason && e.reason.message) toastErr(e.reason); });
boot();
