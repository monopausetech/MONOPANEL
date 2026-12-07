import { GET, POST, PUT, DEL, U, esc, icon, $, pageHead, table, onActions, formModal, confirmBox, toast, fmtBytes, copyText, modal , bindOnce } from '../core.js';

export async function accounts(el) {
  const data = await GET(U('/email'));
  const doms = data.domains.filter((d) => d.mail_routing !== 'remote');
  el.innerHTML = pageHead({ title: 'Email Accounts', icon: 'mail', color: '#eb5757', intro: 'Create mailboxes on your domains. Read mail with Webmail or any app (Outlook, Gmail app, Apple Mail) using the settings below.',
    actions: `<a class="btn light" href="${esc(data.client.webmail)}" target="_blank" rel="noopener">${icon('inbox', 'sm')} Open Webmail</a><button class="btn" data-act="add">${icon('plus', 'sm')} Create</button>` })
    + (data.enabled ? '' : `<div class="notice warn">${icon('triangle-alert')} <div>Email is disabled on this server.</div></div>`)
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Account @ Domain', render: (a) => `<b>${esc(a.address)}</b>` },
      { label: 'Storage: Used / Allocated', render: (a) => `${fmtBytes(a.used)} / ${a.quota_mb ? fmtBytes(a.quota_mb * 1048576) : '∞'}` },
      { label: '', cls: 'actions', render: (a) => `<button class="btn xs light" data-act="connect" data-addr="${esc(a.address)}">${icon('smartphone', 'sm')} Connect Devices</button> <button class="btn xs light" data-act="pw" data-id="${a.id}">Password</button> <button class="btn xs light" data-act="quota" data-id="${a.id}" data-q="${a.quota_mb}">Quota</button> <button class="btn xs link danger" data-act="del" data-id="${a.id}" data-addr="${esc(a.address)}">Delete</button>` },
    ], rows: data.accounts, empty: 'No email accounts yet.' })}</div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Create an Email Account', fields: [
      { name: 'local', label: 'Username', required: true, placeholder: 'info' },
      { name: 'domainId', label: 'Domain', type: 'select', options: doms.map((d) => ({ value: d.id, label: `@${d.domain}` })) },
      { name: 'password', label: 'Password', type: 'password', required: true },
      { name: 'quotaMb', label: 'Storage space (MB, 0 = unlimited)', type: 'number', value: 1024 }], submit: 'Create',
    onSubmit: async (v) => { const r = await POST(U('/email'), v); toast(`${r.address} created`); accounts(el); } }),
    pw: ({ id }) => formModal({ title: 'Change Password', fields: [{ name: 'password', label: 'New password', type: 'password', required: true }], submit: 'Update',
      onSubmit: async (v) => { await PUT(U(`/email/${id}/password`), v); toast('Password changed'); } }),
    quota: ({ id, q }) => formModal({ title: 'Mailbox Quota', fields: [{ name: 'quotaMb', label: 'Storage space (MB, 0 = unlimited)', type: 'number', value: q }], submit: 'Update',
      onSubmit: async (v) => { await PUT(U(`/email/${id}/quota`), v); toast('Quota updated'); accounts(el); } }),
    del: async ({ id, addr }) => { if (await confirmBox(`Delete <b>${esc(addr)}</b> and all its mail?`, { danger: true, ok: 'Delete' })) { await DEL(U(`/email/${id}`)); toast('Deleted'); accounts(el); } },
    connect: ({ addr }) => modal({ title: `Connect ${addr}`, body: `<dl class="kv">
      <dt>Username</dt><dd class="mono">${esc(addr)}</dd><dt>Password</dt><dd>Your mailbox password</dd>
      <dt>Incoming (IMAP)</dt><dd class="mono">${esc(data.client.incoming)} — port 993, SSL/TLS</dd>
      <dt>Incoming (POP3)</dt><dd class="mono">${esc(data.client.incoming)} — port 995, SSL/TLS</dd>
      <dt>Outgoing (SMTP)</dt><dd class="mono">${esc(data.client.outgoing)} — port 465 SSL/TLS, or 587 STARTTLS</dd>
      <dt>Authentication</dt><dd>Required for sending</dd><dt>Webmail</dt><dd><a href="${esc(data.client.webmail)}" target="_blank" rel="noopener">${esc(data.client.webmail)}</a></dd></dl>` }),
  });
}

