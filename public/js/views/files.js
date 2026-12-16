// File Manager — laid out like the current cPanel (Jupiter) File Manager:
// header (search scope + Settings), action toolbar, path box + Collapse All tree, navigation row
// (Home · Up One Level · Back · Forward · Reload · Select All · Unselect All · View Trash · Empty Trash),
// MIME-type list with 4-digit permissions, upload page, full-screen code editor and trash.
import { state, GET, POST, esc, icon, $, $$, modal, formModal, confirmBox, toast, toastErr, fmtDate } from '../core.js';

const join = (a, b) => (a.replace(/\/$/, '') + '/' + b).replace(/\/+/g, '/');
const parent = (p) => { const x = p.replace(/\/$/, '').split('/'); x.pop(); return x.join('/') || '/'; };
const ARCHIVE = /\.(zip|tar|tgz|tar\.gz|tar\.bz2|tbz2?|tar\.xz|txz|gz)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i;
const TEXTLIKE = /\.(php\d?|phtml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|json|xml|svg|txt|md|ini|conf|cnf|env|ya?ml|toml|sh|bash|py|rb|go|rs|java|c|h|cpp|sql|log|htaccess|htpasswd|csv|vue|twig|lock|gitignore|editorconfig|example)$|^\.?[a-z0-9_.-]+$/i;
const MIME = {
  php: 'application/x-httpd-php', phtml: 'application/x-httpd-php', html: 'text/html', htm: 'text/html', css: 'text/css', js: 'application/javascript', mjs: 'application/javascript',
  json: 'application/json', xml: 'text/xml', txt: 'text/plain', md: 'text/x-markdown', csv: 'text/csv', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', pdf: 'application/pdf', zip: 'package/x-generic', gz: 'package/x-generic', tgz: 'package/x-generic', tar: 'package/x-generic',
  bz2: 'package/x-generic', xz: 'package/x-generic', sql: 'text/x-sql', sh: 'text/x-sh', py: 'text/x-python', log: 'text/x-log', mp4: 'video/mp4', mp3: 'audio/mpeg', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
};
const mimeOf = (i) => (/dir/.test(i.type) ? 'httpd/unix-directory' : i.type === 'link' ? 'inode/symlink' : MIME[(i.name.split('.').pop() || '').toLowerCase()] || (i.name.startsWith('.') ? 'text/x-generic' : 'text/x-generic'));
const perm = (m) => String(m || '').padStart(4, '0');
function fmtSize(b) { b = +b || 0; if (b < 1024) return `${b} bytes`; const u = ['KB', 'MB', 'GB', 'TB']; let i = -1; do { b /= 1024; i++; } while (b >= 1024 && i < 3); return `${b >= 100 || Number.isInteger(b) ? Math.round(b) : b.toFixed(2)} ${u[i]}`; }

function modeFor(name) {
  const n = name.toLowerCase();
  if (/\.(php\d?|phtml)$/.test(n)) return 'application/x-httpd-php';
  if (/\.(html?|twig|vue)$/.test(n)) return 'htmlmixed';
  if (/\.(js|mjs|cjs|jsx|ts|tsx)$/.test(n)) return 'javascript';
  if (/\.json$/.test(n)) return { name: 'javascript', json: true };
  if (/\.(css|scss|less)$/.test(n)) return 'css';
  if (/\.(xml|svg)$/.test(n)) return 'xml';
  if (/\.py$/.test(n)) return 'python';
  if (/\.sql$/.test(n)) return 'sql';
  if (/\.(ya?ml)$/.test(n)) return 'yaml';
  if (/\.(sh|bash)$|^\.?(bashrc|profile)$/.test(n)) return 'shell';
  if (/\.md$/.test(n)) return 'markdown';
  if (/\.(ini|conf|cnf|htaccess|toml|env)$|^\.env/.test(n)) return 'properties';
  return 'text/plain';
}
const MODES = [['application/x-httpd-php', 'PHP'], ['htmlmixed', 'HTML'], ['javascript', 'JavaScript'], ['css', 'CSS'], ['xml', 'XML'], ['python', 'Python'], ['sql', 'SQL'], ['yaml', 'YAML'], ['shell', 'Shell'], ['markdown', 'Markdown'], ['properties', 'INI / .env / .htaccess'], ['text/plain', 'Plain text']];

let cmLoaded = null;
function loadCodeMirror() {
  if (cmLoaded) return cmLoaded;
  for (const href of ['/vendor/codemirror/lib/codemirror.css', '/vendor/codemirror/addon/dialog/dialog.css']) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); }
  const scripts = ['lib/codemirror.js', 'mode/xml/xml.js', 'mode/javascript/javascript.js', 'mode/css/css.js', 'mode/htmlmixed/htmlmixed.js', 'mode/clike/clike.js',
    'mode/php/php.js', 'mode/python/python.js', 'mode/sql/sql.js', 'mode/yaml/yaml.js', 'mode/shell/shell.js', 'mode/markdown/markdown.js', 'mode/properties/properties.js',
    'addon/edit/matchbrackets.js', 'addon/edit/closebrackets.js', 'addon/search/searchcursor.js', 'addon/search/search.js', 'addon/search/jump-to-line.js', 'addon/dialog/dialog.js', 'addon/selection/active-line.js'];
  cmLoaded = scripts.reduce((p, s) => p.then(() => new Promise((res, rej) => { const t = document.createElement('script'); t.src = `/vendor/codemirror/${s}`; t.onload = res; t.onerror = rej; document.head.appendChild(t); })), Promise.resolve());
  return cmLoaded;
}

