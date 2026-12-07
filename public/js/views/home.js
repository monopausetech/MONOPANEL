import { state, esc, icon, $$, fmtMB, fmtUsed, usageBar, copyText } from '../core.js';
import { USER_GROUPS, openTool, refreshMe } from '../app.js';
import { canUse } from '../meridian/shell.js';

export async function render(el) {
  await refreshMe();
  const { summary: s, info, user } = state.me;
  let closed = [];
  try { closed = JSON.parse(localStorage.getItem('mp_closed') || '[]'); } catch (_) {}
  const groups = USER_GROUPS.filter((g) => g.id !== 'vps' || s.vps.max > 0).map((g) => ({ ...g, tools: g.tools.filter(([, , h]) => canUse(h)) })).filter((g) => g.tools.length);
  const stat = (label, used, max, unit = '') => `<div class="stat"><div class="row"><span>${label}</span><b>${used}${unit} / ${max ? max + unit : '∞'}</b></div>${usageBar(used, max)}</div>`;
  el.innerHTML = `
  <div class="page-head" style="margin-bottom:16px"><h1>${document.documentElement.classList.contains('mer') ? 'All Tools' : 'Tools'}</h1></div>
  <div class="home">
    <div>${groups.map((g) => `
      <section class="group ${closed.includes(g.id) ? 'closed' : ''}" data-g="${g.id}">
        <header><h2>${esc(g.title)}</h2>${icon('chevron-down')}</header>
        <div class="tiles">${g.tools.map(([label, ic, href], i) => `
          <a class="tile" href="${href.startsWith('#') ? href : '#'}" data-href="${esc(href)}"><div class="tic" style="color:${g.colors[i % g.colors.length]}">${icon(ic)}</div><span>${esc(label)}</span></a>`).join('')}
        </div>
      </section>`).join('')}
    </div>
    <aside>
      <div class="side-panel"><h3>General Information</h3><dl>
        <dt>Current User</dt><dd>${esc(user.username)}</dd>
        <dt>Primary Domain</dt><dd>${info.mainDomain ? `<a href="http://${esc(info.mainDomain)}" target="_blank" rel="noopener">${esc(info.mainDomain)}</a>` : '—'}</dd>
        <dt>Shared IP Address</dt><dd><span class="copy" data-copy="${esc(info.ip)}">${esc(info.ip)}</span></dd>
        <dt>Home Directory</dt><dd class="mono">${esc(info.home)}</dd>
        <dt>Nameservers</dt><dd>${info.nameservers.map(esc).join('<br>')}</dd>
        <dt>Last Login IP Address</dt><dd>${esc(info.lastIp || '—')}</dd>
        <dt>Hosting Package</dt><dd>${esc(s.package)}</dd>
      </dl></div>
      <div class="side-panel"><h3>Statistics</h3>
        <div class="stat"><div class="row"><span>Disk Usage</span><b>${fmtUsed(s.disk.used)} / ${fmtMB(s.disk.max)}</b></div>${usageBar(s.disk.used, s.disk.max)}</div>
        <div class="stat"><div class="row"><span>Bandwidth (this month)</span><b>${fmtUsed(s.bandwidth.used)} / ${fmtMB(s.bandwidth.max)}</b></div>${usageBar(s.bandwidth.used, s.bandwidth.max)}</div>
        ${stat('Domains', s.domains.used, s.domains.max)}
        ${stat('MySQL® Databases', s.dbs.used, s.dbs.max)}
        ${stat('Email Accounts', s.emails.used, s.emails.max)}
        ${stat('FTP Accounts', s.ftp.used, s.ftp.max)}
        ${s.vps.max ? stat('VPS Servers', s.vps.used, s.vps.max) : ''}
      </div>
    </aside>
  </div>`;
  $$('.group > header', el).forEach((h) => (h.onclick = () => {
    const g = h.parentElement; g.classList.toggle('closed');
    const ids = $$('.group.closed', el).map((x) => x.dataset.g);
    try { localStorage.setItem('mp_closed', JSON.stringify(ids)); } catch (_) {}
  }));
  $$('.tile', el).forEach((t) => (t.onclick = (e) => { const h = t.dataset.href; if (!h.startsWith('#')) { e.preventDefault(); openTool(h); } }));
  $$('[data-copy]', el).forEach((c) => (c.onclick = () => copyText(c.dataset.copy)));
}
