import { markSvg } from './logo.js';
// MonoPanel UI core: API client, router, and shared UI building blocks.
export const state = { me: null, meta: null, portal: 'user' };

// ---------- API ----------
export async function api(method, url, body, { raw = false } = {}) {
  const opts = { method, headers: { 'X-Requested-With': 'MonoPanel' }, credentials: 'same-origin' };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  if (raw) return res;
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = { error: text.slice(0, 300) }; }
  if (res.status === 401 && !url.endsWith('/login')) { location.hash = '#/login'; throw new Error('Please log in'); }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}
export const GET = (u) => api('GET', u);
export const POST = (u, b = {}) => api('POST', u, b);
export const PUT = (u, b = {}) => api('PUT', u, b);
export const DEL = (u, b) => api('DELETE', u, b);
// account-scoped base
export const U = (p) => `/api/u${p}`;
export const A = (p) => `/api/admin${p}`;
// Account-management base: resellers use their own scoped API
export const B = (p) => (state.me && state.me.user.role === 'reseller' ? `/api/reseller${p}` : `/api/admin${p}`);

// ---------- Helpers ----------
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const icon = (name, cls = '') => `<i class="ic ${cls}" style="--i:url(/vendor/lucide/icons/${name}.svg)"></i>`;
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function fmtBytes(b, d = 1) {
  b = Number(b) || 0; if (b < 1024) return `${Math.round(b)} B`;
  const u = ['KB', 'MB', 'GB', 'TB']; let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
  return `${b.toFixed(b >= 100 ? 0 : d)} ${u[i]}`;
}
export const fmtMB = (mb) => (mb ? fmtBytes(mb * 1048576) : '∞'); // limits (0 = unlimited)
export const fmtUsed = (mb) => fmtBytes((Number(mb) || 0) * 1048576); // usage values
export function fmtDate(s) {
  if (!s) return '—';
  const d = typeof s === 'number' ? new Date(s * (s < 1e12 ? 1000 : 1)) : new Date(String(s).replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(s) || String(s).includes('T') ? '' : 'Z'));
  if (isNaN(d)) return esc(s);
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
export function fmtDuration(sec) {
  sec = Math.floor(sec); const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
export function usageBar(used, max) {
  const pct = max ? Math.min(100, (used / max) * 100) : 0;
  return `<div class="bar"><i class="${pct > 90 ? 'danger' : pct > 75 ? 'warn' : ''}" style="width:${max ? pct : 3}%"></i></div>`;
}
export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export function genPassword(len = 16) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#%+=!';
  const a = new Uint32Array(len); crypto.getRandomValues(a);
  let s = ''; for (const x of a) s += chars[x % chars.length];
  return /\d/.test(s) ? s : s.slice(0, -1) + '8';
}
export function pwStrength(p) {
  let s = 0; if (p.length >= 8) s++; if (p.length >= 12) s++; if (/[A-Z]/.test(p) && /[a-z]/.test(p)) s++; if (/\d/.test(p)) s++; if (/[^A-Za-z0-9]/.test(p)) s++;
  return s;
}
export async function copyText(t) { try { await navigator.clipboard.writeText(t); toast('Copied to clipboard'); } catch (_) { prompt('Copy:', t); } }

// ---------- Toasts ----------
export function toast(msg, type = 'ok') {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = `toast ${type === 'error' ? 'err' : type}`;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), type === 'error' ? 7000 : 3500);
}
export const toastErr = (e) => toast(e.message || String(e), 'error');

