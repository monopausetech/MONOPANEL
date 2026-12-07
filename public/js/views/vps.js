import { state, GET, POST, PUT, DEL, esc, icon, $, pageHead, table, onActions, formModal, confirmBox, toast, watchJob, fmtBytes, fmtDate, usageBar, copyText, modal } from '../core.js';
import { mountTerminal } from './terminal.js';
import { render as fileManager } from './files.js';

const stateBadge = (s) => ({ Running: '<span class="badge ok"><span class="dot ok"></span> Running</span>', Stopped: '<span class="badge"><span class="dot"></span> Stopped</span>', Creating: '<span class="badge warn"><span class="spin" style="width:10px;height:10px"></span> Building</span>', Frozen: '<span class="badge warn">Frozen</span>', Error: '<span class="badge danger">Error</span>' }[s] || `<span class="badge danger">${esc(s || 'Unknown')}</span>`);

function createDialog(info, el) {
  const lim = info.limits || { cpu: 64, ramMb: 262144, diskGb: 4096 };
  formModal({ title: 'Create a VPS', size: 'lg', cols: true, intro: 'Each VPS is a full Linux server with its own root login, SSH, firewall and services. Pick a template to have it ready for your stack.',
    fields: [
      { name: 'name', label: 'Name', required: true, placeholder: 'app-server', help: 'Lowercase letters, digits and dashes.' },
      { name: 'image', label: 'Operating system', type: 'select', options: info.images.map((i) => ({ value: i, label: i.replace('images:', '').replace('/', ' ') })) },
      { name: 'template', label: 'Template', type: 'select', options: info.templates.map((t) => ({ value: t.id, label: t.label })), full: true },
      { name: 'cpu', label: 'CPU cores', type: 'number', value: Math.min(1, lim.cpu), min: 1, max: lim.cpu, help: `Max ${lim.cpu}` },
      { name: 'ramMb', label: 'RAM (MB)', type: 'number', value: Math.min(1024, lim.ramMb), min: 256, max: lim.ramMb, help: `Max ${lim.ramMb} MB` },
      { name: 'diskGb', label: 'Disk (GB)', type: 'number', value: Math.min(10, lim.diskGb), min: 3, max: lim.diskGb, help: `Max ${lim.diskGb} GB` },
      { name: 'rootPassword', label: 'Root password', type: 'password', help: 'Leave empty to generate one (shown in the build log).' },
      { name: 'sshKey', label: 'SSH public key (optional — disables password login)', type: 'textarea', rows: 3, full: true, placeholder: 'ssh-ed25519 AAAA…' }],
    submit: `${icon('rocket', 'sm')} Create VPS`, onSubmit: async (v) => {
      const r = await POST('/api/vps', v);
      watchJob(r.jobId, { title: `Building ${r.name}`, onDone: () => (location.hash = `#/vps/${r.id}`) });
      list(el, {});
    } });
}

