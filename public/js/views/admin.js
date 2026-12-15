// MonoPanel Admin (WHM-style) views.
import { state, GET, POST, PUT, DEL, A, B, esc, icon, $, $$, pageHead, table, onActions, formModal, confirmBox, toast, watchJob, fmtBytes, fmtDate, fmtDuration, fmtMB, fmtUsed, usageBar, sparkline, fieldHtml, bindForm, formValues, copyText, modal } from '../core.js';
import { ADMIN_NAV, RESELLER_NAV } from '../app.js';

const CAT_COLORS = ['#1463d6', '#27ae60', '#334e8c', '#16a085', '#d64545', '#f2994a', '#4f5d75'];

export async function dashboard(el) {
  const d = await GET(A('/stats'));
  const s = d.system;
  el.innerHTML = pageHead({ title: 'Server Dashboard', icon: 'gauge', intro: `${esc(s.hostname)} · ${esc(s.os)} · kernel ${esc(s.kernel)} · up ${fmtDuration(s.uptime)} · MonoPanel ${esc(s.panelVersion)}` })
    + (s.dryRun ? `<div class="notice warn">${icon('triangle-alert')} <div><b>Dry-run mode:</b> system commands are logged, not executed.</div></div>` : '')
    + `<div class="grid4 mb">
      <div class="kpi"><div class="lbl">CPU (${s.cpus} cores)</div><div class="val" data-cpu>${s.cpu}%</div><div class="sub">Load ${s.load.map((x) => x.toFixed(2)).join(' / ')}</div><canvas data-spark="cpu"></canvas></div>
      <div class="kpi"><div class="lbl">Memory</div><div class="val">${fmtBytes(s.mem.used)}</div><div class="sub">of ${fmtBytes(s.mem.total)}</div><canvas data-spark="mem"></canvas></div>
      <div class="kpi"><div class="lbl">Disk /</div><div class="val">${fmtBytes(s.disk.used)}</div><div class="sub">of ${fmtBytes(s.disk.total)} · ${fmtBytes(s.disk.free)} free</div>${usageBar(s.disk.used, s.disk.total)}</div>
      <div class="kpi"><div class="lbl">Network</div><div class="val">${fmtBytes(s.net.rx)}/s</div><div class="sub">in · ${fmtBytes(s.net.tx)}/s out</div><canvas data-spark="net"></canvas></div></div>
    <div class="grid4 mb">${[['Accounts', d.counts.accounts, `${d.counts.suspended} suspended`, '#/accounts'], ['Domains', d.counts.domains, 'hosted', '#/dns'], ['Databases', d.counts.databases, `${d.counts.emails} mailboxes`, '#/accounts'], ['VPS', d.counts.vps, `${d.counts.jobsRunning} jobs running`, '#/vps']]
      .map(([l, v, sub, h]) => `<a class="kpi" href="${h}" style="color:inherit;text-decoration:none"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub">${sub}</div></a>`).join('')}</div>
    <h2 style="font-size:17px;margin:8px 0 12px">Functions</h2>
    <div class="cat-tiles mb">${ADMIN_NAV.flatMap(([sec, items], si) => items.filter(([, , h]) => h !== '#/').map(([l, ic, h]) => `<a class="cat-tile" href="${h}"><div class="tic" style="background:${CAT_COLORS[si % CAT_COLORS.length]}">${icon(ic)}</div><div><b>${esc(l)}</b><small>${esc(sec)}</small></div></a>`)).join('')}</div>
    <div class="card"><header><h2>Recent jobs</h2><a class="btn sm light" href="#/jobs">All jobs</a></header><div class="body flush">${table({ columns: [{ label: 'Task', render: (j) => esc(j.title) }, { label: 'Account', render: (j) => esc(j.username || '—') },
      { label: 'Status', render: (j) => `<span class="badge ${j.status === 'success' ? 'ok' : j.status === 'failed' ? 'danger' : 'warn'}">${esc(j.status)}</span>` }, { label: 'When', render: (j) => fmtDate(j.created_at) }], rows: d.recentJobs })}</div></div>
    ${d.dryLog ? `<div class="card"><header><h2>Dry-run command log</h2></header><div class="body"><pre class="log">${esc(d.dryLog.join('\n'))}</pre></div></div>` : ''}`;
  const draw = (h) => {
    sparkline($('[data-spark=cpu]', el), h.map((x) => x.cpu), '#1463d6', 100);
    sparkline($('[data-spark=mem]', el), h.map((x) => x.mem), '#27ae60', 100);
    sparkline($('[data-spark=net]', el), h.map((x) => x.rx + x.tx), '#9b51e0');
  };
  draw(s.history);
  const t = setInterval(async () => {
    if (!document.body.contains(el) || !$('[data-cpu]', el)) return clearInterval(t);
    try { const x = await GET(A('/stats')); $('[data-cpu]', el).textContent = `${x.system.cpu}%`; draw(x.system.history); } catch (_) {}
  }, 5000);
  return () => clearInterval(t);
}

export async function services(el) {
  const rows = await GET(A('/services'));
  el.innerHTML = pageHead({ title: 'Service Manager', icon: 'server-cog', intro: 'Status of the services that power hosting on this server.', actions: `<button class="btn light" data-act="rebuild">${icon('wrench', 'sm')} Rebuild all configs</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'Service', render: (s) => `<b>${esc(s.label)}</b> <span class="muted small mono">${esc(s.name)}</span>` },
      { label: 'Status', render: (s) => (s.active ? '<span class="badge ok"><span class="dot ok"></span> Running</span>' : '<span class="badge danger"><span class="dot danger"></span> Stopped</span>') },
      { label: '', cls: 'actions', render: (s) => `<button class="btn xs light" data-act="svc" data-n="${s.name}" data-a="restart">${icon('rotate-cw', 'sm')} Restart</button> ${s.active ? `<button class="btn xs light" data-act="svc" data-n="${s.name}" data-a="stop">Stop</button>` : `<button class="btn xs ok" data-act="svc" data-n="${s.name}" data-a="start">Start</button>`}` }], rows })}</div></div>`;
  onActions(el, {
    svc: async ({ n, a }) => { if (a === 'stop' && !(await confirmBox(`Stop ${esc(n)}?`, { danger: true, ok: 'Stop' }))) return; await POST(A(`/services/${n}/${a}`)); toast(`${n}: ${a} done`); services(el); },
    rebuild: async () => { const r = await POST(A('/settings/rebuild')); watchJob(r.jobId, { title: 'Rebuilding configuration' }); },
  });
}

export async function accounts(el, { q = '' }) {
  const isAdmin = state.me.user.role === 'admin';
  const rows = await GET(B('/accounts'));
  el.innerHTML = pageHead({ title: 'List Accounts', icon: 'users', intro: `${rows.length} hosting account(s).`, actions: `<a class="btn" href="#/accounts/new">${icon('user-plus', 'sm')} Create a New Account</a>` })
    + `<div class="card"><header><input class="input" placeholder="Search by user, domain or email" data-q value="${esc(q)}" style="max-width:340px"></header><div class="body flush" data-t></div></div>`;
  const draw = () => {
    const f = $('[data-q]', el).value.toLowerCase();
    const list = rows.filter((u) => !f || `${u.username} ${u.domain || ''} ${u.email || ''}`.toLowerCase().includes(f));
    $('[data-t]', el).innerHTML = table({ columns: [
      { label: 'Domain', render: (u) => `<a href="#/accounts/${u.id}"><b>${esc(u.domain || '—')}</b></a>` }, { label: 'User', render: (u) => `<span class="mono">${esc(u.username)}</span>` },
      { label: 'Package', render: (u) => esc(u.package || '—') }, ...(isAdmin ? [{ label: 'Owner', render: (u) => esc(u.owner || 'root') }] : []), { label: 'Disk', render: (u) => `<div style="width:130px" class="small">${fmtUsed(u.disk_used_mb)} / ${fmtMB(u.diskMax)}${usageBar(u.disk_used_mb, u.diskMax)}</div>` },
      { label: 'Status', render: (u) => (u.status === 'suspended' ? `<span class="badge danger" title="${esc(u.suspend_reason || '')}">Suspended</span>` : '<span class="badge ok">Active</span>') },
      { label: 'Created', render: (u) => `<span class="small">${fmtDate(u.created_at)}</span>` },
      { label: '', cls: 'actions', render: (u) => `<button class="btn xs" data-act="login" data-id="${u.id}" title="Open this account's panel">${icon('log-in', 'sm')} Log in</button> <a class="btn xs light" href="#/accounts/${u.id}">Modify</a>` }], rows: list, empty: 'No accounts.' });
  };
  draw();
  $('[data-q]', el).oninput = draw;
  onActions(el, { login: async ({ id }) => { await POST(B(`/accounts/${id}/login`)); location.hash = '#/'; location.reload(); } });
}

export async function createAccount(el) {
  const [pkgs, php] = await Promise.all([GET(B('/packages')), GET(B('/php'))]);
  el.innerHTML = pageHead({ title: 'Create a New Account', icon: 'user-plus', crumbs: '<a href="#/accounts">Accounts</a> /', intro: 'Creates the Linux user, home folder, PHP pool, DNS zone, mail domain and web server config. Free SSL is issued as soon as the domain points here.' })
    + `<div class="card"><div class="body"><form class="form cols" style="max-width:900px">
      ${fieldHtml({ name: 'domain', label: 'Domain', required: true, placeholder: 'example.com' })}
      ${fieldHtml({ name: 'username', label: 'Username', required: true, help: '2–16 lowercase letters/digits, starts with a letter.' })}
      ${fieldHtml({ name: 'password', label: 'Password', type: 'password', required: true })}
      ${fieldHtml({ name: 'email', label: 'Contact email', type: 'email' })}
      ${fieldHtml({ name: 'packageId', label: 'Package', type: 'select', options: pkgs.map((p) => ({ value: p.id, label: p.name })) })}
      ${fieldHtml({ name: 'phpVersion', label: 'PHP version', type: 'select', options: php.versions, value: php.default })}
      <div class="full"><button class="btn">${icon('user-plus', 'sm')} Create</button></div></form></div></div>`;
  const f = $('form', el); bindForm(f);
  f.domain.addEventListener('input', () => { if (!f.username.dataset.touched) f.username.value = f.domain.value.replace(/^www\./, '').replace(/[^a-z0-9]/gi, '').toLowerCase().replace(/^\d+/, '').slice(0, 8); });
  f.username.addEventListener('input', () => (f.username.dataset.touched = '1'));
  f.onsubmit = async (e) => {
    e.preventDefault(); const b = $('button', f); b.disabled = true; b.innerHTML = '<span class="spin"></span> Creating account…';
    try { const u = await POST(B('/accounts'), formValues(f)); toast(`Account ${u.username} created`); location.hash = `#/accounts/${u.id}`; }
    catch (err) { toast(err.message, 'error'); b.disabled = false; b.innerHTML = `${icon('user-plus', 'sm')} Create`; }
  };
}

