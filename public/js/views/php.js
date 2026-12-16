// WHM → PHP Versions & Extensions (like EasyApache in WHM). Install/remove PHP versions; per version, switch
// extensions on/off for the whole server (websites and command line) and install or remove extension packages.
import { GET, POST, A, esc, icon, $, pageHead, table, toast, watchJob, confirmBox, bindOnce } from '../core.js';

export async function phpAdmin(el, params = {}) {
  const versions = await GET(A('/php/versions'));
  const installed = versions.filter((v) => v.installed);
  const current = installed.some((v) => v.version === params.v) ? params.v : (installed.find((v) => v.default) || installed[installed.length - 1] || {}).version;
  el.innerHTML = pageHead({ title: 'PHP Versions & Extensions', icon: 'layers', color: '#0f9d8a',
    intro: 'Install PHP versions and choose which extensions each version has. Changes apply to every site on that version and to the command line (composer, artisan, cron). Account users pick a version per domain in MultiPHP Manager.' })
    + `<div class="card mb"><header><h2>PHP versions</h2></header><div class="body flush">${table({ columns: [
      { label: 'Version', render: (v) => `<b>PHP ${esc(v.version)}</b>${v.default ? ' <span class="badge">Server default</span>' : ''}` },
      { label: 'Status', render: (v) => (v.installed ? '<span class="badge ok">Installed</span>' : `<span class="badge">Available</span> <span class="small muted">${esc(v.package || '')}</span>`) },
      { label: 'Sites using it', render: (v) => (v.installed ? String(v.domains) : '—') },
      { label: '', render: (v) => (v.installed
        ? `<button class="btn sm light" data-act="manage" data-v="${esc(v.version)}">${icon('puzzle', 'sm')} Extensions</button>${v.default || v.domains ? '' : ` <button class="btn sm light danger" data-act="remove" data-v="${esc(v.version)}">${icon('trash-2', 'sm')} Remove</button>`}`
        : `<button class="btn sm" data-act="install" data-v="${esc(v.version)}">${icon('download', 'sm')} Install</button>`) }],
    rows: versions, empty: 'No PHP versions found.' })}</div></div>
    <div data-ext></div>`;
  bindOnce(el, 'click', 'phpv', async (e) => {
    const b = e.target.closest('[data-act][data-v]');
    if (!b) return;
    const v = b.dataset.v;
    try {
      if (b.dataset.act === 'manage') { location.hash = `#/php?v=${encodeURIComponent(v)}`; return; }
      if (b.dataset.act === 'install') {
        const r = await POST(A(`/php/versions/${v}/install`));
        watchJob(r.jobId, { title: `Installing PHP ${v}`, onDone: () => phpAdmin(el, { v }) });
      }
      if (b.dataset.act === 'remove') {
        if (!(await confirmBox(`Remove PHP ${esc(v)} and all its extensions from the server?`, { danger: true, ok: `Remove PHP ${esc(v)}` }))) return;
        const r = await POST(A(`/php/versions/${v}/remove`));
        watchJob(r.jobId, { title: `Removing PHP ${v}`, onDone: () => phpAdmin(el, {}) });
      }
    } catch (err) { toast(err.message, 'error'); }
  });
  if (current) extensionsCard($('[data-ext]', el), current, installed, el);
}