// Full-screen code editor (cPanel “Edit” page).
export async function openEditor(base, path, { readOnly = false, onSaved, absPath } = {}) {
  const [file] = await Promise.all([GET(`${base}/read?path=${encodeURIComponent(path)}`), loadCodeMirror()]);
  const name = path.split('/').pop();
  const shown = absPath || path;
  const wrap = document.createElement('div');
  wrap.className = 'cfm-editor';
  wrap.innerHTML = `
    <div class="ed-top"><div class="ed-title">${icon('file-code')} <span>${readOnly ? 'Viewing' : 'Editing'}: <b class="mono">${esc(shown)}</b></span><span class="ed-enc">Encoding: utf-8</span></div>
      <div class="ed-actions"><span class="ed-state"></span>${readOnly ? '' : `<button class="btn" data-save>${icon('save', 'sm')} Save Changes</button>`}<button class="btn light" data-close>Close</button></div></div>
    <div class="ed-bar">
      <button class="ed-btn" data-keys>${icon('keyboard', 'sm')} Keyboard shortcuts</button>
      <button class="ed-btn" data-find>${icon('search', 'sm')} Search</button>
      <button class="ed-btn" data-replace ${readOnly ? 'disabled' : ''}>${icon('replace', 'sm')} Replace</button>
      <button class="ed-btn" data-goto>${icon('list-ordered', 'sm')} Go To Line</button>
      <span class="ed-sep"></span>
      <label>Mode <select data-mode>${MODES.map(([v, l]) => `<option value="${esc(v)}">${l}</option>`).join('')}</select></label>
      <label>Font size <select data-font>${[12, 13, 14, 15, 16, 18, 20].map((f) => `<option ${f === 14 ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" data-wrap> Wrap lines</label>
    </div>
    <div class="ed-body"></div>`;
  document.body.appendChild(wrap);
  document.body.style.overflow = 'hidden';
  const mode = modeFor(name);
  const sel = $('[data-mode]', wrap); sel.value = typeof mode === 'object' ? 'javascript' : mode;
  const cm = window.CodeMirror($('.ed-body', wrap), { value: file.content, mode, lineNumbers: true, readOnly, indentUnit: 4, tabSize: 4, matchBrackets: true, autoCloseBrackets: true, styleActiveLine: true });
  setTimeout(() => { cm.refresh(); cm.focus(); }, 30);
  let dirty = false;
  const st = $('.ed-state', wrap);
  cm.on('change', () => { dirty = true; st.textContent = 'Unsaved changes'; st.className = 'ed-state warn'; });
  const save = async () => {
    await POST(`${base}/write`, { path, content: cm.getValue() });
    dirty = false; st.textContent = `Saved ${new Date().toLocaleTimeString()}`; st.className = 'ed-state ok';
    if (onSaved) onSaved();
  };
  const close = async () => {
    if (dirty && !(await confirmBox('You have unsaved changes. Close without saving?', { ok: 'Close without saving', danger: true }))) return;
    wrap.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!readOnly) save().catch(toastErr); } };
  document.addEventListener('keydown', onKey);
  cm.setOption('extraKeys', { Tab: (c) => (c.somethingSelected() ? c.indentSelection('add') : c.replaceSelection(' '.repeat(c.getOption('indentUnit')))), 'Alt-G': 'jumpToLine' });
  const sv = $('[data-save]', wrap); if (sv) sv.onclick = () => save().catch(toastErr);
  $('[data-close]', wrap).onclick = close;
  $('[data-find]', wrap).onclick = () => cm.execCommand('find');
  $('[data-replace]', wrap).onclick = () => cm.execCommand('replace');
  $('[data-goto]', wrap).onclick = () => cm.execCommand('jumpToLine');
  sel.onchange = () => cm.setOption('mode', sel.value);
  $('[data-font]', wrap).onchange = (e) => { $('.CodeMirror', wrap).style.fontSize = `${e.target.value}px`; cm.refresh(); };
  $('[data-wrap]', wrap).onchange = (e) => cm.setOption('lineWrapping', e.target.checked);
  $('[data-keys]', wrap).onclick = () => modal({ title: 'Keyboard shortcuts', body: `<table class="tbl">${[['Ctrl/⌘ + S', 'Save changes'], ['Ctrl/⌘ + F', 'Search'], ['Ctrl/⌘ + G', 'Find next'], ['Shift + Ctrl/⌘ + G', 'Find previous'], ['Shift + Ctrl/⌘ + F', 'Replace'], ['Alt + G', 'Go to line'], ['Ctrl/⌘ + Z', 'Undo'], ['Ctrl/⌘ + Y', 'Redo'], ['Tab / Shift + Tab', 'Indent / outdent selection'], ['Ctrl/⌘ + A', 'Select all']].map(([k, d]) => `<tr><td class="mono">${k}</td><td>${d}</td></tr>`).join('')}</table>` });
}

// Visual HTML editor (cPanel “HTML Editor”): WYSIWYG in a sandboxed frame with a source view.
export async function openHtmlEditor(base, path, { absPath, onSaved } = {}) {
  const file = await GET(`${base}/read?path=${encodeURIComponent(path)}`);
  const wrap = document.createElement('div');
  wrap.className = 'cfm-editor';
  const B = (cmd, ic, title, val) => `<button class="ed-btn" data-cmd="${cmd}"${val ? ` data-val="${val}"` : ''} title="${title}">${icon(ic, 'sm')}</button>`;
  wrap.innerHTML = `
    <div class="ed-top"><div class="ed-title">${icon('pen-tool')} <span>HTML Editor: <b class="mono">${esc(absPath || path)}</b></span></div>
      <div class="ed-actions"><span class="ed-state"></span><button class="btn" data-save>${icon('save', 'sm')} Save Changes</button><button class="btn light" data-close>Close</button></div></div>
    <div class="ed-bar">
      <select data-block><option value="p">Paragraph</option><option value="h1">Heading 1</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option><option value="blockquote">Quote</option><option value="pre">Code</option></select>
      ${B('bold', 'bold', 'Bold')}${B('italic', 'italic', 'Italic')}${B('underline', 'underline', 'Underline')}${B('strikeThrough', 'strikethrough', 'Strike')}<span class="ed-sep"></span>
      ${B('insertUnorderedList', 'list', 'Bulleted list')}${B('insertOrderedList', 'list-ordered', 'Numbered list')}${B('justifyLeft', 'align-left', 'Left')}${B('justifyCenter', 'align-center', 'Center')}${B('justifyRight', 'align-right', 'Right')}<span class="ed-sep"></span>
      ${B('createLink', 'link', 'Link')}${B('unlink', 'unlink', 'Remove link')}${B('insertImage', 'image', 'Image')}${B('insertHorizontalRule', 'minus', 'Line')}${B('removeFormat', 'remove-formatting', 'Clear formatting')}<span class="ed-sep"></span>
      ${B('undo', 'undo-2', 'Undo')}${B('redo', 'redo-2', 'Redo')}<span class="grow"></span>
      <label class="check"><input type="checkbox" data-src> Source</label>
    </div>
    <div class="ed-body" style="display:flex"><iframe data-frame sandbox="allow-same-origin" style="flex:1;border:0;background:#fff"></iframe><textarea data-text class="hidden" spellcheck="false" style="flex:1;border:0;padding:12px;font-family:var(--mono);font-size:13px;resize:none"></textarea></div>`;
  document.body.appendChild(wrap);
  document.body.style.overflow = 'hidden';
  const frame = $('[data-frame]', wrap), text = $('[data-text]', wrap), st = $('.ed-state', wrap);
  const doc = () => frame.contentDocument;
  frame.srcdoc = file.content || '<!doctype html><html><head><meta charset="utf-8"></head><body><p></p></body></html>';
  let dirty = false;
  const mark = () => { dirty = true; st.textContent = 'Unsaved changes'; st.className = 'ed-state warn'; };
  frame.onload = () => { doc().designMode = 'on'; doc().addEventListener('input', mark); };
  const serialize = () => {
    if (!text.classList.contains('hidden')) return text.value;
    const dt = doc().doctype ? `<!DOCTYPE ${doc().doctype.name}>\n` : '';
    doc().designMode = 'off'; const html = dt + doc().documentElement.outerHTML; doc().designMode = 'on';
    return html;
  };
  $('.ed-bar', wrap).addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]'); if (!b) return;
    let val = null;
    if (b.dataset.cmd === 'createLink') { val = prompt('Link URL', 'https://'); if (!val) return; }
    if (b.dataset.cmd === 'insertImage') { val = prompt('Image URL'); if (!val) return; }
    doc().execCommand(b.dataset.cmd, false, val); frame.focus(); mark();
  });
  $('[data-block]', wrap).onchange = (e) => { doc().execCommand('formatBlock', false, e.target.value); mark(); };
  $('[data-src]', wrap).onchange = (e) => {
    if (e.target.checked) { text.value = serialize(); text.classList.remove('hidden'); frame.classList.add('hidden'); }
    else { frame.srcdoc = text.value; text.classList.add('hidden'); frame.classList.remove('hidden'); }
  };
  text.addEventListener('input', mark);
  const save = async () => { await POST(`${base}/write`, { path, content: serialize() }); dirty = false; st.textContent = `Saved ${new Date().toLocaleTimeString()}`; st.className = 'ed-state ok'; if (onSaved) onSaved(); };
  $('[data-save]', wrap).onclick = () => save().catch(toastErr);
  $('[data-close]', wrap).onclick = async () => {
    if (dirty && !(await confirmBox('You have unsaved changes. Close without saving?', { ok: 'Close without saving', danger: true }))) return;
    wrap.remove(); document.body.style.overflow = '';
  };
}

export async function render(el, { base, label = 'Home', path: startPath }) {
  const userScope = base.startsWith('/api/u/');
  const prefKey = `mp_fm_prefs_${base}`;
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(prefKey) || '{}'); } catch (_) {}
  const S = { cwd: startPath || prefs.start || '/', base: '', items: [], sel: new Set(), sort: { k: 'name', d: 1 }, hidden: !!prefs.hidden, back: [], fwd: [], trash: false, lastIdx: -1 };

  el.innerHTML = `
  <div class="cfm">
    <div class="cfm-head">
      <div class="cfm-brand">${icon('folder-open')} File Manager</div>
      <form class="cfm-search" data-search>
        <span>Search</span>
        <select data-scope>${userScope ? '<option value="all">All Your Files</option><option value="public_html">only public_html</option>' : '<option value="all">Entire scope</option>'}<option value="cwd">Current Directory</option></select>
        <span>for</span><input type="search" data-q placeholder="file name"><button class="btn sm">Go</button>
      </form>
      <button class="cfm-settings" data-a="settings">${icon('settings', 'sm')} Settings</button>
    </div>
    <div class="cfm-tools">
      <button data-a="newfile">${icon('file-plus')}<span>File</span></button>
      <button data-a="newfolder">${icon('folder-plus')}<span>Folder</span></button>
      <button data-a="copy" data-need="1">${icon('copy')}<span>Copy</span></button>
      <button data-a="move" data-need="1">${icon('move')}<span>Move</span></button>
      <button data-a="upload">${icon('upload')}<span>Upload</span></button>
      <button data-a="download" data-need="1">${icon('download')}<span>Download</span></button>
      <button data-a="delete" data-need="1" data-trash-ok>${icon('x')}<span>Delete</span></button>
      ${userScope ? `<button data-a="restore" data-need="1" data-trash-only>${icon('undo-2')}<span>Restore</span></button>` : ''}
      <button data-a="rename" data-need="one">${icon('pencil-line')}<span>Rename</span></button>
      <button data-a="edit" data-need="file">${icon('file-pen-line')}<span>Edit</span></button>
      <button data-a="htmledit" data-need="html">${icon('pen-tool')}<span>HTML Editor</span></button>
      <button data-a="permissions" data-need="1">${icon('key-round')}<span>Permissions</span></button>
      <button data-a="view" data-need="file">${icon('eye')}<span>View</span></button>
      <button data-a="extract" data-need="archive">${icon('package-open')}<span>Extract</span></button>
      <button data-a="compress" data-need="1">${icon('package')}<span>Compress</span></button>
    </div>
    <div class="cfm-body">
      <aside class="cfm-side">
        <form class="cfm-go" data-goform><input type="text" data-pathbox spellcheck="false"><button class="btn sm">Go</button></form>
        <a href="#" class="cfm-collapse" data-a="collapse">${icon('minus-square', 'sm')} Collapse All</a>
        <div class="cfm-tree"><div class="node" data-tp="/"><span class="tog">${icon('square-minus', 'sm')}</span>${icon('house', 'sm home')} <span>(${esc(label)})</span></div><div data-children="/"></div></div>
      </aside>
      <section class="cfm-main">
        <div class="cfm-nav">
          <button data-a="home">${icon('house', 'sm')} Home</button>
          <button data-a="up">${icon('corner-left-up', 'sm')} Up One Level</button>
          <button data-a="back">${icon('arrow-left', 'sm')} Back</button>
          <button data-a="fwd">${icon('arrow-right', 'sm')} Forward</button>
          <button data-a="reload">${icon('refresh-cw', 'sm')} Reload</button>
          <button data-a="selall">${icon('square-check-big', 'sm')} Select All</button>
          <button data-a="unselall">${icon('square', 'sm')} Unselect All</button>
          ${userScope ? `<button data-a="trash">${icon('trash-2', 'sm')} <span data-trashlbl>View Trash</span></button><button data-a="emptytrash">${icon('trash', 'sm')} Empty Trash</button>` : ''}
        </div>
        <div class="cfm-list" tabindex="0"><table><thead><tr>
          <th style="width:28px"></th><th data-sort="name">Name</th><th data-sort="size">Size</th><th data-sort="mtime">Last Modified</th><th data-sort="type">Type</th><th data-sort="mode">Permissions</th>
        </tr></thead><tbody></tbody></table></div>
        <div class="cfm-status"><span data-count></span><span data-selinfo></span></div>
      </section>
    </div>
  </div>
  <input type="file" multiple data-up class="hidden">`;
  const tbody = $('tbody', el), listEl = $('.cfm-list', el), pathbox = $('[data-pathbox]', el), mainEl = $('.cfm-main', el);
  const abs = (rel) => (S.base === '/' || !S.base ? rel : S.base + (rel === '/' ? '' : rel));
  const toRel = (p) => { p = p.trim() || '/'; if (S.base && S.base !== '/' && (p === S.base || p.startsWith(S.base + '/'))) p = p.slice(S.base.length) || '/'; return p.startsWith('/') ? p : '/' + p; };

  const selected = () => S.items.filter((i) => S.sel.has(i.name));
  function updateToolbar() {
    const sel = selected();
    $$('.cfm-tools button', el).forEach((b) => {
      const need = b.dataset.need;
      let on = true;
      if (need === '1') on = sel.length > 0;
      if (need === 'one') on = sel.length === 1;
      if (need === 'file') on = sel.length === 1 && sel[0].type === 'file';
      if (need === 'archive') on = sel.length === 1 && sel[0].type === 'file' && ARCHIVE.test(sel[0].name);
      if (need === 'html') on = sel.length === 1 && sel[0].type === 'file' && /\.html?$/i.test(sel[0].name);
      if (S.trash) on = (b.hasAttribute('data-trash-ok') || b.hasAttribute('data-trash-only')) && sel.length > 0;
      else if (b.hasAttribute('data-trash-only')) on = false;
      b.disabled = !on;
    });
    $('[data-selinfo]', el).textContent = sel.length ? `${sel.length} selected · ${fmtSize(sel.reduce((a, x) => a + (x.type === 'file' ? x.size : 0), 0))}` : '';
  }
  const visible = () => S.items.filter((i) => S.hidden || S.trash || !i.name.startsWith('.'));
  function sortItems() {
    const { k, d } = S.sort;
    S.items.sort((a, b) => {
      const ad = /dir/.test(a.type), bd = /dir/.test(b.type);
      if (ad !== bd) return ad ? -1 : 1;
      const va = k === 'type' ? mimeOf(a) : a[k], vb = k === 'type' ? mimeOf(b) : b[k];
      return (typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true })) * d;
    });
  }
  const fileIcon = (i) => (/dir/.test(i.type) ? icon('folder', 'fd') : IMAGE.test(i.name) ? icon('file-image', 'fi') : ARCHIVE.test(i.name) ? icon('file-archive', 'fi') : /\.(php\d?|js|ts|py|css|html?|json|sh|sql)$/i.test(i.name) ? icon('file-code', 'fi') : icon('file-text', 'fi'));

  function renderList() {
    sortItems();
    const items = visible();
    tbody.innerHTML = items.length ? items.map((i) => `<tr data-n="${esc(i.name)}" class="${S.sel.has(i.name) ? 'sel' : ''}">
      <td class="ic-cell">${fileIcon(i)}</td>
      <td class="name"><span>${esc(S.trash ? i.label : i.name)}</span>${i.target ? ` <span class="lnk">→ ${esc(i.target)}</span>` : ''}${S.trash ? `<div class="small muted">from ${esc(i.from)}</div>` : ''}</td>
      <td>${/dir/.test(i.type) ? `${fmtSize(4096).replace(' KB', ' KB')}` : fmtSize(i.size)}</td>
      <td>${S.trash ? esc(fmtDate(i.at)) : fmtDate(i.mtime)}</td>
      <td>${S.trash ? 'deleted item' : esc(mimeOf(i))}</td>
      <td>${S.trash ? '' : esc(perm(i.mode))}</td></tr>`).join('')
      : `<tr><td colspan="6" class="cfm-empty">${S.trash ? 'The trash is empty.' : 'This directory is empty.'}</td></tr>`;
    const dirs = items.filter((i) => /dir/.test(i.type)).length;
    $('[data-count]', el).textContent = S.trash ? `Trash: ${items.length} item(s)` : `${dirs} folder(s), ${items.length - dirs} file(s)`;
    $$('th[data-sort]', el).forEach((th) => th.classList.toggle('sorted', th.dataset.sort === S.sort.k));
    $$('th[data-sort]', el).forEach((th) => { th.dataset.dir = th.dataset.sort === S.sort.k ? (S.sort.d > 0 ? 'asc' : 'desc') : ''; });
    updateToolbar();
  }

  async function load(path, { push = true } = {}) {
    try {
      if (S.trash) {
        const t = await GET(`${base}/trash`);
        S.items = t.map((x) => ({ name: x.name, label: x.from.split('/').pop(), from: x.from, at: x.at, type: 'file', size: 0 }));
      } else {
        const r = await GET(`${base}/list?path=${encodeURIComponent(path)}`);
        if (push && S.cwd !== r.path) { S.back.push(S.cwd); S.fwd = []; }
        S.cwd = r.path; S.items = r.items; S.base = r.base;
        highlightTree();
      }
      S.sel.clear(); S.lastIdx = -1;
      pathbox.value = S.trash ? abs('/.trash') : abs(S.cwd);
      const lbl = $('[data-trashlbl]', el); if (lbl) lbl.textContent = S.trash ? 'Back to Files' : 'View Trash';
      renderList();
    } catch (e) {
      toastErr(e);
      if (path !== '/' && !S.trash) { S.cwd = '/'; load('/', { push: false }); }
    }
  }
  const reload = () => load(S.cwd, { push: false });

  // ---- Tree ----
  async function expand(node, path, force = false) {
    const box = $(`[data-children="${CSS.escape(path)}"]`, el);
    if (!box) return;
    if (box.dataset.loaded && !force) { box.classList.toggle('hidden'); node.querySelector('.tog').innerHTML = icon(box.classList.contains('hidden') ? 'square-plus' : 'square-minus', 'sm'); return; }
    const dirs = (await GET(`${base}/tree?path=${encodeURIComponent(path)}`)).filter((d) => S.hidden || !d.startsWith('.'));
    const depth = path === '/' ? 1 : path.split('/').length;
    box.innerHTML = dirs.map((d) => { const p = join(path, d); return `<div class="node" data-tp="${esc(p)}" style="padding-left:${6 + depth * 16}px"><span class="tog">${icon('square-plus', 'sm')}</span>${icon('folder', 'sm fd')} <span>${esc(d)}</span></div><div data-children="${esc(p)}"></div>`; }).join('');
    box.dataset.loaded = '1'; box.classList.remove('hidden');
    node.querySelector('.tog').innerHTML = icon('square-minus', 'sm');
    highlightTree();
  }
  function highlightTree() { $$('.cfm-tree .node', el).forEach((n) => n.classList.toggle('cur', n.dataset.tp === S.cwd)); }
  async function revealInTree(path) {
    const parts = path.split('/').filter(Boolean); let cur = '/';
    for (const part of parts) {
      const node = $(`.cfm-tree .node[data-tp="${CSS.escape(cur)}"]`, el);
      const box = $(`[data-children="${CSS.escape(cur)}"]`, el);
      if (node && box && (!box.dataset.loaded || box.classList.contains('hidden'))) await expand(node, cur).catch(() => {});
      cur = join(cur, part);
    }
    highlightTree();
  }
  function resetTree() { const box = $('[data-children="/"]', el); if (box) { box.dataset.loaded = ''; box.innerHTML = ''; expand($('.cfm-tree .node', el), '/').then(() => revealInTree(S.cwd)).catch(() => {}); } }
  $('.cfm-tree', el).addEventListener('click', (e) => {
    const n = e.target.closest('.node'); if (!n) return;
    if (e.target.closest('.tog')) return expand(n, n.dataset.tp).catch(toastErr);
    S.trash = false; load(n.dataset.tp);
    const box = $(`[data-children="${CSS.escape(n.dataset.tp)}"]`, el);
    if (box && !box.dataset.loaded) expand(n, n.dataset.tp).catch(() => {});
  });

  // ---- Selection & opening ----
  tbody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-n]'); if (!tr) return;
    const rows = $$('tr[data-n]', tbody); const idx = rows.indexOf(tr); const name = tr.dataset.n;
    if (e.shiftKey && S.lastIdx >= 0) { const [a, b] = [Math.min(S.lastIdx, idx), Math.max(S.lastIdx, idx)]; if (!e.ctrlKey && !e.metaKey) S.sel.clear(); rows.slice(a, b + 1).forEach((r) => S.sel.add(r.dataset.n)); }
    else if (e.ctrlKey || e.metaKey) { S.sel.has(name) ? S.sel.delete(name) : S.sel.add(name); S.lastIdx = idx; }
    else { S.sel.clear(); S.sel.add(name); S.lastIdx = idx; }
    rows.forEach((r) => r.classList.toggle('sel', S.sel.has(r.dataset.n)));
    updateToolbar();
  });
  tbody.addEventListener('dblclick', (e) => {
    const tr = e.target.closest('tr[data-n]'); if (!tr || S.trash) return;
    const it = S.items.find((i) => i.name === tr.dataset.n);
    if (/dir/.test(it.type)) { load(join(S.cwd, it.name)); revealInTree(join(S.cwd, it.name)); }
    else if (IMAGE.test(it.name)) actions.view();
    else if (TEXTLIKE.test(it.name) || it.size < 1024 * 1024) actions.edit().catch(toastErr);
  });
  $$('th[data-sort]', el).forEach((th) => (th.onclick = () => { S.sort = { k: th.dataset.sort, d: S.sort.k === th.dataset.sort ? -S.sort.d : 1 }; renderList(); }));

  // ---- Context menu ----
  let ctx = null;
  const closeCtx = () => { if (ctx) { ctx.remove(); ctx = null; } };
  document.addEventListener('click', closeCtx);
  tbody.addEventListener('contextmenu', (e) => {
    const tr = e.target.closest('tr[data-n]'); if (!tr || S.trash) return;
    e.preventDefault(); closeCtx();
    if (!S.sel.has(tr.dataset.n)) { S.sel.clear(); S.sel.add(tr.dataset.n); $$('tr[data-n]', tbody).forEach((r) => r.classList.toggle('sel', S.sel.has(r.dataset.n))); updateToolbar(); }
    const sel = selected(); const one = sel.length === 1 ? sel[0] : null; const isDir = one && /dir/.test(one.type);
    const items = [
      ['download', 'Download', actions.download],
      one && !isDir && ['eye', 'View', actions.view],
      one && !isDir && ['file-pen-line', 'Edit', actions.edit],
      one && !isDir && /\.html?$/i.test(one.name) && ['pen-tool', 'HTML Editor', actions.htmledit],
      ['move', 'Move', actions.move], ['copy', 'Copy', actions.copy],
      one && ['pencil-line', 'Rename', actions.rename],
      ['key-round', 'Change Permissions', actions.permissions],
      ['x', 'Delete', actions.delete],
      one && ARCHIVE.test(one.name) && ['package-open', 'Extract', actions.extract],
      ['package', 'Compress', actions.compress],
      isDir && userScope && ['lock', 'Password Protect', () => { location.hash = '#/privacy'; }],
    ].filter(Boolean);
    ctx = document.createElement('div'); ctx.className = 'ctx';
    ctx.innerHTML = items.map((it, i) => `<button data-i="${i}">${icon(it[0], 'sm')} ${it[1]}</button>`).join('');
    ctx.style.left = `${Math.min(e.clientX, innerWidth - 210)}px`; ctx.style.top = `${Math.min(e.clientY, innerHeight - items.length * 33 - 10)}px`;
    ctx.onclick = (ev) => { const b = ev.target.closest('button'); if (b) { closeCtx(); Promise.resolve(items[b.dataset.i][2]()).catch(toastErr); } };
    document.body.appendChild(ctx);
  });

  // ---- Actions ----
  const names = () => selected().map((i) => i.name);
  const pathOf = (i) => join(S.cwd, i.name);
  const fileList = () => `<ul class="cfm-files">${names().slice(0, 12).map((n) => `<li class="mono">${esc(abs(join(S.cwd, n)))}</li>`).join('')}${names().length > 12 ? `<li>…and ${names().length - 12} more</li>` : ''}</ul>`;
  const askPath = (title, intro, submit) => new Promise((resolve) => formModal({ title, intro, fields: [{ name: 'dest', label: 'Enter the file path that you want to ' + submit.toLowerCase().replace(/ file\(s\)/, '') + ' this file to:', value: abs(S.cwd), required: true }], submit,
    onSubmit: (v) => resolve(toRel(v.dest)) }));
  const actions = {
    settings: async () => {
      let doms = [];
      if (userScope) { try { doms = (await GET('/api/u/domains')).filter((d) => d.doc_root && d.kind !== 'alias' && !['proxy', 'vps', 'redirect'].includes(d.type)); } catch (_) {} }
      const cur = prefs.start || '/';
      const opt = (v, l) => `<label class="check"><input type="radio" name="start" value="${esc(v)}" ${cur === v ? 'checked' : ''}> ${l}</label>`;
      const body = document.createElement('div');
      body.innerHTML = `<p><b>Always open this directory in the following location:</b></p>
        ${opt('/', `Home Directory`)}${userScope ? opt('/public_html', 'Web Root (public_html/www)') + opt('/public_ftp', 'Public FTP Root (public_ftp)') : ''}
        ${doms.length ? `<div class="flex mt">${`<label class="check"><input type="radio" name="start" value="@doc" ${doms.some((d) => d.doc_root.replace(S.base, '') === cur) ? 'checked' : ''}> Document Root for:</label>`}<select class="input" style="max-width:260px" data-docroot>${doms.map((d) => `<option value="${esc(d.doc_root.replace(S.base, '') || '/')}" ${d.doc_root.replace(S.base, '') === cur ? 'selected' : ''}>${esc(d.domain)}</option>`).join('')}</select></div>` : ''}
        <hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
        <label class="check"><input type="checkbox" data-hid ${S.hidden ? 'checked' : ''}> Show Hidden Files (dotfiles)</label>`;
      modal({ title: 'Preferences', body, buttons: [{ label: 'Cancel', cls: 'light' }, { label: 'Save', onClick: () => {
        let start = ($('input[name=start]:checked', body) || {}).value || '/';
        if (start === '@doc') start = $('[data-docroot]', body).value;
        prefs = { start, hidden: $('[data-hid]', body).checked };
        try { localStorage.setItem(prefKey, JSON.stringify(prefs)); } catch (_) {}
        S.hidden = prefs.hidden; renderList(); resetTree(); toast('Preferences saved');
      } }] });
    },
    newfile: () => formModal({ title: 'New File', fields: [{ name: 'name', label: 'New File Name:', required: true }, { name: 'dir', label: 'New file will be created in:', value: abs(S.cwd) }],
      submit: 'Create New File', onSubmit: async (v) => { await POST(`${base}/create-file`, { name: v.name, dir: toRel(v.dir) }); toast(`${v.name} created`); reload(); } }),
    newfolder: () => formModal({ title: 'New Folder', fields: [{ name: 'name', label: 'New Folder Name:', required: true }, { name: 'dir', label: 'New folder will be created in:', value: abs(S.cwd) }],
      submit: 'Create New Folder', onSubmit: async (v) => { await POST(`${base}/create-folder`, { name: v.name, dir: toRel(v.dir) }); toast(`${v.name} created`); reload(); resetTree(); } }),
    copy: async () => { const dest = await askPath('Copy', fileList(), 'Copy File(s)'); await POST(`${base}/copy`, { dir: S.cwd, names: names(), dest }); toast('Copied'); reload(); resetTree(); },
    move: async () => { const dest = await askPath('Move', fileList(), 'Move File(s)'); await POST(`${base}/move`, { dir: S.cwd, names: names(), dest }); toast('Moved'); reload(); resetTree(); },
    upload: () => uploadPage(),
    download: () => {
      for (const i of selected()) {
        const a = document.createElement('a');
        a.href = `${base}/download?path=${encodeURIComponent(pathOf(i))}${/dir/.test(i.type) ? '&folder=1' : ''}`;
        a.download = ''; document.body.appendChild(a); a.click(); a.remove();
      }
    },
    delete: async () => {
      if (S.trash) {
        if (!(await confirmBox(`Permanently delete the selected item(s) from the trash?${fileList()}`, { title: 'Delete Permanently', danger: true, ok: 'Confirm' }))) return;
        await POST(`${base}/delete`, { dir: '/.trash', names: names(), permanent: true }); return reload();
      }
      const body = `<p style="margin-top:0">Delete the following files?</p>${fileList()}${userScope ? '<label class="check mt"><input type="checkbox" data-skip> Skip the trash and permanently delete the files</label>' : '<div class="notice warn mt small">Files are deleted permanently.</div>'}`;
      modal({ title: 'Trash', body, buttons: [{ label: 'Cancel', cls: 'light' }, { label: 'Confirm', cls: 'danger', onClick: async ({ el: mel }) => {
        const permanent = userScope ? $('[data-skip]', mel).checked : true;
        await POST(`${base}/delete`, { dir: S.cwd, names: names(), permanent }); toast(permanent ? 'Deleted' : 'Moved to the trash'); reload(); resetTree();
      } }] });
    },
    restore: async () => { if (await confirmBox(`Restore the selected item(s) to their original location?${fileList()}`, { title: 'Restore', ok: 'Restore' })) { await POST(`${base}/restore`, { names: names() }); toast('Restored'); reload(); resetTree(); } },
    rename: () => { const i = selected()[0]; formModal({ title: 'Rename', fields: [{ name: 'name', label: 'Enter the new file name:', value: i.name, required: true }], submit: 'Rename File',
      onSubmit: async (v) => { await POST(`${base}/rename`, { path: pathOf(i), name: v.name }); toast('Renamed'); reload(); resetTree(); } }); },
    edit: () => { const i = selected()[0]; if (i.size > 5 * 1024 * 1024) throw new Error('This file is too large to edit in the browser (5 MB max). Download it instead.'); return openEditor(base, pathOf(i), { onSaved: reload, absPath: abs(pathOf(i)) }); },
    htmledit: () => { const i = selected()[0]; return openHtmlEditor(base, pathOf(i), { absPath: abs(pathOf(i)), onSaved: reload }); },
    view: () => {
      const i = selected()[0];
      if (IMAGE.test(i.name)) return modal({ title: abs(pathOf(i)), size: 'lg', body: `<div style="text-align:center;background:#f4f6f9;padding:10px"><img src="${base}/download?path=${encodeURIComponent(pathOf(i))}" style="max-width:100%;max-height:70vh"></div>` });
      return openEditor(base, pathOf(i), { readOnly: true, absPath: abs(pathOf(i)) });
    },
    permissions: () => {
      const i = selected()[0];
      const cur = perm(i.mode).slice(-3).split('').map(Number);
      const body = document.createElement('div');
      body.innerHTML = `${fileList()}<table class="tbl perm-tbl"><thead><tr><th>Mode</th><th>User</th><th>Group</th><th>World</th></tr></thead><tbody>${[['Read', 4], ['Write', 2], ['Execute', 1]].map(([b, v]) => `<tr><td><b>${b}</b></td>${cur.map((c, k) => `<td><input type="checkbox" data-w="${k}" data-v="${v}" ${c & v ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}
        <tr><td><b>Permission</b></td>${cur.map((c, k) => `<td><input type="text" class="input mono" style="width:52px;text-align:center" data-oct="${k}" value="${c}" maxlength="1"></td>`).join('')}</tr></tbody></table>
        <label class="check mt"><input type="checkbox" data-rec> Apply recursively to folder contents</label>`;
      const fromChecks = () => { const vv = [0, 0, 0]; $$('[data-w]', body).forEach((c) => { if (c.checked) vv[c.dataset.w] += +c.dataset.v; }); vv.forEach((x, k) => ($(`[data-oct="${k}"]`, body).value = x)); };
      const fromOct = () => $$('[data-w]', body).forEach((c) => (c.checked = !!((+$(`[data-oct="${c.dataset.w}"]`, body).value || 0) & c.dataset.v)));
      body.addEventListener('change', (e) => { if (e.target.dataset.w) fromChecks(); });
      body.addEventListener('input', (e) => { if (e.target.dataset.oct !== undefined) fromOct(); });
      modal({ title: 'Change Permissions', body, buttons: [{ label: 'Cancel', cls: 'light' }, { label: 'Change Permissions', onClick: async () => {
        const mode = '0' + [0, 1, 2].map((k) => $(`[data-oct="${k}"]`, body).value || '0').join('');
        await POST(`${base}/chmod`, { dir: S.cwd, names: names(), mode, recursive: $('[data-rec]', body).checked }); toast('Permissions updated'); reload();
      } }] });
    },
    extract: () => { const i = selected()[0]; formModal({ title: 'Extract', intro: `Extract <b class="mono">${esc(abs(pathOf(i)))}</b>`, fields: [{ name: 'dest', label: 'Enter the path that you want to extract the files to (if you enter a directory that does not exist, it will be created):', value: abs(S.cwd), required: true }], submit: 'Extract File(s)',
      onSubmit: async (v) => { toast('Extracting…', 'info'); await POST(`${base}/extract`, { path: pathOf(i), dest: toRel(v.dest) }); toast('Extraction complete'); reload(); resetTree(); } }); },
    compress: () => formModal({ title: 'Compress', intro: `Compress the following files:${fileList()}`, fields: [
      { name: 'format', label: 'Compression Type', type: 'select', options: [{ value: 'zip', label: 'Zip Archive' }, { value: 'tar.gz', label: 'GZiped Tar Archive' }, { value: 'tar', label: 'Tar Archive' }] },
      { name: 'archive', label: 'Enter the name of the compressed archive:', value: names().length === 1 ? names()[0] : 'archive', required: true }],
    submit: 'Compress File(s)', onSubmit: async (v) => { toast('Compressing…', 'info'); const r = await POST(`${base}/compress`, { dir: S.cwd, names: names(), ...v }); toast(`Created ${r.name}`); reload(); } }),
    collapse: () => { $$('.cfm-tree [data-children]', el).forEach((b) => { if (b.dataset.children !== '/') b.classList.add('hidden'); }); $$('.cfm-tree .node .tog', el).forEach((t, i) => { if (i) t.innerHTML = icon('square-plus', 'sm'); }); },
    home: () => { S.trash = false; load('/'); },
    up: () => { S.trash = false; load(parent(S.cwd)); },
    back: () => { if (S.back.length) { S.fwd.push(S.cwd); S.trash = false; load(S.back.pop(), { push: false }); } },
    fwd: () => { if (S.fwd.length) { S.back.push(S.cwd); S.trash = false; load(S.fwd.pop(), { push: false }); } },
    reload: () => reload(),
    selall: () => { visible().forEach((i) => S.sel.add(i.name)); renderList(); },
    unselall: () => { S.sel.clear(); renderList(); },
    trash: () => { S.trash = !S.trash; return load(S.cwd, { push: false }); },
    emptytrash: async () => { if (await confirmBox('Permanently delete everything in the trash? This cannot be undone.', { title: 'Empty Trash', danger: true, ok: 'Empty Trash' })) { await POST(`${base}/empty-trash`); toast('Trash emptied'); if (S.trash) reload(); } },
  };

  const click = (sel) => $(sel, el).addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b && !b.disabled) { e.preventDefault(); Promise.resolve(actions[b.dataset.a]()).catch(toastErr); } });
  click('.cfm-tools'); click('.cfm-nav'); click('.cfm-head'); click('.cfm-side');
  $('[data-goform]', el).onsubmit = (e) => { e.preventDefault(); S.trash = false; const p = toRel(pathbox.value); load(p).then(() => revealInTree(p)); };
  $('[data-search]', el).onsubmit = async (e) => {
    e.preventDefault();
    const q = $('[data-q]', el).value.trim(); if (!q) return;
    const scope = $('[data-scope]', el).value;
    const from = scope === 'cwd' ? S.cwd : scope === 'public_html' ? '/public_html' : '/';
    try {
      const res = await GET(`${base}/search?path=${encodeURIComponent(from)}&q=${encodeURIComponent(q)}`);
      const m = modal({ title: `Search Results for “${q}”`, size: 'lg', body: res.length ? `<div class="table-wrap" style="max-height:60vh;overflow:auto"><table class="tbl"><thead><tr><th>Path</th><th class="right">Size</th></tr></thead>${res.map((r) => `<tr><td>${r.type === 'dir' ? icon('folder', 'sm') : icon('file-text', 'sm')} <a href="#" data-go="${esc(r.type === 'dir' ? r.path : parent(r.path))}" data-f="${esc(r.type === 'dir' ? '' : r.path.split('/').pop())}" class="mono">${esc(abs(r.path))}</a></td><td class="right">${r.type === 'dir' ? '' : fmtSize(r.size)}</td></tr>`).join('')}</table></div>` : '<p class="muted">No records found.</p>' });
      m.el.addEventListener('click', async (ev) => { const a = ev.target.closest('[data-go]'); if (!a) return; ev.preventDefault(); m.close(); S.trash = false; await load(a.dataset.go); revealInTree(a.dataset.go); if (a.dataset.f) { S.sel.add(a.dataset.f); renderList(); } });
    } catch (err) { toastErr(err); }
  };
  listEl.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'Delete' && S.sel.size) actions.delete();
    if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); actions.selall(); }
    if (e.key === 'Backspace') actions.up();
  });

  // ---- Upload page (like cPanel's “Upload Files” screen) ----
  function uploadPage(initial) {
    const up = document.createElement('div');
    up.className = 'cfm-upload';
    const limit = (state.meta && state.meta.uploadLimitMb) || 256;
    up.innerHTML = `<div class="up-inner"><h2>Upload files to “${esc(abs(S.cwd))}”</h2>
      <p class="muted">Maximum file size allowed for upload: <b>${limit} MB</b></p>
      <label class="check"><input type="checkbox" data-ow> Overwrite existing files</label>
      <div class="up-drop" data-drop>${icon('cloud-upload', 'lg')}<div>Drop files here to start uploading</div><div class="muted">or</div><button class="btn" data-pick>Select File</button><button class="btn light" data-pickdir>Select Folder</button></div>
      <div class="up-list" data-list></div>
      <a href="#" class="up-back" data-back>${icon('arrow-left', 'sm')} Go Back to “${esc(abs(S.cwd))}”</a></div>
      <input type="file" multiple class="hidden" data-f><input type="file" webkitdirectory multiple class="hidden" data-fd>`;
    mainEl.appendChild(up);
    const close = () => { up.remove(); reload(); resetTree(); };
    $('[data-back]', up).onclick = (e) => { e.preventDefault(); close(); };
    $('[data-pick]', up).onclick = () => $('[data-f]', up).click();
    $('[data-pickdir]', up).onclick = () => $('[data-fd]', up).click();
    $('[data-f]', up).onchange = (e) => { send([...e.target.files]); e.target.value = ''; };
    $('[data-fd]', up).onchange = (e) => { send([...e.target.files], (f) => f.webkitRelativePath || f.name); e.target.value = ''; };
    const drop = $('[data-drop]', up);
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', async (e) => { e.preventDefault(); drop.classList.remove('over'); const { files, rel } = await collectDrop(e.dataTransfer); send(files, rel); });
    // Files go up in 8 MB pieces, two files at a time. A piece that fails (dropped connection, timeout, server
    // busy) is sent again with a growing pause, so big files get through slow or unstable connections.
    const CHUNK = 8 * 1048576;
    const queue = [];
    let active = 0;
    const leaveGuard = (e) => { e.preventDefault(); e.returnValue = ''; };
    function send(files, relFn) {
      const ow = $('[data-ow]', up).checked;
      for (const f of files) {
        const row = document.createElement('div'); row.className = 'up-row';
        const shown = relFn ? relFn(f) : f.name;
        row.innerHTML = `<div class="up-name">${icon('file', 'sm')} <span class="mono">${esc(shown)}</span><span class="muted">${fmtSize(f.size)}</span><span class="grow"></span><span data-pct>Waiting…</span></div><div class="bar"><i style="width:0"></i></div>`;
        $('[data-list]', up).prepend(row);
        queue.push({ f, row, rel: relFn ? shown : '', ow });
      }
      pump();
    }
    function pump() {
      while (active < 2 && queue.length) {
        const job = queue.shift();
        if (!active) window.addEventListener('beforeunload', leaveGuard);
        active++;
        uploadOne(job).finally(() => { active--; if (!active && !queue.length) window.removeEventListener('beforeunload', leaveGuard); pump(); });
      }
    }
    async function uploadOne({ f, row, rel, ow }) {
      const pct = $('[data-pct]', row); const bar = $('.bar i', row);
      const show = (done) => { const p = f.size ? Math.min(100, Math.floor((done / f.size) * 100)) : 100; bar.style.width = `${p}%`; pct.textContent = `${p}%`; };
      const id = ((self.crypto && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
      let offset = 0; let stuck = 0;
      try {
        for (;;) {
          const blob = f.slice(offset, Math.min(offset + CHUNK, f.size));
          const r = await pieceWithRetry({ id, f, rel, ow, offset, blob }, (loaded) => show(offset + loaded), pct);
          if (r.done) break;
          stuck = r.received > offset ? 0 : stuck + 1;
          if (stuck > 3) throw new Error('The upload is not moving forward');
          offset = r.received;
        }
        bar.style.width = '100%'; pct.textContent = 'Complete'; row.classList.add('ok');
      } catch (err) {
        pct.textContent = err.message || 'Failed'; row.classList.add('err'); bar.classList.add('danger');
      }
    }
    async function pieceWithRetry(p, onProgress, pct) {
      for (let attempt = 0; ; attempt++) {
        try { return await piece(p, onProgress); } catch (err) {
          if (!err.retry || attempt >= 8) throw err;
          const wait = Math.min(30, 2 ** attempt);
          pct.textContent = `Connection problem — retrying in ${wait}s…`;
          await new Promise((res) => setTimeout(res, wait * 1000));
        }
      }
    }
    function piece({ id, f, rel, ow, offset, blob }, onProgress) {
      return new Promise((resolve, reject) => {
        const qs = new URLSearchParams({ id, name: f.name, size: String(f.size), offset: String(offset), dir: S.cwd, rel, overwrite: ow ? '1' : '0' });
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${base}/upload-chunk?${qs}`);
        xhr.setRequestHeader('X-Requested-With', 'MonoPanel');
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.timeout = 10 * 60 * 1000;
        xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress(ev.loaded); };
        const fail = (message, retry) => { const e = new Error(message); e.retry = retry; reject(e); };
        xhr.onload = () => {
          let r = {}; try { r = JSON.parse(xhr.responseText); } catch (_) {}
          if (xhr.status === 409 && typeof r.received === 'number') return resolve({ received: r.received });
          if (xhr.status >= 200 && xhr.status < 300) return resolve(r);
          if ([0, 408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524].includes(xhr.status)) return fail(r.error || `Server busy (${xhr.status})`, true);
          fail(r.error || `Failed (${xhr.status})`, false);
        };
        xhr.onerror = () => fail('Connection lost', true);
        xhr.ontimeout = () => fail('Timed out', true);
        xhr.send(blob);
      });
    }
    if (initial) send(initial.files, initial.rel);
  }
  async function collectDrop(dt) {
    const entries = [...dt.items].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (!entries.some((x) => x.isDirectory)) return { files: [...dt.files] };
    const out = []; const rel = new Map();
    const walk = (entry, prefix) => new Promise((res) => {
      if (entry.isFile) entry.file((f) => { out.push(f); rel.set(f, prefix + f.name); res(); }, res);
      else { const r = entry.createReader(); const all = []; const read = () => r.readEntries(async (ents) => { if (!ents.length) { for (const x of all) await walk(x, prefix + entry.name + '/'); res(); } else { all.push(...ents); read(); } }, res); read(); }
    });
    for (const en of entries) await walk(en, '');
    return { files: out, rel: (f) => rel.get(f) };
  }
  // Drag files straight onto the list → open the upload page with them.
  let dragN = 0;
  listEl.addEventListener('dragenter', (e) => { e.preventDefault(); if (S.trash || $('.cfm-upload', el)) return; if (++dragN === 1) { const d = document.createElement('div'); d.className = 'fm-drop'; d.textContent = `Drop to upload to ${abs(S.cwd)}`; listEl.appendChild(d); } });
  listEl.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; const d = $('.fm-drop', listEl); if (d) d.remove(); } });
  listEl.addEventListener('dragover', (e) => e.preventDefault());
  listEl.addEventListener('drop', async (e) => { e.preventDefault(); dragN = 0; const d = $('.fm-drop', listEl); if (d) d.remove(); if (S.trash) return; uploadPage(await collectDrop(e.dataTransfer)); });

  await load(S.cwd, { push: false });
  await expand($('.cfm-tree .node', el), '/').catch(() => {});
  revealInTree(S.cwd);
  listEl.focus();
  return () => { document.removeEventListener('click', closeCtx); closeCtx(); const ed = $('.cfm-editor'); if (ed) { ed.remove(); document.body.style.overflow = ''; } };
}
