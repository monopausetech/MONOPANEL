import { logoSvg, markSvg } from '../logo.js';
// Meridian shell: header (search, theme switch, help, notifications, display mode, avatar),
// grouped collapsible sidebar, footer, command palette (Ctrl/⌘ K), help drawer and "Ask AI".
import { state, GET, POST, PUT, esc, icon, $, $$, toast, toastErr, fmtDate } from '../core.js';
import { USER_GROUPS, TOOL_FEATURE, MER_USER_NAV, HUB_OF, USER_ACTIONS, ADMIN_NAV, ADMIN_ACTIONS, RESELLER_NAV } from '../catalog.js';

const LOGO_MARK = '<svg viewBox="0 0 64 64"><path d="M14 48V16h8.5l9.5 15 9.5-15H50v32h-8V29.5L32 44 22 29.5V48z" fill="#fff"/></svg>';
const role = () => state.me.user.role;

// ---------- Preferences / theme ----------
export function prefs() { return (state.me && state.me.prefs) || {}; }
export function uiTheme() {
  if (!state.me) return state.meta && state.meta.defaultUi === 'classic' ? 'classic' : 'meridian';
  const p = prefs();
  return p.theme || (state.me.ui && state.me.ui.default) || 'meridian';
}
const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
export function applyDisplay() {
  const html = document.documentElement;
  const mer = uiTheme() === 'meridian';
  html.classList.toggle('mer', mer);
  const mode = prefs().mode || localStorage.getItem('mp_mode') || 'light';
  html.classList.toggle('dark', mer && (mode === 'dark' || (mode === 'system' && mq && mq.matches)));
  html.classList.toggle('collapsed', mer && !!prefs().collapsed);
  const accent = (state.me && state.me.ui && state.me.ui.accent) || (state.meta && state.meta.accent);
  if (mer && accent) html.style.setProperty('--accent', accent); else html.style.removeProperty('--accent');
  // Classic uses the admin's brand colour; Meridian derives everything from the accent.
  if (!mer && state.meta && state.meta.brand) html.style.setProperty('--brand', state.meta.brand); else html.style.removeProperty('--brand');
}
if (mq && mq.addEventListener) mq.addEventListener('change', () => { if ((prefs().mode || 'light') === 'system') applyDisplay(); });
export async function savePrefs(patch) {
  Object.assign(state.me.prefs = state.me.prefs || {}, patch);
  if (patch.mode) try { localStorage.setItem('mp_mode', patch.mode); } catch (_) {}
  applyDisplay();
  try { state.me.prefs = await PUT('/api/me/prefs', patch); } catch (e) { toastErr(e); }
}
export const featureOff = (f) => !!(f && state.me && (state.me.features || []).includes(f));
export function canUse(href, hub = false) {
  if (!state.me || role() !== 'user') return true;
  const s = state.me.summary || {};
  const key = href.split('?')[0];
  if (hub && key === '#/files') return !(featureOff('filemanager') && featureOff('ftp') && featureOff('backups'));
  if (featureOff(TOOL_FEATURE[href] || TOOL_FEATURE[key] || TOOL_FEATURE['#/' + key.split('/')[1]])) return false;
  if (href.startsWith('#/vps') && !(s.vps && s.vps.max > 0)) return false;
  if (href === '#/terminal' && !(s.shellMode > 0)) return false;
  return true;
}

// ---------- Navigation model ----------
function navGroups() {
  if (role() === 'admin') return ADMIN_NAV.map(([g, items]) => [g, items]);
  if (role() === 'reseller') return RESELLER_NAV;
  return MER_USER_NAV.map(([g, items]) => [g, items.filter(([, , h]) => canUse(h, true))]).filter(([, items]) => items.length);
}
export function setActive(path) {
  const hub = HUB_OF['/' + (path || '').split('/')[1]] || null;
  let best = null;
  $$('.m-side nav a').forEach((a) => {
    const h = a.getAttribute('href').slice(1);
    const hit = h === '/' ? path === '/' : (path === h || path.startsWith(h + '/') || (role() === 'user' && hub === h));
    if (hit && (!best || h.length > best.h.length)) best = { a, h };
    a.classList.remove('active');
  });
  if (best) best.a.classList.add('active');
}