export async function account(el, { id }) {
  const isAdmin = state.me.user.role === 'admin';
  const [u, pkgs, resellers] = await Promise.all([GET(B(`/accounts/${id}`)), GET(B('/packages')), isAdmin ? GET(A('/resellers')) : Promise.resolve([])]);
  const s = u.summary;
  el.innerHTML = pageHead({ title: u.username, icon: 'user', crumbs: '<a href="#/accounts">Accounts</a> /',
    actions: `<button class="btn" data-act="login">${icon('log-in', 'sm')} Log in to panel</button>${u.status === 'suspended' ? `<button class="btn ok" data-act="unsuspend">Unsuspend</button>` : `<button class="btn light" data-act="suspend">${icon('pause', 'sm')} Suspend</button>`}<button class="btn light" data-act="backup">${icon('database-backup', 'sm')} Backup</button><button class="btn light" data-act="fixperms" title="Make the site files readable by the web server (fixes 403 Forbidden on uploaded files)">${icon('shield-check', 'sm')} Fix permissions</button><button class="btn danger" data-act="terminate">${icon('trash-2', 'sm')} Terminate</button>` })
    + (u.status === 'suspended' ? `<div class="notice danger">${icon('pause')} <div>Suspended${u.suspend_reason ? `: ${esc(u.suspend_reason)}` : ''}</div></div>` : '')
    + `<div class="grid2"><div class="card"><header><h2>Modify Account</h2></header><div class="body"><form class="form">
      ${fieldHtml({ name: 'email', label: 'Contact email', type: 'email', value: u.email || '' })}
      ${fieldHtml({ name: 'packageId', label: 'Package', type: 'select', options: pkgs.map((p) => ({ value: p.id, label: p.name })), value: u.package_id })}
      ${fieldHtml({ name: 'password', label: 'New password (leave empty to keep)', type: 'password' })}
      ${u.totp_enabled ? fieldHtml({ name: 'disable2fa', label: 'Reset two-factor authentication', type: 'checkbox' }) : ''}
      ${isAdmin ? fieldHtml({ name: 'ownerId', label: 'Owner', type: 'select', options: [{ value: '', label: 'root (no reseller)' }, ...resellers.map((r) => ({ value: r.id, label: `Reseller: ${r.username}` }))], value: u.owner_id || '' }) : ''}
      <div><button class="btn">Save</button></div></form></div></div>
      <div class="card"><header><h2>Usage</h2><span class="badge">${esc(s.package)}</span></header><div class="body flush">
        ${[['Disk', s.disk, true], ['Bandwidth', s.bandwidth, true], ['Domains', s.domains], ['Databases', s.dbs], ['Email accounts', s.emails], ['FTP accounts', s.ftp], ['VPS', s.vps]]
          .map(([l, x, mb]) => `<div class="stat"><div class="row"><span>${l}</span><b>${mb ? fmtUsed(x.used) : x.used} / ${mb ? fmtMB(x.max) : x.max || '∞'}</b></div>${usageBar(x.used, x.max)}</div>`).join('')}</div></div></div>
    <div class="card"><header><h2>Domains</h2></header><div class="body flush">${table({ columns: [{ label: 'Domain', render: (d) => `<b>${esc(d.domain)}</b>` }, { label: 'Kind', key: 'kind' }, { label: 'Type', key: 'type' }, { label: 'SSL', render: (d) => (d.ssl ? '<span class="badge ok">Yes</span>' : '<span class="badge warn">No</span>') }], rows: u.domains })}</div></div>
    <div class="card"><div class="body small muted">Linux user <span class="mono">${esc(u.linux_user)}</span> (uid ${u.uid}) · created ${fmtDate(u.created_at)} · last login ${fmtDate(u.last_login_at)} from ${esc(u.last_login_ip || '—')}</div></div>`;
  const f = $('form', el); bindForm(f);
  f.onsubmit = async (e) => { e.preventDefault(); try { await PUT(B(`/accounts/${id}`), formValues(f)); toast('Account updated'); account(el, { id }); } catch (err) { toast(err.message, 'error'); } };
  onActions(el, {
    login: async () => { await POST(B(`/accounts/${id}/login`)); location.hash = '#/'; location.reload(); },
    fixperms: async () => { try { const r = await POST(B(`/accounts/${id}/fixperms`)); toast(r.fixed ? `${r.fixed} file(s) and folder(s) made readable by the web server` : 'Permissions are already fine'); } catch (err) { toast(err.message, 'error'); } },
    suspend: () => formModal({ title: `Suspend ${u.username}`, fields: [{ name: 'reason', label: 'Reason (shown to the user)', placeholder: 'Unpaid invoice' }], submit: 'Suspend', danger: true,
      onSubmit: async (v) => { await POST(B(`/accounts/${id}/suspend`), v); toast('Suspended'); account(el, { id }); } }),
    unsuspend: async () => { await POST(B(`/accounts/${id}/unsuspend`)); toast('Unsuspended'); account(el, { id }); },
    backup: async () => { const r = await POST(B(`/backups/account/${id}`)); watchJob(r.jobId, { title: `Backup ${u.username}` }); },
    terminate: async () => {
      const ok = await confirmBox(`Permanently delete <b>${esc(u.username)}</b>: all files, databases, email, DNS zones and VPS servers. This cannot be undone.`, { danger: true, ok: 'Terminate Account', typeToConfirm: u.username });
      if (!ok) return;
      const r = await DEL(B(`/accounts/${id}`), { confirm: u.username });
      watchJob(r.jobId, { title: `Terminating ${u.username}`, onDone: () => (location.hash = '#/accounts') });
    },
  });
}

