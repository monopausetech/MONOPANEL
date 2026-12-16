import { state, GET, POST, PUT, U, esc, icon, $, $$, pageHead, table, onActions, formModal, toast, watchJob, fieldHtml, bindForm, formValues , bindOnce } from '../core.js';
import { laravelPanel, statusBadge } from './domains.js';

export async function multiphp(el) {
  const [rows, php] = await Promise.all([GET(U('/domains')), GET(U('/php'))]);
  const list = rows.filter((d) => ['php', 'laravel'].includes(d.type) && d.kind !== 'alias');
  el.innerHTML = pageHead({ title: 'MultiPHP Manager', icon: 'layers', color: '#0f9d8a', intro: `Choose the PHP version for each domain. Installed versions: ${php.versions.map((v) => `<b>${v}</b>`).join(', ')}. Server default: <b>${php.default}</b>.` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Domain', render: (d) => `<b>${esc(d.domain)}</b>` },
      { label: 'PHP Version', render: (d) => `<select class="input" style="max-width:160px" data-php="${d.id}">${php.versions.map((v) => `<option ${v === d.php_version ? 'selected' : ''}>${v}</option>`).join('')}</select>` },
      { label: 'Handler', render: (d) => `<label class="check small"><input type="checkbox" data-ht="${d.id}" ${d.htaccess ? 'checked' : ''}> .htaccess support (Apache)</label>` }], rows: list, empty: 'No PHP sites.' })}</div></div>`;
  const extBox = document.createElement('div');
  extBox.className = 'card mt';
  extBox.innerHTML = '<header><h2>Extensions in each PHP version</h2></header><div class="body small muted">Loading…</div>';
  el.appendChild(extBox);
  GET(U('/php/extensions')).then((byVer) => {
    const vers = Object.keys(byVer).sort((a, b) => parseFloat(b) - parseFloat(a));
    $('.body', extBox).innerHTML = `<p class="small muted">Your sites can use these extensions on each version. Need one that isn't listed? Ask your hosting provider to install it.</p>
      <input class="input mb" style="max-width:260px" placeholder="Search, e.g. gmp" data-extq>
      ${vers.map((v) => `<div class="mb"><b>PHP ${esc(v)}</b> <span class="small muted">(${byVer[v].length})</span><div class="small" style="line-height:1.9">${byVer[v].map((m) => `<span class="badge" data-ext="${esc(m)}">${esc(m)}</span>`).join(' ')}</div></div>`).join('')}`;
    $('[data-extq]', extBox).oninput = (e) => { const q = e.target.value.trim().toLowerCase(); extBox.querySelectorAll('[data-ext]').forEach((b) => { b.style.display = !q || b.dataset.ext.includes(q) ? '' : 'none'; }); };
  }).catch(() => { extBox.remove(); });
  bindOnce(el, 'change', 'php', async (e) => {
    const s = e.target.closest('[data-php]'), h = e.target.closest('[data-ht]');
    try {
      if (s) { await PUT(U(`/domains/${s.dataset.php}`), { phpVersion: s.value }); toast(`PHP ${s.value} applied`); }
      if (h) { await PUT(U(`/domains/${h.dataset.ht}`), { htaccess: h.checked }); toast('Handler updated'); }
    } catch (err) { toast(err.message, 'error'); }
  });
}

export async function phpini(el, { domain }) {
  const rows = (await GET(U('/domains'))).filter((d) => ['php', 'laravel'].includes(d.type) && d.kind !== 'alias');
  const id = domain || (rows[0] || {}).id;
  el.innerHTML = pageHead({ title: 'MultiPHP INI Editor', icon: 'sliders-horizontal', color: '#0f9d8a', intro: 'Change PHP settings for a domain. They are saved to <span class="mono">.user.ini</span> in the document root and apply within 30 seconds.' })
    + `<div class="card"><header><select class="input" style="max-width:320px" data-dom>${rows.map((d) => `<option value="${d.id}" ${+id === d.id ? 'selected' : ''}>${esc(d.domain)}</option>`).join('')}</select></header><div class="body" data-form></div></div>`;
  if (!id) { $('[data-form]', el).innerHTML = '<p class="muted">No PHP sites.</p>'; return; }
  $('[data-dom]', el).onchange = (e) => phpini(el, { domain: e.target.value });
  const data = await GET(U(`/domains/${id}/phpini`));
  const help = { memory_limit: 'e.g. 256M', upload_max_filesize: 'e.g. 128M', post_max_size: 'Should be ≥ upload_max_filesize', max_execution_time: 'Seconds', max_input_time: 'Seconds', max_input_vars: 'e.g. 3000', display_errors: 'On or Off (keep Off in production)', error_reporting: 'e.g. E_ALL & ~E_DEPRECATED', 'session.gc_maxlifetime': 'Seconds', 'date.timezone': 'e.g. Africa/Lagos', output_buffering: 'On, Off or a size', short_open_tag: 'On or Off', 'zlib.output_compression': 'On or Off' };
  const form = document.createElement('form'); form.className = 'form cols';
  form.innerHTML = data.keys.map((k) => fieldHtml({ name: k, label: k, value: data.values[k] || '', placeholder: help[k] })).join('') + `<div class="full"><button class="btn">${icon('save', 'sm')} Apply</button></div>`;
  $('[data-form]', el).appendChild(form);
  form.onsubmit = async (e) => { e.preventDefault(); try { await PUT(U(`/domains/${id}/phpini`), formValues(form)); toast('PHP settings saved'); } catch (err) { toast(err.message, 'error'); } };
}

export async function apps(el, { type }) {
  const node = type === 'node';
  const rows = (await GET(U('/domains'))).filter((d) => d.type === type);
  const statuses = await Promise.all(rows.map((d) => GET(U(`/domains/${d.id}`)).then((x) => x.status.app).catch(() => 'unknown')));
  el.innerHTML = pageHead({ title: node ? 'Setup Node.js App' : 'Setup Python App', icon: node ? 'hexagon' : 'code', color: '#0f9d8a',
    intro: node ? 'Run Express, Next.js, NestJS or any Node.js server. Your app listens on <span class="mono">process.env.PORT</span>; we put it behind Nginx with free SSL, restart it if it crashes, and start it on boot.'
      : 'Run Flask, Django or FastAPI with gunicorn/uvicorn. Bind to <span class="mono">127.0.0.1:$PORT</span>; we handle Nginx, SSL, restarts and boot.',
    actions: `<button class="btn" data-act="create">${icon('plus', 'sm')} Create Application</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Application URL', render: (d) => `<a href="#/domains/${d.id}?tab=app"><b>${esc(d.domain)}</b></a>` },
      { label: 'App Root', render: (d) => `<span class="mono small">${esc((d.app_root || d.doc_root).replace(state.me.info.home, '~'))}</span>` },
      { label: 'Start command', render: (d) => `<span class="mono small">${esc(d.app_cmd)}</span>` },
      { label: 'Status', render: (d, i) => statusBadge(statuses[i]) },
      { label: '', cls: 'actions', render: (d) => `<button class="btn xs ok" data-act="ctl" data-a="restart" data-id="${d.id}">${icon('rotate-cw', 'sm')}</button> <button class="btn xs light" data-act="ctl" data-a="stop" data-id="${d.id}">${icon('square', 'sm')}</button> <a class="btn xs light" href="#/domains/${d.id}?tab=app">Manage</a>` }], rows, empty: 'No applications yet.' })}</div></div>`;
  onActions(el, {
    create: () => formModal({ title: `Create ${node ? 'Node.js' : 'Python'} Application`, fields: [
      { name: 'domain', label: 'Application domain or subdomain', required: true, placeholder: node ? 'api.example.com' : 'app.example.com' },
      { name: 'docRoot', label: 'Application root (inside your home)', placeholder: node ? 'apps/api' : 'apps/flask', help: 'Upload your code here (File Manager) or deploy it with Git.' },
      { name: 'appCmd', label: 'Start command', value: node ? 'npm start' : 'venv/bin/gunicorn --bind 127.0.0.1:$PORT app:app', required: true }], submit: 'Create',
    onSubmit: async (v) => { const d = await POST(U('/domains'), { ...v, type, kind: 'addon' }); toast('Application created'); location.hash = `#/domains/${d.id}?tab=app`; } }),
    ctl: async ({ a, id }) => { await POST(U(`/domains/${id}/app/${a}`)); toast(`App ${a === 'stop' ? 'stopped' : 'restarted'}`); setTimeout(() => apps(el, { type }), 800); },
  });
}