// ---------- Modals ----------
export function modal({ title, body = '', size = '', buttons = [], onOpen, closeable = true }) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${size}"><header><h3>${esc(title)}</h3>${closeable ? `<button data-x>${icon('x')}</button>` : ''}</header>
    <div class="mbody"></div>${buttons.length ? '<footer></footer>' : ''}</div>`;
  const mb = $('.mbody', back);
  if (typeof body === 'string') mb.innerHTML = body; else mb.appendChild(body);
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape' && closeable) close(); };
  document.addEventListener('keydown', onKey);
  if (closeable) { $('[data-x]', back).onclick = close; back.addEventListener('mousedown', (e) => { if (e.target === back) close(); }); }
  const foot = $('footer', back);
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.className = `btn ${b.cls || ''}`; btn.innerHTML = b.label;
    btn.onclick = async () => {
      if (!b.onClick) return close();
      btn.disabled = true; const prev = btn.innerHTML; btn.innerHTML = `<span class="spin"></span> ${prev}`;
      try { const r = await b.onClick({ close, el: back, btn }); if (r !== false) close(); }
      catch (e) { toastErr(e); }
      finally { btn.disabled = false; btn.innerHTML = prev; }
    };
    foot.appendChild(btn);
  }
  document.body.appendChild(back);
  const first = $('input:not([type=hidden]):not([readonly]), select, textarea', back);
  if (first) setTimeout(() => first.focus(), 30);
  if (onOpen) onOpen(back, close);
  return { el: back, close, body: mb };
}

export function confirmBox(message, { title = 'Please confirm', ok = 'Confirm', danger = false, typeToConfirm } = {}) {
  return new Promise((resolve) => {
    const body = `<p style="margin-top:0">${message}</p>${typeToConfirm ? `<div class="field"><label>Type <b>${esc(typeToConfirm)}</b> to confirm</label><input type="text" data-ttc autocomplete="off"></div>` : ''}`;
    const m = modal({ title, body, buttons: [
      { label: 'Cancel', cls: 'light', onClick: () => { resolve(false); } },
      { label: ok, cls: danger ? 'danger' : '', onClick: () => {
        if (typeToConfirm && $('[data-ttc]', m.el).value.trim() !== typeToConfirm) { toast(`Type ${typeToConfirm} to confirm`, 'error'); return false; }
        resolve(typeToConfirm ? $('[data-ttc]', m.el).value.trim() : true);
      } },
    ] });
    $('[data-x]', m.el).addEventListener('click', () => resolve(false));
  });
}

// ---------- Forms ----------
export function fieldHtml(f) {
  const id = `f_${f.name}_${Math.random().toString(36).slice(2, 7)}`;
  const req = f.required ? ' required' : '';
  const val = f.value ?? '';
  const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : '';
  const dis = f.disabled ? ' disabled' : '';
  let input;
  switch (f.type) {
    case 'select':
      input = `<select id="${id}" name="${f.name}"${req}${dis}>${(f.options || []).map((o) => {
        const ov = typeof o === 'object' ? o.value : o; const ol = typeof o === 'object' ? o.label : o;
        return `<option value="${esc(ov)}"${String(ov) === String(val) ? ' selected' : ''}>${esc(ol)}</option>`;
      }).join('')}</select>`; break;
    case 'textarea': input = `<textarea id="${id}" name="${f.name}" rows="${f.rows || 5}"${ph}${req}${dis}>${esc(val)}</textarea>`; break;
    case 'checkbox': return `<div class="field ${f.full ? 'full' : ''}"><label class="check"><input type="checkbox" name="${f.name}"${val ? ' checked' : ''}${dis}> ${esc(f.label)}</label>${f.help ? `<div class="help">${f.help}</div>` : ''}</div>`;
    case 'html': return `<div class="field ${f.full ? 'full' : ''}">${f.html}</div>`;
    case 'hidden': return `<input type="hidden" name="${f.name}" value="${esc(val)}">`;
    case 'password':
      input = `<div class="input-group"><input id="${id}" type="password" class="pw" name="${f.name}" value="${esc(val)}" autocomplete="new-password"${ph}${req}>
        <button type="button" class="btn light" data-toggle-pw title="Show">${icon('eye', 'sm')}</button>
        ${f.generate !== false ? `<button type="button" class="btn light" data-gen-pw title="Generate">${icon('wand-sparkles', 'sm')} Generate</button>` : ''}</div>
        <div class="pw-meter"><i></i></div>`; break;
    default:
      input = `<input id="${id}" type="${f.type || 'text'}" name="${f.name}" value="${esc(val)}"${ph}${req}${dis}${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''} autocomplete="off">`;
      if (f.prefix || f.suffix) input = `<div class="input-group">${f.prefix ? `<span class="addon">${esc(f.prefix)}</span>` : ''}${input}${f.suffix ? `<span class="addon">${esc(f.suffix)}</span>` : ''}</div>`;
  }
  return `<div class="field ${f.full ? 'full' : ''}" data-field="${f.name}"${f.showIf ? ` data-show-if='${esc(JSON.stringify(f.showIf))}'` : ''}><label for="${id}">${esc(f.label)}${f.required ? ' <span style="color:var(--danger)">*</span>' : ''}</label>${input}${f.help ? `<div class="help">${f.help}</div>` : ''}</div>`;
}
export function bindForm(root) {
  $$('[data-toggle-pw]', root).forEach((b) => (b.onclick = () => { const i = b.parentElement.querySelector('input'); i.type = i.type === 'password' ? 'text' : 'password'; }));
  $$('[data-gen-pw]', root).forEach((b) => (b.onclick = () => { const i = b.parentElement.querySelector('input'); i.value = genPassword(16); i.type = 'text'; i.dispatchEvent(new Event('input')); }));
  $$('input.pw', root).forEach((i) => i.addEventListener('input', () => {
    const s = pwStrength(i.value); const m = i.closest('.field').querySelector('.pw-meter i');
    m.style.width = `${(s / 5) * 100}%`; m.style.background = s < 3 ? 'var(--danger)' : s < 4 ? 'var(--warn)' : 'var(--ok)';
  }));
  const conds = $$('[data-show-if]', root);
  const update = () => {
    const vals = formValues(root);
    conds.forEach((el) => {
      const c = JSON.parse(el.dataset.showIf);
      const show = Object.entries(c).every(([k, v]) => (Array.isArray(v) ? v.includes(vals[k]) : String(vals[k]) === String(v)));
      el.classList.toggle('hidden', !show);
    });
  };
  if (conds.length) { root.addEventListener('change', update); root.addEventListener('input', update); update(); }
}
export function formValues(root) {
  const out = {};
  $$('input[name], select[name], textarea[name]', root).forEach((el) => {
    if (el.closest('.hidden')) return;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else out[el.name] = el.value;
  });
  return out;
}
export function formModal({ title, intro = '', fields, submit = 'Save', size = '', cols = false, onSubmit, danger = false }) {
  const body = document.createElement('form');
  body.className = `form ${cols ? 'cols' : ''}`;
  body.innerHTML = (intro ? `<div class="full muted small">${intro}</div>` : '') + fields.map(fieldHtml).join('');
  body.onsubmit = (e) => { e.preventDefault(); $('footer .btn:last-child', m.el).click(); };
  const m = modal({ title, body, size, buttons: [{ label: 'Cancel', cls: 'light' }, { label: submit, cls: danger ? 'danger' : '', onClick: async () => {
    for (const el of $$('[required]', body)) { if (!el.closest('.hidden') && !el.value.trim()) { el.focus(); throw new Error('Please fill in all required fields'); } }
    return onSubmit(formValues(body), m);
  } }] });
  bindForm(body);
  return m;
}

// ---------- Tables ----------
export function table({ columns, rows, empty = 'Nothing here yet.', rowAttr }) {
  return `<div class="table-wrap"><table class="tbl"><thead><tr>${columns.map((c) => `<th class="${c.cls || ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${
    rows.length ? rows.map((r, i) => `<tr ${rowAttr ? rowAttr(r, i) : ''}>${columns.map((c) => `<td class="${c.cls || ''}">${c.render ? c.render(r, i) : esc(r[c.key])}</td>`).join('')}</tr>`).join('')
      : `<tr><td class="empty" colspan="${columns.length}">${emptyState({ title: empty })}</td></tr>`}</tbody></table></div>`;
}
// Delegated action buttons: <button data-act="name" data-id="x">
// Views re-render into the same element, so listeners are registered once per element and the
// latest handlers replace earlier ones (no duplicate actions after a reload).
export function bindOnce(root, type, key, fn) {
  root._mp = root._mp || {};
  const k = `${type}:${key}`;
  const first = !root._mp[k];
  root._mp[k] = fn;
  if (first) root.addEventListener(type, (e) => root._mp[k](e));
}
export function onActions(root, handlers) {
  bindOnce(root, 'click', 'actions', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !root.contains(b) || !handlers[b.dataset.act]) return;
    e.preventDefault();
    try { await handlers[b.dataset.act](b.dataset, b, e); } catch (err) { toastErr(err); }
  });
}