export async function forwarders(el) {
  const [rows, data] = await Promise.all([GET(U('/forwarders')), GET(U('/email'))]);
  el.innerHTML = pageHead({ title: 'Forwarders', icon: 'forward', color: '#eb5757', intro: 'Send a copy of incoming mail from one address to another. Use “catch-all” to receive mail sent to any unknown address on a domain.',
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Add Forwarder</button><button class="btn light" data-act="catch">${icon('asterisk', 'sm')} Catch-all (Default Address)</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Address', render: (f) => `<b>${esc(f.address)}</b>` }, { label: 'Forward To', render: (f) => esc(f.destination.split(',').join(', ')) },
      { label: '', cls: 'actions', render: (f) => `<button class="btn xs link danger" data-act="del" data-id="${f.id}">Delete</button>` }], rows, empty: 'No forwarders yet.' })}</div></div>`;
  const doms = data.domains.map((d) => ({ value: d.id, label: `@${d.domain}` }));
  onActions(el, {
    add: () => formModal({ title: 'Add a New Forwarder', fields: [
      { name: 'source', label: 'Address to forward', required: true, placeholder: 'sales' }, { name: 'domainId', label: 'Domain', type: 'select', options: doms },
      { name: 'destination', label: 'Forward to email address(es)', required: true, placeholder: 'you@gmail.com, partner@example.com' }], submit: 'Add Forwarder',
    onSubmit: async (v) => { await POST(U('/forwarders'), v); toast('Forwarder added'); forwarders(el); } }),
    catch: () => formModal({ title: 'Default Address (catch-all)', fields: [
      { name: 'domainId', label: 'Domain', type: 'select', options: doms }, { name: 'destination', label: 'Send unrouted mail to', required: true, placeholder: 'you@example.com' }], submit: 'Save',
    onSubmit: async (v) => { await POST(U('/forwarders'), { ...v, source: '*' }); toast('Catch-all saved'); forwarders(el); } }),
    del: async ({ id }) => { await DEL(U(`/forwarders/${id}`)); forwarders(el); },
  });
}

export async function routing(el) {
  const data = await GET(U('/email'));
  el.innerHTML = pageHead({ title: 'Email Routing', icon: 'route', color: '#eb5757', intro: 'Choose where mail for each domain is delivered. Use <b>Remote</b> if the domain uses Google Workspace, Zoho or Microsoft 365 for email, so this server sends to them instead of keeping mail locally.' })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Domain', render: (d) => `<b>${esc(d.domain)}</b>` },
      { label: 'Routing', render: (d) => `<select class="input" style="max-width:340px" data-route="${d.id}"><option value="local" ${d.mail_routing !== 'remote' ? 'selected' : ''}>Local Mail Exchanger (this server)</option><option value="remote" ${d.mail_routing === 'remote' ? 'selected' : ''}>Remote Mail Exchanger</option></select>` }],
    rows: data.domains })}</div></div>`;
  bindOnce(el, 'change', 'route', async (e) => {
    const s = e.target.closest('[data-route]'); if (!s) return;
    try { await POST(U(`/email/routing/${s.dataset.route}`), { routing: s.value }); toast('Email routing updated'); } catch (err) { toast(err.message, 'error'); }
  });
}

export async function deliverability(el, { domain }) {
  const data = await GET(U('/email'));
  const id = domain || (data.domains[0] || {}).id;
  el.innerHTML = pageHead({ title: 'Email Deliverability', icon: 'mail-check', color: '#eb5757', intro: 'SPF, DKIM and DMARC records prove your mail is legitimate so it lands in the inbox instead of spam.' })
    + `<div class="card"><header><select class="input" style="max-width:320px" data-dom>${data.domains.map((d) => `<option value="${d.id}" ${+id === d.id ? 'selected' : ''}>${esc(d.domain)}</option>`).join('')}</select><span class="grow"></span><button class="btn sm" data-repair>${icon('wrench', 'sm')} Repair (add missing records)</button></header><div class="body" data-out><div class="loading"><span class="spin"></span></div></div></div>`;
  if (!id) { $('[data-out]', el).innerHTML = '<p class="muted">No mail domains.</p>'; return; }
  const r = await GET(U(`/email/deliverability/${id}`));
  $('[data-out]', el).innerHTML = `${r.records.map((x) => `<div class="card"><header><h2>${x.ok ? '<span class="badge ok">Valid</span>' : '<span class="badge danger">Problem</span>'} ${esc(x.type)} — ${esc(x.purpose)}</h2></header><div class="body">
      <dl class="kv"><dt>Name</dt><dd class="mono">${esc(x.name)}.</dd><dt>Expected value</dt><dd class="mono small"><span class="copy" data-copy="${esc(x.value)}">${esc(x.value)}</span></dd>
      <dt>Found in public DNS</dt><dd class="mono small">${x.found.length ? x.found.map(esc).join('<br>') : '<span class="muted">nothing</span>'}</dd></dl></div></div>`).join('')}
    <div class="notice ${r.ptr.ok ? 'ok' : 'warn'}">${icon(r.ptr.ok ? 'check' : 'triangle-alert')} <div><b>Reverse DNS (PTR)</b> for ${esc(r.ptr.ip)}: ${r.ptr.found.length ? esc(r.ptr.found.join(', ')) : 'not set'}. ${r.ptr.ok ? '' : `Ask your VPS provider to set it to <b>${esc(r.ptr.expected)}</b>.`}</div></div>
    ${r.dnsManaged ? '<p class="small muted">If this domain uses this server’s nameservers, these records are already in the Zone Editor and “Repair” fixes any that are missing. Otherwise copy them to your DNS provider.</p>' : ''}`;
  el.querySelectorAll('[data-copy]').forEach((c) => (c.onclick = () => copyText(c.dataset.copy)));
  $('[data-dom]', el).onchange = (e) => deliverability(el, { domain: e.target.value });
  $('[data-repair]', el).onclick = async () => { try { await POST(U(`/email/repair/${id}`)); toast('Records repaired'); deliverability(el, { domain: id }); } catch (err) { toast(err.message, 'error'); } };
}