export async function laravel(el, { domain }) {
  const rows = (await GET(U('/domains'))).filter((d) => d.type === 'laravel');
  el.innerHTML = pageHead({ title: 'Laravel Manager', icon: 'flame', color: '#0f9d8a', intro: 'Run artisan, keep queue workers alive and run the scheduler — no SSH needed. To add a Laravel site, create a domain with site type “Laravel”.',
    actions: `<a class="btn" href="#/domains?add=addon">${icon('plus', 'sm')} New Laravel Site</a>` })
    + (rows.length ? `<div class="card"><header><select class="input" style="max-width:320px" data-dom>${rows.map((d) => `<option value="${d.id}" ${+domain === d.id ? 'selected' : ''}>${esc(d.domain)}</option>`).join('')}</select><span class="grow"></span><a class="btn sm light" data-git>${icon('git-branch', 'sm')} Git Deploy</a></header></div><div data-panel></div>` : '<div class="card"><div class="body muted">No Laravel sites yet.</div></div>');
  if (!rows.length) return;
  const id = domain || rows[0].id;
  $('[data-dom]', el).onchange = (e) => laravel(el, { domain: e.target.value });
  $('[data-git]', el).href = `#/domains/${id}?tab=git`;
  const d = await GET(U(`/domains/${id}`));
  laravelPanel($('[data-panel]', el), d, () => laravel(el, { domain: id }));
}