// ---------- Page shell ----------
export function pageHead({ title, icon: ic, color, intro, actions = '', crumbs }) {
  return `${crumbs ? `<div class="crumbs">${crumbs}</div>` : ''}<div class="page-head"><div class="ic-box" style="background:${color || 'var(--brand)'}">${icon(ic || 'box', 'lg')}</div><h1>${esc(title)}</h1><div class="actions">${actions}</div></div>${intro ? `<p class="page-intro">${intro}</p>` : '<div style="height:12px"></div>'}`;
}
// Friendly loading view: the MonoPanel mark bouncing above three dots, with skeleton cards underneath.
export const loading = (text = 'Loading') => `<div class="mp-load" role="status" aria-live="polite">
  <div class="mp-load-top"><span class="mp-load-mark">${markSvg()}</span><span class="mp-dots"><i></i><i></i><i></i></span><span class="mp-load-txt">${esc(text)}…</span></div>
  <div class="mp-skel"><i style="width:38%"></i><i style="width:64%"></i><div class="mp-skel-cards"><b></b><b></b><b></b></div></div></div>`;

// Cute empty state: a little box with sparkles, a title, optional text and action button.
const EMPTY_ART = `<svg class="mp-empty-art" viewBox="0 0 120 96" aria-hidden="true">
  <ellipse cx="60" cy="86" rx="38" ry="6" fill="var(--mp-empty-shadow, #e6eef7)"/>
  <path d="M26 40l34-14 34 14v34l-34 14-34-14z" fill="var(--mp-empty-box, #dff1fc)"/>
  <path d="M60 54v34l34-14V40z" fill="var(--mp-empty-side, #c4e6fa)"/>
  <path d="M26 40l34 14 34-14-34-14z" fill="var(--mp-empty-top, #eef8fe)"/>
  <path d="M26 40l-8 12 34 14 8-12zM94 40l8 12-34 14-8-12z" fill="var(--mp-empty-flap, #b5dff8)"/>
  <circle cx="51" cy="66" r="2.2" fill="#003663"/><circle cx="67" cy="66" r="2.2" fill="#003663"/>
  <path d="M55 72q4 3.5 8 0" stroke="#003663" stroke-width="2" fill="none" stroke-linecap="round"/>
  <path d="M96 14l2 5 5 2-5 2-2 5-2-5-5-2 5-2zM22 18l1.5 3.5 3.5 1.5-3.5 1.5L22 28l-1.5-3.5L17 23l3.5-1.5z" fill="#00ACEC"/>
  <circle cx="84" cy="30" r="2" fill="#00ACEC" opacity=".6"/></svg>`;
