// Meridian "Websites & Apps" hub: summary cards, domain tree table, Add Website wizard, per-site Manage view.
import { state, GET, POST, PUT, DEL, U, esc, icon, $, $$, toast, toastErr, modal, confirmBox, watchJob, fmtDate, genPassword, formModal, copyText } from '../core.js';
import * as domainsV from '../views/domains.js';
import * as filesV from '../views/files.js';
import { featureOff } from './shell.js';
import { mHead, stat, chip, mBar, mb, limitText, tabsHtml, embed, emptyState, label } from './ui.js';

const APP_TAG = {
  node: ['hexagon', 'Node.js'], python: ['code', 'Python'], laravel: ['flame', 'Laravel'], proxy: ['arrow-right-left', 'Proxy'], vps: ['boxes', 'VPS'], redirect: ['arrow-up-right', 'Redirect'], static: ['file-code', 'Static'],
};
export function sslCell(s) {
  const m = { valid: ['ok', s.ssl_source === 'custom' ? 'Custom certificate' : 'Domain Validated'], expiring: ['warn', 'Expiring soon'], expired: ['danger', 'Expired'], error: ['danger', 'Issue failed'], none: ['warn', 'Not secured'] }[s.sslState || (s.ssl ? 'valid' : 'none')];
  return `<span class="m-status ${m[0]}">${m[1]}</span>`;
}
function appsCell(s) {
  const t = [];
  if (s.wp) t.push(`<span class="m-tag info">${icon('rocket')} WordPress</span>`);
  if (APP_TAG[s.type]) t.push(`<span class="m-tag acc">${icon(APP_TAG[s.type][0])} ${APP_TAG[s.type][1]}</span>`);
  if (s.git_repo) t.push(`<span class="m-tag">${icon('git-branch')} Git</span>`);
  return t.join('') || '<span class="muted">—</span>';
}
function featCell(s) {
  const t = [];
  if (s.force_https) t.push(`<span class="m-tag ok">${icon('lock')} HTTPS</span>`);
  if (s.htaccess) t.push('<span class="m-tag">.htaccess</span>');
  if (s.www) t.push('<span class="m-tag">www</span>');
  if (s.dnsOk === false) t.push(`<span class="m-tag warn" title="DNS does not point to this server">${icon('triangle-alert')} DNS</span>`);
  if (s.hasContent === false) t.push('<span class="m-tag">Empty</span>');
  return t.join('') || '<span class="muted">—</span>';
}

