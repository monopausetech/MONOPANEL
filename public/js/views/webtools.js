// Error Pages, Indexes, Hotlink Protection, Raw Access.
import { GET, POST, PUT, DEL, U, esc, icon, $, pageHead, table, onActions, formModal, confirmBox, toast, fieldHtml, formValues } from '../core.js';

const webDomains = async () => (await GET(U('/domains'))).filter((d) => d.kind !== 'alias' && ['php', 'laravel', 'static'].includes(d.type));

const DEFAULT_PAGE = (code, title) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${code} ${title}</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f6f9;color:#243447;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}div{text-align:center}h1{font-size:64px;margin:0}</style></head>
<body><div><h1>${code}</h1><p>${title}</p><p><a href="/">Go to the home page</a></p></div></body></html>
`;
const TITLES = { 400: 'Bad Request', 401: 'Authorization Required', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable' };

export async function errorPages(el, { domain }) {
  const rows = await webDomains();
  const id = domain || (rows[0] || {}).id;
  el.innerHTML = pageHead({ title: 'Error Pages', icon: 'file-warning', color: '#4f5d75', intro: 'Show your own page instead of the server’s default when a visitor hits a missing page (404), a forbidden folder (403) or a server error.' })
    + `<div class="card"><header><select class="input" style="max-width:320px" data-dom>${rows.map((d) => `<option value="${d.id}" ${+id === d.id ? 'selected' : ''}>${esc(d.domain)}</option>`).join('')}</select></header><div class="body flush" data-t></div></div>`;
  if (!id) { $('[data-t]', el).innerHTML = '<p class="muted" style="padding:16px">No PHP or static sites.</p>'; return; }
  $('[data-dom]', el).onchange = (e) => errorPages(el, { domain: e.target.value });
  const d = await GET(U(`/domains/${id}/errorpages`));
  $('[data-t]', el).innerHTML = table({ columns: [{ label: 'Status code', render: (c) => `<b>${c}</b> ${TITLES[c]}` },
    { label: 'Custom page', render: (c) => (d.enabled[c] ? `<span class="badge ok">${c}.html</span>` : '<span class="badge">Server default</span>') },
    { label: '', cls: 'actions', render: (c) => `<button class="btn xs" data-act="edit" data-c="${c}">${icon('pencil', 'sm')} Edit</button>${d.enabled[c] ? ` <button class="btn xs link danger" data-act="reset" data-c="${c}">Use default</button>` : ''}` }], rows: d.codes });
  onActions(el, {
    edit: ({ c }) => formModal({ title: `Edit ${c} page`, size: 'xl', intro: `Saved as <span class="mono">${c}.html</span> in the document root.`, fields: [{ name: 'content', label: 'HTML', type: 'textarea', rows: 18, value: d.pages[c] || DEFAULT_PAGE(c, TITLES[c]) }], submit: 'Save',
      onSubmit: async (v) => { await PUT(U(`/domains/${id}/errorpages/${c}`), v); toast(`${c} page saved`); errorPages(el, { domain: id }); } }),
    reset: async ({ c }) => { await PUT(U(`/domains/${id}/errorpages/${c}`), { content: '' }); errorPages(el, { domain: id }); },
  });
}

export async function indexes(el) {
  const [rows, doms] = await Promise.all([GET(U('/indexes')), webDomains()]);
  el.innerHTML = pageHead({ title: 'Indexes', icon: 'list-tree', color: '#4f5d75', intro: 'Folders without an index file normally return “Forbidden”. Turn on indexing to show a file listing for a folder (useful for download areas).',
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Enable Indexing</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'Folder', render: (x) => `<span class="mono">${esc(x.domain)}${esc(x.path)}</span>` }, { label: 'Setting', render: () => '<span class="badge ok">Standard Indexing</span>' },
      { label: '', cls: 'actions', render: (x) => `<button class="btn xs link danger" data-act="del" data-id="${x.id}">No Indexing</button>` }], rows, empty: 'Indexing is off everywhere (recommended default).' })}</div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Enable Indexing', fields: [{ name: 'domainId', label: 'Domain', type: 'select', options: doms.map((d) => ({ value: d.id, label: d.domain })) }, { name: 'path', label: 'Folder (URL path)', required: true, placeholder: '/downloads' }], submit: 'Save',
      onSubmit: async (v) => { await POST(U('/indexes'), v); toast('Indexing enabled'); indexes(el); } }),
    del: async ({ id }) => { await DEL(U(`/indexes/${id}`)); indexes(el); },
  });
}

export async function hotlink(el) {
  const h = await GET(U('/hotlink'));
  el.innerHTML = pageHead({ title: 'Hotlink Protection', icon: 'link-2-off', color: '#2d9cdb', intro: 'Stop other websites from embedding your images and using your bandwidth. Your own domains are always allowed.' })
    + `<div class="card"><div class="body"><div class="notice ${h.enabled ? 'ok' : 'info'}">${icon(h.enabled ? 'shield-check' : 'info')} <div>Hotlink protection is <b>${h.enabled ? 'enabled' : 'disabled'}</b>.</div></div><form class="form" style="max-width:700px">
      <label class="check"><span class="switch"><input type="checkbox" name="enabled" ${h.enabled ? 'checked' : ''}><i></i></span> <b>Enable hotlink protection</b></label>
      <div class="field"><label>Always allowed</label><div class="mono small">${h.domains.map(esc).join(', ')}</div></div>
      ${fieldHtml({ name: 'extra', label: 'Also allow these domains (comma or space separated)', value: (h.extra || []).join(', '), placeholder: 'google.com, *.facebook.com' })}
      ${fieldHtml({ name: 'exts', label: 'Block direct access for these extensions', value: h.exts })}
      ${fieldHtml({ name: 'allowEmpty', label: 'Allow direct requests (no referrer — e.g. typing the image URL)', type: 'checkbox', value: h.allowEmpty !== false })}
      <div><button class="btn">${icon('save', 'sm')} Submit</button></div></form></div></div>`;
  $('form', el).onsubmit = async (e) => { e.preventDefault(); try { await PUT(U('/hotlink'), formValues(e.target)); toast('Hotlink protection updated'); hotlink(el); } catch (err) { toast(err.message, 'error'); } };
}

export async function rawAccess(el) {
  const rows = (await GET(U('/domains'))).filter((d) => d.kind !== 'alias');
  el.innerHTML = pageHead({ title: 'Raw Access', icon: 'file-down', color: '#9b51e0', intro: 'Download the raw web server access logs for your domains (combined log format) to analyse in tools like GoAccess or Excel.' })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'Domain', render: (d) => `<b>${esc(d.domain)}</b>` },
      { label: '', cls: 'actions', render: (d) => `<a class="btn xs" href="${U(`/metrics/raw/${d.id}`)}">${icon('download', 'sm')} Current log</a> <a class="btn xs light" href="${U(`/metrics/raw/${d.id}?rotated=1`)}">Previous log</a>` }], rows })}</div></div>`;
}