const PKG_FIELDS = [['disk_mb', 'Disk quota (MB)'], ['bandwidth_mb', 'Monthly bandwidth (MB)'], ['max_domains', 'Max domains (addon + sub)'], ['max_dbs', 'Max databases'], ['max_emails', 'Max email accounts'], ['max_ftp', 'Max FTP accounts'],
  ['max_vps', 'Max VPS servers (0 = none)'], ['vps_cpu', 'Max CPU per VPS'], ['vps_ram_mb', 'Max RAM per VPS (MB)'], ['vps_disk_gb', 'Max disk per VPS (GB)']];
export async function packages(el) {
  const rows = await GET(A('/packages'));
  el.innerHTML = pageHead({ title: 'Packages', icon: 'package', intro: 'Hosting plans you assign to accounts. 0 means unlimited (except VPS count, where 0 means no VPS).', actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Add a Package</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'Package', render: (p) => `<b>${esc(p.name)}</b>` },
      { label: 'Disk', render: (p) => fmtMB(p.disk_mb) }, { label: 'Bandwidth', render: (p) => fmtMB(p.bandwidth_mb) }, { label: 'Domains', render: (p) => p.max_domains || '∞' }, { label: 'DBs', render: (p) => p.max_dbs || '∞' },
      { label: 'Email', render: (p) => p.max_emails || '∞' }, { label: 'VPS', render: (p) => (p.max_vps ? `${p.max_vps} × ${p.vps_cpu}CPU/${p.vps_ram_mb}MB/${p.vps_disk_gb}GB` : '—') }, { label: 'Shell', render: (p) => ['No', 'Jailed', 'Full'][p.shell] || 'No' }, { label: 'Resellers', render: (p) => (p.reseller_ok ? 'Yes' : 'No') },
      { label: 'Accounts', key: 'accounts' }, { label: '', cls: 'actions', render: (p) => `<button class="btn xs light" data-act="edit" data-id="${p.id}">Edit</button> <button class="btn xs link danger" data-act="del" data-id="${p.id}">Delete</button>` }], rows })}</div></div>`;
  const form = (p = {}) => [{ name: 'name', label: 'Package name', value: p.name || '', required: true }, ...PKG_FIELDS.map(([k, l]) => ({ name: k, label: l, type: 'number', value: p[k] ?? 0 })), { name: 'shell', label: 'Shell / terminal access', type: 'select', options: [{ value: 0, label: 'None' }, { value: 1, label: 'Jailed shell (sees only its own files)' }, { value: 2, label: 'Full shell (trusted customers only)' }], value: p.shell ?? 0 },
    { name: 'reseller_ok', label: 'Resellers may sell this package', type: 'checkbox', value: p.reseller_ok ?? 1 }];
  onActions(el, {
    add: () => formModal({ title: 'Add a Package', cols: true, size: 'lg', fields: form(), submit: 'Add', onSubmit: async (v) => { await POST(A('/packages'), v); toast('Package added'); packages(el); } }),
    edit: ({ id }) => formModal({ title: 'Edit Package', cols: true, size: 'lg', fields: form(rows.find((p) => p.id === +id)), submit: 'Save Changes', onSubmit: async (v) => { await PUT(A(`/packages/${id}`), v); toast('Package saved'); packages(el); } }),
    del: async ({ id }) => { if (await confirmBox('Delete this package?', { danger: true, ok: 'Delete' })) { await DEL(A(`/packages/${id}`)); packages(el); } },
  });
}

export async function transfer(el) {
  const pkgs = await GET(A('/packages'));
  const pkgOpts = [{ value: '', label: 'Use the plan name from the backup (or none)' }, ...pkgs.map((p) => ({ value: p.id, label: p.name }))];
  el.innerHTML = pageHead({ title: 'cPanel Transfer Tool', icon: 'cloud-download', intro: 'Move accounts from cPanel/WHM to MonoPanel: website files, domains, subdomains, aliases, databases (with users and passwords), email accounts and mail (passwords kept), forwarders, cron jobs, DNS zones, SSL certificates and FTP accounts. Imported sites get Apache .htaccess support on so they behave exactly as before.' })
    + `<div class="tabs"><a class="active" data-tab="remote">From a cPanel / WHM server</a><a data-tab="upload">Upload a backup file</a><a data-tab="url">From a URL</a><a data-tab="path">From a file on this server</a></div><div data-pane></div>`;
  const pane = $('[data-pane]', el);
  const show = (t) => {
    $$('.tabs a', el).forEach((a) => a.classList.toggle('active', a.dataset.tab === t));
    if (t === 'remote') {
      pane.innerHTML = `<div class="card"><div class="body"><div class="notice info">${icon('info')} <div>In the old server create an API token: <b>WHM → Development → Manage API Tokens</b> (reseller or root), or <b>cPanel → Security → Manage API Tokens</b> for a single account. The old server builds each backup and uploads it here by FTP — make sure port 21 and 30000-30100 are open on this server.</div></div>
        <form class="form cols" style="max-width:900px" data-conn>
          ${fieldHtml({ name: 'kind', label: 'Connect to', type: 'select', options: [{ value: 'whm', label: 'WHM (all accounts, root or reseller) — port 2087' }, { value: 'cpanel', label: 'cPanel (one account) — port 2083' }] })}
          ${fieldHtml({ name: 'host', label: 'Server hostname', required: true, placeholder: 'server.oldhost.com' })}
          ${fieldHtml({ name: 'username', label: 'Username', required: true, placeholder: 'root, reseller or cPanel user' })}
          ${fieldHtml({ name: 'token', label: 'API token', required: true })}
          ${fieldHtml({ name: 'packageId', label: 'Package for imported accounts', type: 'select', options: pkgOpts })}
          ${fieldHtml({ name: 'insecure', label: 'Ignore SSL certificate errors on the old server', type: 'checkbox' })}
          <div class="full"><button class="btn">${icon('plug', 'sm')} Connect & list accounts</button></div></form><div data-accts class="mt"></div></div></div>`;
      const f = $('[data-conn]', pane); bindForm(f);
      f.onsubmit = async (e) => {
        e.preventDefault(); const conn = formValues(f); const out = $('[data-accts]', pane); out.innerHTML = '<div class="loading"><span class="spin"></span> Connecting…</div>';
        try {
          const list = await POST(A('/import/remote/list'), conn);
          out.innerHTML = `<h3 class="mb">Choose accounts to transfer (${list.length})</h3>${table({ columns: [{ label: '', render: (a) => `<input type="checkbox" data-acct="${esc(a.user)}" checked>` }, { label: 'User', render: (a) => `<b class="mono">${esc(a.user)}</b>` }, { label: 'Domain', render: (a) => esc(a.domain) }, { label: 'Plan', render: (a) => esc(a.plan) }, { label: 'Disk', render: (a) => esc(a.disk || '') }, { label: '', render: (a) => (a.suspended ? '<span class="badge warn">suspended</span>' : '') }], rows: list })}
            <div class="btn-row mt"><button class="btn" data-start>${icon('cloud-download', 'sm')} Transfer selected accounts</button></div>`;
          $('[data-start]', out).onclick = async () => {
            const accts = $$('[data-acct]', out).filter((c) => c.checked).map((c) => c.dataset.acct);
            if (!accts.length) return toast('Select at least one account', 'error');
            const r = await POST(A('/import/remote/start'), { ...conn, accounts: accts });
            toast(`${r.jobIds.length} transfer(s) started`); if (r.jobIds.length === 1) watchJob(r.jobIds[0], { title: 'cPanel transfer' }); else location.hash = '#/jobs';
          };
        } catch (err) { out.innerHTML = `<div class="notice danger">${icon('triangle-alert')} <div>${esc(err.message)}</div></div>`; }
      };
    }
    const common = [{ name: 'packageId', label: 'Package', type: 'select', options: pkgOpts }, { name: 'username', label: 'New username (optional)', placeholder: 'keep the cPanel username' }, { name: 'password', label: 'New password (optional)', type: 'password', help: 'Leave empty to keep the cPanel password.' }];
    if (t === 'upload') {
      pane.innerHTML = `<div class="card"><div class="body"><p>Upload a cPanel full backup (<span class="mono">backup-*.tar.gz</span> or <span class="mono">cpmove-*.tar.gz</span>) or a MonoPanel backup.</p><form class="form cols" style="max-width:900px">
        <div class="field full"><label>Backup file</label><input type="file" name="archive" accept=".gz,.tgz,.tar" required></div>${common.map(fieldHtml).join('')}
        <div class="full"><button class="btn">${icon('upload', 'sm')} Upload & Import</button></div><div class="full hidden" data-prog><div class="bar" style="height:10px"><i style="width:0"></i></div><div class="small muted mt" data-pt></div></div></form></div></div>`;
      const f = $('form', pane); bindForm(f);
      f.onsubmit = (e) => {
        e.preventDefault();
        const fd = new FormData(); const v = formValues(f);
        for (const k of ['packageId', 'username', 'password']) if (v[k]) fd.append(k, v[k]);
        fd.append('archive', f.archive.files[0]);
        const xhr = new XMLHttpRequest(); xhr.open('POST', A('/import/upload')); xhr.setRequestHeader('X-Requested-With', 'MonoPanel');
        $('[data-prog]', f).classList.remove('hidden');
        xhr.upload.onprogress = (ev) => { const p = Math.round((ev.loaded / ev.total) * 100); $('[data-prog] i', f).style.width = p + '%'; $('[data-pt]', f).textContent = `${p}% — ${fmtBytes(ev.loaded)} of ${fmtBytes(ev.total)}`; };
        xhr.onload = () => { let r = {}; try { r = JSON.parse(xhr.responseText); } catch (_) {} if (xhr.status >= 400) return toast(r.error || 'Upload failed', 'error'); watchJob(r.jobId, { title: 'Importing backup' }); };
        xhr.send(fd);
      };
    }
    if (t === 'url' || t === 'path') {
      pane.innerHTML = `<div class="card"><div class="body"><form class="form cols" style="max-width:900px">${fieldHtml(t === 'url' ? { name: 'url', label: 'Backup URL', required: true, placeholder: 'https://old-server.com/backup-…tar.gz', full: true } : { name: 'path', label: 'Path on this server', required: true, placeholder: '/root/cpmove-user.tar.gz', full: true })}${common.map(fieldHtml).join('')}<div class="full"><button class="btn">${icon('cloud-download', 'sm')} Import</button></div></form></div></div>`;
      const f = $('form', pane); bindForm(f);
      f.onsubmit = async (e) => { e.preventDefault(); try { const r = await POST(A(`/import/${t}`), formValues(f)); watchJob(r.jobId, { title: 'Importing backup' }); } catch (err) { toast(err.message, 'error'); } };
    }
  };
  $('.tabs', el).onclick = (e) => { const a = e.target.closest('[data-tab]'); if (a) show(a.dataset.tab); };
  show('remote');
}

export async function firewall(el) {
  const fw = await GET(A('/firewall'));
  el.innerHTML = pageHead({ title: 'Firewall', icon: 'shield', intro: 'UFW firewall rules. SSH (22), web (80/443), the panel (2083/2087), webmail (2096), mail and FTP ports are opened by the installer.',
    actions: `<button class="btn ${fw.active ? 'light' : 'ok'}" data-act="toggle">${fw.active ? 'Disable firewall' : 'Enable firewall'}</button><button class="btn" data-act="add">${icon('plus', 'sm')} Add Rule</button>` })
    + `<div class="notice ${fw.active ? 'ok' : 'warn'}">${icon(fw.active ? 'shield-check' : 'shield-alert')} <div>Firewall is <b>${fw.active ? 'active' : 'inactive'}</b>.</div></div>
    <div class="card"><div class="body flush">${table({ columns: [{ label: '#', key: 'num' }, { label: 'To', render: (r) => `<span class="mono">${esc(r.to)}</span>` }, { label: 'Action', render: (r) => `<span class="badge ${r.action === 'ALLOW' ? 'ok' : 'danger'}">${r.action}</span>` },
      { label: 'From', render: (r) => `<span class="mono">${esc(r.from)}</span>` }, { label: '', cls: 'actions', render: (r) => `<button class="btn xs link danger" data-act="del" data-n="${r.num}">Delete</button>` }], rows: fw.rules, empty: 'No rules.' })}</div></div>`;
  onActions(el, {
    toggle: async () => { if (await confirmBox(fw.active ? 'Disable the firewall?' : 'Enable the firewall? SSH, web, mail, FTP and panel ports stay open.', { ok: 'Continue', danger: fw.active })) { await POST(A('/firewall/enable'), { on: !fw.active }); firewall(el); } },
    add: () => formModal({ title: 'Add Firewall Rule', fields: [{ name: 'action', label: 'Action', type: 'select', options: ['allow', 'deny', 'limit'] }, { name: 'port', label: 'Port or range', required: true, placeholder: '8080 or 30000:30100' },
      { name: 'protocol', label: 'Protocol', type: 'select', options: ['tcp', 'udp', 'any'] }, { name: 'from', label: 'From IP (optional)', placeholder: 'any' }], submit: 'Add Rule',
    onSubmit: async (v) => { await POST(A('/firewall'), v); toast('Rule added'); firewall(el); } }),
    del: async ({ n }) => { if (await confirmBox(`Delete rule #${n}?`, { danger: true, ok: 'Delete' })) { await DEL(A(`/firewall/${n}`)); firewall(el); } },
  });
}

