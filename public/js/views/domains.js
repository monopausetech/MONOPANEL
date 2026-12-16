import { state, GET, POST, PUT, DEL, U, esc, icon, $, $$, pageHead, table, onActions, formModal, modal, confirmBox, toast, watchJob, copyText, fmtDate, fieldHtml, bindForm, formValues } from '../core.js';

const TYPE_LABEL = { php: 'PHP', laravel: 'Laravel', static: 'Static HTML', node: 'Node.js app', python: 'Python app', proxy: 'Reverse proxy', vps: 'Points to VPS', redirect: 'Redirect' };
const TYPE_OPTS = Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }));

async function vpsOptions() {
  try { return (await GET('/api/vps')).map((s) => ({ value: s.id, label: `${s.label || s.name} (${s.name})` })); } catch (_) { return []; }
}

export function typeFields(php, vpsOpts, d = {}) {
  return [
    { name: 'type', label: 'Site type', type: 'select', options: TYPE_OPTS, value: d.type || 'php', help: 'PHP covers WordPress, plain PHP and APIs. Laravel points the site at /public. Node/Python run as managed apps.' },
    { name: 'phpVersion', label: 'PHP version', type: 'select', options: php.versions.map((v) => ({ value: v, label: `PHP ${v}` })), value: d.php_version || php.default, showIf: { type: ['php', 'laravel'] } },
    { name: 'htaccess', label: 'Enable .htaccess support (Apache behind Nginx)', type: 'checkbox', value: d.htaccess, showIf: { type: ['php', 'laravel'] }, help: 'Turn on for sites that depend on .htaccess rewrite rules (most cPanel sites).' },
    { name: 'appCmd', label: 'Start command', placeholder: 'npm start', value: d.app_cmd || '', showIf: { type: ['node', 'python'] }, help: 'Your app must listen on the PORT environment variable (127.0.0.1).' },
    { name: 'proxyTarget', label: 'Proxy to URL', placeholder: 'http://127.0.0.1:8080', value: d.proxy_target || '', showIf: { type: 'proxy' } },
    { name: 'vpsId', label: 'VPS server', type: 'select', options: vpsOpts.length ? vpsOpts : [{ value: '', label: 'No VPS servers yet' }], value: d.vps_id || '', showIf: { type: 'vps' } },
    { name: 'vpsPort', label: 'Port inside the VPS', type: 'number', value: d.vps_port || 80, showIf: { type: 'vps' }, help: 'The web server/app port inside the VPS (80 for Nginx/Apache, 3000 for Node, …). SSL is handled here on the host.' },
    { name: 'redirectUrl', label: 'Redirect to', placeholder: 'https://example.com', value: d.redirect_url || '', showIf: { type: 'redirect' } },
    { name: 'redirectCode', label: 'Redirect type', type: 'select', options: [{ value: 301, label: 'Permanent (301)' }, { value: 302, label: 'Temporary (302)' }], value: d.redirect_code || 301, showIf: { type: 'redirect' } },
  ];
}