async function extensionsCard(box, v, installed, page) {
  box.innerHTML = '<div class="card"><div class="body muted">Loading extensions…</div></div>';
  let data;
  try { data = await GET(A(`/php/${v}/extensions`)); } catch (err) { box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`; return; }
  const on = data.modules.filter((m) => m.on).length;
  box.innerHTML = `<div class="card"><header><h2>Extensions — PHP ${esc(v)}</h2><span class="grow"></span>
      <select class="input" style="max-width:150px" data-pick>${installed.map((x) => `<option value="${esc(x.version)}" ${x.version === v ? 'selected' : ''}>PHP ${esc(x.version)}</option>`).join('')}</select></header>
    <div class="body">
      <div class="flex mb" style="gap:8px;flex-wrap:wrap">
        <input class="input" style="max-width:260px" placeholder="Search extensions…" data-q>
        <span class="small muted">${on} of ${data.modules.length} switchable extensions on</span><span class="grow"></span>
        ${data.available.length ? `<select class="input" style="max-width:280px" data-add><option value="">Install another extension…</option>${data.available.map((p) => `<option>${esc(p)}</option>`).join('')}</select>
        <button class="btn" data-install>${icon('download', 'sm')} Install</button>` : ''}
      </div>
      <div data-list>${table({ columns: [
        { label: 'Extension', render: (m) => `<b class="mono">${esc(m.name)}</b>${m.protected ? ' <span class="small muted" title="Needed by most sites and the panel">· required</span>' : ''}${m.broken ? ` <span class="badge danger" title="${esc(m.broken)}">does not load</span>` : ''}` },
        { label: 'Package', render: (m) => `<span class="small muted mono">${esc(m.package || '—')}</span>` },
        { label: 'On', render: (m) => `<label class="check" title="${m.protected && m.on ? 'Needed by most sites and the panel' : ''}"><span class="switch"><input type="checkbox" data-mod="${esc(m.name)}" ${m.on ? 'checked' : ''} ${m.protected && m.on ? 'disabled' : ''}><i></i></span></label>` },
        { label: '', render: (m) => (m.removable ? `<button class="btn sm light" data-rm="${esc(m.package)}" title="Uninstall ${esc(m.package)}">${icon('trash-2', 'sm')}</button>` : '') }],
      rows: data.modules, rowAttr: (m) => `data-row="${esc(m.name)} ${esc(m.package || '')}"` })}</div>
      ${data.builtin.length ? `<p class="small muted mt">Always built in: ${data.builtin.map((b) => `<span class="mono">${esc(b)}</span>`).join(', ')}</p>` : ''}
    </div></div>`;
  $('[data-pick]', box).onchange = (e) => { location.hash = `#/php?v=${encodeURIComponent(e.target.value)}`; };
  $('[data-q]', box).oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    box.querySelectorAll('[data-row]').forEach((tr) => { tr.style.display = !q || tr.dataset.row.toLowerCase().includes(q) ? '' : 'none'; });
  };
  box.querySelectorAll('[data-mod]').forEach((cb) => {
    cb.onchange = async () => {
      cb.disabled = true;
      try { await POST(A(`/php/${v}/extensions/${cb.dataset.mod}`), { on: cb.checked }); toast(`${cb.dataset.mod} ${cb.checked ? 'on' : 'off'} for PHP ${v}`); }
      catch (err) { cb.checked = !cb.checked; toast(err.message, 'error'); }
      finally { cb.disabled = false; }
    };
  });
  const ins = $('[data-install]', box);
  if (ins) ins.onclick = async () => {
    const p = $('[data-add]', box).value;
    if (!p) { toast('Choose an extension first', 'error'); return; }
    try { const r = await POST(A(`/php/${v}/packages`), { packages: [p] }); watchJob(r.jobId, { title: `Installing ${p}`, onDone: () => extensionsCard(box, v, installed, page) }); }
    catch (err) { toast(err.message, 'error'); }
  };
  box.querySelectorAll('[data-rm]').forEach((b) => {
    b.onclick = async () => {
      const p = b.dataset.rm;
      if (!(await confirmBox(`Uninstall <b>${esc(p)}</b> from PHP ${esc(v)}? Sites that use it will stop working.`, { danger: true, ok: 'Uninstall' }))) return;
      try { const r = await POST(A(`/php/${v}/packages/remove`), { package: p }); watchJob(r.jobId, { title: `Removing ${p}`, onDone: () => extensionsCard(box, v, installed, page) }); }
      catch (err) { toast(err.message, 'error'); }
    };
  });
}