// ---------- Shell ----------
export function renderMeridianShell({ onLogout, onReturn }) {
  const me = state.me.user;
  const ui = state.me.ui || {};
  const greetName = esc(me.username);
  const nav = navGroups().map(([g, items]) => `${g ? `<div class="grp">${esc(g)}</div>` : ''}${items.map(([l, ic, h]) => `<a href="${h}" title="${esc(l)}">${icon(ic)}<span>${esc(l)}</span></a>`).join('')}`).join('');
  const logo = state.meta.logo ? `<img src="${esc(state.meta.logo)}" alt="">`
    : (!state.meta.name || state.meta.name === 'MonoPanel') ? logoSvg('m-logo-svg')
    : `<span class="mk">${markSvg()}</span><span class="wm">${esc(splitName(state.meta.name)[0])}<b>${esc(splitName(state.meta.name)[1])}</b></span>`;
  const mode = prefs().mode || localStorage.getItem('mp_mode') || 'light';
  document.body.innerHTML = `<div class="m-app">
    ${state.me.impersonator ? `<div class="m-banner">${icon('user-check', 'sm')} Logged in as <b>${greetName}</b> from ${esc(state.me.impersonator.username)}. <button class="btn sm light" data-return>Return to ${esc(state.me.impersonator.username)}</button></div>` : ''}
    <header class="m-top">
      <div style="display:flex;align-items:center"><button class="m-icon-btn m-burger" data-burger title="Menu">${icon('panel-left')}</button><a class="m-logo" href="#/" title="${esc(state.meta.name)}">${logo}</a></div>
      <button class="m-search" data-pal>${icon('search', 'sm')}<span>Search…</span><kbd>${isMac() ? '⌘' : 'Ctrl'} K</kbd></button>
      <div class="m-right">
        ${ui.allowSwitch !== false || me.role !== 'user' ? `<button class="m-ghost" data-classic title="Switch to the classic cPanel-style layout">${icon('undo-2', 'sm')}<span class="lbl">Classic Theme</span></button>` : ''}
        <button class="m-icon-btn" data-help title="Help">${icon('circle-help')}</button>
        <button class="m-icon-btn" data-bell title="Notifications">${icon('bell')}<i class="pip hidden"></i></button>
        <div class="m-seg" title="Display">
          <button data-mode="light" class="${mode === 'light' ? 'on' : ''}" title="Light">${icon('sun')}</button>
          <button data-mode="system" class="${mode === 'system' ? 'on' : ''}" title="System">${icon('monitor')}</button>
          <button data-mode="dark" class="${mode === 'dark' ? 'on' : ''}" title="Dark">${icon('moon')}</button>
        </div>
        <button class="m-avatar" data-avatar title="${greetName}">${esc(me.username[0].toUpperCase())}</button>
      </div>
    </header>
    <div class="m-body">
      <aside class="m-side"><nav>${nav}</nav><button class="m-collapse" data-collapse>${icon(prefs().collapsed ? 'panel-left' : 'panel-left-close')}<span>Collapse</span></button></aside>
      <main class="m-main"><section class="content" id="view"></section>
        <footer class="m-foot"><span>© ${new Date().getFullYear()} ${esc(state.meta.name)} · ${esc(state.meta.hostname)}</span><span>${esc(state.meta.name)} v${esc(state.meta.version)}${me.role === 'admin' ? ' · WHM' : me.role === 'reseller' ? ' · Reseller' : ''}</span></footer>
      </main>
    </div>
    ${state.meta.ai && !featureOff('ai') ? `<button class="m-ask" data-ask><span class="b">${icon('sparkles', 'sm')}</span>Ask AI</button>` : ''}
  </div>`;
  applyDisplay();

  $('[data-burger]').onclick = () => document.documentElement.classList.toggle('mobile-open');
  $('[data-collapse]').onclick = () => savePrefs({ collapsed: !prefs().collapsed }).then(() => { $('[data-collapse]').innerHTML = `${icon(prefs().collapsed ? 'panel-left' : 'panel-left-close')}<span>Collapse</span>`; });
  $('[data-pal]').onclick = () => openPalette();
  $$('[data-mode]').forEach((b) => (b.onclick = () => { $$('[data-mode]').forEach((x) => x.classList.toggle('on', x === b)); savePrefs({ mode: b.dataset.mode }); }));
  const cl = $('[data-classic]'); if (cl) cl.onclick = () => switchTheme('classic');
  $('[data-help]').onclick = () => openHelp();
  $('[data-bell]').onclick = (e) => { e.stopPropagation(); openNotifications(); };
  $('[data-avatar]').onclick = (e) => { e.stopPropagation(); openAvatar(onLogout); };
  const ret = $('[data-return]'); if (ret) ret.onclick = onReturn;
  const ask = $('[data-ask]'); if (ask) ask.onclick = () => openAssistant();
  document.addEventListener('click', closePops);
  checkNotifications();
}
function splitName(n) { n = String(n || 'MonoPanel'); const m = /^(.*?)([A-Z][a-z]+)$/.exec(n); return m && m[1] ? [m[1], m[2]] : [n, '']; }
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export async function switchTheme(theme) {
  await savePrefs({ theme });
  location.reload();
}
function closePops() { $$('.m-pop').forEach((p) => p.remove()); }