export async function list(el, { add }) {
  const [rows, php, vpsOpts] = await Promise.all([GET(U('/domains')), GET(U('/php')), vpsOptions()]);
  const roots = rows.filter((d) => d.kind !== 'alias' && d.kind !== 'sub');
  el.innerHTML = pageHead({ title: 'Domains', icon: 'globe', color: '#27ae60', intro: 'Add domains, subdomains and aliases, choose what each one runs (PHP, Laravel, Node.js, Python, a reverse proxy or one of your VPS servers), and manage its settings.',
    actions: `<button class="btn" data-act="add" data-kind="addon">${icon('plus', 'sm')} Create A New Domain</button><button class="btn light" data-act="add" data-kind="sub">${icon('git-fork', 'sm')} Subdomain</button><button class="btn light" data-act="add" data-kind="alias">${icon('link', 'sm')} Alias</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Domain', render: (d) => `<a href="#/domains/${d.id}"><b>${esc(d.domain)}</b></a> ${d.kind === 'main' ? '<span class="badge info">Main</span>' : d.kind === 'alias' ? `<span class="badge">Alias of ${esc(d.parent_domain)}</span>` : d.kind === 'sub' ? '<span class="badge">Subdomain</span>' : ''}` },
      { label: 'Type', render: (d) => (d.kind === 'alias' ? '—' : `${esc(TYPE_LABEL[d.type])}${d.type === 'php' || d.type === 'laravel' ? ` <span class="muted small">${esc(d.php_version)}${d.htaccess ? ' · .htaccess' : ''}</span>` : ''}`) },
      { label: 'Document Root', render: (d) => (d.doc_root && !['proxy', 'vps', 'redirect'].includes(d.type) && d.kind !== 'alias' ? `<a class="mono small" href="#/files?path=${encodeURIComponent(d.doc_root.replace(state.me.info.home, '') || '/')}">${esc(d.doc_root.replace(state.me.info.home, '~'))}</a>` : '—') },
      { label: 'HTTPS', render: (d) => (d.kind === 'alias' ? '—' : d.ssl ? `<span class="badge ok">${icon('lock', 'sm')} Secured</span>${d.force_https ? ' <span class="badge">Forced</span>' : ''}` : '<span class="badge warn">Not secured</span>') },
      { label: '', cls: 'actions', render: (d) => `<a class="btn xs light" href="http://${esc(d.domain)}" target="_blank" rel="noopener">${icon('external-link', 'sm')}</a> ${d.kind !== 'alias' ? `<a class="btn xs light" href="#/domains/${d.id}">Manage</a>` : ''} ${d.kind !== 'main' ? `<button class="btn xs link danger" data-act="del" data-id="${d.id}" data-name="${esc(d.domain)}">Remove</button>` : ''}` },
    ], rows })}</div></div>`;
  const openAdd = (kind) => {
    const fields = kind === 'sub'
      ? [{ name: 'subdomain', label: 'Subdomain', required: true, placeholder: 'blog' }, { name: 'parentId', label: 'Domain', type: 'select', options: roots.map((d) => ({ value: d.id, label: `.${d.domain}` })) },
        { name: 'docRoot', label: 'Document root (optional)', placeholder: 'leave empty for ~/blog.example.com', help: 'Relative to your home directory.' }, ...typeFields(php, vpsOpts)]
      : kind === 'alias'
        ? [{ name: 'domain', label: 'Alias domain', required: true, placeholder: 'example.net' }, { name: 'parentId', label: 'Serves the same site as', type: 'select', options: rows.filter((d) => d.kind !== 'alias').map((d) => ({ value: d.id, label: d.domain })) }]
        : [{ name: 'domain', label: 'Domain', required: true, placeholder: 'example.com' }, { name: 'docRoot', label: 'Document root (optional)', placeholder: 'leave empty for ~/example.com', help: 'Relative to your home directory.' }, ...typeFields(php, vpsOpts)];
    formModal({ title: kind === 'sub' ? 'Create a Subdomain' : kind === 'alias' ? 'Create an Alias' : 'Create a New Domain', fields, cols: false, submit: 'Submit',
      intro: kind === 'alias' ? 'An alias (parked domain) shows the same website as another domain.' : 'Point the domain’s DNS to this server (or use our nameservers). Free SSL is issued automatically once DNS resolves.',
      onSubmit: async (v) => { const d = await POST(U('/domains'), { ...v, kind }); toast(`${d.domain} created`); location.hash = kind === 'alias' ? '#/domains' : `#/domains/${d.id}`; } });
  };
  onActions(el, {
    add: ({ kind }) => openAdd(kind),
    del: async ({ id, name }) => { if (await confirmBox(`Remove <b>${esc(name)}</b>? Its files are kept, but its web, DNS and email configuration is deleted.`, { danger: true, ok: 'Remove Domain' })) { await DEL(U(`/domains/${id}`)); toast('Domain removed'); list(el, {}); } },
  });
  if (add) openAdd(add);
}

export async function detail(el, { id, tab = 'overview', embed = false }) {
  const [d, php, vpsOpts] = await Promise.all([GET(U(`/domains/${id}`)), GET(U('/php')), vpsOptions()]);
  const isApp = d.type === 'node' || d.type === 'python';
  const tabs = [['overview', 'Overview'], ['settings', 'Settings'], ['ssl', 'SSL'], ...(['proxy', 'vps', 'redirect'].includes(d.type) ? [] : [['git', 'Git Deploy']]), ...(isApp ? [['app', 'Application']] : []), ...(d.type === 'laravel' ? [['laravel', 'Laravel']] : []), ['logs', 'Logs']];
  el.innerHTML = embed ? '<div data-tab></div>' : pageHead({ title: d.domain, icon: 'globe', color: '#27ae60', crumbs: '<a href="#/domains">Domains</a> /', actions: `<a class="btn light" href="http${d.ssl ? 's' : ''}://${esc(d.domain)}" target="_blank" rel="noopener">${icon('external-link', 'sm')} Visit site</a>` })
    + `<div class="tabs">${tabs.map(([k, l]) => `<a href="#/domains/${d.id}?tab=${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</div><div data-tab></div>`;
  const box = $('[data-tab]', el);
  const reload = () => detail(el, { id, tab, embed });

  if (tab === 'overview') {
    const home = state.me.info.home;
    if (['php', 'laravel', 'static'].includes(d.type) && d.kind !== 'alias') {
      GET(U(`/domains/${id}/site-check`)).then((c) => {
        if (!c || c.ok || !box.isConnected) return;
        const short = (p) => esc(String(p || '').replace(home, '~'));
        const what = c.fix ? (c.fix.kind === 'laravel' ? `Found a Laravel app in <span class="mono">${short(c.fix.appRoot)}</span>.`
          : c.fix.kind === 'folder' ? `Found the site in <span class="mono">${short(c.fix.docRoot)}</span>.` : `The site is still zipped: <span class="mono">${short(c.fix.extract)}</span>.`)
          : c.candidates && c.candidates.length ? `Home pages were found in: ${c.candidates.slice(0, 4).map((p) => `<span class="mono">${short(p)}</span>`).join(', ')}. Choose one in Settings → Document root.` : 'Upload your site (with its index.html or index.php) into the folder above.';
        const n = document.createElement('div');
        n.className = 'notice warn';
        n.innerHTML = `${icon('triangle-alert')} <div><b>Visitors see “403 Forbidden”: there is no home page in <span class="mono">${short(c.docRoot)}</span>.</b><br>${what}${c.fix ? ` <button class="btn sm" data-sitefix>${icon('wand-sparkles', 'sm')} ${c.fix.kind === 'archive' ? 'Extract and fix' : 'Use that folder'}</button>` : ''}</div>`;
        box.prepend(n);
        const btn = $('[data-sitefix]', n);
        if (btn) btn.onclick = async () => {
          btn.disabled = true;
          try {
            const r = await POST(U(`/domains/${id}/site-fix`));
            watchJob(r.jobId, { title: `Fixing ${d.domain}`, onDone: () => reload() });
          } catch (err) { btn.disabled = false; toast(err.message, 'error'); }
        };
      }).catch(() => {});
    }
    box.innerHTML = `<div class="grid2"><div class="card"><header><h2>Site</h2></header><div class="body"><dl class="kv">
      <dt>Type</dt><dd>${esc(TYPE_LABEL[d.type])}</dd>
      ${d.doc_root && !['proxy', 'vps', 'redirect'].includes(d.type) ? `<dt>Document root</dt><dd class="mono"><a href="#/files?path=${encodeURIComponent(d.doc_root.replace(home, '') || '/')}">${esc(d.doc_root)}</a></dd>` : ''}
      ${d.app_root && d.app_root !== d.doc_root && ['laravel', 'node', 'python'].includes(d.type) ? `<dt>App root</dt><dd class="mono">${esc(d.app_root)}</dd>` : ''}
      ${['php', 'laravel'].includes(d.type) ? `<dt>PHP</dt><dd>${esc(d.php_version)} ${d.htaccess ? '· Apache .htaccess on' : '· Nginx'}</dd>` : ''}
      ${isApp ? `<dt>Internal port</dt><dd>${d.app_port}</dd><dt>Start command</dt><dd class="mono">${esc(d.app_cmd)}</dd><dt>Status</dt><dd>${statusBadge(d.status.app)}</dd>` : ''}
      ${d.type === 'proxy' ? `<dt>Proxies to</dt><dd class="mono">${esc(d.proxy_target)}</dd>` : ''}
      ${d.type === 'vps' ? `<dt>VPS</dt><dd><a href="#/vps/${d.vps_id}">${esc((vpsOpts.find((o) => +o.value === d.vps_id) || {}).label || d.vps_id)}</a> port ${d.vps_port}</dd>` : ''}
      ${d.type === 'redirect' ? `<dt>Redirects to</dt><dd class="mono">${esc(d.redirect_url)} (${d.redirect_code})</dd>` : ''}
      <dt>Aliases</dt><dd>${d.aliases.length ? d.aliases.map((a) => esc(a.domain)).join(', ') : '—'}</dd>
      <dt>HTTPS</dt><dd>${d.ssl ? `Secured until ${esc(d.ssl_expires || '?')}` : 'Not secured'}</dd>
      <dt>Created</dt><dd>${fmtDate(d.created_at)}</dd></dl></div></div>
      <div class="card"><header><h2>DNS</h2></header><div class="body"><p class="muted">Point this domain at the server using either option:</p><dl class="kv">
        <dt>A record</dt><dd class="mono"><span class="copy" data-copy="${esc(state.me.info.ip)}">${esc(state.me.info.ip)}</span></dd>
        <dt>Nameservers</dt><dd class="mono">${state.me.info.nameservers.map(esc).join('<br>')}</dd></dl>
        <div class="btn-row mt"><a class="btn light sm" href="#/zone-editor">${icon('list', 'sm')} Zone Editor</a><a class="btn light sm" href="#/deliverability">${icon('mail-check', 'sm')} Email Deliverability</a></div></div></div></div>`;
    $$('[data-copy]', box).forEach((c) => (c.onclick = () => copyText(c.dataset.copy)));
  }

  if (tab === 'settings') {
    const form = document.createElement('form');
    form.className = 'form cols';
    const fields = [...typeFields(php, vpsOpts, d),
      { name: 'docRoot', label: 'Document root', value: d.doc_root || '', showIf: { type: ['php', 'laravel', 'static', 'node', 'python'] }, help: d.type === 'laravel' ? 'For Laravel this ends in /public.' : 'Absolute path inside your home directory.' },
      { name: 'www', label: `Also serve www.${d.domain}`, type: 'checkbox', value: d.www },
      { name: 'forceHttps', label: 'Force HTTPS redirect', type: 'checkbox', value: d.force_https, help: d.ssl ? '' : 'Install an SSL certificate first.' }];
    form.innerHTML = fields.map(fieldHtml).join('') + `<div class="full"><button class="btn" type="submit">${icon('save', 'sm')} Save Settings</button></div>`;
    box.innerHTML = '<div class="card"><div class="body"></div></div>';
    $('.body', box).appendChild(form);
    bindForm(form);
    form.onsubmit = async (e) => { e.preventDefault(); try { await PUT(U(`/domains/${d.id}`), formValues(form)); toast('Settings saved'); reload(); } catch (err) { toast(err.message, 'error'); } };
    if (isApp) {
      const env = JSON.parse(d.app_env || '{}');
      const card = document.createElement('div'); card.className = 'card';
      card.innerHTML = `<header><h2>Environment variables</h2><button class="btn sm light" data-addenv>${icon('plus', 'sm')} Add Variable</button></header><div class="body"><div data-env></div><button class="btn sm mt" data-saveenv>Save Variables</button><p class="small muted">PORT and HOST are set automatically. Saving restarts the app.</p></div>`;
      box.appendChild(card);
      const envBox = $('[data-env]', card);
      const row = (k = '', val = '') => `<div class="flex mb" data-row><input class="input mono" placeholder="NAME" value="${esc(k)}" style="max-width:240px"><input class="input mono" placeholder="value" value="${esc(val)}"><button class="btn xs link danger" data-rm>${icon('x', 'sm')}</button></div>`;
      envBox.innerHTML = Object.entries(env).map(([k, val]) => row(k, val)).join('') || row();
      $('[data-addenv]', card).onclick = () => envBox.insertAdjacentHTML('beforeend', row());
      envBox.onclick = (e) => { if (e.target.closest('[data-rm]')) e.target.closest('[data-row]').remove(); };
      $('[data-saveenv]', card).onclick = async () => {
        const out = {}; $$('[data-row]', envBox).forEach((r) => { const [k, val] = $$('input', r).map((i) => i.value.trim()); if (k) out[k] = val; });
        try { await PUT(U(`/domains/${d.id}`), { appEnv: out }); toast('Variables saved'); } catch (e) { toast(e.message, 'error'); }
      };
    }
  }

  if (tab === 'ssl') {
    box.innerHTML = `<div class="card"><header><h2>Certificate</h2></header><div class="body">
      ${d.ssl ? `<div class="notice ok">${icon('shield-check')} <div><b>Secured</b> — ${d.ssl_source === 'custom' ? 'custom certificate' : 'Let’s Encrypt (renews automatically)'}, expires ${esc(d.ssl_expires || '?')}</div></div>`
        : `<div class="notice warn">${icon('triangle-alert')} <div>This domain is not secured.${d.ssl_error ? `<br><span class="small">${esc(d.ssl_error)}</span>` : ''}</div></div>`}
      <div class="btn-row"><button class="btn" data-act="issue">${icon('shield-check', 'sm')} ${d.ssl ? 'Re-issue' : 'Issue'} Free SSL (Let’s Encrypt)</button>
      <button class="btn light" data-act="custom">${icon('file-lock-2', 'sm')} Install Custom Certificate</button>
      ${d.ssl ? `<button class="btn light" data-act="force">${icon('lock', 'sm')} ${d.force_https ? 'Stop forcing HTTPS' : 'Force HTTPS'}</button><button class="btn link danger" data-act="remove">Remove certificate</button>` : ''}</div></div></div>`;
    onActions(box, sslActions(d, reload));
  }

  if (tab === 'git') {
    const key = await GET(U('/git/key')).catch(() => ({ key: '' }));
    box.innerHTML = `<div class="grid2"><div class="card"><header><h2>Repository</h2></header><div class="body"><form class="form" data-git>
      ${fieldHtml({ name: 'repo', label: 'Clone URL', value: d.git_repo || '', placeholder: 'https://github.com/you/app.git or git@github.com:you/app.git' })}
      ${fieldHtml({ name: 'branch', label: 'Branch', value: d.git_branch || 'main' })}
      ${fieldHtml({ name: 'script', label: 'Deploy script (runs after each pull, as your user)', type: 'textarea', rows: 7, value: d.git_script ?? d.defaultScripts[d.type] ?? '' })}
      <div class="btn-row"><button class="btn light" type="submit">Save</button><button class="btn" type="button" data-deploy ${d.git_repo ? '' : 'disabled'}>${icon('rocket', 'sm')} Deploy Now</button></div>
      <div class="small muted">Code is checked out into <span class="mono">${esc(d.app_root || d.doc_root)}</span>. ${d.git_last_deploy ? `Last deploy: ${esc(d.git_last_deploy)}` : ''}</div></form></div></div>
      <div class="card"><header><h2>Private repositories &amp; auto-deploy</h2></header><div class="body">
        <p>Add this <b>deploy key</b> to your GitHub repo (Settings → Deploy keys) to clone private repositories over SSH:</p>
        <pre class="log" style="max-height:120px">${esc(key.key)}</pre><button class="btn sm light mt" data-copykey>${icon('copy', 'sm')} Copy key</button>
        <p class="mt">Auto-deploy on every push — add this as a GitHub <b>webhook</b> (Settings → Webhooks, content type JSON):</p>
        ${d.webhook ? `<pre class="log">${esc(location.origin + d.webhook)}</pre><button class="btn sm light mt" data-copyhook>${icon('copy', 'sm')} Copy URL</button>` : '<p class="muted">Save the repository first.</p>'}
      </div></div></div>`;
    const f = $('[data-git]', box);
    f.onsubmit = async (e) => { e.preventDefault(); try { await PUT(U(`/domains/${d.id}/git`), formValues(f)); toast('Repository saved'); reload(); } catch (err) { toast(err.message, 'error'); } };
    $('[data-deploy]', box).onclick = async () => { await PUT(U(`/domains/${d.id}/git`), formValues(f)); const r = await POST(U(`/domains/${d.id}/git/deploy`)); watchJob(r.jobId, { title: `Deploying ${d.domain}` }); };
    $('[data-copykey]', box).onclick = () => copyText(key.key);
    const ch = $('[data-copyhook]', box); if (ch) ch.onclick = () => copyText(location.origin + d.webhook);
  }

  if (tab === 'app') {
    box.innerHTML = `<div class="card"><header><h2>${d.type === 'node' ? 'Node.js' : 'Python'} application</h2>${statusBadge(d.status.app)}</header><div class="body">
      <dl class="kv"><dt>App root</dt><dd class="mono">${esc(d.app_root || d.doc_root)}</dd><dt>Start command</dt><dd class="mono">${esc(d.app_cmd)}</dd><dt>Port</dt><dd>${d.app_port} (set as $PORT)</dd></dl>
      <div class="btn-row mt"><button class="btn ok" data-act="app" data-a="start">${icon('play', 'sm')} Start</button><button class="btn light" data-act="app" data-a="restart">${icon('rotate-cw', 'sm')} Restart</button><button class="btn light" data-act="app" data-a="stop">${icon('square', 'sm')} Stop</button>
      <button class="btn light" data-act="install">${icon('download', 'sm')} ${d.type === 'node' ? 'Run npm install' : 'Create venv & pip install'}</button><a class="btn light" href="#/${embed ? 'websites' : 'domains'}/${d.id}?tab=logs">${icon('scroll-text', 'sm')} Logs</a></div></div></div>`;
    onActions(box, {
      app: async ({ a }) => { await POST(U(`/domains/${d.id}/app/${a}`)); toast(`App ${a}ed`); setTimeout(reload, 800); },
      install: async () => { const r = await POST(U(`/domains/${d.id}/install`)); watchJob(r.jobId, { title: 'Installing dependencies' }); },
    });
  }

  if (tab === 'laravel') return laravelPanel(box, d, reload);

  if (tab === 'logs') {
    const opts = [['access', 'Access log'], ['error', 'Nginx error log'], ...(['php', 'laravel'].includes(d.type) ? [['php', 'PHP error log']] : []), ...(isApp ? [['app', 'App output']] : []), ...(d.type === 'laravel' && d.laravel_queue ? [['queue', 'Queue worker']] : [])];
    box.innerHTML = `<div class="card"><header><select class="input" style="max-width:260px" data-which>${opts.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select><span class="grow"></span><button class="btn sm light" data-refresh>${icon('refresh-cw', 'sm')} Refresh</button></header><div class="body"><pre class="log" style="max-height:65vh" data-log>Loading…</pre></div></div>`;
    const show = async () => { const r = await GET(U(`/domains/${d.id}/logs?which=${$('[data-which]', box).value}&lines=500`)); const l = $('[data-log]', box); l.textContent = r.log; l.scrollTop = l.scrollHeight; };
    $('[data-which]', box).onchange = show; $('[data-refresh]', box).onclick = show; show();
  }
}

export function laravelPanel(box, d, reload) {
  box.innerHTML = `<div class="card mb"><header><h2>Set up / repair</h2><span class="grow"></span><button class="btn" data-lsetup>${icon('wand-sparkles', 'sm')} Set up / repair app</button></header><div class="body small muted">Creates the storage folders, installs PHP packages (composer), creates .env and APP_KEY, builds the JS/CSS (Vite or Mix), links storage, clears caches copied from another computer, checks the database and tests the site. Safe to run again; it never changes your database.</div></div>
  <div class="grid2"><div class="card"><header><h2>Workers</h2></header><div class="body">
    <label class="check"><span class="switch"><input type="checkbox" data-q ${d.laravel_queue ? 'checked' : ''}><i></i></span> Queue worker (php artisan queue:work, auto-restart)</label>
    <label class="check mt"><span class="switch"><input type="checkbox" data-s ${d.laravel_scheduler ? 'checked' : ''}><i></i></span> Task scheduler (schedule:run every minute)</label>
    <div class="mt small muted">App root: <span class="mono">${esc(d.app_root)}</span> · PHP ${esc(d.php_version)} · Queue status: ${statusBadge(d.status.queue || 'inactive')}</div>
    <div class="btn-row mt"><a class="btn light sm" href="#/files?path=${encodeURIComponent(((d.app_root || '') + '/.env').replace(state.me.info.home, ''))}" data-env>${icon('file-code', 'sm')} Edit .env</a></div></div></div>
    <div class="card"><header><h2>Artisan</h2></header><div class="body">
      <div class="input-group"><span class="addon mono">php artisan</span><input class="input mono" data-cmd placeholder="migrate --force"><button class="btn" data-run>${icon('play', 'sm')} Run</button></div>
      <div class="btn-row mt">${['migrate --force', 'optimize:clear', 'config:cache', 'route:cache', 'view:cache', 'storage:link', 'key:generate --force', 'queue:restart', 'about'].map((c) => `<button class="btn xs light" data-quick="${c}">${c}</button>`).join('')}</div>
      <pre class="log mt hidden" data-out></pre></div></div></div>`;
  $('[data-lsetup]', box).onclick = async () => { try { const r = await POST(U(`/domains/${d.id}/laravel-setup`)); watchJob(r.jobId, { title: `Setting up ${d.domain}`, onDone: () => reload() }); } catch (err) { toast(err.message, 'error'); } };
  $('[data-q]', box).onchange = async (e) => { try { await PUT(U(`/domains/${d.id}`), { laravelQueue: e.target.checked }); toast('Queue worker updated'); } catch (err) { toast(err.message, 'error'); e.target.checked = !e.target.checked; } };
  $('[data-s]', box).onchange = async (e) => { try { await PUT(U(`/domains/${d.id}`), { laravelScheduler: e.target.checked }); toast('Scheduler updated'); } catch (err) { toast(err.message, 'error'); e.target.checked = !e.target.checked; } };
  $('[data-env]', box).onclick = async (e) => { e.preventDefault(); const { openEditor } = await import('./files.js'); openEditor('/api/u/files', ((d.app_root || '') + '/.env').replace(state.me.info.home, '')).catch((err) => toast(err.message, 'error')); };
  const run = async (cmd) => {
    const out = $('[data-out]', box); out.classList.remove('hidden'); out.textContent = `$ php artisan ${cmd}\n…`;
    try { const r = await POST(U(`/domains/${d.id}/artisan`), { command: cmd }); out.textContent = `$ php artisan ${cmd}\n${r.output}\n[exit ${r.code}]`; } catch (e) { out.textContent += `\n${e.message}`; }
  };
  $('[data-run]', box).onclick = () => run($('[data-cmd]', box).value);
  $('[data-cmd]', box).onkeydown = (e) => { if (e.key === 'Enter') run(e.target.value); };
  box.addEventListener('click', (e) => { const q = e.target.closest('[data-quick]'); if (q) run(q.dataset.quick); });
}

export const statusBadge = (s) => (s === 'active' ? '<span class="badge ok"><span class="dot ok"></span> Running</span>' : s === 'activating' ? '<span class="badge warn">Starting</span>' : s === 'failed' ? '<span class="badge danger">Crashed</span>' : '<span class="badge">Stopped</span>');

function sslActions(d, reload) {
  return {
    issue: async () => { const r = await POST(U(`/ssl/${d.id}/issue`), {}); watchJob(r.jobId, { title: `SSL for ${d.domain}`, onDone: reload }); },
    custom: () => formModal({ title: `Install SSL certificate — ${d.domain}`, size: 'lg', fields: [
      { name: 'cert', label: 'Certificate (CRT)', type: 'textarea', rows: 6, required: true, placeholder: '-----BEGIN CERTIFICATE-----' },
      { name: 'key', label: 'Private Key (KEY)', type: 'textarea', rows: 6, required: true, placeholder: '-----BEGIN PRIVATE KEY-----' },
      { name: 'chain', label: 'Certificate Authority Bundle (CABUNDLE, optional)', type: 'textarea', rows: 4 }], submit: 'Install Certificate',
    onSubmit: async (v) => { await POST(U(`/ssl/${d.id}/custom`), v); toast('Certificate installed'); reload(); } }),
    force: async () => { await PUT(U(`/domains/${d.id}`), { forceHttps: !d.force_https }); toast('Updated'); reload(); },
    remove: async () => { if (await confirmBox(`Remove the certificate from ${esc(d.domain)}?`, { danger: true, ok: 'Remove' })) { await DEL(U(`/ssl/${d.id}`)); reload(); } },
  };
}

export async function ssl(el) {
  const rows = await GET(U('/ssl'));
  el.innerHTML = pageHead({ title: 'SSL/TLS Status', icon: 'shield-check', color: '#2d9cdb', intro: 'Free Let’s Encrypt certificates are issued automatically (AutoSSL) once a domain points to this server, and renew on their own. You can also install your own certificate.',
    actions: `<button class="btn" data-act="all">${icon('shield-check', 'sm')} Run AutoSSL</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Domain', render: (d) => `<b>${esc(d.domain)}</b>` },
      { label: 'Status', render: (d) => (d.ssl ? `<span class="badge ok">${icon('lock', 'sm')} ${d.ssl_source === 'custom' ? 'Custom' : 'AutoSSL'}</span>` : `<span class="badge warn">Not secured</span>${d.ssl_error ? `<div class="small muted" style="max-width:420px;white-space:normal">${esc(d.ssl_error)}</div>` : ''}`) },
      { label: 'Expires', render: (d) => esc(d.ssl_expires || '—') },
      { label: '', cls: 'actions', render: (d) => `<button class="btn xs" data-act="issue" data-id="${d.id}">${d.ssl ? 'Re-issue' : 'Issue'}</button> <a class="btn xs light" href="#/domains/${d.id}?tab=ssl">Manage</a>` },
    ], rows })}</div></div>`;
  onActions(el, {
    issue: async ({ id }) => { const r = await POST(U(`/ssl/${id}/issue`), {}); watchJob(r.jobId, { title: 'Issuing certificate', onDone: () => ssl(el) }); },
    all: async () => { for (const d of rows.filter((x) => !x.ssl)) await POST(U(`/ssl/${d.id}/issue`), {}); toast('AutoSSL queued — see Jobs & Logs for progress', 'info'); },
  });
}

export async function redirects(el) {
  const [rows, domains] = await Promise.all([GET(U('/redirects')), GET(U('/domains'))]);
  el.innerHTML = pageHead({ title: 'Redirects', icon: 'arrow-right-left', color: '#27ae60', intro: 'Send visitors from a page on your site to another URL. To redirect a whole domain, set its site type to “Redirect” in Domains.',
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Add Redirect</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Source', render: (r) => `<span class="mono">${esc(r.domain)}${esc(r.path)}</span>` }, { label: 'Type', render: (r) => (r.code === 301 ? 'Permanent (301)' : `Temporary (${r.code})`) },
      { label: 'Destination', render: (r) => `<a class="mono" href="${esc(r.target)}" target="_blank" rel="noopener">${esc(r.target)}</a>` },
      { label: '', cls: 'actions', render: (r) => `<button class="btn xs link danger" data-act="del" data-id="${r.id}">Delete</button>` }], rows })}</div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Add Redirect', fields: [
      { name: 'code', label: 'Type', type: 'select', options: [{ value: 301, label: 'Permanent (301)' }, { value: 302, label: 'Temporary (302)' }] },
      { name: 'domainId', label: 'Domain', type: 'select', options: domains.filter((d) => d.kind !== 'alias').map((d) => ({ value: d.id, label: d.domain })) },
      { name: 'path', label: 'Path', value: '/', required: true, placeholder: '/old-page' },
      { name: 'target', label: 'Redirects to', required: true, placeholder: 'https://example.com/new-page' }], submit: 'Add',
    onSubmit: async (v) => { await POST(U('/redirects'), v); toast('Redirect added'); redirects(el); } }),
    del: async ({ id }) => { await DEL(U(`/redirects/${id}`)); redirects(el); },
  });
}