export async function list(el, { create }) {
  const isAdmin = state.me.user.role === 'admin';
  const [info, rows] = await Promise.all([GET('/api/vps/info'), GET('/api/vps')]);
  const canCreate = isAdmin || (info.limits && info.limits.max > rows.length);
  el.innerHTML = pageHead({ title: isAdmin ? 'VPS Servers' : 'VPS Manager', icon: 'boxes', color: '#334e8c',
    intro: 'Virtual private servers running on this machine: their own OS, root access, SSH, resource limits and snapshots. Host anything inside — Laravel, Node, Docker — and point domains to it with free SSL.',
    actions: canCreate ? `<button class="btn" data-act="create">${icon('plus', 'sm')} Create VPS</button>` : '' })
    + (!info.available ? `<div class="notice warn">${icon('triangle-alert')} <div>The VPS engine (Incus) is not available on this server${isAdmin ? '. Run the installer or <span class="mono">incus admin init</span> to enable it.' : '. Contact your host.'}</div></div>` : '')
    + (!isAdmin && info.limits && !info.limits.max ? `<div class="notice info">${icon('info')} <div>Your hosting package does not include VPS servers. Ask your host to upgrade your package.</div></div>` : '')
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Name', render: (s) => `<a href="#/vps/${s.id}"><b>${esc(s.label || s.name)}</b></a><div class="small muted mono">${esc(s.name)}</div>` },
      ...(isAdmin ? [{ label: 'Owner', render: (s) => esc(s.username) }] : []),
      { label: 'Status', render: (s) => stateBadge(s.state) },
      { label: 'OS', render: (s) => `<span class="small">${esc((s.image || '').replace('images:', ''))}</span>` },
      { label: 'Resources', render: (s) => `<span class="small">${s.cpu} CPU · ${s.ram_mb} MB · ${s.disk_gb} GB</span>` },
      { label: 'IP / SSH', render: (s) => `<span class="mono small">${esc((s.ips || [])[0] || '—')}<br>:${s.ssh_port}</span>` },
      { label: 'RAM', render: (s) => (s.memory ? `<div style="width:120px" class="small">${fmtBytes(s.memory.used)}${usageBar(s.memory.used, s.memory.limit)}</div>` : '—') },
      { label: '', cls: 'actions', render: (s) => `<button class="btn xs light" data-act="power" data-id="${s.id}" data-a="${s.state === 'Running' ? 'stop' : 'start'}">${icon(s.state === 'Running' ? 'square' : 'play', 'sm')}</button> <a class="btn xs" href="#/vps/${s.id}">Manage</a>` }],
    rows, empty: 'No VPS servers yet.' })}</div></div>`;
  onActions(el, {
    create: () => createDialog(info, el),
    power: async ({ id, a }) => { toast(`${a === 'stop' ? 'Stopping' : 'Starting'}…`, 'info'); await POST(`/api/vps/${id}/power/${a}`); list(el, {}); },
  });
  if (create && canCreate) createDialog(info, el);
}

export async function detail(el, { id, tab = 'overview' }) {
  const [s, info] = await Promise.all([GET(`/api/vps/${id}`), GET('/api/vps/info')]);
  const tabs = [['overview', 'Overview'], ['console', 'Console'], ['files', 'Files'], ['network', 'Ports & Domains'], ['snapshots', 'Snapshots'], ['settings', 'Resize & Rebuild']];
  el.innerHTML = pageHead({ title: s.label || s.name, icon: 'server', color: '#334e8c', crumbs: '<a href="#/vps">VPS</a> /',
    actions: `${stateBadge(s.state)} <button class="btn ok sm" data-act="power" data-a="start" ${s.state === 'Running' ? 'disabled' : ''}>${icon('play', 'sm')} Start</button><button class="btn light sm" data-act="power" data-a="restart">${icon('rotate-cw', 'sm')} Restart</button><button class="btn light sm" data-act="power" data-a="stop" ${s.state !== 'Running' ? 'disabled' : ''}>${icon('square', 'sm')} Stop</button>` })
    + `<div class="tabs">${tabs.map(([k, l]) => `<a href="#/vps/${id}?tab=${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</div><div data-tab></div>`;
  const box = $('[data-tab]', el);
  const reload = () => detail(el, { id, tab });
  onActions(el.querySelector('.page-head'), { power: async ({ a }) => { toast(`${a}…`, 'info'); await POST(`/api/vps/${id}/power/${a}`); toast('Done'); reload(); } });

  if (tab === 'overview') {
    const ssh = `ssh root@${s.host} -p ${s.ssh_port}`;
    box.innerHTML = `<div class="grid4 mb">
      <div class="kpi"><div class="lbl">CPU</div><div class="val">${s.cpuPct == null ? '—' : s.cpuPct + '%'}</div><div class="sub">${s.cpu} core(s)</div></div>
      <div class="kpi"><div class="lbl">Memory</div><div class="val">${s.memory ? fmtBytes(s.memory.used) : '—'}</div><div class="sub">of ${s.ram_mb} MB</div>${s.memory ? usageBar(s.memory.used, s.memory.limit) : ''}</div>
      <div class="kpi"><div class="lbl">Disk</div><div class="val">${s.disk ? fmtBytes(s.disk.used) : '—'}</div><div class="sub">of ${s.disk_gb} GB</div>${s.disk ? usageBar(s.disk.used, s.disk.limit) : ''}</div>
      <div class="kpi"><div class="lbl">Processes</div><div class="val">${s.processes ?? '—'}</div><div class="sub">${esc(s.state || '')}</div></div></div>
      <div class="grid2"><div class="card"><header><h2>Access</h2></header><div class="body"><dl class="kv">
        <dt>SSH</dt><dd class="mono"><span class="copy" data-copy="${esc(ssh)}">${esc(ssh)}</span></dd>
        <dt>SFTP</dt><dd class="mono">${esc(s.host)} port ${s.ssh_port}, user root</dd>
        <dt>Private IP</dt><dd class="mono">${esc((s.ips || []).join(', ') || '—')}</dd>
        <dt>Operating system</dt><dd>${esc((s.image || '').replace('images:', ''))}</dd><dt>Template</dt><dd>${esc(s.template)}</dd><dt>Created</dt><dd>${fmtDate(s.created_at)}</dd></dl>
        <div class="btn-row mt"><a class="btn sm" href="#/vps/${id}?tab=console">${icon('terminal', 'sm')} Open Console</a><a class="btn sm light" href="#/vps/${id}?tab=files">${icon('folder-open', 'sm')} Files</a></div></div></div>
      <div class="card"><header><h2>Hosting projects in this VPS</h2></header><div class="body small">
        <ol style="padding-left:18px;margin:0;line-height:1.8"><li>Open the <b>Console</b> (or SSH) and run your app inside the VPS — e.g. Nginx on port 80, or Node on 3000.</li>
        <li>Go to <b>Ports &amp; Domains</b> → <b>Connect a Domain</b> and pick the port. We route the domain to it and issue free SSL.</li>
        <li>Need a raw port (database, game server, custom API)? Add a <b>port forward</b>.</li>
        <li>Chose the <b>MonoPanel inside</b> template? Its own panel links are listed under Ports &amp; Domains.</li></ol></div></div></div>`;
    box.querySelectorAll('[data-copy]').forEach((c) => (c.onclick = () => copyText(c.dataset.copy)));
  }

  if (tab === 'console') {
    box.innerHTML = `${s.state !== 'Running' ? `<div class="notice warn">${icon('triangle-alert')} <div>The VPS is not running. Start it to use the console.</div></div>` : ''}<div class="term-wrap"></div>`;
    if (s.state === 'Running') return mountTerminal($('.term-wrap', box), { target: 'vps', id });
  }

  if (tab === 'files') {
    if (s.state !== 'Running') { box.innerHTML = `<div class="notice warn">${icon('triangle-alert')} <div>Start the VPS to browse its files.</div></div>`; return; }
    box.classList.add('tab-fm');
    return fileManager(box, { base: `/api/vps/${id}/files`, label: `${s.label || s.name} /`, path: '/root' });
  }

  if (tab === 'network') {
    box.innerHTML = `<div class="card"><header><h2>Domains routed to this VPS</h2><a class="btn sm" href="#" data-act="domain">${icon('globe', 'sm')} Connect a Domain</a></header><div class="body flush">${table({ columns: [
      { label: 'Domain', render: (d) => `<b>${esc(d.domain)}</b> ${d.ssl ? `<span class="badge ok">${icon('lock', 'sm')} SSL</span>` : ''}` }, { label: 'Goes to', render: (d) => `port ${d.vps_port} inside the VPS` },
      { label: '', cls: 'actions', render: (d) => (state.me.user.role === 'user' ? `<a class="btn xs light" href="#/domains/${d.id}">Manage</a>` : '') }], rows: s.domains, empty: 'No domains yet.' })}</div></div>
      <div class="card"><header><h2>Port forwards</h2><button class="btn sm" data-act="addport">${icon('plus', 'sm')} Add Port Forward</button></header><div class="body flush">${table({ columns: [
        { label: 'Public', render: (p) => (p.listen === '127.0.0.1' ? '<span class="muted">internal</span>' : `<span class="mono">${esc(s.host)}:${p.host_port}</span>`) }, { label: 'Protocol', render: (p) => p.protocol.toUpperCase() },
        { label: 'VPS port', key: 'guest_port' }, { label: 'Purpose', render: (p) => ({ ssh: '<span class="badge info">SSH</span>', domain: '<span class="badge">Domain</span>' }[p.purpose] || 'Custom') },
        { label: '', cls: 'actions', render: (p) => (p.purpose === 'custom' ? `<button class="btn xs link danger" data-act="rmport" data-pid="${p.id}">Remove</button>` : '') }], rows: s.ports })}</div></div>`;
    onActions(box, {
      domain: async () => {
        if (state.me.user.role !== 'user') return toast('Log in as the owning account to connect a domain (Admin → Accounts → Log in).', 'info');
        formModal({ title: 'Connect a Domain', intro: 'Point the domain’s DNS at this server first. Traffic to the domain will be sent to the port inside the VPS, with SSL handled here.', fields: [
          { name: 'domain', label: 'Domain or subdomain', required: true, placeholder: 'app.example.com' }, { name: 'vpsPort', label: 'Port inside the VPS', type: 'number', value: 80 }], submit: 'Connect',
        onSubmit: async (v) => { await POST('/api/u/domains', { ...v, type: 'vps', vpsId: id, kind: 'addon' }); toast('Domain connected'); reload(); } });
      },
      addport: () => formModal({ title: 'Add Port Forward', fields: [
        { name: 'guestPort', label: 'Port inside the VPS', type: 'number', required: true, placeholder: '3306' }, { name: 'protocol', label: 'Protocol', type: 'select', options: ['tcp', 'udp'] },
        { name: 'hostPort', label: 'Public port (optional)', type: 'number', placeholder: 'auto' }], submit: 'Add',
      onSubmit: async (v) => { const r = await POST(`/api/vps/${id}/ports`, v); toast(`Forwarded ${s.host}:${r.hostPort}`); reload(); } }),
      rmport: async ({ pid }) => { if (await confirmBox('Remove this port forward?', { ok: 'Remove', danger: true })) { await DEL(`/api/vps/${id}/ports/${pid}`); reload(); } },
    });
  }

  if (tab === 'snapshots') {
    const snaps = await GET(`/api/vps/${id}/snapshots`);
    box.innerHTML = `<div class="card"><header><h2>Snapshots</h2><button class="btn sm" data-act="snap">${icon('camera', 'sm')} Take Snapshot</button></header><div class="body flush">${table({ columns: [
      { label: 'Name', render: (x) => `<b class="mono">${esc(x.name)}</b>` }, { label: 'Created', render: (x) => fmtDate(x.created) }, { label: 'Size', render: (x) => (x.size ? fmtBytes(x.size) : '—') },
      { label: '', cls: 'actions', render: (x) => `<button class="btn xs light" data-act="restore" data-n="${esc(x.name)}">${icon('history', 'sm')} Restore</button> <button class="btn xs link danger" data-act="delsnap" data-n="${esc(x.name)}">Delete</button>` }], rows: snaps, empty: 'No snapshots yet. Take one before risky changes.' })}</div></div>`;
    onActions(box, {
      snap: () => formModal({ title: 'Take Snapshot', fields: [{ name: 'name', label: 'Snapshot name', placeholder: 'before-upgrade' }], submit: 'Take Snapshot', onSubmit: async (v) => { await POST(`/api/vps/${id}/snapshots`, v); toast('Snapshot taken'); reload(); } }),
      restore: async ({ n }) => { if (await confirmBox(`Restore <b>${esc(n)}</b>? Everything changed since then will be lost.`, { danger: true, ok: 'Restore' })) { toast('Restoring…', 'info'); await POST(`/api/vps/${id}/snapshots/${encodeURIComponent(n)}/restore`); toast('Restored'); reload(); } },
      delsnap: async ({ n }) => { if (await confirmBox(`Delete snapshot ${esc(n)}?`, { danger: true, ok: 'Delete' })) { await DEL(`/api/vps/${id}/snapshots/${encodeURIComponent(n)}`); reload(); } },
    });
  }

  if (tab === 'settings') {
    box.innerHTML = `<div class="grid2"><div class="card"><header><h2>Resize</h2></header><div class="body"><p class="small muted">Changes apply live (disk can only grow).</p><button class="btn" data-act="resize">${icon('sliders-horizontal', 'sm')} Change CPU / RAM / Disk</button></div></div>
      <div class="card"><header><h2>Rebuild</h2></header><div class="body"><p class="small muted">Reinstall the operating system. <b>All data inside the VPS is erased.</b> Ports and domains are kept.</p><button class="btn light" data-act="rebuild">${icon('refresh-ccw', 'sm')} Rebuild VPS</button></div></div></div>
      <div class="card"><header><h2>Delete</h2></header><div class="body"><p class="small muted">Permanently delete this VPS, its snapshots and its domains.</p><button class="btn danger" data-act="delete">${icon('trash-2', 'sm')} Delete VPS</button></div></div>`;
    onActions(box, {
      resize: () => formModal({ title: 'Resize VPS', fields: [{ name: 'cpu', label: 'CPU cores', type: 'number', value: s.cpu }, { name: 'ramMb', label: 'RAM (MB)', type: 'number', value: s.ram_mb }, { name: 'diskGb', label: 'Disk (GB)', type: 'number', value: s.disk_gb }], submit: 'Resize',
        onSubmit: async (v) => { await PUT(`/api/vps/${id}/resize`, v); toast('Resized'); reload(); } }),
      rebuild: () => formModal({ title: 'Rebuild VPS', danger: true, intro: '<b>This erases everything inside the VPS.</b>', fields: [
        { name: 'image', label: 'Operating system', type: 'select', options: info.images, value: s.image }, { name: 'template', label: 'Template', type: 'select', options: info.templates.map((t) => ({ value: t.id, label: t.label })), value: s.template },
        { name: 'rootPassword', label: 'New root password', type: 'password' }], submit: 'Rebuild',
      onSubmit: async (v) => { const r = await POST(`/api/vps/${id}/rebuild`, v); watchJob(r.jobId, { title: 'Rebuilding VPS' }); } }),
      delete: async () => { if (await confirmBox(`Delete <b>${esc(s.name)}</b> and everything in it?`, { danger: true, ok: 'Delete VPS', typeToConfirm: s.label || s.name })) { await DEL(`/api/vps/${id}`); toast('VPS deleted'); location.hash = '#/vps'; } },
    });
  }
}