export async function tokens(el) {
  const rows = await GET(A('/tokens'));
  el.innerHTML = pageHead({ title: 'API Tokens', icon: 'key', intro: 'Let billing systems (WHMCS-style, or your own Paystack billing) create and manage accounts. MonoPanel speaks a WHM-compatible API at <span class="mono">/json-api/&lt;function&gt;</span>.', actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Generate Token</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'Name', render: (t) => `<b>${esc(t.name)}</b>` }, { label: 'Created', render: (t) => fmtDate(t.created_at) }, { label: 'Last used', render: (t) => fmtDate(t.last_used_at) },
      { label: '', cls: 'actions', render: (t) => `<button class="btn xs link danger" data-act="del" data-id="${t.id}">Revoke</button>` }], rows, empty: 'No tokens.' })}</div></div>
    <div class="card"><header><h2>Usage</h2></header><div class="body"><pre class="log">curl -H "Authorization: whm ${esc(state.me.user.username)}:YOUR_TOKEN" \\
  "https://${esc(location.hostname)}:2087/json-api/createacct?username=client1&domain=client1.com&plan=Starter&password=Secret123!&contactemail=client@mail.com"

Functions: createacct, suspendacct (user, reason), unsuspendacct (user), removeacct (user),
           changepackage (user, pkg), passwd (user, password), listaccts, accountsummary (user), listpkgs, version</pre></div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Generate API Token', fields: [{ name: 'name', label: 'Token name', value: 'billing', required: true }], submit: 'Generate', onSubmit: async (v) => {
      const r = await POST(A('/tokens'), v);
      modal({ title: 'Your new API token', body: `<div class="notice warn">${icon('triangle-alert')} <div>Copy it now — it will not be shown again.</div></div><pre class="log">${esc(r.token)}</pre>`, buttons: [{ label: 'Copy', onClick: () => { copyText(r.token); return false; } }, { label: 'Done', cls: 'light' }] });
      tokens(el);
    } }),
    del: async ({ id }) => { if (await confirmBox('Revoke this token? Apps using it stop working.', { danger: true, ok: 'Revoke' })) { await DEL(A(`/tokens/${id}`)); tokens(el); } },
  });
}