// ---------- Zone Editor (shared by user and admin) ----------
export async function zones(el, { base, admin }) {
  const rows = await GET(base);
  el.innerHTML = pageHead({ title: admin ? 'DNS Zones' : 'Zone Editor', icon: 'list', color: '#27ae60', intro: 'Manage DNS records for your domains. Changes go live on this server’s nameservers immediately (allow time for caches to expire).' })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Domain', render: (z) => `<a href="#/${admin ? 'dns' : 'zone-editor'}/${z.id}"><b>${esc(z.zone)}</b></a>` }, ...(admin ? [{ label: 'Owner', key: 'username' }] : []),
      { label: 'Records', key: 'records' }, { label: 'Serial', key: 'serial' },
      { label: '', cls: 'actions', render: (z) => `<a class="btn xs" href="#/${admin ? 'dns' : 'zone-editor'}/${z.id}">${icon('list', 'sm')} Manage</a>` }], rows, empty: 'No DNS zones yet — zones are created when you add a domain.' })}</div></div>`;
}

export async function zone(el, { id, base, admin }) {
  const data = await GET(`${base}/${id}`);
  const z = data.zone;
  const recBase = admin ? `/api/admin/dns/${id}/records` : U(`/dns/${id}/records`);
  el.innerHTML = pageHead({ title: z.zone, icon: 'list', color: '#27ae60', crumbs: `<a href="#/${admin ? 'dns' : 'zone-editor'}">Zone Editor</a> /`,
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Add Record</button><a class="btn light" href="${base}/${id}/export" download title="A file for Cloudflare → DNS → Records → Import and Export">${icon('cloud-download', 'sm')} Export for Cloudflare</a>${admin ? '' : `<button class="btn light" data-act="reset">${icon('rotate-ccw', 'sm')} Reset to defaults</button>`}` })
    + `<div class="notice info">${icon('cloud')} <div>Using Cloudflare? Click <b>Export for Cloudflare</b>, then in Cloudflare go to <b>DNS → Records → Import and Export → Import DNS records</b> and choose the file. Every record arrives as DNS only.</div></div>`
    + (!data.dnsEnabled ? `<div class="notice warn">${icon('triangle-alert')} <div>The DNS server is disabled on this host. Add these records at your DNS provider.</div></div>` : `<div class="notice info">${icon('info')} <div>Nameservers: <b class="mono">${data.nameservers.map(esc).join(', ')}</b> — set these at your domain registrar for this zone to be used.</div></div>`)
    + `<div class="card"><header><input class="input" placeholder="Filter records…" data-filter style="max-width:280px"></header><div class="body flush" data-tbl></div></div>`;
  const draw = (q = '') => {
    const rows = data.records.filter((r) => !q || `${r.name} ${r.type} ${r.value}`.toLowerCase().includes(q.toLowerCase()));
    $('[data-tbl]', el).innerHTML = table({ columns: [
      { label: 'Name', render: (r) => `<span class="mono">${r.name === '@' ? esc(z.zone) + '.' : esc(r.name) + '.' + esc(z.zone) + '.'}</span>` },
      { label: 'TTL', key: 'ttl' }, { label: 'Type', render: (r) => `<span class="badge info">${r.type}</span>` },
      { label: 'Record', render: (r) => `<span class="mono small" style="word-break:break-all;display:inline-block;max-width:560px">${r.priority != null ? r.priority + ' ' : ''}${esc(r.value)}</span>` },
      { label: '', cls: 'actions', render: (r) => `<button class="btn xs light" data-act="edit" data-id="${r.id}">${icon('pencil', 'sm')} Edit</button> <button class="btn xs link danger" data-act="del" data-id="${r.id}">Delete</button>` }], rows });
  };
  draw();
  $('[data-filter]', el).oninput = (e) => draw(e.target.value);
  const recForm = (r = {}) => [
    { name: 'name', label: 'Name', value: r.name || '', required: true, placeholder: '@ for the domain itself, or www, mail, …', suffix: `.${z.zone}` },
    { name: 'type', label: 'Type', type: 'select', options: data.types, value: r.type || 'A' },
    { name: 'ttl', label: 'TTL (seconds)', type: 'number', value: r.ttl || 14400 },
    { name: 'priority', label: 'Priority', type: 'number', value: r.priority ?? 10, showIf: { type: ['MX', 'SRV'] } },
    { name: 'value', label: 'Record', value: r.value || '', required: true, help: 'A: IPv4 · AAAA: IPv6 · CNAME/MX/NS: hostname · TXT: text · SRV: "weight port target" · CAA: 0 issue "letsencrypt.org"' }];
  onActions(el, {
    add: () => formModal({ title: 'Add Record', fields: recForm(), submit: 'Save Record', onSubmit: async (v) => { await POST(recBase, v); toast('Record added'); zone(el, { id, base, admin }); } }),
    edit: ({ id: rid }) => { const r = data.records.find((x) => x.id === +rid); formModal({ title: 'Edit Record', fields: recForm(r), submit: 'Save Record', onSubmit: async (v) => { await PUT(`${recBase}/${rid}`, v); toast('Record updated'); zone(el, { id, base, admin }); } }); },
    del: async ({ id: rid }) => { if (await confirmBox('Delete this DNS record?', { danger: true, ok: 'Delete' })) { await DEL(`${recBase}/${rid}`); zone(el, { id, base, admin }); } },
    reset: async () => { if (await confirmBox('Replace all records with the default set for this server?', { danger: true, ok: 'Reset Zone' })) { await POST(U(`/dns/${id}/reset`)); zone(el, { id, base, admin }); } },
  });
}