function openAvatar(onLogout) {
  closePops();
  const me = state.me.user;
  const pop = document.createElement('div');
  pop.className = 'm-pop';
  pop.innerHTML = `<div class="ph"><b>${esc(me.username)}</b><small>${me.role === 'user' ? esc((state.me.info && state.me.info.mainDomain) || 'Hosting account') : me.role === 'admin' ? 'Server administrator' : 'Reseller'}</small></div>
    ${me.role === 'user' ? `<a href="#/preferences">${icon('settings-2', 'sm')} Account Preferences</a>` : `<a href="#/settings">${icon('settings-2', 'sm')} ${me.role === 'admin' ? 'Server Settings' : 'Settings'}</a>`}
    <a href="#/password">${icon('lock-keyhole', 'sm')} Password</a>
    <a href="#/2fa">${icon('fingerprint', 'sm')} Two-Step Verification</a>
    ${me.role === 'user' ? `<a href="#/contact">${icon('at-sign', 'sm')} Contact Information</a>` : ''}
    <button class="mi" data-out>${icon('log-out', 'sm')} Log Out</button>`;
  pop.onclick = (e) => e.stopPropagation();
  $('.m-top').appendChild(pop);
  $$('a', pop).forEach((a) => a.addEventListener('click', closePops));
  $('[data-out]', pop).onclick = onLogout;
}

// ---------- Notifications (recent background jobs) ----------
const jobsUrl = () => (role() === 'admin' ? '/api/admin/jobs' : role() === 'reseller' ? '/api/reseller/jobs' : '/api/u/jobs');
async function checkNotifications() {
  try {
    const jobs = await GET(jobsUrl());
    const seen = Number(localStorage.getItem('mp_seen_job') || 0);
    const pip = $('[data-bell] .pip');
    if (pip) pip.classList.toggle('hidden', !jobs.some((j) => j.id > seen && j.status !== 'running' && j.status !== 'queued'));
  } catch (_) {}
}
async function openNotifications() {
  closePops();
  const pop = document.createElement('div');
  pop.className = 'm-pop m-notes';
  pop.innerHTML = '<div class="ph"><b>Notifications</b><small>Recent background tasks</small></div><div class="loading"><span class="spin"></span></div>';
  pop.onclick = (e) => e.stopPropagation();
  $('.m-top').appendChild(pop);
  try {
    const jobs = (await GET(jobsUrl())).slice(0, 12);
    if (jobs.length) localStorage.setItem('mp_seen_job', String(Math.max(...jobs.map((j) => j.id))));
    $('.loading', pop).outerHTML = jobs.length ? jobs.map((j) => `<a class="m-note" href="#/jobs"><span class="dot ${j.status === 'success' ? 'ok' : j.status === 'failed' ? 'danger' : 'warn'}"></span><div><b style="font-weight:600">${esc(j.title || j.type)}</b><small>${esc({ success: 'Completed', failed: 'Failed', running: 'Running…', queued: 'Queued' }[j.status] || j.status)} · ${fmtDate(j.created_at)}</small></div></a>`).join('')
      + `<a href="#/jobs" style="justify-content:center;font-weight:600">View all activity</a>` : '<div class="m-empty" style="padding:24px">You’re all caught up.</div>';
    $$('a', pop).forEach((a) => a.addEventListener('click', closePops));
    const pip = $('[data-bell] .pip'); if (pip) pip.classList.add('hidden');
  } catch (e) { pop.innerHTML += `<div class="m-empty">${esc(e.message)}</div>`; }
}