export async function admins(el) {
  const rows = await GET(A('/admins'));
  el.innerHTML = pageHead({ title: 'Administrators', icon: 'user-cog', intro: 'People with full control of this server through MonoPanel Admin.', actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Add Administrator</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'Username', render: (a) => `<b>${esc(a.username)}</b>${a.id === state.me.user.id ? ' <span class="badge info">you</span>' : ''}` }, { label: 'Email', render: (a) => esc(a.email || '—') },
      { label: '2FA', render: (a) => (a.totp_enabled ? '<span class="badge ok">On</span>' : '<span class="badge warn">Off</span>') }, { label: 'Last login', render: (a) => fmtDate(a.last_login_at) },
      { label: '', cls: 'actions', render: (a) => (a.id === state.me.user.id ? '' : `<button class="btn xs link danger" data-act="del" data-id="${a.id}">Remove</button>`) }], rows })}</div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Add Administrator', fields: [{ name: 'username', label: 'Username', required: true }, { name: 'email', label: 'Email', type: 'email' }, { name: 'password', label: 'Password (10+ characters)', type: 'password', required: true }], submit: 'Add',
      onSubmit: async (v) => { await POST(A('/admins'), v); toast('Administrator added'); admins(el); } }),
    del: async ({ id }) => { if (await confirmBox('Remove this administrator?', { danger: true, ok: 'Remove' })) { await DEL(A(`/admins/${id}`)); admins(el); } },
  });
}