export async function wordpress(el) {
  const rows = (await GET(U('/domains'))).filter((d) => d.type === 'php' && d.kind !== 'alias');
  el.innerHTML = pageHead({ title: 'WordPress Installer', icon: 'rocket', color: '#0f9d8a', intro: 'Install the latest WordPress in one click. We create the database, configure wp-config.php and run the installer.' })
    + `<div class="card"><div class="body"><form class="form cols" style="max-width:820px">
      ${fieldHtml({ name: 'domain', label: 'Domain', type: 'select', options: rows.map((d) => ({ value: d.id, label: d.domain })) })}
      ${fieldHtml({ name: 'path', label: 'In directory (optional)', placeholder: 'blog — leave empty for the domain root' })}
      ${fieldHtml({ name: 'title', label: 'Site title', value: 'My WordPress Site', required: true })}
      ${fieldHtml({ name: 'adminEmail', label: 'Admin email', type: 'email', value: state.me.user.email || '', required: true })}
      ${fieldHtml({ name: 'adminUser', label: 'Admin username', value: 'admin', required: true, help: 'Avoid “admin” for better security.' })}
      ${fieldHtml({ name: 'adminPassword', label: 'Admin password', type: 'password', required: true })}
      <div class="full"><button class="btn" ${rows.length ? '' : 'disabled'}>${icon('rocket', 'sm')} Install WordPress</button></div></form></div></div>`;
  const f = $('form', el); bindForm(f);
  f.onsubmit = async (e) => { e.preventDefault(); const v = formValues(f); try { const r = await POST(U(`/domains/${v.domain}/wordpress`), v); watchJob(r.jobId, { title: 'Installing WordPress' }); } catch (err) { toast(err.message, 'error'); } };
}

export async function git(el) {
  const rows = (await GET(U('/domains'))).filter((d) => d.kind !== 'alias' && !['proxy', 'vps', 'redirect'].includes(d.type));
  el.innerHTML = pageHead({ title: 'Git™ Version Control', icon: 'git-branch', color: '#2f80ed', intro: 'Deploy your sites straight from GitHub, GitLab or Bitbucket. Push to your branch and the site updates automatically through a webhook.' })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Site', render: (d) => `<b>${esc(d.domain)}</b> <span class="muted small">${esc(d.type)}</span>` },
      { label: 'Repository', render: (d) => (d.git_repo ? `<span class="mono small">${esc(d.git_repo)}</span> <span class="badge">${esc(d.git_branch || 'main')}</span>` : '<span class="muted">Not connected</span>') },
      { label: 'Last deploy', render: (d) => esc(d.git_last_deploy || '—') },
      { label: '', cls: 'actions', render: (d) => `${d.git_repo ? `<button class="btn xs" data-act="deploy" data-id="${d.id}">${icon('rocket', 'sm')} Deploy</button> ` : ''}<a class="btn xs light" href="#/domains/${d.id}?tab=git">${d.git_repo ? 'Manage' : 'Connect'}</a>` }], rows })}</div></div>`;
  onActions(el, { deploy: async ({ id }) => { const r = await POST(U(`/domains/${id}/git/deploy`)); watchJob(r.jobId, { title: 'Deploying' }); } });
}
