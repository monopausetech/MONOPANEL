// v1.2 tools: Mailing Lists, Email Disk Usage, Address Importer, API Tokens, Track DNS (accounts);
// Process Manager, Disk Usage, Power, Feature Manager, Mail Queue, MySQL Processes, Brute Force Protection (WHM).
import { state, GET, POST, PUT, DEL, U, A, esc, icon, $, $$, pageHead, table, onActions, toast, toastErr, modal, confirmBox, formModal, fmtBytes, fmtDate, fmtDuration, fieldHtml, bindForm, formValues } from '../core.js';
import { listsPanel, tokensPanel } from '../meridian/hubs.js';

// ---------------- Account tools ----------------
export async function mailingLists(el) {
  el.innerHTML = pageHead({ title: 'Mailing Lists', icon: 'mails', color: '#eb5757', intro: 'Create a list address (like team@yourdomain) that delivers every message to all of its members.' }) + '<div data-p></div>';
  return listsPanel($('[data-p]', el));
}
export async function apiTokens(el) {
  el.innerHTML = pageHead({ title: 'Manage API Tokens', icon: 'key-square', color: '#2d9cdb', intro: 'Create tokens so scripts, CI pipelines and other tools can manage this account without your password.' }) + '<div class="card"><div class="body" data-p></div></div>';
  return tokensPanel($('[data-p]', el));
}