export async function audit(el) {
  const rows = await GET(A('/audit?limit=500'));
  el.innerHTML = pageHead({ title: 'Activity Log', icon: 'history', intro: 'Who did what, and when (last 180 days).' })
    + `<div class="card"><header><input class="input" placeholder="Filter…" data-f style="max-width:300px"></header><div class="body flush" data-t></div></div>`;
  const draw = () => {
    const q = $('[data-f]', el).value.toLowerCase();
    $('[data-t]', el).innerHTML = table({ columns: [{ label: 'When', render: (a) => `<span class="small nowrap">${fmtDate(a.created_at)}</span>` }, { label: 'Account', render: (a) => esc(a.username || '—') },
      { label: 'By', render: (a) => esc(a.actor || '—') }, { label: 'Action', render: (a) => `<span class="badge">${esc(a.action)}</span>` }, { label: 'Detail', render: (a) => `<span class="small">${esc(a.detail || '')}</span>` }, { label: 'IP', render: (a) => `<span class="mono small">${esc(a.ip || '')}</span>` }],
    rows: rows.filter((a) => !q || JSON.stringify(a).toLowerCase().includes(q)) });
  };
  draw(); $('[data-f]', el).oninput = draw;
}

export async function backups(el) {
  const [rows, st] = await Promise.all([GET(A('/backups')), GET(A('/settings'))]);
  el.innerHTML = pageHead({ title: 'Backups', icon: 'database-backup', intro: 'Automatic full-account backups (files, databases, email, DNS, settings). Stored in /var/lib/monopanel/backups.', actions: `<button class="btn" data-act="runall">${icon('play', 'sm')} Back up all accounts now</button>` })
    + `<div class="card"><header><h2>Schedule</h2></header><div class="body"><form class="form cols" style="max-width:800px">
      ${fieldHtml({ name: 'backup_schedule', label: 'Automatic backups', type: 'select', options: [{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly (Sunday)' }, { value: 'off', label: 'Off' }], value: st.backup_schedule })}
      ${fieldHtml({ name: 'backup_hour', label: 'Hour of day (server time, 0-23)', type: 'number', value: st.backup_hour })}
      ${fieldHtml({ name: 'backup_retention', label: 'Keep this many backups per account', type: 'number', value: st.backup_retention })}
      <div class="full"><button class="btn">Save</button></div></form></div></div>
    <div class="card"><header><h2>All backups</h2></header><div class="body flush">${table({ columns: [{ label: 'Account', render: (b) => `<b>${esc(b.username)}</b>` }, { label: 'File', render: (b) => `<span class="mono small">${esc(b.name)}</span>` },
      { label: 'Size', render: (b) => fmtBytes(b.size) }, { label: 'Created', render: (b) => fmtDate(b.created_at) }, { label: 'Status', render: (b) => `<span class="badge ${b.status === 'complete' ? 'ok' : b.status === 'failed' ? 'danger' : 'warn'}">${esc(b.status)}</span>` },
      { label: '', cls: 'actions', render: (b) => `${b.status === 'complete' ? `<a class="btn xs light" href="${A(`/backups/${b.id}/download`)}">${icon('download', 'sm')}</a> <button class="btn xs light" data-act="restore" data-id="${b.id}">Restore</button> ` : ''}<button class="btn xs link danger" data-act="del" data-id="${b.id}">Delete</button>` }], rows, empty: 'No backups yet.' })}</div></div>`;
  const f = $('form', el);
  f.onsubmit = async (e) => { e.preventDefault(); try { await PUT(A('/settings'), formValues(f)); toast('Backup schedule saved'); } catch (err) { toast(err.message, 'error'); } };
  onActions(el, {
    runall: async () => { const r = await POST(A('/backups/run-all')); toast(`${r.jobs} backup job(s) queued`); },
    restore: async ({ id }) => { if (await confirmBox('Restore this backup over the account’s current files, databases, email and domains?', { danger: true, ok: 'Restore' })) { const r = await POST(A(`/backups/${id}/restore`), {}); watchJob(r.jobId, { title: 'Restoring backup' }); } },
    del: async ({ id }) => { if (await confirmBox('Delete this backup?', { danger: true, ok: 'Delete' })) { await DEL(A(`/backups/${id}`)); backups(el); } },
  });
}