export async function hub(el, q = {}) {
  const [o, php] = await Promise.all([GET(U('/overview')), GET(U('/php'))]);
  const s = o.summary;
  const sites = o.sites, aliases = o.aliases;
  const live = sites.filter((x) => x.hasContent).length;
  el.innerHTML = mHead({ title: 'Websites & Apps', sub: 'Manage domains, subdomains, apps and website settings' })
    + `<div class="m-grid auto">
      ${stat({ ic: 'globe', label: 'Addon Domains', value: o.counts.addon, sub: s.domains.max ? `${s.domains.used} of ${s.domains.max} domains used` : 'No limit' })}
      ${stat({ ic: 'git-fork', label: 'Subdomains', value: o.counts.sub, sub: 'No limit' })}
      ${stat({ ic: 'link', label: 'Aliases', value: o.counts.alias, sub: `${o.counts.alias} alias${o.counts.alias === 1 ? '' : 'es'}` })}
      ${stat({ ic: 'hard-drive', tone: 't-gray', label: 'Disk Usage', value: mb(s.disk.used), sub: s.disk.max ? `of ${mb(s.disk.max)}` : 'No limit', bar: s.disk.max ? mBar(s.disk.used, s.disk.max) : '' })}
      ${stat({ ic: 'chart-column', tone: 't-gray', label: 'Bandwidth', value: mb(s.bandwidth.used), sub: s.bandwidth.max ? `of ${mb(s.bandwidth.max)} this month` : 'No limit', bar: s.bandwidth.max ? mBar(s.bandwidth.used, s.bandwidth.max) : '' })}
      ${stat({ ic: 'activity', tone: 't-teal', label: 'Active Websites', value: `${live} / ${sites.length}`, sub: `${live} site${live === 1 ? '' : 's'} with content`, bar: mBar(live, sites.length || 1, { tone: 'teal' }) })}
    </div>
    <div class="m-count">${sites.length + aliases.length} domain${sites.length + aliases.length === 1 ? '' : 's'}</div>
    <div class="m-tablecard" data-tc>
      <div class="m-toolbar"><div class="m-filter">${icon('search')}<input placeholder="Filter by domain…" data-q></div><button class="m-chip" data-min>${icon('chevrons-up-down', 'sm')} <span>Minimize All</span></button><span class="sp"></span><button class="btn" data-add>${icon('plus', 'sm')} Add Website</button></div>
      <div class="m-chips">${[['all', 'All'], ['ssl', 'With SSL'], ['nossl', 'Without SSL'], ['sub', 'Subdomains'], ['addon', 'Addon domains'], ['apps', 'Apps']].map(([k, l]) => `<button class="m-chip ${k === 'all' ? 'on' : ''}" data-chip="${k}">${l}</button>`).join('')}</div>
      <div class="table-wrap"><table class="m-table"><thead><tr><th class="tree"></th><th class="sortable" data-sort="domain">Website</th><th>Apps</th><th>Features</th><th class="sortable" data-sort="ssl">SSL</th><th>PHP</th><th class="r"></th></tr></thead><tbody data-tb></tbody></table></div>
      <div class="m-pager" data-pg></div>
    </div>`;

  const st = { q: '', chip: 'all', collapsed: new Set(), sort: 'kind', dir: 1, page: 0, size: 20 };
  const kids = (id) => [...sites.filter((x) => x.parent_id === id && x.kind === 'sub'), ...aliases.filter((a) => a.parent_id === id)];
  const roots = sites.filter((x) => x.kind === 'main' || x.kind === 'addon' || (x.kind === 'sub' && !sites.some((p) => p.id === x.parent_id)));
  const phpSel = (x) => (['php', 'laravel'].includes(x.type) ? `<select class="m-phpsel" data-php="${x.id}" title="PHP version"><option disabled>PHP</option>${php.versions.map((v) => `<option value="${v}" ${v === x.php_version ? 'selected' : ''}>PHP ${v}</option>`).join('')}</select>` : '<span class="muted">—</span>');
  const siteRow = (x, depth = 0, hasKids = false) => `<tr class="${depth ? 'sub' : ''}">
      <td class="tree">${hasKids ? `<button data-tog="${x.id}">${icon(st.collapsed.has(x.id) ? 'chevron-right' : 'chevron-down', 'sm')}</button>` : ''}</td>
      <td><div class="m-dom">${depth ? '<span class="indent"></span>' : ''}${chip(x.kind === 'sub' ? 'git-fork' : x.kind === 'main' ? 'globe' : 'circle-plus', '', 'sq')}<a class="nm" href="#/websites/${x.id}">${esc(x.domain)}</a><a class="ext" href="http${x.ssl ? 's' : ''}://${esc(x.domain)}" target="_blank" rel="noopener" title="Open site">${icon('external-link', 'sm')}</a>${x.kind === 'main' ? '<span class="m-tag acc">Primary</span>' : ''}</div></td>
      <td>${appsCell(x)}</td><td>${featCell(x)}</td><td>${sslCell(x)}</td><td>${phpSel(x)}</td>
      <td class="r"><a class="m-manage" href="#/websites/${x.id}">${icon('settings')} Manage</a></td></tr>`;
  const aliasRow = (a) => `<tr class="sub"><td class="tree"></td><td colspan="6"><div class="m-dom"><span class="indent"></span>${chip('link', 't-yellow', 'sq')}<span class="muted small">Alias:</span> <span>${esc(a.domain)}</span> <button class="btn xs link danger" data-delalias="${a.id}" data-name="${esc(a.domain)}" style="margin-left:auto">Remove</button></div></td></tr>`;
  const draw = () => {
    const q = st.q.toLowerCase();
    const flat = q || st.chip !== 'all';
    let items;
    if (flat) {
      items = [...sites, ...(st.chip === 'all' ? aliases : [])].filter((x) => (!q || x.domain.includes(q))
        && (st.chip === 'all' || (st.chip === 'ssl' && x.ssl) || (st.chip === 'nossl' && x.kind !== undefined && !x.ssl && x.type) || (st.chip === 'sub' && x.kind === 'sub') || (st.chip === 'addon' && x.kind === 'addon') || (st.chip === 'apps' && (APP_TAG[x.type] || x.wp || x.git_repo))));
    } else items = roots;
    const cmp = st.sort === 'domain' ? (a, b) => a.domain.localeCompare(b.domain) * st.dir : st.sort === 'ssl' ? (a, b) => ((a.ssl ? 1 : 0) - (b.ssl ? 1 : 0)) * st.dir : () => 0;
    items = [...items].sort(cmp);
    const pages = Math.max(1, Math.ceil(items.length / st.size)); st.page = Math.min(st.page, pages - 1);
    const slice = items.slice(st.page * st.size, (st.page + 1) * st.size);
    $('[data-tb]', el).innerHTML = slice.length ? slice.map((x) => {
      if (x.type === undefined) return aliasRow(x);
      if (flat) return siteRow(x);
      const k = kids(x.id);
      return siteRow(x, 0, k.length) + (st.collapsed.has(x.id) ? '' : k.map((c) => (c.type === undefined ? aliasRow(c) : siteRow(c, 1))).join(''));
    }).join('') : `<tr><td class="empty" colspan="7">${q ? `No domains match “${esc(st.q)}”.` : 'No domains in this view.'}</td></tr>`;
    $('[data-pg]', el).innerHTML = `Rows <select data-size>${[10, 20, 50, 100].map((n) => `<option ${n === st.size ? 'selected' : ''}>${n}</option>`).join('')}</select><span>${items.length ? `${st.page * st.size + 1}–${Math.min(items.length, (st.page + 1) * st.size)} of ${items.length}` : '0 of 0'}</span><button data-prev ${st.page ? '' : 'disabled'}>${icon('chevron-left', 'sm')}</button><button data-next ${st.page < pages - 1 ? '' : 'disabled'}>${icon('chevron-right', 'sm')}</button>`;
  };
  const tc = $('[data-tc]', el);
  $('[data-q]', el).oninput = (e) => { st.q = e.target.value.trim(); st.page = 0; draw(); };
  tc.addEventListener('click', async (e) => {
    const t = e.target;
    const chipB = t.closest('[data-chip]'); if (chipB) { $$('[data-chip]', tc).forEach((c) => c.classList.toggle('on', c === chipB)); st.chip = chipB.dataset.chip; st.page = 0; draw(); }
    const tog = t.closest('[data-tog]'); if (tog) { const id = +tog.dataset.tog; st.collapsed.has(id) ? st.collapsed.delete(id) : st.collapsed.add(id); draw(); }
    if (t.closest('[data-min]')) { const all = roots.every((r) => st.collapsed.has(r.id)); roots.forEach((r) => (all ? st.collapsed.delete(r.id) : st.collapsed.add(r.id))); $('[data-min] span', tc).textContent = all ? 'Minimize All' : 'Expand All'; draw(); }
    const th = t.closest('th[data-sort]'); if (th) { st.dir = st.sort === th.dataset.sort ? -st.dir : 1; st.sort = th.dataset.sort; $$('th[data-sort]', tc).forEach((x) => x.classList.remove('asc', 'desc')); th.classList.add(st.dir > 0 ? 'asc' : 'desc'); draw(); }
    if (t.closest('[data-prev]')) { st.page--; draw(); } if (t.closest('[data-next]')) { st.page++; draw(); }
    if (t.closest('[data-add]')) addWebsite({ o, php, onDone: () => hub(el, {}) });
    const da = t.closest('[data-delalias]');
    if (da && await confirmBox(`Remove the alias <b>${esc(da.dataset.name)}</b>?`, { danger: true, ok: 'Remove Alias' })) { await DEL(U(`/domains/${da.dataset.delalias}`)); toast('Alias removed'); hub(el, {}); }
  });
  tc.addEventListener('change', async (e) => {
    if (e.target.matches('[data-size]')) { st.size = +e.target.value; st.page = 0; draw(); }
    if (e.target.matches('[data-php]')) { try { await PUT(U(`/domains/${e.target.dataset.php}`), { phpVersion: e.target.value }); toast(`PHP ${e.target.value} is now active`); } catch (err) { toastErr(err); } }
  });
  draw();
  if (q.add) addWebsite({ o, php, build: q.build, onDone: () => hub(el, {}) });
}