// ---------- Drawers ----------
function drawer(title, ic) {
  $$('.m-drawer').forEach((d) => d.remove());
  const d = document.createElement('div');
  d.className = 'm-drawer';
  d.innerHTML = `<header><span class="m-chipic">${icon(ic, 'sm')}</span><h3>${esc(title)}</h3><button class="m-icon-btn" data-x>${icon('x')}</button></header><div class="db"></div>`;
  document.body.appendChild(d);
  $('[data-x]', d).onclick = () => d.remove();
  return d;
}
function openHelp() {
  const d = drawer('Help', 'life-buoy');
  const info = state.me.info;
  const k = isMac() ? '⌘' : 'Ctrl';
  $('.db', d).innerHTML = `
    <div class="m-label">Keyboard shortcuts</div>
    <dl class="m-kv" style="grid-template-columns:1fr auto"><dt>Search &amp; jump anywhere</dt><dd><kbd>${k}</kbd> <kbd>K</kbd> or <kbd>/</kbd></dd><dt>Move through results</dt><dd><kbd>↑</kbd> <kbd>↓</kbd> <kbd>↵</kbd></dd><dt>Close dialogs</dt><dd><kbd>Esc</kbd></dd></dl>
    ${info ? `<div class="m-label">Your hosting</div><dl class="m-kv" style="grid-template-columns:130px 1fr"><dt>Username</dt><dd>${esc(state.me.user.username)}</dd><dt>Primary domain</dt><dd>${esc(info.mainDomain || '—')}</dd><dt>Server IP</dt><dd class="mono">${esc(info.ip)}</dd><dt>Nameservers</dt><dd>${info.nameservers.map(esc).join('<br>')}</dd><dt>Home directory</dt><dd class="mono">${esc(info.home)}</dd><dt>Webmail</dt><dd><a href="${esc(info.webmail)}" target="_blank" rel="noopener">${esc(info.webmail)}</a></dd></dl>` : ''}
    <div class="m-label">Where things are</div>
    <div class="m-prompts">${(role() === 'user' ? [
      ['Websites & Apps', 'Add domains and subdomains, install WordPress, deploy Node.js/Laravel from Git, change PHP.', '#/websites'],
      ['Email', 'Mailboxes, forwarders, mailing lists, spam filters and deliverability (SPF/DKIM/DMARC).', '#/email'],
      ['Files', 'File Manager, FTP accounts, disk usage and backups.', '#/files'],
      ['Security', 'Free SSL, HTTPS redirects, IP blocking, SSH keys, API tokens and two-step verification.', '#/security'],
      ['All Tools', 'Every classic cPanel-style tool in one place.', '#/tools'],
    ] : [['Dashboard', 'Server health, load and services.', '#/'], ['Accounts', 'Create, suspend and manage hosting accounts.', '#/accounts'], ['Server Settings', 'Branding, nameservers, theme, AI assistant and more.', '#/settings']]).map(([t, s, h]) => `<button data-go="${h}"><b>${esc(t)}</b><br><span class="muted small">${esc(s)}</span></button>`).join('')}</div>
    ${state.meta.ai && !featureOff('ai') ? `<div class="m-label">Need more help?</div><button class="btn" data-ai>${icon('sparkles', 'sm')} Ask the AI Assistant</button>` : ''}`;
  $$('[data-go]', d).forEach((b) => (b.onclick = () => { location.hash = b.dataset.go; d.remove(); }));
  const ai = $('[data-ai]', d); if (ai) ai.onclick = () => openAssistant();
}

