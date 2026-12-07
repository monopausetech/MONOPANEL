import { state, GET, POST, PUT, DEL, U, esc, icon, $, $$, pageHead, table, onActions, formModal, confirmBox, toast, watchJob, fmtBytes, fmtDate, fmtDuration, fieldHtml, formValues, modal, usageBar, fmtMB, fmtUsed, bindOnce } from '../core.js';

export async function diskUsage(el) {
  el.innerHTML = pageHead({ title: 'Disk Usage', icon: 'hard-drive', color: '#2f80ed', intro: 'How much space each folder in your account uses. Mail is stored in the <span class="mono">mail</span> folder.' }) + '<div class="loading"><span class="spin"></span> Calculating…</div>';
  const [rows, s] = await Promise.all([GET(U('/files/du?path=/')), GET(U('/summary'))]);
  const total = rows.find((r) => r.path === '/') || { size: 0 };
  const items = rows.filter((r) => r.path !== '/');
  el.querySelector('.loading').outerHTML = `<div class="card"><header><h2>Total: ${fmtBytes(total.size)}</h2><span class="muted">Quota: ${fmtMB(s.disk.max)}</span></header><div class="body">${usageBar(total.size / 1048576, s.disk.max)}</div></div>
    <div class="card"><div class="body flush">${table({ columns: [
      { label: 'Location', render: (r) => `<a class="mono" href="#/files?path=${encodeURIComponent(r.path)}">${icon('folder', 'sm')} ${esc(r.path)}</a>` },
      { label: 'Size', render: (r) => fmtBytes(r.size) }, { label: '', render: (r) => `<div style="width:220px">${usageBar(r.size, total.size || 1)}</div>` }], rows: items })}</div></div>`;
}

export async function ftp(el) {
  const [d, domains] = await Promise.all([GET(U('/ftp')), GET(U('/domains'))]);
  el.innerHTML = pageHead({ title: 'FTP Accounts', icon: 'server', color: '#2f80ed', intro: 'Create FTP logins that are locked to one folder — handy for developers or designers. Your main login (<b class="mono">' + esc(d.mainLogin) + '</b>) can always use FTP/SFTP with your account password.',
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Add FTP Account</button>` })
    + `<div class="card"><div class="body"><dl class="kv"><dt>FTP server</dt><dd class="mono">${esc(d.host)}</dd><dt>Port</dt><dd>21 (FTP / explicit FTPS) — or SFTP on port 22 with your main login</dd></dl></div></div>
    <div class="card"><div class="body flush">${table({ columns: [{ label: 'Login', render: (a) => `<b class="mono">${esc(a.login)}</b>` },
      { label: 'Path', render: (a) => `<span class="mono small">${esc(a.dir.replace(state.me.info.home, '~'))}</span>` }, { label: 'Quota', render: (a) => (a.quota_mb ? `${a.quota_mb} MB` : 'Unlimited') },
      { label: '', cls: 'actions', render: (a) => `<button class="btn xs light" data-act="pw" data-id="${a.id}">Change Password</button> <button class="btn xs link danger" data-act="del" data-id="${a.id}">Delete</button>` }], rows: d.accounts, empty: 'No additional FTP accounts.' })}</div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Add FTP Account', fields: [
      { name: 'login', label: 'Log In', required: true, placeholder: 'designer' }, { name: 'domainId', label: 'Domain', type: 'select', options: domains.filter((x) => x.kind !== 'sub').map((x) => ({ value: x.id, label: `@${x.domain}` })) },
      { name: 'password', label: 'Password', type: 'password', required: true }, { name: 'dir', label: 'Directory (relative to home)', placeholder: 'public_html/project' }, { name: 'quotaMb', label: 'Quota (MB, 0 = unlimited)', type: 'number', value: 0 }], submit: 'Create FTP Account',
    onSubmit: async (v) => { const r = await POST(U('/ftp'), v); toast(`${r.login} created`); ftp(el); } }),
    pw: ({ id }) => formModal({ title: 'Change FTP Password', fields: [{ name: 'password', label: 'New password', type: 'password', required: true }], submit: 'Change', onSubmit: async (v) => { await PUT(U(`/ftp/${id}`), v); toast('Password changed'); } }),
    del: async ({ id }) => { if (await confirmBox('Delete this FTP account? Its files are kept.', { danger: true, ok: 'Delete' })) { await DEL(U(`/ftp/${id}`)); ftp(el); } },
  });
}