export async function settings(el) {
  const s = await GET(A('/settings'));
  el.innerHTML = pageHead({ title: 'Server Settings', icon: 'settings', intro: 'Branding, server identity, nameservers and service options.' })
    + `<form class="card" data-main><header><h2>Branding &amp; identity</h2></header><div class="body form cols">
      ${fieldHtml({ name: 'panel_name', label: 'Panel name', value: s.panel_name })}${fieldHtml({ name: 'brand_color', label: 'Brand colour', value: s.brand_color, help: 'Hex, e.g. #1463d6' })}
      ${fieldHtml({ name: 'logo_url', label: 'Logo URL (optional)', value: s.logo_url, full: true })}
      ${fieldHtml({ name: 'hostname', label: 'Server hostname', value: s.hostname, help: 'Used for the panel, mail (MX/SMTP) and FTP. Must resolve to this server.' })}${fieldHtml({ name: 'server_ip', label: 'Public IP address', value: s.server_ip })}
      ${fieldHtml({ name: 'ns1', label: 'Nameserver 1', value: s.ns1 })}${fieldHtml({ name: 'ns2', label: 'Nameserver 2', value: s.ns2 })}
      ${fieldHtml({ name: 'acme_email', label: 'Let’s Encrypt email', value: s.acme_email, type: 'email' })}${fieldHtml({ name: 'default_php', label: 'Default PHP version', type: 'select', options: s.php_versions, value: s.default_php || s.php_versions[s.php_versions.length - 1] })}
      ${fieldHtml({ name: 'upload_limit_mb', label: 'Max upload size (MB)', type: 'number', value: s.upload_limit_mb })}
      <div class="field"><label>Services</label>${fieldHtml({ name: 'autossl', label: 'AutoSSL (free certificates for every domain)', type: 'checkbox', value: s.autossl === '1' })}${fieldHtml({ name: 'dns_enabled', label: 'Authoritative DNS server (BIND)', type: 'checkbox', value: s.dns_enabled === '1' })}${fieldHtml({ name: 'mail_enabled', label: 'Email hosting', type: 'checkbox', value: s.mail_enabled === '1' })}${fieldHtml({ name: 'spam_enabled', label: 'Spam filtering (Rspamd)', type: 'checkbox', value: s.spam_enabled === '1' })}</div>
      <div class="full"><button class="btn">${icon('save', 'sm')} Save Settings</button> <button type="button" class="btn light" data-act="hostssl">${icon('shield-check', 'sm')} Issue SSL for hostname</button></div></div></form>
    <form class="card" data-relay><header><h2>Outgoing mail relay (smarthost)</h2></header><div class="body form cols">
      <div class="full notice info">${icon('info')} <div>Leave empty to send mail directly from this server. If your provider blocks port 25, relay through Zoho, Brevo, Mailgun, Amazon SES or similar.</div></div>
      ${fieldHtml({ name: 'host', label: 'SMTP host', value: s.mail_relay_host, placeholder: 'smtp-relay.brevo.com' })}${fieldHtml({ name: 'port', label: 'Port', type: 'number', value: s.mail_relay_port })}
      ${fieldHtml({ name: 'user', label: 'Username', value: s.mail_relay_user })}${fieldHtml({ name: 'pass', label: 'Password', type: 'password', value: s.mail_relay_pass, generate: false })}
      <div class="full"><button class="btn">Save Relay</button></div></div></form>
    <form class="card" data-ui><header><h2>Interface</h2></header><div class="body form cols">
      ${fieldHtml({ name: 'default_ui', label: 'Default cPanel interface', type: 'select', options: [{ value: 'meridian', label: 'Meridian (new, goal-based)' }, { value: 'classic', label: 'Classic (tools grid)' }], value: s.default_ui, help: 'Used for new logins. Each user can switch in Account Preferences.' })}
      ${fieldHtml({ name: 'accent_color', label: 'Meridian accent colour', value: s.accent_color, help: 'Hex, e.g. #0877c2 (MonoPanel blue)' })}
      ${fieldHtml({ name: 'ui_allow_switch', label: 'Let accounts switch between Meridian and Classic', type: 'checkbox', value: s.ui_allow_switch !== '0', full: true })}
      <div class="full"><button class="btn">Save Interface</button></div></div></form>
    <form class="card" data-ai><header><h2>AI Assistant</h2></header><div class="body form cols">
      <div class="full notice info">${icon('sparkles')} <div>Adds an <b>Ask AI</b> button to every account. It answers hosting questions using the account’s live data (sites, SSL, DNS, usage, recent errors) and can’t change anything. Calls are made from this server to your AI provider and billed to your API key. Turn it off per package in Feature Manager.</div></div>
      ${fieldHtml({ name: 'ai_enabled', label: 'Enable the AI Assistant', type: 'checkbox', value: s.ai_enabled === '1', full: true })}
      ${fieldHtml({ name: 'ai_provider', label: 'Provider', type: 'select', options: [{ value: 'anthropic', label: 'Anthropic (Claude)' }, { value: 'openai', label: 'OpenAI-compatible API' }], value: s.ai_provider })}
      ${fieldHtml({ name: 'ai_model', label: 'Model', value: s.ai_model, placeholder: 'claude-haiku-5-5 / gpt-4o-mini' })}
      ${fieldHtml({ name: 'ai_api_key', label: 'API key', type: 'password', value: s.ai_api_key, generate: false })}
      ${fieldHtml({ name: 'ai_base_url', label: 'Base URL (optional)', value: s.ai_base_url, placeholder: 'https://api.anthropic.com' })}
      <div class="full"><button class="btn">Save AI Settings</button></div></div></form>
    <div class="card"><header><h2>Remote MySQL</h2></header><div class="body"><label class="check"><span class="switch"><input type="checkbox" data-remote ${s.remote_mysql === '1' ? 'checked' : ''}><i></i></span> Allow MariaDB connections from outside this server (accounts still choose allowed hosts in Remote MySQL)</label></div></div>
    <div class="card"><header><h2>VPS images</h2></header><div class="body"><form class="form" data-images>${fieldHtml({ name: 'vps_images', label: 'Images offered when creating a VPS (JSON list)', type: 'textarea', rows: 3, value: s.vps_images })}<div><button class="btn light">Save</button></div></form></div></div>`;
  $$('form', el).forEach(bindForm);
  $('[data-main]', el).onsubmit = async (e) => { e.preventDefault(); try { await PUT(A('/settings'), formValues(e.target)); toast('Settings saved'); setTimeout(() => location.reload(), 600); } catch (err) { toast(err.message, 'error'); } };
  $('[data-relay]', el).onsubmit = async (e) => { e.preventDefault(); try { await POST(A('/settings/mail-relay'), formValues(e.target)); toast('Mail relay saved'); } catch (err) { toast(err.message, 'error'); } };
  $('[data-ui]', el).onsubmit = async (e) => { e.preventDefault(); try { await PUT(A('/settings'), formValues(e.target)); toast('Interface saved'); setTimeout(() => location.reload(), 500); } catch (err) { toast(err.message, 'error'); } };
  $('[data-ai]', el).onsubmit = async (e) => { e.preventDefault(); try { await PUT(A('/settings'), formValues(e.target)); toast('AI settings saved'); setTimeout(() => location.reload(), 500); } catch (err) { toast(err.message, 'error'); } };
  $('[data-images]', el).onsubmit = async (e) => { e.preventDefault(); try { await PUT(A('/settings'), formValues(e.target)); toast('Saved'); } catch (err) { toast(err.message, 'error'); } };
  $('[data-remote]', el).onchange = async (e) => { try { await POST(A('/settings/remote-mysql'), { on: e.target.checked }); toast('Updated'); } catch (err) { toast(err.message, 'error'); e.target.checked = !e.target.checked; } };
  onActions(el, { hostssl: async () => { const r = await POST(A('/settings/hostname-ssl')); watchJob(r.jobId, { title: 'Hostname SSL' }); } });
}