// ---------- AI assistant ----------
const chatKey = () => `mp_chat_${state.me.user.id}`;
function mdLite(s) {
  return esc(s).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/^#{1,4} (.*)$/gm, '<b>$1</b>');
}
export function openAssistant(seed) {
  const d = drawer('AI Assistant', 'sparkles');
  let msgs = [];
  try { msgs = JSON.parse(sessionStorage.getItem(chatKey()) || '[]'); } catch (_) {}
  d.insertAdjacentHTML('beforeend', `<div class="dfoot"><form class="m-askbox"><textarea rows="1" placeholder="Ask me anything about your hosting…"></textarea><button class="btn" title="Send">${icon('send', 'sm')}</button></form><div class="muted small" style="margin-top:6px;display:flex;gap:8px"><span>Answers use your account’s live data. Check important changes before applying them.</span><button class="btn link" data-clear style="margin-left:auto">Clear</button></div></div>`);
  const body = $('.db', d);
  const ta = $('textarea', d);
  const render = () => {
    body.innerHTML = msgs.length ? `<div class="m-chat">${msgs.map((m) => `<div class="m-msg ${m.role === 'user' ? 'u' : 'a'}">${m.role === 'user' ? esc(m.content) : mdLite(m.content)}</div>`).join('')}</div>`
      : `<div class="m-empty" style="padding:10px 0 18px"><span class="m-chipic lg">${icon('sparkles')}</span><b>How can I help?</b>I know your websites, SSL, email and recent errors.</div>
         <div class="m-prompts">${(role() === 'user' ? ['Why is my website showing an error?', 'How do I point my domain to this server?', 'Is my email set up so it won’t go to spam?', 'How do I deploy my Laravel app from GitHub?']
      : ['Which services need attention?', 'How do I add a mail relay?', 'How do I migrate accounts from cPanel?']).map((p) => `<button data-p="${esc(p)}">${esc(p)}</button>`).join('')}</div>`;
    $$('[data-p]', body).forEach((b) => (b.onclick = () => send(b.dataset.p)));
    body.scrollTop = body.scrollHeight;
  };
  const send = async (text) => {
    text = String(text || '').trim(); if (!text) return;
    msgs.push({ role: 'user', content: text }); ta.value = ''; render();
    const wait = document.createElement('div'); wait.className = 'm-msg a'; wait.innerHTML = '<span class="spin"></span>'; ($('.m-chat', body) || body).appendChild(wait); body.scrollTop = body.scrollHeight;
    try {
      const r = await POST(role() === 'admin' ? '/api/admin/ai' : '/api/u/ai', { messages: msgs, page: (document.querySelector('.m-head h1, .page-head h1, .m-hello h1') || {}).textContent || location.hash });
      msgs.push({ role: 'assistant', content: r.reply || '(no answer)' });
    } catch (e) { msgs.push({ role: 'assistant', content: `Sorry — ${e.message}` }); }
    try { sessionStorage.setItem(chatKey(), JSON.stringify(msgs.slice(-30))); } catch (_) {}
    render();
  };
  $('form', d).onsubmit = (e) => { e.preventDefault(); send(ta.value); };
  ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(ta.value); } };
  ta.oninput = () => { ta.style.height = 'auto'; ta.style.height = Math.min(140, ta.scrollHeight) + 'px'; };
  $('[data-clear]', d).onclick = () => { msgs = []; sessionStorage.removeItem(chatKey()); render(); };
  render();
  if (seed) send(seed); else setTimeout(() => ta.focus(), 50);
}