// ---------- Add Website wizard ----------
const BUILDS = [
  ['wordpress', 'rocket', 'WordPress', 'The world’s most popular site builder. We install it and create its database.', 'wordpress'],
  ['laravel', 'flame', 'Laravel', 'Deploy a Laravel app from Git. The site points at /public; queues & scheduler available.', null],
  ['node', 'hexagon', 'Node.js app', 'Express, Next.js, NestJS… from a Git repository. Runs as a managed service.', 'apps'],
  ['python', 'code', 'Python app', 'Flask, Django or FastAPI behind Nginx, with its own virtualenv.', 'apps'],
  ['git', 'git-branch', 'From a Git repository', 'Clone any PHP or HTML repo and auto-deploy on every push.', 'git'],
  ['php', 'code-xml', 'Custom Code', 'Upload your own PHP/HTML files, or use any PHP framework.', null],
  ['static', 'file-code', 'Static site', 'Plain HTML/CSS/JS served straight from Nginx — the fastest option.', null],
  ['proxy', 'arrow-right-left', 'Reverse proxy', 'Send traffic to a port or URL — e.g. a Docker container.', null],
  ['vps', 'boxes', 'Point to a VPS', 'Serve this domain from one of your VPS servers (SSL handled here).', 'vps'],
  ['redirect', 'arrow-up-right', 'Redirect', 'Forward this domain to another website.', null],
];
export async function addWebsite({ o, php, build, onDone }) {
  const main = o.sites.find((x) => x.kind === 'main');
  const s = o.summary;
  const canAdd = !s.domains.max || s.domains.used < s.domains.max;
  let vpsList = [];
  if (!featureOff('vps') && s.vps.max > 0) vpsList = await GET('/api/vps').catch(() => []);
  const builds = BUILDS.filter(([k, , , , f]) => !featureOff(f) && (k !== 'vps' || vpsList.length) && (k !== 'laravel' || !featureOff('git')));
  const w = { step: 0, target: main && !main.hasContent ? 'primary' : canAdd ? 'addon' : 'sub', build: builds.some((b) => b[0] === build) ? build : 'php', domain: '', sub: '', parentId: main ? main.id : (o.sites[0] || {}).id };
  const roots = o.sites.filter((x) => x.kind === 'main' || x.kind === 'addon');
  const m = modal({ title: 'Add Website', size: 'lg', body: '<div data-w></div>', buttons: [] });
  const box = $('[data-w]', m.el);
  const steps = () => `<div class="m-steps">${[0, 1, 2, 3].map((i) => `<i class="${i <= w.step ? 'on' : ''}"></i>`).join('')}</div>`;
  const nav = (next = 'Continue', back = true) => `<div class="btn-row" style="justify-content:flex-end;margin-top:20px">${back ? '<button class="btn light" data-wback>Back</button>' : '<button class="btn light" data-cancel>Cancel</button>'}<button class="btn" data-wnext>${next}</button></div>`;
  const opt = (name, val, ic, title, sub, on, extra = '') => `<label class="m-opt ${on ? 'on' : ''}"><input type="radio" name="${name}" value="${val}" ${on ? 'checked' : ''}>${chip(ic, '', 'lg')}<div><b>${esc(title)}</b><small>${sub}</small></div>${extra}</label>`;
  const host = () => (w.target === 'primary' ? main.domain : w.target === 'sub' ? `${w.sub}.${(roots.find((r) => r.id === +w.parentId) || {}).domain || ''}` : w.domain);

  const render = () => {
    if (w.step === 0) {
      box.innerHTML = `${steps()}<h3 style="margin-bottom:4px">Where should your website live?</h3><p class="muted" style="margin-top:0">Choose a domain for the new site.</p>
        <div class="m-opts">
          ${main ? opt('t', 'primary', 'globe', `Use ${main.domain}`, main.hasContent ? 'Your primary domain already has a site; building here replaces its type.' : 'Build on your primary domain.', w.target === 'primary') : ''}
          ${canAdd ? opt('t', 'addon', 'circle-plus', 'Add another domain', 'Host a different domain you own.', w.target === 'addon') : ''}
          ${roots.length ? opt('t', 'sub', 'git-fork', 'Create a subdomain', `For example blog.${esc((main || roots[0]).domain)}`, w.target === 'sub') : ''}
        </div>${!canAdd ? `<div class="notice warn mt">${icon('triangle-alert')}<div>Your plan’s domain limit (${s.domains.max}) is reached. You can still create subdomains.</div></div>` : ''}${nav('Continue', false)}`;
    } else if (w.step === 1) {
      box.innerHTML = `${steps()}<h3 style="margin-bottom:12px">${w.target === 'sub' ? 'Name your subdomain' : 'Enter your domain'}</h3>
        ${w.target === 'sub' ? `<div class="field"><label>Subdomain</label><div class="input-group"><input type="text" data-sub value="${esc(w.sub)}" placeholder="blog"><span class="addon">.</span><select data-parent style="max-width:260px">${roots.map((r) => `<option value="${r.id}" ${r.id === +w.parentId ? 'selected' : ''}>${esc(r.domain)}</option>`).join('')}</select></div></div>`
        : `<div class="field"><label>Domain</label><input type="text" data-dom value="${esc(w.domain)}" placeholder="example.com" autocomplete="off"><div class="help">Point the domain’s A record to <b class="mono">${esc(state.me.info.ip)}</b> or use the nameservers <b class="mono">${state.me.info.nameservers.map(esc).join(', ')}</b>. Free SSL is issued automatically once DNS resolves.</div></div>`}
        ${nav()}`;
      setTimeout(() => { const i = $('[data-sub], [data-dom]', box); if (i) i.focus(); }, 30);
    } else if (w.step === 2) {
      box.innerHTML = `${steps()}<h3 style="margin-bottom:4px">How do you want to build?</h3><p class="muted" style="margin-top:0">${esc(host())}</p>
        <div class="m-opts">${builds.map(([k, ic, t, d]) => opt('b', k, ic, t, esc(d), w.build === k, k === 'wordpress' ? '<span class="m-tag acc rec">Popular</span>' : '')).join('')}</div>${nav()}`;
    } else if (w.step === 3) {
      box.innerHTML = `${steps()}<h3 style="margin-bottom:12px">${esc((BUILDS.find((b) => b[0] === w.build) || [])[2])} · ${esc(host())}</h3><form class="form cols" data-f>${detailFields()}</form>${nav('Launch My Website')}`;
      const gen = $('[data-genpw]', box); if (gen) gen.onclick = () => { $('[name=adminPassword]', box).value = genPassword(16); $('[name=adminPassword]', box).type = 'text'; };
    } else if (w.step === 4) {
      box.innerHTML = `<div class="m-done">${chip('rocket', 't-ok')}<h3>Launching ${esc(host())}…</h3><p class="muted" data-msg>Creating the website.</p><div data-links></div></div>`;
    }
  };
  const verOpts = () => php.versions.map((v) => `<option value="${v}" ${v === php.default ? 'selected' : ''}>PHP ${v}</option>`).join('');
  const f = (lbl, inner, full = false, help = '') => `<div class="field ${full ? 'full' : ''}"><label>${lbl}</label>${inner}${help ? `<div class="help">${help}</div>` : ''}</div>`;
  const repoFields = (req) => f(`Git repository URL${req ? '' : ' (optional)'}`, `<input type="text" name="repo" placeholder="https://github.com/you/app.git" ${req ? 'required' : ''}>`, true, 'Private repo? After launch, add the deploy key shown in Manage → Git to your repository.') + f('Branch', '<input type="text" name="branch" value="main">');
  const detailFields = () => {
    switch (w.build) {
      case 'wordpress': return f('Site title', `<input type="text" name="title" value="My WordPress Site" required>`, true)
        + f('Admin username', '<input type="text" name="adminUser" value="admin" required>') + f('Admin email', `<input type="email" name="adminEmail" value="${esc(state.me.user.email || '')}" placeholder="you@example.com" required>`)
        + f('Admin password', `<div class="input-group"><input type="password" name="adminPassword" value="${genPassword(16)}" required><button type="button" class="btn light" data-genpw>${icon('wand-sparkles', 'sm')} Generate</button></div>`, true, 'Save this password — you’ll use it at /wp-admin.')
        + f('PHP version', `<select name="phpVersion">${verOpts()}</select>`);
      case 'laravel': return repoFields(false) + f('PHP version', `<select name="phpVersion">${verOpts()}</select>`) + `<div class="full muted small">After the first deploy, edit <span class="mono">.env</span> and run migrations from Manage → Laravel.</div>`;
      case 'node': return repoFields(false) + f('Start command', '<input type="text" name="appCmd" value="npm start" required>', false, 'Your app must listen on $PORT.');
      case 'python': return repoFields(false) + f('Start command', '<input type="text" name="appCmd" placeholder="gunicorn app:app --bind 127.0.0.1:$PORT" required>', false, 'Your app must listen on $PORT.');
      case 'git': return repoFields(true) + f('PHP version', `<select name="phpVersion">${verOpts()}</select>`) + `<div class="field"><label class="check"><input type="checkbox" name="htaccess" checked> Enable .htaccess support</label></div>`;
      case 'php': return f('PHP version', `<select name="phpVersion">${verOpts()}</select>`) + `<div class="field"><label>&nbsp;</label><label class="check"><input type="checkbox" name="htaccess"> Enable .htaccess support (Apache)</label></div><div class="full muted small">Upload your files with the File Manager, FTP or Git after launch.</div>`;
      case 'static': return '<div class="full muted">Nginx will serve the files in the site’s folder. Upload them after launch.</div>';
      case 'proxy': return f('Proxy to URL', '<input type="text" name="proxyTarget" placeholder="http://127.0.0.1:8080" required>', true);
      case 'vps': return f('VPS server', `<select name="vpsId">${vpsList.map((v) => `<option value="${v.id}">${esc(v.label || v.name)} (${esc(v.name)})</option>`).join('')}</select>`) + f('Port inside the VPS', '<input type="number" name="vpsPort" value="80" required>');
      case 'redirect': return f('Redirect to', '<input type="text" name="redirectUrl" placeholder="https://example.com" required>', true) + f('Type', '<select name="redirectCode"><option value="301">Permanent (301)</option><option value="302">Temporary (302)</option></select>');
      default: return '';
    }
  };
  const launch = async (vals) => {
    const type = w.build === 'wordpress' || w.build === 'git' ? 'php' : w.build;
    const body = { type, phpVersion: vals.phpVersion, htaccess: !!vals.htaccess, appCmd: vals.appCmd, proxyTarget: vals.proxyTarget, vpsId: vals.vpsId, vpsPort: vals.vpsPort, redirectUrl: vals.redirectUrl, redirectCode: vals.redirectCode };
    Object.keys(body).forEach((k) => body[k] === undefined && delete body[k]);
    w.step = 4; render();
    const msg = (t) => { const e = $('[data-msg]', box); if (e) e.textContent = t; };
    let d;
    try {
      if (w.target === 'primary') d = await PUT(U(`/domains/${main.id}`), body);
      else d = await POST(U('/domains'), { ...body, kind: w.target, domain: w.domain, subdomain: w.sub, parentId: w.parentId });
      let job = null, jobTitle = '';
      if (vals.repo) {
        msg('Connecting your Git repository…');
        await PUT(U(`/domains/${d.id}/git`), { repo: vals.repo, branch: vals.branch || 'main' });
        job = (await POST(U(`/domains/${d.id}/git/deploy`))).jobId; jobTitle = `Deploying ${d.domain}`;
      } else if (w.build === 'wordpress') {
        msg('Installing WordPress…');
        job = (await POST(U(`/domains/${d.id}/wordpress`), { title: vals.title, adminUser: vals.adminUser, adminEmail: vals.adminEmail, adminPassword: vals.adminPassword })).jobId; jobTitle = `Installing WordPress on ${d.domain}`;
      }
      $('.m-done .m-chipic', box).className = 'm-chipic t-ok';
      $('.m-done h3', box).textContent = job ? `${d.domain} is being set up` : `${d.domain} is ready`;
      msg(job ? 'You can follow the progress below. It usually takes under a minute.' : 'Your website has been created. Next: add your files or point your domain here.');
      $('[data-links]', box).innerHTML = `<div class="btn-row" style="justify-content:center;margin-top:16px"><a class="btn" href="#/websites/${d.id}">${icon('settings', 'sm')} Manage Website</a><a class="btn light" href="http://${esc(d.domain)}" target="_blank" rel="noopener">${icon('external-link', 'sm')} Visit</a>${['php', 'static', 'laravel'].includes(type) ? `<a class="btn light" href="#/websites/${d.id}?tab=files">${icon('folder-open', 'sm')} Upload Files</a>` : ''}</div>
        ${w.build === 'wordpress' ? `<div class="notice info mt" style="text-align:left">${icon('info')}<div>WordPress admin: <b class="mono">http://${esc(d.domain)}/wp-admin</b> · user <b>${esc(vals.adminUser)}</b> · password <span class="copy mono" data-copy="${esc(vals.adminPassword)}">click to copy</span></div></div>` : ''}`;
      $$('[data-copy]', box).forEach((c) => (c.onclick = () => copyText(c.dataset.copy)));
      $$('a', box).forEach((a) => a.addEventListener('click', () => m.close()));
      if (job) watchJob(job, { title: jobTitle });
      if (onDone) onDone();
    } catch (e) {
      $('.m-done .m-chipic', box).className = 'm-chipic t-danger';
      $('.m-done h3', box).textContent = 'We couldn’t create the website';
      msg(e.message);
      $('[data-links]', box).innerHTML = '<button class="btn light mt" data-retry>Back</button>';
      $('[data-retry]', box).onclick = () => { w.step = d ? 3 : 1; render(); };
    }
  };
  box.addEventListener('change', (e) => {
    if (e.target.name === 't') { w.target = e.target.value; $$('.m-opt', box).forEach((x) => x.classList.toggle('on', $('input', x).checked)); }
    if (e.target.name === 'b') { w.build = e.target.value; $$('.m-opt', box).forEach((x) => x.classList.toggle('on', $('input', x).checked)); }
  });
  box.addEventListener('dblclick', (e) => { if (e.target.closest('.m-opt')) $('[data-wnext]', box).click(); });
  box.addEventListener('click', async (e) => {
    if (e.target.closest('[data-cancel]')) return m.close();
    if (e.target.closest('[data-wback]')) { w.step = w.step === 2 && w.target === 'primary' ? 0 : w.step - 1; return render(); }
    if (!e.target.closest('[data-wnext]')) return;
    try {
      if (w.step === 0) { w.step = w.target === 'primary' ? 2 : 1; return render(); }
      if (w.step === 1) {
        if (w.target === 'sub') { w.sub = $('[data-sub]', box).value.trim().toLowerCase(); w.parentId = +$('[data-parent]', box).value; if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(w.sub)) throw new Error('Enter a valid subdomain, like blog'); }
        else { w.domain = $('[data-dom]', box).value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, ''); if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(w.domain)) throw new Error('Enter a valid domain, like example.com'); }
        w.step = 2; return render();
      }
      if (w.step === 2) { w.step = 3; return render(); }
      if (w.step === 3) {
        const form = $('[data-f]', box);
        for (const i of $$('[required]', form)) if (!i.value.trim()) { i.focus(); throw new Error('Please fill in the required fields'); }
        const vals = {}; $$('input[name], select[name]', form).forEach((i) => { vals[i.name] = i.type === 'checkbox' ? i.checked : i.value.trim(); });
        return launch(vals);
      }
    } catch (err) { toastErr(err); }
  });
  render();
}