export async function updates(el) {
  const s = await GET(A('/updates'));
  el.innerHTML = pageHead({ title: 'Updates', icon: 'refresh-cw', intro: 'MonoPanel updates itself from its GitHub repository. Push to the branch and every server running MonoPanel picks up the change — instantly with the webhook, or within 6 hours with auto-update.' })
    + `<div class="grid2"><div class="card"><header><h2>Current version</h2></header><div class="body"><dl class="kv"><dt>Version</dt><dd>${esc(s.version)}</dd><dt>Commit</dt><dd class="mono small">${esc(s.current || (s.isRepo ? '—' : 'not a git checkout'))}</dd>${s.previous ? `<dt>Previous</dt><dd class="mono small">${esc(s.previous.slice(0, 7))}</dd>` : ''}</dl>
      <div class="btn-row mt"><button class="btn" data-act="check">${icon('search', 'sm')} Check for updates</button><button class="btn light" data-act="apply">${icon('download', 'sm')} ${s.isRepo ? 'Update now' : 'Connect & update'}</button>${s.previous ? `<button class="btn light" data-act="rollback">${icon('undo-2', 'sm')} Roll back</button>` : ''}</div><div data-check class="mt"></div></div></div>
      <div class="card"><header><h2>Repository</h2></header><div class="body"><form class="form">
        ${fieldHtml({ name: 'repo', label: 'GitHub repository URL', value: s.repo, placeholder: 'https://github.com/monopausetech/monopanel.git' })}
        ${fieldHtml({ name: 'branch', label: 'Branch', value: s.branch })}
        ${fieldHtml({ name: 'token', label: 'Access token (for private repos)', type: 'password', value: s.token, generate: false, help: 'GitHub → Settings → Developer settings → Fine-grained token with read-only “Contents” access to this repo.' })}
        ${fieldHtml({ name: 'autoUpdate', label: 'Install updates automatically (checks every 6 hours)', type: 'checkbox', value: s.autoUpdate })}
        <div><button class="btn">Save</button></div></form>
        <p class="small mt">Instant updates: add a GitHub webhook (Settings → Webhooks → <i>Just the push event</i>) pointing to:</p><pre class="log">${esc(`https://${location.hostname}:2087${s.webhook}`)}</pre></div></div></div>`;
  const f = $('form', el); bindForm(f);
  f.onsubmit = async (e) => { e.preventDefault(); try { await PUT(A('/updates'), formValues(f)); toast('Update settings saved'); } catch (err) { toast(err.message, 'error'); } };
  onActions(el, {
    check: async () => {
      const box = $('[data-check]', el); box.innerHTML = '<span class="spin"></span> Checking…';
      try { const c = await POST(A('/updates/check')); box.innerHTML = !c.connected ? `<div class="notice info">${esc(c.message)}</div>` : c.upToDate ? `<div class="notice ok">${icon('check')} <div>Up to date (${esc(c.head)})</div></div>` : `<div class="notice warn">${icon('download')} <div><b>${c.changes.length} update(s) available</b> ${esc(c.head)} → ${esc(c.remote)}<pre class="log mt">${esc(c.changes.join('\n'))}</pre></div></div>`; }
      catch (err) { box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`; }
    },
    apply: async () => { if (await confirmBox('Update MonoPanel now? The panel restarts for a few seconds; hosted sites are not affected.', { ok: 'Update' })) { const r = await POST(A('/updates/apply')); watchJob(r.jobId, { title: 'Updating MonoPanel', onDone: (j) => { if (j.status === 'success') setTimeout(() => location.reload(), 5000); } }); } },
    rollback: async () => { if (await confirmBox('Roll back to the previous version?', { ok: 'Roll back', danger: true })) { const r = await POST(A('/updates/rollback')); watchJob(r.jobId, { title: 'Rolling back' }); } },
  });
}

export async function resellers(el) {
  const rows = await GET(A('/resellers'));
  el.innerHTML = pageHead({ title: 'Resellers', icon: 'briefcase', intro: 'Resellers get their own admin login where they create and manage hosting accounts (only their own), using the packages you allow. Assign existing accounts to a reseller from the account’s Modify page.',
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Add Reseller</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'Reseller', render: (r) => `<b>${esc(r.username)}</b><div class="small muted">${esc(r.email || '')}</div>` },
      { label: 'Accounts', render: (r) => `${r.accounts} / ${r.max_accounts || '∞'}` }, { label: 'Status', render: (r) => (r.status === 'suspended' ? '<span class="badge danger">Suspended</span>' : '<span class="badge ok">Active</span>') },
      { label: 'Last login', render: (r) => fmtDate(r.last_login_at) },
      { label: '', cls: 'actions', render: (r) => `<button class="btn xs light" data-act="edit" data-id="${r.id}">Edit</button> <button class="btn xs light" data-act="toggle" data-id="${r.id}" data-s="${r.status}">${r.status === 'suspended' ? 'Unsuspend' : 'Suspend'}</button> <button class="btn xs link danger" data-act="del" data-id="${r.id}">Delete</button>` }], rows, empty: 'No resellers yet.' })}</div></div>
    <div class="card"><div class="body small muted">Resellers log in at the same address as you (port 2087). Choose which packages they can sell under Packages → “Resellers may sell this package”.</div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Add Reseller', fields: [{ name: 'username', label: 'Username', required: true }, { name: 'email', label: 'Email', type: 'email' }, { name: 'password', label: 'Password (10+ characters)', type: 'password', required: true }, { name: 'maxAccounts', label: 'Max accounts (0 = unlimited)', type: 'number', value: 25 }], submit: 'Create Reseller',
      onSubmit: async (v) => { await POST(A('/resellers'), v); toast('Reseller created'); resellers(el); } }),
    edit: ({ id }) => { const r = rows.find((x) => x.id === +id); formModal({ title: `Edit ${r.username}`, fields: [{ name: 'email', label: 'Email', type: 'email', value: r.email || '' }, { name: 'maxAccounts', label: 'Max accounts (0 = unlimited)', type: 'number', value: r.max_accounts }, { name: 'password', label: 'New password (optional)', type: 'password' }], submit: 'Save',
      onSubmit: async (v) => { await PUT(A(`/resellers/${id}`), v); toast('Saved'); resellers(el); } }); },
    toggle: async ({ id, s: st }) => { await PUT(A(`/resellers/${id}`), { status: st === 'suspended' ? 'active' : 'suspended' }); resellers(el); },
    del: async ({ id }) => { if (await confirmBox('Delete this reseller login? Its accounts are kept and move to you.', { danger: true, ok: 'Delete' })) { await DEL(A(`/resellers/${id}`)); resellers(el); } },
  });
}

export async function resellerDashboard(el) {
  const d = await GET('/api/reseller/stats');
  el.innerHTML = pageHead({ title: 'Reseller Dashboard', icon: 'briefcase', intro: `Logged in as reseller ${esc(state.me.user.username)}.`, actions: `<a class="btn" href="#/accounts/new">${icon('user-plus', 'sm')} Create a New Account</a>` })
    + `<div class="grid4 mb">${[['Accounts', `${d.accounts}${d.max ? ` / ${d.max}` : ''}`, `${d.suspended} suspended`], ['Domains', d.domains, 'across your accounts'], ['Disk used', fmtUsed(d.disk), 'all accounts'], ['Account slots', d.max ? Math.max(0, d.max - d.accounts) : '∞', 'remaining']]
      .map(([l, v, sub]) => `<div class="kpi"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub">${sub}</div></div>`).join('')}</div>
    <div class="cat-tiles mb">${RESELLER_NAV[0][1].filter(([, , h]) => h !== '#/').map(([l, ic, h], i) => `<a class="cat-tile" href="${h}"><div class="tic" style="background:${CAT_COLORS[i % CAT_COLORS.length]}">${icon(ic)}</div><div><b>${esc(l)}</b></div></a>`).join('')}</div>
    <div class="card"><header><h2>Recent jobs</h2></header><div class="body flush">${table({ columns: [{ label: 'Task', render: (j) => esc(j.title) }, { label: 'Status', render: (j) => `<span class="badge ${j.status === 'success' ? 'ok' : j.status === 'failed' ? 'danger' : 'warn'}">${esc(j.status)}</span>` }, { label: 'When', render: (j) => fmtDate(j.created_at) }], rows: d.recentJobs, empty: 'No jobs yet.' })}</div></div>`;
}