// ---------- Command palette ----------
function paletteIndex() {
  const items = [];
  const add = (group, label, ic, href, kw = '', run) => items.push({ group, label, icon: ic, href, kw: `${label} ${kw} ${group}`.toLowerCase(), run });
  if (role() === 'user') {
    USER_ACTIONS.filter(([, , h, , f]) => !featureOff(f) && canUse(h)).forEach(([l, ic, h, kw]) => add('Actions', l, ic, h, kw));
    MER_USER_NAV.forEach(([, list]) => list.filter(([, , h]) => canUse(h, true)).forEach(([l, ic, h]) => add('Pages', l, ic, h)));
    USER_GROUPS.forEach((g) => g.tools.filter(([, , h]) => canUse(h)).forEach(([l, ic, h]) => add('Tools', l, ic, h, g.title)));
  } else {
    if (role() === 'admin') ADMIN_ACTIONS.forEach(([l, ic, h, kw]) => add('Actions', l, ic, h, kw));
    (role() === 'admin' ? ADMIN_NAV : RESELLER_NAV).forEach(([g, list]) => list.forEach(([l, ic, h]) => add('Pages', l, ic, h, g)));
  }
  if (role() === 'user') add('Settings', 'Account Preferences', 'settings-2', '#/preferences', 'theme language display');
  add('Settings', 'Change Password', 'lock-keyhole', '#/password', 'password security');
  add('Settings', 'Two-Step Verification', 'fingerprint', '#/2fa', '2fa totp authenticator two-factor');
  const dark = document.documentElement.classList.contains('dark');
  add('Settings', dark ? 'Switch to Light Mode' : 'Switch to Dark Mode', dark ? 'sun' : 'moon', null, 'theme appearance display', () => savePrefs({ mode: dark ? 'light' : 'dark' }));
  if ((state.me.ui || {}).allowSwitch !== false || role() !== 'user') add('Settings', 'Switch to Classic Theme', 'undo-2', null, 'jupiter old layout classic', () => switchTheme('classic'));
  if (state.meta.ai && !featureOff('ai')) add('Settings', 'Ask the AI Assistant', 'sparkles', null, 'ai help chat question', () => openAssistant());
  add('Settings', 'Log Out', 'log-out', null, 'sign out exit', async () => { await POST('/api/logout'); location.hash = '#/'; location.reload(); });
  return items;
}
export function openPalette(prefill = '') {
  if ($('.m-pal-back')) return;
  const idx = paletteIndex();
  const back = document.createElement('div');
  back.className = 'm-pal-back';
  back.innerHTML = `<div class="m-pal" role="dialog" aria-label="Search"><div class="pin">${icon('search')}<input placeholder="Jump to… (try “email”, “ssl”, “backup”)" value="${esc(prefill)}"><kbd>Esc</kbd></div><div class="pres"></div>
    <div class="pfoot"><span><kbd>↑</kbd> <kbd>↓</kbd> to navigate</span><span><kbd>↵</kbd> to open</span><span class="sp"></span><button class="m-go" data-all>Browse all commands ${icon('chevron-right', 'sm')}</button></div></div>`;
  document.body.appendChild(back);
  const input = $('input', back); const res = $('.pres', back);
  let sel = 0, shown = [], all = false;
  const order = ['Actions', 'Pages', 'Tools', 'Settings'];
  const render = () => {
    const q = input.value.trim().toLowerCase();
    let list;
    if (q) {
      const terms = q.split(/\s+/);
      list = idx.map((it) => {
        if (!terms.every((t) => it.kw.includes(t))) return null;
        const l = it.label.toLowerCase();
        return { it, score: (l.startsWith(q) ? 0 : l.includes(q) ? 1 : 2) + order.indexOf(it.group) * 0.1 };
      }).filter(Boolean).sort((a, b) => a.score - b.score).map((x) => x.it).slice(0, all ? 200 : 14);
      list.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
    } else list = all ? idx : idx.filter((it) => (it.group === 'Actions' && idx.indexOf(it) < 7) || it.group === 'Pages').slice(0, 16);
    shown = list; sel = Math.min(sel, Math.max(0, list.length - 1));
    let html = '', last = null;
    list.forEach((it, i) => {
      if (it.group !== last) { html += `<div class="pg">${q ? it.group : it.group === 'Actions' ? 'Quick actions' : it.group}</div>`; last = it.group; }
      html += `<div class="pi ${i === sel ? 'sel' : ''}" data-i="${i}"><span class="m-chipic sq">${icon(it.icon, 'sm')}</span>${esc(it.label)}<small>${it.group === 'Actions' ? 'Action' : it.group === 'Tools' ? 'Tool' : it.group === 'Pages' ? 'Page' : ''}</small></div>`;
    });
    res.innerHTML = html || `<div class="pnone">No results for “${esc(input.value)}”.</div>`;
    const s = $('.pi.sel', res); if (s) s.scrollIntoView({ block: 'nearest' });
  };
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
  const choose = (it) => {
    close();
    if (!it) return;
    if (it.run) return it.run();
    if (it.href.startsWith('@') || !it.href.startsWith('#')) return import('../app.js').then((m) => m.openTool(it.href));
    location.hash = it.href;
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(shown[sel]); }
  };
  document.addEventListener('keydown', onKey, true);
  input.oninput = () => { sel = 0; render(); };
  res.onmousemove = (e) => { const p = e.target.closest('.pi'); if (p && +p.dataset.i !== sel) { sel = +p.dataset.i; $$('.pi', res).forEach((x) => x.classList.toggle('sel', x === p)); } };
  res.onclick = (e) => { const p = e.target.closest('.pi'); if (p) choose(shown[+p.dataset.i]); };
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  $('[data-all]', back).onclick = () => { all = true; render(); input.focus(); };
  render();
  setTimeout(() => input.focus(), 20);
}
let keysBound = false;
export function bindPaletteKeys() {
  if (keysBound) return; keysBound = true;
  document.addEventListener('keydown', (e) => {
    if (!document.documentElement.classList.contains('mer') || !state.me) return;
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.activeElement.isContentEditable || document.activeElement.closest('.xterm, .CodeMirror');
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.activeElement.closest('.xterm')) { e.preventDefault(); openPalette(); }
    else if (e.key === '/' && !typing) { e.preventDefault(); openPalette(); }
  });
}