export async function backups(el) {
  const rows = await GET(U('/backups'));
  el.innerHTML = pageHead({ title: 'Backup', icon: 'database-backup', color: '#2f80ed', intro: 'Full backups include your files, databases, email, DNS and settings. Download a copy, or restore everything (or parts) with one click.',
    actions: `<button class="btn" data-act="make">${icon('plus', 'sm')} Generate a Full Backup</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Backup', render: (b) => `<span class="mono small">${esc(b.name)}</span>` }, { label: 'Created', render: (b) => fmtDate(b.created_at) }, { label: 'Size', render: (b) => fmtBytes(b.size) },
      { label: 'Status', render: (b) => (b.status === 'complete' ? '<span class="badge ok">Complete</span>' : b.status === 'running' ? '<span class="badge warn">In progress</span>' : '<span class="badge danger">Failed</span>') },
      { label: '', cls: 'actions', render: (b) => (b.status === 'complete' ? `<a class="btn xs light" href="${U(`/backups/${b.id}/download`)}">${icon('download', 'sm')} Download</a> <button class="btn xs light" data-act="restore" data-id="${b.id}">${icon('history', 'sm')} Restore</button> ` : '') + `<button class="btn xs link danger" data-act="del" data-id="${b.id}">Delete</button>` }],
    rows, empty: 'No backups yet. Your host may also run automatic backups.' })}</div></div>`;
  onActions(el, {
    make: async () => { const r = await POST(U('/backups')); watchJob(r.jobId, { title: 'Generating full backup', onDone: () => backups(el) }); },
    restore: ({ id }) => formModal({ title: 'Restore Backup', intro: 'Choose what to restore. Existing files are overwritten; databases are replaced with the backup copy.', fields: [
      { name: 'home', label: 'Home directory (website files and mail)', type: 'checkbox', value: true }, { name: 'databases', label: 'MySQL databases', type: 'checkbox', value: true },
      { name: 'email', label: 'Email accounts', type: 'checkbox', value: true }, { name: 'dns', label: 'DNS zones', type: 'checkbox', value: false }, { name: 'domains', label: 'Missing domains and settings', type: 'checkbox', value: true }],
    submit: 'Restore', danger: true, onSubmit: async (v) => { const r = await POST(U(`/backups/${id}/restore`), { parts: { ...v, cron: false } }); watchJob(r.jobId, { title: 'Restoring backup' }); } }),
    del: async ({ id }) => { if (await confirmBox('Delete this backup file?', { danger: true, ok: 'Delete' })) { await DEL(U(`/backups/${id}`)); backups(el); } },
  });
}

async function domainPicker(el, title, ic, intro, render) {
  const rows = (await GET(U('/domains'))).filter((d) => d.kind !== 'alias');
  el.innerHTML = pageHead({ title, icon: ic, color: '#9b51e0', intro }) + `<div class="card"><header><select class="input" style="max-width:320px" data-dom>${rows.map((d) => `<option value="${d.id}">${esc(d.domain)}</option>`).join('')}</select><span class="grow"></span><button class="btn sm light" data-refresh>${icon('refresh-cw', 'sm')} Refresh</button></header><div class="body flush" data-out></div></div>`;
  const show = async () => { const box = $('[data-out]', el); box.innerHTML = '<div class="loading"><span class="spin"></span></div>'; if (rows.length) await render(box, $('[data-dom]', el).value); else box.innerHTML = '<p class="muted" style="padding:16px">No domains.</p>'; };
  $('[data-dom]', el).onchange = show; $('[data-refresh]', el).onclick = show; show();
}
export function visitors(el) {
  return domainPicker(el, 'Visitors', 'users', 'The most recent visits to your site (newest first).', async (box, id) => {
    const rows = await GET(U(`/metrics/visitors?domain=${id}&lines=500`));
    box.innerHTML = table({ columns: [{ label: 'IP', render: (r) => `<span class="mono small">${esc(r.ip)}</span>` }, { label: 'Time', render: (r) => `<span class="small">${esc(r.time)}</span>` },
      { label: 'Request', render: (r) => `<span class="mono small">${esc(r.method)} ${esc(r.path.slice(0, 90))}</span>` }, { label: 'Status', render: (r) => `<span class="badge ${r.status >= 500 ? 'danger' : r.status >= 400 ? 'warn' : 'ok'}">${r.status}</span>` },
      { label: 'Size', render: (r) => fmtBytes(r.bytes) }, { label: 'Referrer', render: (r) => `<span class="small muted">${esc(r.referer === '-' ? '' : r.referer.slice(0, 50))}</span>` },
      { label: 'User agent', render: (r) => `<span class="small muted" title="${esc(r.ua)}">${esc(r.ua.slice(0, 50))}</span>` }], rows, empty: 'No visits recorded yet.' });
  });
}
export function errors(el) {
  return domainPicker(el, 'Errors', 'triangle-alert', 'The latest web server and PHP errors for a domain — useful when something breaks.', async (box, id) => {
    const [ng, ph] = await Promise.all([GET(U(`/domains/${id}/logs?which=error&lines=300`)), GET(U(`/domains/${id}/logs?which=php&lines=300`)).catch(() => ({ log: '' }))]);
    box.innerHTML = `<div style="padding:16px"><h3 class="mb">Web server (Nginx)</h3><pre class="log">${esc(ng.log)}</pre><h3 class="mb mt">PHP</h3><pre class="log">${esc(ph.log || 'No entries.')}</pre></div>`;
  });
}

export async function bandwidth(el) {
  const rows = await GET(U('/metrics/bandwidth'));
  const months = [...new Set(rows.map((r) => r.month))];
  el.innerHTML = pageHead({ title: 'Bandwidth', icon: 'chart-column', color: '#9b51e0', intro: 'Data transferred by your websites, per domain and month.' })
    + (months.length ? months.map((m) => { const mr = rows.filter((r) => r.month === m); const tot = mr.reduce((a, r) => a + r.bytes, 0);
      return `<div class="card"><header><h2>${esc(m)}</h2><b>${fmtBytes(tot)}</b></header><div class="body flush">${table({ columns: [{ label: 'Domain', key: 'domain' }, { label: 'Requests', render: (r) => r.hits.toLocaleString() }, { label: 'Transferred', render: (r) => fmtBytes(r.bytes) }, { label: '', render: (r) => `<div style="width:220px">${usageBar(r.bytes, tot || 1)}</div>` }], rows: mr })}</div></div>`; }).join('')
      : '<div class="card"><div class="body muted">No traffic recorded yet.</div></div>');
}

export async function resources(el) {
  const d = await GET(U('/resources'));
  const s = d.summary;
  el.innerHTML = pageHead({ title: 'Resource Usage & Processes', icon: 'gauge', color: '#9b51e0', intro: 'Your account’s usage and the processes running under your user.' })
    + `<div class="grid4 mb">${[['Disk', fmtUsed(s.disk.used), s.disk.max ? `of ${fmtMB(s.disk.max)}` : 'unlimited'], ['Bandwidth', fmtUsed(s.bandwidth.used), 'this month'], ['Processes', d.processes.length, 'running'],
      ['Memory', fmtBytes(d.processes.reduce((a, p) => a + p.rss, 0)), 'in use']].map(([l, v, sub]) => `<div class="kpi"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub">${sub}</div></div>`).join('')}</div>
    <div class="card"><header><h2>Processes</h2><button class="btn sm light" data-act="reload">${icon('refresh-cw', 'sm')} Refresh</button></header><div class="body flush">${table({ columns: [
      { label: 'PID', key: 'pid' }, { label: 'CPU %', key: 'cpu' }, { label: 'Mem %', key: 'mem' }, { label: 'RSS', render: (p) => fmtBytes(p.rss) }, { label: 'Running', render: (p) => fmtDuration(p.elapsed) },
      { label: 'Command', render: (p) => `<span class="mono small" title="${esc(p.command)}">${esc(p.command.slice(0, 110))}</span>` },
      { label: '', cls: 'actions', render: (p) => `<button class="btn xs link danger" data-act="kill" data-pid="${p.pid}">Kill</button>` }], rows: d.processes, empty: 'No processes running.' })}</div></div>`;
  onActions(el, {
    reload: () => resources(el),
    kill: async ({ pid }) => { if (await confirmBox(`Stop process ${pid}?`, { danger: true, ok: 'Kill' })) { await POST(U(`/processes/${pid}/kill`)); setTimeout(() => resources(el), 500); } },
  });
}

const CRON_PRESETS = [['Once Per Minute', '* * * * *'], ['Once Per Five Minutes', '*/5 * * * *'], ['Twice Per Hour', '0,30 * * * *'], ['Once Per Hour', '0 * * * *'],
  ['Twice Per Day', '0 0,12 * * *'], ['Once Per Day', '0 0 * * *'], ['Once Per Week', '0 0 * * 0'], ['On the 1st of the Month', '0 0 1 * *'], ['Once Per Year', '0 0 1 1 *']];
export async function cron(el) {
  const d = await GET(U('/cron'));
  el.innerHTML = pageHead({ title: 'Cron Jobs', icon: 'calendar-clock', color: '#4f5d75', intro: 'Run commands or scripts on a schedule. Example: <span class="mono">php ~/public_html/cron.php</span> or <span class="mono">curl -s https://example.com/cron</span>. Laravel schedulers are managed in Laravel Manager.' })
    + `<div class="card"><header><h2>Cron Email</h2></header><div class="body"><form class="form" style="max-width:520px" data-email>${fieldHtml({ name: 'email', label: 'Send cron output to', type: 'email', value: d.email || '', help: 'Leave empty to discard output. Add >/dev/null 2>&1 to a command to silence it.' })}<div><button class="btn light">Update Email</button></div></form></div></div>
    <div class="card"><header><h2>Add New Cron Job</h2></header><div class="body"><form class="form cols" data-add>
      ${fieldHtml({ name: 'preset', label: 'Common Settings', type: 'select', options: [{ value: '', label: '-- Common Settings --' }, ...CRON_PRESETS.map(([l, v]) => ({ value: v, label: `${l} (${v})` }))] })}
      ${fieldHtml({ name: 'schedule', label: 'Schedule (minute hour day month weekday)', required: true, placeholder: '*/5 * * * *' })}
      ${fieldHtml({ name: 'command', label: 'Command', required: true, full: true })}${fieldHtml({ name: 'label', label: 'Label (optional)' })}
      <div class="full"><button class="btn">Add New Cron Job</button></div></form></div></div>
    <div class="card"><header><h2>Current Cron Jobs</h2></header><div class="body flush">${table({ columns: [
      { label: 'Schedule', render: (j) => `<span class="mono">${esc(j.schedule)}</span>` }, { label: 'Command', render: (j) => `<span class="mono small">${esc(j.command)}</span>${j.label ? `<div class="small muted">${esc(j.label)}</div>` : ''}` },
      { label: 'Active', render: (j) => `<label class="switch"><input type="checkbox" data-toggle="${j.id}" ${j.enabled ? 'checked' : ''}><i></i></label>` },
      { label: '', cls: 'actions', render: (j) => `<button class="btn xs light" data-act="edit" data-id="${j.id}">Edit</button> <button class="btn xs link danger" data-act="del" data-id="${j.id}">Delete</button>` }], rows: d.jobs, empty: 'No cron jobs.' })}</div></div>`;
  const add = $('[data-add]', el);
  add.preset.onchange = () => { if (add.preset.value) add.schedule.value = add.preset.value; };
  add.onsubmit = async (e) => { e.preventDefault(); try { await POST(U('/cron'), formValues(add)); toast('Cron job added'); cron(el); } catch (err) { toast(err.message, 'error'); } };
  $('[data-email]', el).onsubmit = async (e) => { e.preventDefault(); try { await PUT(U('/cron-email'), formValues(e.target)); toast('Cron email updated'); } catch (err) { toast(err.message, 'error'); } };
  bindOnce(el, 'change', 'toggle', async (e) => { const t = e.target.closest('[data-toggle]'); if (t) { try { await PUT(U(`/cron/${t.dataset.toggle}`), { enabled: t.checked }); toast(t.checked ? 'Enabled' : 'Disabled'); } catch (err) { toast(err.message, 'error'); } } });
  onActions(el, {
    edit: ({ id }) => { const j = d.jobs.find((x) => x.id === +id); formModal({ title: 'Edit Cron Job', fields: [{ name: 'schedule', label: 'Schedule', value: j.schedule, required: true }, { name: 'command', label: 'Command', value: j.command, required: true }, { name: 'label', label: 'Label', value: j.label || '' }], submit: 'Save',
      onSubmit: async (v) => { await PUT(U(`/cron/${id}`), v); toast('Saved'); cron(el); } }); },
    del: async ({ id }) => { if (await confirmBox('Delete this cron job?', { danger: true, ok: 'Delete' })) { await DEL(U(`/cron/${id}`)); cron(el); } },
  });
}

export async function jobs(el, { base, admin }) {
  const rows = await GET(base);
  el.innerHTML = pageHead({ title: admin ? 'Jobs' : 'Jobs & Logs', icon: 'list-checks', color: '#4f5d75', intro: 'Background tasks such as SSL requests, deployments, backups, imports and VPS builds, with their full logs.',
    actions: `<button class="btn light" data-act="reload">${icon('refresh-cw', 'sm')} Refresh</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: '#', key: 'id' }, { label: 'Task', render: (j) => `<b>${esc(j.title)}</b>${admin && j.username ? ` <span class="muted small">${esc(j.username)}</span>` : ''}` },
      { label: 'Status', render: (j) => ({ success: '<span class="badge ok">Completed</span>', failed: `<span class="badge danger" title="${esc(j.error || '')}">Failed</span>`, running: '<span class="badge warn"><span class="spin" style="width:10px;height:10px"></span> Running</span>', queued: '<span class="badge">Queued</span>' }[j.status] || esc(j.status)) },
      { label: 'Started', render: (j) => fmtDate(j.created_at) }, { label: '', cls: 'actions', render: (j) => `<button class="btn xs light" data-act="log" data-id="${j.id}">${icon('scroll-text', 'sm')} View log</button>` }], rows, empty: 'No jobs yet.' })}</div></div>`;
  onActions(el, { reload: () => jobs(el, { base, admin }), log: ({ id }) => watchJob(id, { title: `Job #${id}`, base: base + '/', onDone: () => {} }) });
}