export function emptyState({ title = 'Nothing here yet', text = '', action = '' } = {}) {
  return `<div class="mp-empty">${EMPTY_ART}<div class="mp-empty-t">${title}</div>${text ? `<div class="mp-empty-s">${text}</div>` : ''}${action ? `<div class="mp-empty-a">${action}</div>` : ''}</div>`;
}

// ---------- Jobs ----------
export function watchJob(jobId, { title = 'Working…', onDone, base } = {}) {
  const role = state.me && state.me.user.role;
  const url = base || (role === 'admin' ? A('/jobs/') : role === 'reseller' ? '/api/reseller/jobs/' : U('/jobs/'));
  const m = modal({ title, size: 'lg', body: `<div class="flex mb"><span class="spin" data-spin></span><b data-st>Queued</b></div><pre class="log" data-log></pre>`, buttons: [{ label: 'Close', cls: 'light' }] });
  let offset = 0, stopped = false;
  const logEl = $('[data-log]', m.el);
  const tick = async () => {
    if (stopped || !document.body.contains(m.el)) return;
    try {
      const j = await GET(`${url}${jobId}?offset=${offset}`);
      if (j.log) { logEl.textContent += j.log; logEl.scrollTop = logEl.scrollHeight; }
      offset = j.size;
      $('[data-st]', m.el).textContent = { queued: 'Queued', running: 'Running…', success: 'Completed', failed: `Failed: ${j.error || ''}` }[j.status] || j.status;
      if (j.status === 'success' || j.status === 'failed') {
        $('[data-spin]', m.el).remove();
        $('[data-st]', m.el).style.color = j.status === 'success' ? 'var(--ok)' : 'var(--danger)';
        stopped = true; if (onDone) onDone(j);
        return;
      }
    } catch (e) { /* keep polling */ }
    setTimeout(tick, 1200);
  };
  tick();
  return m;
}

// ---------- Router ----------
const routes = [];
export function clearRoutes() { routes.length = 0; }
export function route(pattern, handler, meta = {}) {
  const keys = [];
  const rx = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ pattern, rx, keys, handler, meta });
}
export function resolve(hash) {
  const [p, qs] = (hash.replace(/^#/, '') || '/').split('?');
  for (const r of routes) {
    const m = r.rx.exec(p);
    if (m) {
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      return { ...r, params, query: Object.fromEntries(new URLSearchParams(qs || '')) , path: p };
    }
  }
  return null;
}
export const go = (h) => { if (location.hash === h) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = h; };

// Small sparkline for KPI tiles
export function sparkline(canvas, values, color = '#1463d6', max) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const c = canvas.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, w, h);
  if (values.length < 2) return;
  const mx = max || Math.max(...values, 1);
  c.beginPath();
  values.forEach((v, i) => { const x = (i / (values.length - 1)) * w; const y = h - (v / mx) * (h - 4) - 2; i ? c.lineTo(x, y) : c.moveTo(x, y); });
  c.strokeStyle = color; c.lineWidth = 1.6; c.stroke();
  c.lineTo(w, h); c.lineTo(0, h); c.closePath(); c.globalAlpha = 0.12; c.fillStyle = color; c.fill();
}
