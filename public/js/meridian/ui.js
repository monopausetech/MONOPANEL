// Small building blocks for Meridian pages.
import { esc, icon, fmtBytes, $ } from '../core.js';

export function mHead({ title, sub = '', acts = '', crumbs = '' }) {
  return `${crumbs ? `<div class="m-crumbs">${crumbs}</div>` : ''}<div class="m-head"><div><h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${acts ? `<div class="acts">${acts}</div>` : ''}</div>`;
}
export const label = (t, extra = '') => `<div class="m-label">${t}${extra}</div>`;
export const chip = (ic, tone = '', cls = '') => `<span class="m-chipic ${tone} ${cls}">${icon(ic)}</span>`;
export function pctOf(used, max) { return max ? Math.min(100, (used / max) * 100) : 0; }
export function mBar(used, max, { tone } = {}) {
  const p = pctOf(used, max);
  const cls = tone || (p >= 90 ? 'danger' : p >= 75 ? 'warn' : '');
  return `<div class="m-bar"><i class="${cls}" style="width:${max ? Math.max(p, 1.5) : 1.5}%"></i></div>`;
}
export function stat({ ic, tone = '', label: l, value, sub = '', bar = '', href = '', link = '', cls = '' }) {
  const tag = href ? 'a' : 'div';
  return `<${tag} class="m-stat ${cls}" ${href ? `href="${href}"` : ''}><div class="sh">${chip(ic, tone)}<span>${l}</span></div><div class="sv">${value}</div>${sub ? `<div class="ss">${sub}</div>` : ''}${bar}${link ? `<div class="sl">${link}</div>` : ''}</${tag}>`;
}
export function tabsHtml(base, tabs, active) {
  const sep = base.includes('?') ? '&' : '?';
  return `<nav class="m-tabs">${tabs.map(([k, l, ic, cnt]) => `<a href="${base}${sep}tab=${k}" class="${k === active ? 'active' : ''}">${ic ? icon(ic) : ''}${esc(l)}${cnt !== undefined && cnt !== null ? ` <span class="cnt">${cnt}</span>` : ''}</a>`).join('')}</nav>`;
}
export const mb = (mb) => fmtBytes((Number(mb) || 0) * 1048576);
export const limitText = (used, max, unit = '') => (max ? `${used}${unit} of ${max}${unit}` : 'No limit');
export const go = (text, href) => `<a class="m-go" href="${href}">${esc(text)} ${icon('chevron-right', 'sm')}</a>`;
export function greeting() { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; }
export function emptyState(ic, title, text, action = '') {
  return `<div class="m-empty">${chip(ic, '', 'lg')}<b>${esc(title)}</b><div>${text}</div>${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`;
}
export function toggle(name, on, attrs = '') { return `<label class="switch" style="display:inline-block"><input type="checkbox" ${name ? `data-${name}` : ''} ${on ? 'checked' : ''} ${attrs}><i></i></label>`; }

// Render a classic tool inside a Meridian page (its own big title is hidden; its actions stay).
export async function embed(container, fn, params = {}) {
  const box = document.createElement('div');
  box.className = 'm-embed';
  container.innerHTML = '';
  container.appendChild(box);
  return fn(box, params);
}

// Sortable/filterable/paginated table helper.
export function makeTable(root, { columns, rows, empty = 'Nothing here yet.', pageSize = 20, rowHtml, filter }) {
  const st = { sort: null, dir: 1, page: 0, size: pageSize, q: '', chip: 'all' };
  const draw = () => {
    let list = rows.filter((r) => (!filter || filter(r, st)));
    if (st.sort) { const c = columns.find((x) => x.key === st.sort); list = [...list].sort((a, b) => { const va = c.sortVal ? c.sortVal(a) : a[c.key]; const vb = c.sortVal ? c.sortVal(b) : b[c.key]; return (va > vb ? 1 : va < vb ? -1 : 0) * st.dir; }); }
    const pages = Math.max(1, Math.ceil(list.length / st.size));
    st.page = Math.min(st.page, pages - 1);
    const slice = list.slice(st.page * st.size, st.page * st.size + st.size);
    $('[data-tbody]', root).innerHTML = slice.length ? slice.map(rowHtml).join('') : `<tr><td class="empty" colspan="${columns.length}">${empty}</td></tr>`;
    const pg = $('[data-pager]', root);
    if (pg) pg.innerHTML = `Rows <select data-size>${[10, 20, 50, 100].map((n) => `<option ${n === st.size ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <span>${list.length ? `${st.page * st.size + 1}–${Math.min(list.length, (st.page + 1) * st.size)} of ${list.length}` : '0 of 0'}</span>
      <button data-prev ${st.page ? '' : 'disabled'}>${icon('chevron-left', 'sm')}</button><button data-next ${st.page < pages - 1 ? '' : 'disabled'}>${icon('chevron-right', 'sm')}</button>`;
  };
  const head = `<thead><tr>${columns.map((c) => `<th class="${c.key ? 'sortable' : ''} ${c.cls || ''}" ${c.key ? `data-sort="${c.key}"` : ''} ${c.w ? `style="width:${c.w}"` : ''}>${esc(c.label || '')}</th>`).join('')}</tr></thead>`;
  return {
    html: `<div class="table-wrap"><table class="m-table">${head}<tbody data-tbody></tbody></table></div><div class="m-pager" data-pager></div>`,
    bind() {
      root.addEventListener('click', (e) => {
        const th = e.target.closest('th[data-sort]');
        if (th && root.contains(th)) { const k = th.dataset.sort; st.dir = st.sort === k ? -st.dir : 1; st.sort = k; root.querySelectorAll('th[data-sort]').forEach((x) => x.classList.remove('asc', 'desc')); th.classList.add(st.dir > 0 ? 'asc' : 'desc'); draw(); }
        if (e.target.closest('[data-prev]')) { st.page--; draw(); }
        if (e.target.closest('[data-next]')) { st.page++; draw(); }
      });
      root.addEventListener('change', (e) => { if (e.target.matches('[data-size]')) { st.size = +e.target.value; st.page = 0; draw(); } });
      draw();
    },
    state: st, draw,
  };
}