export async function emailDisk(el) {
  const mail = await GET(U('/email'));
  const rows = [...mail.accounts].sort((a, b) => b.used - a.used);
  const total = rows.reduce((t, a) => t + a.used, 0);
  el.innerHTML = pageHead({ title: 'Email Disk Usage', icon: 'hard-drive', color: '#eb5757', intro: `Your mailboxes use <b>${fmtBytes(total)}</b> in total. Free up space by deleting old messages from a folder.` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Account', render: (a) => `<b>${esc(a.address)}</b>` },
      { label: 'Used', render: (a) => `${fmtBytes(a.used)}${a.quota_mb ? ` <span class="muted small">of ${fmtBytes(a.quota_mb * 1048576)}</span>` : ''}` },
      { label: 'Quota', render: (a) => (a.quota_mb ? `<div class="bar" style="width:140px"><i class="${a.used / (a.quota_mb * 1048576) > 0.9 ? 'danger' : a.used / (a.quota_mb * 1048576) > 0.75 ? 'warn' : ''}" style="width:${Math.min(100, (a.used / (a.quota_mb * 1048576)) * 100)}%"></i></div>` : '<span class="muted">Unlimited</span>') },
      { label: '', cls: 'actions', render: (a) => `<button class="btn xs light" data-act="purge" data-id="${a.id}" data-addr="${esc(a.address)}">${icon('trash-2', 'sm')} Delete old mail</button>` }], rows, empty: 'No email accounts.' })}</div></div>`;
  onActions(el, {
    purge: ({ id, addr }) => formModal({ title: `Clean up ${addr}`, fields: [
      { name: 'folder', label: 'Folder', type: 'select', options: [{ value: 'INBOX', label: 'Inbox' }, { value: 'Junk', label: 'Junk' }, { value: 'Trash', label: 'Trash' }, { value: 'Sent', label: 'Sent' }, { value: '*', label: 'All folders' }] },
      { name: 'days', label: 'Delete messages older than (days)', type: 'number', value: 90 }], submit: 'Delete Messages', danger: true,
    onSubmit: async (v) => { await POST(U(`/email/${id}/purge`), v); toast('Old messages deleted'); emailDisk(el); } }),
  });
}

export async function addressImporter(el) {
  const mail = await GET(U('/email'));
  el.innerHTML = pageHead({ title: 'Address Importer', icon: 'import', color: '#eb5757', intro: 'Create many email accounts or forwarders at once from a CSV or a pasted list.' })
    + `<div class="card"><div class="body"><form class="form" data-f>
      ${fieldHtml({ name: 'kind', label: 'Import', type: 'select', options: [{ value: 'accounts', label: 'Email accounts' }, { value: 'forwarders', label: 'Forwarders' }] })}
      ${fieldHtml({ name: 'domainId', label: 'Default domain (for rows without @domain)', type: 'select', options: mail.domains.map((d) => ({ value: d.id, label: d.domain })) })}
      ${fieldHtml({ name: 'csv', label: 'Rows (CSV)', type: 'textarea', rows: 10, placeholder: 'accounts:   email,password,quota_mb\n            alice@example.com,S3cret-Pass!,1024\nforwarders: source,destination\n            sales,alice@example.com', help: 'One per line. Header row optional. Leave the password empty to generate one. Quota 0 = unlimited.' })}
      <div class="field"><label>Or upload a .csv file</label><input type="file" accept=".csv,text/csv,text/plain" data-file></div>
      <div><button class="btn">${icon('import', 'sm')} Import</button></div></form><div data-out class="mt"></div></div></div>`;
  $('[data-file]', el).onchange = async (e) => { const f = e.target.files[0]; if (f) $('[name=csv]', el).value = await f.text(); };
  bindForm($('[data-f]', el));
  $('[data-f]', el).onsubmit = async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    const lines = v.csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).filter((l) => !/^(email|source)\s*,/i.test(l));
    const out = $('[data-out]', el);
    const results = [];
    const domainOf = (addr) => { const at = addr.lastIndexOf('@'); if (at < 0) return { local: addr, domainId: v.domainId }; const d = mail.domains.find((x) => x.domain === addr.slice(at + 1).toLowerCase()); return { local: addr.slice(0, at), domainId: d ? d.id : null, domain: addr.slice(at + 1) }; };
    out.innerHTML = `<div class="flex"><span class="spin"></span> Importing ${lines.length} rows…</div>`;
    for (const line of lines) {
      const cols = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
      try {
        const t = domainOf(cols[0]);
        if (!t.domainId) throw new Error(`Domain ${t.domain} is not on this account`);
        if (v.kind === 'accounts') {
          const pass = cols[1] || Array.from(crypto.getRandomValues(new Uint32Array(14)), (x) => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789#%+='[x % 63]).join('') + '7';
          const r = await POST(U('/email'), { domainId: t.domainId, local: t.local, password: pass, quotaMb: cols[2] || 1024 });
          results.push([true, r.address, cols[1] ? '' : `password ${pass}`]);
        } else {
          await POST(U('/forwarders'), { domainId: t.domainId, source: t.local, destination: cols.slice(1).join(',') });
          results.push([true, `${t.local} → ${cols.slice(1).join(', ')}`, '']);
        }
      } catch (err) { results.push([false, cols[0], err.message]); }
    }
    out.innerHTML = `<p><b>${results.filter((r) => r[0]).length}</b> imported, <b>${results.filter((r) => !r[0]).length}</b> failed.</p>` + table({ columns: [{ label: '', render: (r) => (r[0] ? `<span class="badge ok">${icon('check', 'sm')}</span>` : `<span class="badge danger">${icon('x', 'sm')}</span>`) }, { label: 'Row', render: (r) => esc(r[1]) }, { label: 'Note', render: (r) => `<span class="mono small">${esc(r[2])}</span>` }], rows: results });
  };
}

export async function trackDns(el, { host = '' }) {
  el.innerHTML = pageHead({ title: 'Track DNS', icon: 'scan-search', color: '#27ae60', intro: 'Look up the live DNS records of any domain — check that your domain points here, or that MX/SPF/DKIM records are published.' })
    + `<div class="card"><div class="body"><form class="flex" data-f style="flex-wrap:wrap"><input class="input" name="host" placeholder="example.com" value="${esc(host || state.me.info.mainDomain || '')}" style="max-width:340px"><select class="input" name="server" style="max-width:220px"><option value="">This server’s resolver</option><option value="1.1.1.1">Cloudflare (1.1.1.1)</option><option value="8.8.8.8">Google (8.8.8.8)</option></select><button class="btn">${icon('search', 'sm')} Look up</button></form><div data-out class="mt"></div></div></div>`;
  const run = async () => {
    const f = $('[data-f]', el); const out = $('[data-out]', el);
    out.innerHTML = '<span class="spin"></span>';
    try {
      const r = await GET(U(`/tools/dns?host=${encodeURIComponent(f.host.value.trim())}&server=${encodeURIComponent(f.server.value)}`));
      const ip = state.me.info.ip;
      out.innerHTML = (r.records.A.length ? (r.records.A.includes(ip) ? `<div class="notice ok">${icon('circle-check')}<div><b>${esc(r.host)}</b> points to this server (${esc(ip)}).</div></div>` : `<div class="notice warn">${icon('triangle-alert')}<div><b>${esc(r.host)}</b> points to ${esc(r.records.A.join(', '))}, not this server (${esc(ip)}).</div></div>`) : '')
        + table({ columns: [{ label: 'Type', render: (x) => `<span class="badge info">${x[0]}</span>` }, { label: 'Records', render: (x) => (x[1].length ? x[1].map((v) => `<div class="mono small" style="word-break:break-all">${esc(v)}</div>`).join('') : '<span class="muted">none</span>') }], rows: Object.entries(r.records) });
    } catch (e) { out.innerHTML = `<div class="notice danger">${esc(e.message)}</div>`; }
  };
  $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); run(); };
  if (host) run();
}

// ---------------- WHM tools ----------------
export async function processes(el) {
  const rows = await GET(A('/processes'));
  el.innerHTML = pageHead({ title: 'Process Manager', icon: 'cpu', intro: 'Every process on the server, busiest first. Kill runaway scripts or stuck jobs.', actions: `<button class="btn light" data-act="refresh">${icon('refresh-cw', 'sm')} Refresh</button>` })
    + `<div class="card"><header><input class="input" placeholder="Filter by user, account or command…" data-q style="max-width:340px"><span class="grow"></span><span class="muted small">${rows.length} processes</span></header><div class="body flush" data-t></div></div>`;
  const draw = (q = '') => {
    const list = rows.filter((p) => !q || `${p.user} ${p.account || ''} ${p.command}`.toLowerCase().includes(q)).slice(0, 400);
    $('[data-t]', el).innerHTML = table({ columns: [{ label: 'PID', key: 'pid' }, { label: 'User', render: (p) => `${esc(p.user)}${p.account ? ` <span class="badge info">${esc(p.account)}</span>` : ''}` }, { label: 'CPU %', render: (p) => p.cpu.toFixed(1) }, { label: 'Mem %', render: (p) => p.mem.toFixed(1) },
      { label: 'RSS', render: (p) => fmtBytes(p.rss) }, { label: 'Time', render: (p) => fmtDuration(p.elapsed) }, { label: 'Command', render: (p) => `<span class="mono small" title="${esc(p.command)}">${esc(p.command.slice(0, 110))}</span>` },
      { label: '', cls: 'actions', render: (p) => `<button class="btn xs link" data-act="kill" data-pid="${p.pid}" data-sig="TERM">Stop</button><button class="btn xs link danger" data-act="kill" data-pid="${p.pid}" data-sig="KILL">Kill</button>` }], rows: list });
  };
  $('[data-q]', el).oninput = (e) => draw(e.target.value.trim().toLowerCase());
  onActions(el, {
    refresh: () => processes(el),
    kill: async ({ pid, sig }) => { if (await confirmBox(`Send ${sig} to process ${pid}?`, { danger: sig === 'KILL', ok: sig === 'KILL' ? 'Kill Process' : 'Stop Process' })) { await POST(A(`/processes/${pid}/kill`), { signal: sig }); toast('Signal sent'); setTimeout(() => processes(el), 500); } },
  });
  draw();
}

export async function diskUsage(el) {
  const d = await GET(A('/diskusage'));
  el.innerHTML = pageHead({ title: 'Disk Usage', icon: 'hard-drive', intro: 'Free space on each filesystem and the accounts using the most disk.' })
    + `<div class="card"><header><h2>Filesystems</h2></header><div class="body flush">${table({ columns: [{ label: 'Mount', render: (m) => `<b class="mono">${esc(m.mount)}</b>` }, { label: 'Device', render: (m) => `<span class="mono small">${esc(m.fs)}</span> <span class="badge">${esc(m.type)}</span>` },
      { label: 'Used', render: (m) => `${fmtBytes(m.used)} of ${fmtBytes(m.size)}<div class="bar" style="width:200px"><i class="${m.used / m.size > 0.9 ? 'danger' : m.used / m.size > 0.75 ? 'warn' : ''}" style="width:${(m.used / Math.max(1, m.size)) * 100}%"></i></div>` }, { label: 'Free', render: (m) => fmtBytes(m.avail) }], rows: d.mounts })}</div></div>
    <div class="card"><header><h2>Largest accounts</h2></header><div class="body flush">${table({ columns: [{ label: 'Account', render: (a) => `<b>${esc(a.username)}</b>` }, { label: 'Disk used', render: (a) => fmtBytes((a.disk_used_mb || 0) * 1048576) }], rows: d.accounts, empty: 'No accounts yet.' })}</div></div>`;
}

export async function power(el) {
  el.innerHTML = pageHead({ title: 'Power Options', icon: 'power', intro: 'Restart the panel or the whole server.' })
    + `<div class="grid3"><div class="card"><header><h2>Reload web server</h2></header><div class="body"><p class="muted">Re-reads Nginx configuration without dropping connections.</p><button class="btn light" data-act="p" data-a="restart-web">${icon('refresh-cw', 'sm')} Reload Nginx</button></div></div>
      <div class="card"><header><h2>Restart the panel</h2></header><div class="body"><p class="muted">Restarts MonoPanel itself (sites keep running). You may need to log in again.</p><button class="btn light" data-act="p" data-a="restart-panel">${icon('rotate-cw', 'sm')} Restart Panel</button></div></div>
      <div class="card"><header><h2>Reboot the server</h2></header><div class="body"><p class="muted">All websites, email and VPS servers go offline for a minute or two.</p><button class="btn danger" data-act="p" data-a="reboot">${icon('power', 'sm')} Reboot Server</button></div></div></div>`;
  onActions(el, {
    p: async ({ a }) => {
      const ok = a === 'reboot' ? await confirmBox('Reboot the server now? Everything hosted here will be offline briefly.', { danger: true, ok: 'Reboot Now', typeToConfirm: 'reboot' }) : await confirmBox(a === 'restart-panel' ? 'Restart the panel now?' : 'Reload Nginx now?', { ok: 'Continue' });
      if (!ok) return;
      await POST(A(`/power/${a}`)); toast(a === 'reboot' ? 'Rebooting… reconnect in a couple of minutes' : a === 'restart-panel' ? 'Restarting the panel…' : 'Nginx reloaded');
      if (a === 'restart-panel') setTimeout(() => location.reload(), 4000);
    },
  });
}

export async function features(el) {
  const [pkgs, feats] = await Promise.all([GET(A('/packages')), GET(A('/features'))]);
  el.innerHTML = pageHead({ title: 'Feature Manager', icon: 'toggle-right', intro: 'Choose which tools each hosting package includes. Switched-off tools disappear from the account’s panel and their API is blocked.' })
    + `<div class="card"><div class="body flush"><div class="table-wrap"><table class="tbl"><thead><tr><th>Feature</th>${pkgs.map((p) => `<th style="text-align:center">${esc(p.name)}</th>`).join('')}</tr></thead><tbody>
      ${Object.entries(feats).map(([k, l]) => `<tr><td>${esc(l)}</td>${pkgs.map((p) => { const off = JSON.parse(p.features || '[]').includes(k); return `<td style="text-align:center"><label class="switch" style="display:inline-block"><input type="checkbox" data-pkg="${p.id}" data-f="${k}" ${off ? '' : 'checked'}><i></i></label></td>`; }).join('')}</tr>`).join('')}
      </tbody></table></div></div></div><p class="muted small">Changes apply immediately. Terminal also needs shell access enabled on the package; VPS needs a VPS allowance.</p>`;
  el.addEventListener('change', async (e) => {
    const c = e.target.closest('[data-pkg]'); if (!c) return;
    const disabled = $$(`[data-pkg="${c.dataset.pkg}"]`, el).filter((x) => !x.checked).map((x) => x.dataset.f);
    try { await PUT(A(`/packages/${c.dataset.pkg}/features`), { disabled }); toast('Saved'); } catch (err) { toastErr(err); c.checked = !c.checked; }
  });
}

export async function mailQueue(el) {
  const rows = await GET(A('/mailqueue'));
  el.innerHTML = pageHead({ title: 'Mail Queue Manager', icon: 'mails', intro: 'Messages waiting to be delivered. Retry, hold or delete stuck mail.',
    actions: `<button class="btn light" data-act="refresh">${icon('refresh-cw', 'sm')} Refresh</button><button class="btn light" data-act="flush">${icon('send', 'sm')} Deliver All Now</button><button class="btn danger" data-act="deleteAll" ${rows.length ? '' : 'disabled'}>${icon('trash-2', 'sm')} Delete All</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'Queue ID', render: (m) => `<span class="mono">${esc(m.id)}</span> <span class="badge ${m.queue === 'hold' ? 'warn' : m.queue === 'deferred' ? 'danger' : ''}">${esc(m.queue)}</span>` }, { label: 'Arrived', render: (m) => fmtDate(m.arrival) },
      { label: 'From', render: (m) => esc(m.sender) }, { label: 'To', render: (m) => m.recipients.map((r) => `<div>${esc(r.address)}${r.reason ? `<div class="small muted">${esc(r.reason.slice(0, 140))}</div>` : ''}</div>`).join('') }, { label: 'Size', render: (m) => fmtBytes(m.size) },
      { label: '', cls: 'actions', render: (m) => `<button class="btn xs link" data-act="view" data-id="${m.id}">View</button><button class="btn xs link" data-act="q" data-a="deliver" data-id="${m.id}">Retry</button><button class="btn xs link" data-act="q" data-a="${m.queue === 'hold' ? 'release' : 'hold'}" data-id="${m.id}">${m.queue === 'hold' ? 'Release' : 'Hold'}</button><button class="btn xs link danger" data-act="q" data-a="delete" data-id="${m.id}">Delete</button>` }], rows, empty: 'The mail queue is empty. 🎉' })}</div></div>`;
  onActions(el, {
    refresh: () => mailQueue(el),
    flush: async () => { await POST(A('/mailqueue/flush')); toast('Delivery attempted for all queued mail'); setTimeout(() => mailQueue(el), 1500); },
    deleteAll: async () => { if (await confirmBox(`Delete all ${rows.length} queued messages? They will never be delivered.`, { danger: true, ok: 'Delete All', typeToConfirm: 'DELETE' })) { await POST(A('/mailqueue/deleteAll')); toast('Queue emptied'); mailQueue(el); } },
    q: async ({ a, id }) => { await POST(A(`/mailqueue/${a}`), { id }); toast('Done'); mailQueue(el); },
    view: async ({ id }) => { const r = await GET(A(`/mailqueue/${id}`)); modal({ title: `Message ${id}`, size: 'xl', body: `<pre class="log" style="max-height:70vh">${esc(r.message)}</pre>`, buttons: [{ label: 'Close', cls: 'light' }] }); },
  });
}

export async function mysqlProcesses(el) {
  const rows = await GET(A('/mysql/processes'));
  el.innerHTML = pageHead({ title: 'MySQL Processes', icon: 'database-zap', intro: 'Queries currently running in MariaDB — kill slow or stuck queries.', actions: `<button class="btn light" data-act="refresh">${icon('refresh-cw', 'sm')} Refresh</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [{ label: 'ID', key: 'id' }, { label: 'User', render: (p) => `<b>${esc(p.user)}</b><div class="small muted">${esc(p.host)}</div>` }, { label: 'Database', render: (p) => esc(p.db || '—') }, { label: 'Command', key: 'command' }, { label: 'Time', render: (p) => `${p.time}s` },
      { label: 'Query', render: (p) => `<span class="mono small">${esc(p.info || p.state || '')}</span>` }, { label: '', cls: 'actions', render: (p) => (p.command === 'Daemon' ? '' : `<button class="btn xs link danger" data-act="kill" data-id="${p.id}">Kill</button>`) }], rows, empty: 'No MySQL processes.' })}</div></div>`;
  onActions(el, { refresh: () => mysqlProcesses(el), kill: async ({ id }) => { if (await confirmBox(`Kill MySQL connection ${id}?`, { danger: true, ok: 'Kill' })) { await POST(A(`/mysql/processes/${id}/kill`)); toast('Killed'); mysqlProcesses(el); } } });
}

export async function bruteForce(el) {
  const d = await GET(A('/bruteforce'));
  el.innerHTML = pageHead({ title: 'Brute Force Protection', icon: 'shield-alert', intro: 'Blocks IP addresses that repeatedly fail to log in to SSH, email, FTP or this panel (powered by fail2ban).',
    actions: d.available ? `<button class="btn light" data-act="refresh">${icon('refresh-cw', 'sm')} Refresh</button><button class="btn" data-act="ban">${icon('ban', 'sm')} Block an IP</button>` : '' })
    + (!d.available ? `<div class="notice warn">${icon('triangle-alert')}<div>fail2ban is not running. Install it with <span class="mono">apt-get install fail2ban</span> (the MonoPanel installer does this) and refresh.</div></div>` : '')
    + `<div class="grid4 mb">${d.jails.map((j) => `<div class="kpi"><div class="lbl">${esc(j.name)}</div><div class="val">${j.banned}</div><div class="sub">blocked now · ${j.totalBanned} total · ${j.failed} failing</div></div>`).join('')}</div>
    <div class="card"><header><h2>Blocked IP addresses</h2></header><div class="body flush">${table({ columns: [{ label: 'IP address', render: (r) => `<span class="mono">${esc(r.ip)}</span>` }, { label: 'Service', render: (r) => `<span class="badge info">${esc(r.jail)}</span>` },
      { label: '', cls: 'actions', render: (r) => `<button class="btn xs light" data-act="unban" data-jail="${esc(r.jail)}" data-ip="${esc(r.ip)}">Unblock</button>` }], rows: d.jails.flatMap((j) => j.ips.map((ip) => ({ ip, jail: j.name }))), empty: 'No addresses are blocked right now.' })}</div></div>
    <form class="card" data-wl><header><h2>Trusted IPs (never blocked)</h2></header><div class="body">${fieldHtml({ name: 'ips', label: 'One IP or CIDR range per line', type: 'textarea', rows: 4, value: d.whitelist.join('\n') })}<button class="btn light mt">Save Trusted IPs</button></div></form>`;
  $('[data-wl]', el).onsubmit = async (e) => { e.preventDefault(); try { await PUT(A('/bruteforce/whitelist'), { ips: e.target.ips.value }); toast('Trusted IPs saved'); } catch (err) { toastErr(err); } };
  onActions(el, {
    refresh: () => bruteForce(el),
    unban: async ({ jail, ip }) => { await POST(A('/bruteforce/unban'), { jail, ip }); toast(`${ip} unblocked`); bruteForce(el); },
    ban: () => formModal({ title: 'Block an IP address', fields: [{ name: 'ip', label: 'IP address', required: true }, { name: 'jail', label: 'Service', type: 'select', options: d.jails.map((j) => j.name) }], submit: 'Block', danger: true,
      onSubmit: async (v) => { await POST(A('/bruteforce/ban'), v); toast('Blocked'); bruteForce(el); } }),
  });
}