// ---------- Manage a website ----------
export async function manage(el, { id, tab = 'overview' }) {
  const d = await GET(U(`/domains/${id}`));
  const isApp = d.type === 'node' || d.type === 'python';
  const web = !['proxy', 'vps', 'redirect'].includes(d.type);
  const tabs = [['overview', 'Overview', 'layout-dashboard'], ['ssl', 'SSL', 'shield-check'], ...(featureOff('dns') ? [] : [['dns', 'DNS', 'list']]),
    ...(d.kind !== 'sub' && !featureOff('email') ? [['email', 'Email', 'mail']] : []), ...(web && !featureOff('filemanager') ? [['files', 'Files', 'folder']] : []),
    ...(web && !featureOff('git') ? [['git', 'Git', 'git-branch']] : []), ...(isApp ? [['app', 'App', 'hexagon']] : []), ...(d.type === 'laravel' ? [['laravel', 'Laravel', 'flame']] : []),
    ['logs', 'Logs', 'scroll-text'], ['aliases', 'Aliases', 'link', d.aliases.length], ['settings', 'Settings', 'settings']];
  const home = state.me.info.home;
  el.innerHTML = mHead({ crumbs: `<a href="#/websites">Websites &amp; Apps</a> ${icon('chevron-right', 'sm')} <span>${esc(d.domain)}</span>`, title: d.domain,
    sub: `${esc({ php: 'PHP website', laravel: 'Laravel app', static: 'Static website', node: 'Node.js app', python: 'Python app', proxy: 'Reverse proxy', vps: 'Served from a VPS', redirect: 'Redirect' }[d.type] || d.type)} · ${d.kind === 'main' ? 'Primary domain' : d.kind === 'sub' ? 'Subdomain' : 'Addon domain'}`,
    acts: `<a class="btn light" href="http${d.ssl ? 's' : ''}://${esc(d.domain)}" target="_blank" rel="noopener">${icon('external-link', 'sm')} Visit Site</a>${web && !featureOff('filemanager') ? `<a class="btn" href="#/websites/${d.id}?tab=files">${icon('folder-open', 'sm')} Open Files</a>` : ''}` })
    + tabsHtml(`#/websites/${d.id}`, tabs, tab) + '<div data-tab></div>';
  const box = $('[data-tab]', el);
  const reload = () => manage(el, { id, tab });
  const rel = (p) => (p || '').replace(home, '') || '/';

  if (tab === 'overview') {
    const sslState = !d.ssl ? 'none' : d.ssl_expires && new Date(String(d.ssl_expires).replace(' ', 'T')) - Date.now() < 14 * 86400000 ? 'expiring' : 'valid';
    box.innerHTML = `<div class="m-grid auto">
        ${stat({ ic: 'shield-check', tone: d.ssl ? 't-ok' : 't-warn', label: 'SSL Certificate', value: d.ssl ? (sslState === 'expiring' ? 'Expiring soon' : 'Secured') : 'Not secured', sub: d.ssl ? `Expires ${esc(String(d.ssl_expires || '').slice(0, 10))}` : esc(d.ssl_error ? 'Last attempt failed' : 'Free SSL available'), link: `<a href="#/websites/${d.id}?tab=ssl">Manage SSL</a>`, cls: d.ssl ? '' : 'caution' })}
        ${['php', 'laravel'].includes(d.type) ? stat({ ic: 'layers', tone: 't-purple', label: 'PHP Version', value: `PHP ${esc(d.php_version)}`, sub: d.htaccess ? 'Apache .htaccess enabled' : 'Nginx + PHP-FPM', link: `<a href="#/websites/${d.id}?tab=settings">Change</a>` }) : ''}
        ${isApp ? stat({ ic: 'hexagon', tone: 't-teal', label: 'Application', value: d.status.app === 'active' ? 'Running' : d.status.app === 'failed' ? 'Crashed' : 'Stopped', sub: `Port ${d.app_port}`, link: `<a href="#/websites/${d.id}?tab=app">Manage App</a>`, cls: d.status.app === 'failed' ? 'alert' : '' }) : ''}
        ${stat({ ic: 'lock', tone: d.force_https ? 't-ok' : 't-gray', label: 'HTTPS Redirect', value: d.force_https ? 'On' : 'Off', sub: d.force_https ? 'All visitors use HTTPS' : 'HTTP still allowed', link: `<a href="#/websites/${d.id}?tab=settings">Settings</a>` })}
        ${stat({ ic: 'git-branch', tone: 't-gray', label: 'Git Deploy', value: d.git_repo ? 'Connected' : 'Not set', sub: d.git_last_deploy ? `Last deploy ${esc(d.git_last_deploy)}` : (d.git_repo ? esc(d.git_branch || 'main') : 'Deploy from GitHub'), link: web ? `<a href="#/websites/${d.id}?tab=git">Configure</a>` : '' })}
      </div>
      <div class="m-grid c2" style="margin-top:16px">
        <div class="m-card"><div class="mc-h"><h3>${icon('info', 'sm')} Website details</h3></div><div class="mc-b"><dl class="m-kv">
          <dt>Domain type</dt><dd>${d.kind === 'main' ? 'Primary domain' : d.kind === 'sub' ? `Subdomain of ${esc(d.parent_domain || '')}` : 'Addon domain'}</dd>
          ${d.doc_root && web ? `<dt>Document root</dt><dd class="mono"><a href="#/websites/${d.id}?tab=files">${esc(d.doc_root)}</a></dd>` : ''}
          ${d.app_root && d.app_root !== d.doc_root ? `<dt>App root</dt><dd class="mono">${esc(d.app_root)}</dd>` : ''}
          ${d.type === 'proxy' ? `<dt>Proxies to</dt><dd class="mono">${esc(d.proxy_target)}</dd>` : ''}
          ${d.type === 'redirect' ? `<dt>Redirects to</dt><dd class="mono">${esc(d.redirect_url)} (${d.redirect_code})</dd>` : ''}
          ${d.type === 'vps' ? `<dt>VPS</dt><dd><a href="#/vps/${d.vps_id}">VPS #${d.vps_id}</a> · port ${d.vps_port}</dd>` : ''}
          <dt>IP address</dt><dd class="mono">${esc(state.me.info.ip)}</dd>
          <dt>Aliases</dt><dd>${d.aliases.length ? d.aliases.map((a) => esc(a.domain)).join(', ') : '—'}</dd>
          <dt>Created</dt><dd>${fmtDate(d.created_at)}</dd></dl></div></div>
        <div class="m-card"><div class="mc-h"><h3>${icon('globe', 'sm')} Connect your domain</h3></div><div class="mc-b"><p class="muted" style="margin-top:0">Use either option at your domain registrar:</p><dl class="m-kv">
          <dt>A record</dt><dd class="mono"><span class="copy" data-copy="${esc(state.me.info.ip)}">${esc(state.me.info.ip)}</span></dd>
          <dt>Nameservers</dt><dd class="mono">${state.me.info.nameservers.map(esc).join('<br>')}</dd></dl>
          <div class="btn-row" style="margin-top:14px">${featureOff('dns') ? '' : `<a class="btn light sm" href="#/websites/${d.id}?tab=dns">${icon('list', 'sm')} DNS records</a>`}<a class="btn light sm" href="#/track-dns?host=${encodeURIComponent(d.domain)}">${icon('scan-search', 'sm')} Check DNS</a>${d.kind !== 'sub' && !featureOff('email') ? `<a class="btn light sm" href="#/deliverability?domain=${d.id}">${icon('mail-check', 'sm')} Email deliverability</a>` : ''}</div></div></div>
      </div>
      ${web && d.type === 'php' && !featureOff('wordpress') ? `<div class="m-card pad" style="margin-top:16px;display:flex;gap:14px;align-items:center">${chip('rocket', '', 'lg')}<div style="flex:1"><b style="color:var(--m-text)">Website builder</b><div class="muted small">Install WordPress into this site in one click (needs an empty folder).</div></div><a class="btn light" href="#/wordpress">Install WordPress</a></div>` : ''}`;
    $$('[data-copy]', box).forEach((c) => (c.onclick = () => copyText(c.dataset.copy)));
    return;
  }
  if (['ssl', 'git', 'app', 'laravel', 'logs'].includes(tab)) return domainsV.detail(box, { id, tab, embed: true });
  if (tab === 'files') { box.className = 'tab-fm'; return filesV.render(box, { base: '/api/u/files', label: 'Home', path: rel(d.app_root && d.type !== 'laravel' ? d.app_root : d.type === 'laravel' ? d.app_root : d.doc_root) }); }
  if (tab === 'dns') {
    const zones = await GET(U('/dns'));
    const z = zones.find((x) => x.zone === d.domain) || zones.find((x) => d.domain.endsWith('.' + x.zone));
    if (!z) { box.innerHTML = `<div class="m-card">${emptyState('list', 'No DNS zone', 'This domain has no DNS zone on this server. Manage its records at your DNS provider.')}</div>`; return; }
    return embed(box, domainsV.zone, { id: z.id, base: U('/dns') });
  }
  if (tab === 'email') { const { emailAccountsPanel } = await import('./hubs.js'); return emailAccountsPanel(box, { domainId: d.id }); }
  if (tab === 'aliases') {
    box.innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><div><b style="color:var(--m-text)">Alias domains</b><div class="muted small">Aliases show the same website as ${esc(d.domain)} — useful for .com/.net pairs or old brand names.</div></div><span class="sp"></span><button class="btn" data-addalias>${icon('plus', 'sm')} Add Alias</button></div>
      <table class="m-table"><thead><tr><th>Alias</th><th>Created</th><th class="r"></th></tr></thead><tbody>${d.aliases.length ? d.aliases.map((a) => `<tr><td><div class="m-dom">${chip('link', 't-yellow', 'sq')}<span class="nm">${esc(a.domain)}</span></div></td><td>${fmtDate(a.created_at)}</td><td class="r"><button class="btn xs link danger" data-del="${a.id}" data-name="${esc(a.domain)}">Remove</button></td></tr>`).join('') : '<tr><td colspan="3" class="empty">No aliases yet.</td></tr>'}</tbody></table></div>`;
    $('[data-addalias]', box).onclick = () => formModal({ title: `Add an alias for ${d.domain}`, fields: [{ name: 'domain', label: 'Alias domain', required: true, placeholder: 'example.net' }], submit: 'Add Alias',
      onSubmit: async (v) => { await POST(U('/domains'), { kind: 'alias', domain: v.domain, parentId: d.id }); toast('Alias added'); reload(); } });
    box.onclick = async (e) => { const b = e.target.closest('[data-del]'); if (b && await confirmBox(`Remove the alias <b>${esc(b.dataset.name)}</b>?`, { danger: true, ok: 'Remove' })) { await DEL(U(`/domains/${b.dataset.del}`)); reload(); } };
    return;
  }
  if (tab === 'settings') {
    box.innerHTML = '<div data-cls></div><div data-redir style="margin-top:16px"></div><div data-danger style="margin-top:16px"></div>';
    await domainsV.detail($('[data-cls]', box), { id, tab: 'settings', embed: true });
    const redirs = (await GET(U('/redirects'))).filter((r) => r.domain_id === d.id || r.domain === d.domain);
    $('[data-redir]', box).innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><div><b style="color:var(--m-text)">Redirects</b><div class="muted small">Send visitors from a page on ${esc(d.domain)} to another URL.</div></div><span class="sp"></span><button class="btn light" data-addr>${icon('plus', 'sm')} Add Redirect</button></div>
      <table class="m-table"><thead><tr><th>From</th><th>Type</th><th>To</th><th class="r"></th></tr></thead><tbody>${redirs.length ? redirs.map((r) => `<tr><td class="mono">${esc(r.path)}</td><td>${r.code === 301 ? 'Permanent (301)' : `Temporary (${r.code})`}</td><td class="mono"><a href="${esc(r.target)}" target="_blank" rel="noopener">${esc(r.target)}</a></td><td class="r"><button class="btn xs link danger" data-delr="${r.id}">Delete</button></td></tr>`).join('') : '<tr><td colspan="4" class="empty">No redirects.</td></tr>'}</tbody></table></div>`;
    $('[data-addr]', box).onclick = () => formModal({ title: 'Add Redirect', fields: [
      { name: 'path', label: 'Path', value: '/', required: true, placeholder: '/old-page' }, { name: 'target', label: 'Redirect to', required: true, placeholder: 'https://example.com/new-page' },
      { name: 'code', label: 'Type', type: 'select', options: [{ value: 301, label: 'Permanent (301)' }, { value: 302, label: 'Temporary (302)' }] }], submit: 'Add',
    onSubmit: async (v) => { await POST(U('/redirects'), { ...v, domainId: d.id }); toast('Redirect added'); reload(); } });
    $('[data-redir]', box).onclick = async (e) => { const b = e.target.closest('[data-delr]'); if (b) { await DEL(U(`/redirects/${b.dataset.delr}`)); reload(); } };
    $('[data-danger]', box).innerHTML = d.kind === 'main' ? '' : `<div class="m-card" style="border-color:color-mix(in srgb,var(--m-danger) 40%,var(--m-line))"><div class="mc-h"><h3 style="color:var(--m-danger)">${icon('triangle-alert', 'sm')} Danger Zone</h3></div><div class="mc-b" style="display:flex;gap:16px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:240px"><b style="color:var(--m-text)">Remove this domain</b><div class="muted small">Deletes its web server configuration, DNS zone, redirects and email setup. Files in its folder are kept. This cannot be undone.</div></div><button class="btn danger" data-remove>${icon('trash-2', 'sm')} Remove Domain</button></div></div>`;
    const rm = $('[data-remove]', box);
    if (rm) rm.onclick = async () => { if (await confirmBox(`This permanently removes <b>${esc(d.domain)}</b> from your account.`, { title: 'Remove domain', danger: true, ok: 'Remove Permanently', typeToConfirm: d.domain })) { await DEL(U(`/domains/${d.id}`)); toast(`${d.domain} removed`); location.hash = '#/websites'; } };
  }
}
export { label };
