// Meridian hubs: Email, Files, Databases, Security, Performance, Account Preferences, All Tools.
import { state, GET, POST, PUT, DEL, U, esc, icon, $, $$, toast, toastErr, modal, confirmBox, formModal, watchJob, fmtDate, fmtBytes, copyText, genPassword, fieldHtml, bindForm, formValues } from '../core.js';
import * as emailV from '../views/email.js';
import * as mailV from '../views/mailmore.js';
import * as advV from '../views/advanced.js';
import * as dbV from '../views/databases.js';
import * as secV from '../views/security.js';
import * as webV from '../views/webtools.js';
import * as softV from '../views/software.js';
import * as filesV from '../views/files.js';
import * as homeV from '../views/home.js';
import { openPma } from '../app.js';
import { featureOff, prefs, savePrefs, switchTheme, uiTheme } from './shell.js';
import { mHead, stat, chip, mBar, mb, tabsHtml, embed, emptyState, label, pctOf } from './ui.js';
import { sslCell } from './websites.js';

const webmail = () => state.me.info.webmail;

// =====================================================================================
// EMAIL
// =====================================================================================
export async function emailHub(el, q = {}) {
  const tab = q.tab || 'accounts';
  const [mail, fwd, lists, ars] = await Promise.all([GET(U('/email')), GET(U('/forwarders')).catch(() => []), GET(U('/lists')).catch(() => []), GET(U('/autoresponders')).catch(() => [])]);
  const s = state.me.summary;
  const used = mail.accounts.reduce((t, a) => t + (a.used || 0), 0);
  el.innerHTML = mHead({ title: 'Email', sub: 'Create and manage email accounts, forwarders, mailing lists and delivery', acts: `<a class="btn light" href="${esc(webmail())}" target="_blank" rel="noopener">${icon('inbox', 'sm')} Open Webmail</a>` })
    + (!mail.enabled ? `<div class="notice warn">${icon('triangle-alert')}<div>Email hosting is turned off on this server.</div></div>` : '')
    + `<div class="m-grid auto">
      ${stat({ ic: 'mail', label: 'Email Accounts', value: mail.accounts.length, sub: s.emails.max ? `of ${s.emails.max} allowed` : 'No limit', bar: s.emails.max ? mBar(s.emails.used, s.emails.max) : '' })}
      ${stat({ ic: 'hard-drive', tone: 't-gray', label: 'Storage Used', value: fmtBytes(used), sub: 'Across all mailboxes' })}
      ${stat({ ic: 'forward', tone: 't-info', label: 'Forwarders', value: fwd.length, sub: `${fwd.filter((f) => f.source === '*').length ? 'Catch-all set' : 'No catch-all'}`, href: '#/email?tab=forwarders' })}
      ${stat({ ic: 'mails', tone: 't-purple', label: 'Mailing Lists', value: lists.length, sub: `${lists.reduce((t, l) => t + l.members.length, 0)} members`, href: '#/email?tab=lists' })}
      ${stat({ ic: 'message-square-reply', tone: 't-teal', label: 'Autoresponders', value: ars.length, sub: `${ars.filter((a) => a.active).length} active`, href: '#/email?tab=autoresponders' })}
    </div><div style="height:18px"></div>`
    + tabsHtml('#/email', [['accounts', 'Accounts', 'mail'], ['forwarders', 'Forwarders', 'forward'], ['lists', 'Mailing Lists', 'mails'], ['autoresponders', 'Autoresponders', 'message-square-reply'],
      ['spam', 'Spam Filters', 'shield-ban'], ['deliverability', 'Deliverability', 'mail-check'], ['routing', 'Routing', 'route'], ['track', 'Track Delivery', 'mail-search']], tab)
    + '<div data-tab></div>';
  const box = $('[data-tab]', el);
  if (tab === 'accounts') return emailAccountsPanel(box, { data: mail, openNew: q.new });
  if (tab === 'forwarders') { await embed(box, emailV.forwarders); if (q.new) { const b = $('[data-act=add], .page-head .btn', box); if (b) b.click(); } return; }
  if (tab === 'lists') return listsPanel(box, { openNew: q.new });
  if (tab === 'autoresponders') return embed(box, mailV.autoresponders);
  if (tab === 'spam') return embed(box, mailV.spam);
  if (tab === 'deliverability') return embed(box, emailV.deliverability, { domain: q.domain });
  if (tab === 'routing') return embed(box, emailV.routing);
  if (tab === 'track') return embed(box, mailV.track, { q: q.q || '' });
}

export async function emailAccountsPanel(box, { domainId, data, openNew } = {}) {
  const mail = data || await GET(U('/email'));
  const [fwd, ars] = await Promise.all([GET(U('/forwarders')).catch(() => []), GET(U('/autoresponders')).catch(() => [])]);
  const rows = mail.accounts.filter((a) => !domainId || a.domain_id === domainId).map((a) => ({
    ...a, pct: a.quota_mb ? pctOf(a.used / 1048576, a.quota_mb) : 0,
    fwd: fwd.filter((f) => f.domain === a.domain && f.source === a.local).length, ar: ars.some((x) => x.email_id === a.id),
  }));
  const domains = mail.domains.filter((d) => !domainId || d.id === domainId);
  box.innerHTML = `<div class="m-tablecard" data-tc>
    <div class="m-toolbar"><div class="m-filter">${icon('search')}<input placeholder="Search accounts…" data-q></div><span class="sp"></span><button class="btn" data-new ${domains.length ? '' : 'disabled'}>${icon('plus', 'sm')} New email account</button></div>
    <div class="m-chips">${[['all', 'All', rows.length], ['near', 'Near quota', rows.filter((r) => r.pct >= 80).length], ['susp', 'Suspended', rows.filter((r) => r.suspended).length], ['fwd', 'Has forwarders', rows.filter((r) => r.fwd).length], ['ar', 'Has autoresponders', rows.filter((r) => r.ar).length]]
      .map(([k, l, n]) => `<button class="m-chip ${k === 'all' ? 'on' : ''}" data-chip="${k}">${l} <span class="n">${n}</span></button>`).join('')}</div>
    <div class="table-wrap"><table class="m-table"><thead><tr><th>Account</th><th>Storage</th><th>Status</th><th class="r"></th></tr></thead><tbody data-tb></tbody></table></div></div>`;
  let st = { q: '', chip: 'all' };
  const draw = () => {
    const list = rows.filter((r) => (!st.q || r.address.includes(st.q)) && (st.chip === 'all' || (st.chip === 'near' && r.pct >= 80) || (st.chip === 'susp' && r.suspended) || (st.chip === 'fwd' && r.fwd) || (st.chip === 'ar' && r.ar)));
    $('[data-tb]', box).innerHTML = list.length ? list.map((r) => `<tr>
      <td><div class="m-dom"><span class="m-chipic">${esc(r.local[0].toUpperCase())}</span><div><a class="nm" href="#/email/${r.id}">${esc(r.address)}</a><div class="muted small">${r.fwd ? `${r.fwd} forwarder${r.fwd > 1 ? 's' : ''} · ` : ''}${r.ar ? 'Autoresponder on · ' : ''}created ${fmtDate(r.created_at)}</div></div></div></td>
      <td style="min-width:180px"><div class="small"><b style="color:var(--m-text)">${fmtBytes(r.used)}</b> <span class="muted">/ ${r.quota_mb ? mb(r.quota_mb) : 'Unlimited'}</span></div>${r.quota_mb ? mBar(r.used / 1048576, r.quota_mb) : ''}</td>
      <td>${r.suspended ? '<span class="m-status danger">Suspended</span>' : '<span class="m-status ok">Active</span>'}</td>
      <td class="r"><a class="m-manage" href="${esc(webmail())}" target="_blank" rel="noopener">${icon('inbox')} Check Email</a> <a class="m-manage" href="#/email/${r.id}">${icon('settings')} Manage</a></td></tr>`).join('')
      : `<tr><td colspan="4">${rows.length ? `<div class="m-empty">No accounts match.</div>` : emptyState('mail-plus', 'No email accounts yet', 'Create a professional address like you@yourdomain.')}</td></tr>`;
  };
  $('[data-q]', box).oninput = (e) => { st.q = e.target.value.trim().toLowerCase(); draw(); };
  $('[data-tc]', box).addEventListener('click', (e) => { const c = e.target.closest('[data-chip]'); if (c) { $$('[data-chip]', box).forEach((x) => x.classList.toggle('on', x === c)); st.chip = c.dataset.chip; draw(); } });
  const openCreate = () => newEmailModal(domains, () => emailAccountsPanel(box, { domainId }));
  $('[data-new]', box).onclick = openCreate;
  draw();
  if (openNew && domains.length) openCreate();
}
function newEmailModal(domains, done) {
  const body = document.createElement('form');
  body.className = 'form';
  body.innerHTML = `<div class="field"><label>Email address <span style="color:var(--danger)">*</span></label><div class="input-group"><input type="text" name="local" required placeholder="you" autocomplete="off"><span class="addon">@</span><select name="domainId" style="max-width:240px">${domains.map((d) => `<option value="${d.id}">${esc(d.domain)}</option>`).join('')}</select></div></div>
    <div class="field"><label>Password</label><div class="m-opts" style="grid-template-columns:1fr 1fr"><label class="m-opt on"><input type="radio" name="pwmode" value="set" checked><div><b>Set password</b><small>Type or generate a password now.</small></div></label><label class="m-opt"><input type="radio" name="pwmode" value="gen"><div><b>Generate for me</b><small>We create a strong one and show it once.</small></div></label></div></div>
    ${fieldHtml({ name: 'password', label: 'Password', type: 'password', required: true, showIf: { pwmode: 'set' } })}
    <div class="field"><label>Storage quota</label><div class="input-group"><input type="number" name="quotaMb" value="1024" min="1"><span class="addon">MB</span></div><label class="check" style="margin-top:8px"><input type="checkbox" name="unlimited"> Unlimited</label></div>`;
  const m = modal({ title: 'New email account', body, buttons: [{ label: 'Cancel', cls: 'light' }, { label: 'Create Account', onClick: async () => {
    const v = formValues(body);
    const password = v.pwmode === 'gen' ? genPassword(16) : v.password;
    if (!v.local.trim()) throw new Error('Enter the email username');
    const r = await POST(U('/email'), { domainId: v.domainId, local: v.local.trim(), password, quotaMb: v.unlimited ? 0 : v.quotaMb });
    toast(`${r.address} created`);
    if (v.pwmode === 'gen') modal({ title: 'Account created', body: `<p>Save this password now — it won’t be shown again.</p><dl class="m-kv"><dt>Email</dt><dd>${esc(r.address)}</dd><dt>Password</dt><dd class="mono"><span class="copy" data-copy="${esc(password)}">${esc(password)}</span></dd></dl>`, buttons: [{ label: 'Done' }], onOpen: (mm) => $$('[data-copy]', mm).forEach((c) => (c.onclick = () => copyText(c.dataset.copy))) });
    done();
  } }] });
  bindForm(body);
  body.addEventListener('change', (e) => { if (e.target.name === 'pwmode') $$('.m-opt', body).forEach((x) => x.classList.toggle('on', $('input', x).checked)); });
  return m;
}

export async function emailAccount(el, { id, tab = 'overview' }) {
  const [mail, fwd, ars] = await Promise.all([GET(U('/email')), GET(U('/forwarders')).catch(() => []), GET(U('/autoresponders')).catch(() => [])]);
  const a = mail.accounts.find((x) => String(x.id) === String(id));
  if (!a) throw new Error('Email account not found');
  const myFwd = fwd.filter((f) => f.domain === a.domain && f.source === a.local);
  const ar = ars.find((x) => x.email_id === a.id);
  el.innerHTML = mHead({ crumbs: `<a href="#/email">Email</a> ${icon('chevron-right', 'sm')} <span>${esc(a.address)}</span>`, title: a.address, sub: a.suspended ? 'Suspended — login and new mail are blocked' : 'Active mailbox',
    acts: `<a class="btn" href="${esc(webmail())}" target="_blank" rel="noopener">${icon('inbox', 'sm')} Open Webmail</a>` })
    + tabsHtml(`#/email/${a.id}`, [['overview', 'Overview', 'layout-dashboard'], ['forwarders', 'Forwarders', 'forward', myFwd.length], ['autoresponder', 'Autoresponder', 'message-square-reply'], ['filters', 'Filters', 'filter'], ['devices', 'Connect Devices', 'monitor'], ['settings', 'Settings', 'settings']], tab)
    + '<div data-tab></div>';
  const box = $('[data-tab]', el);
  const reload = () => emailAccount(el, { id, tab });
  if (tab === 'overview') {
    box.innerHTML = `<div class="m-grid auto">
      ${stat({ ic: 'hard-drive', label: 'Storage', value: fmtBytes(a.used), sub: a.quota_mb ? `of ${mb(a.quota_mb)}` : 'Unlimited', bar: a.quota_mb ? mBar(a.used / 1048576, a.quota_mb) : '' })}
      ${stat({ ic: a.suspended ? 'ban' : 'circle-check', tone: a.suspended ? 't-danger' : 't-ok', label: 'Status', value: a.suspended ? 'Suspended' : 'Active', link: `<a href="#/email/${a.id}?tab=settings">Change</a>` })}
      ${stat({ ic: 'forward', tone: 't-info', label: 'Forwarders', value: myFwd.length, sub: myFwd.length ? esc(myFwd.map((f) => f.destination).join(', ').slice(0, 60)) : 'None', link: `<a href="#/email/${a.id}?tab=forwarders">Manage</a>` })}
      ${stat({ ic: 'message-square-reply', tone: 't-teal', label: 'Autoresponder', value: ar ? (ar.active ? 'On' : 'Scheduled') : 'Off', link: `<a href="#/email/${a.id}?tab=autoresponder">Configure</a>` })}
    </div><div class="m-card" style="margin-top:16px"><div class="mc-h"><h3>Account details</h3></div><div class="mc-b"><dl class="m-kv"><dt>Email address</dt><dd>${esc(a.address)}</dd><dt>Domain</dt><dd>${esc(a.domain)}</dd><dt>Username for mail apps</dt><dd class="mono">${esc(a.address)}</dd><dt>Created</dt><dd>${fmtDate(a.created_at)}</dd></dl></div></div>`;
    return;
  }
  if (tab === 'forwarders') {
    box.innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><div><b style="color:var(--m-text)">Forward a copy of every message</b><div class="muted small">Mail to ${esc(a.address)} is delivered to the mailbox and also sent to these addresses.</div></div><span class="sp"></span><button class="btn" data-add>${icon('plus', 'sm')} Add Forwarder</button></div>
      <table class="m-table"><thead><tr><th>Forwards to</th><th class="r"></th></tr></thead><tbody>${myFwd.length ? myFwd.map((f) => `<tr><td class="mono">${esc(f.destination)}</td><td class="r"><button class="btn xs link danger" data-del="${f.id}">Delete</button></td></tr>`).join('') : '<tr><td colspan="2" class="empty">No forwarders.</td></tr>'}</tbody></table></div>`;
    $('[data-add]', box).onclick = () => formModal({ title: `Forward ${a.address}`, fields: [{ name: 'destination', label: 'Destination address(es)', required: true, placeholder: 'someone@example.com', help: 'Separate several addresses with commas.' }], submit: 'Add Forwarder',
      onSubmit: async (v) => { await POST(U('/forwarders'), { domainId: a.domain_id, source: a.local, destination: v.destination }); toast('Forwarder added'); reload(); } });
    box.onclick = async (e) => { const b = e.target.closest('[data-del]'); if (b) { await DEL(U(`/forwarders/${b.dataset.del}`)); reload(); } };
    return;
  }
  if (tab === 'autoresponder') {
    const toLocal = (s) => (s ? new Date(s).toISOString().slice(0, 16) : '');
    const form = document.createElement('form'); form.className = 'form cols';
    form.innerHTML = [fieldHtml({ name: 'fromName', label: 'From name', value: ar ? ar.from_name || '' : '' }), fieldHtml({ name: 'intervalHours', label: 'Reply to the same sender at most every (hours)', type: 'number', value: ar ? ar.interval_hours : 8 }),
      fieldHtml({ name: 'subject', label: 'Subject', required: true, full: true, value: ar ? ar.subject : 'Out of office' }), fieldHtml({ name: 'body', label: 'Message', type: 'textarea', rows: 6, required: true, full: true, value: ar ? ar.body : 'Thanks for your email. I’m away and will reply when I’m back.' }),
      fieldHtml({ name: 'startAt', label: 'Start (optional)', type: 'datetime-local', value: ar ? toLocal(ar.start_at) : '' }), fieldHtml({ name: 'stopAt', label: 'Stop (optional)', type: 'datetime-local', value: ar ? toLocal(ar.stop_at) : '' })].join('')
      + `<div class="full btn-row"><button class="btn" type="submit">${ar ? 'Update' : 'Turn On'} Autoresponder</button>${ar ? '<button class="btn light" type="button" data-off>Turn Off</button>' : ''}</div>`;
    box.innerHTML = '<div class="m-card"><div class="mc-b"></div></div>'; $('.mc-b', box).appendChild(form); bindForm(form);
    form.onsubmit = async (e) => { e.preventDefault(); try { if (ar) await DEL(U(`/autoresponders/${ar.id}`)); await POST(U('/autoresponders'), { ...formValues(form), emailId: a.id }); toast('Autoresponder saved'); reload(); } catch (err) { toastErr(err); } };
    const off = $('[data-off]', form); if (off) off.onclick = async () => { await DEL(U(`/autoresponders/${ar.id}`)); toast('Autoresponder turned off'); reload(); };
    return;
  }
  if (tab === 'filters') return embed(box, mailV.filters, { box: a.id });
  if (tab === 'devices') {
    const c = mail.client;
    box.innerHTML = `<div class="m-grid c2"><div class="m-card"><div class="mc-h"><h3>${icon('shield-check', 'sm')} Secure SSL/TLS settings (recommended)</h3></div><div class="mc-b"><dl class="m-kv">
      <dt>Username</dt><dd class="mono">${esc(a.address)}</dd><dt>Password</dt><dd>Your email account password</dd>
      <dt>Incoming server</dt><dd class="mono">${esc(c.incoming)}</dd><dt>IMAP port</dt><dd>${c.imap}</dd><dt>POP3 port</dt><dd>${c.pop3}</dd>
      <dt>Outgoing server</dt><dd class="mono">${esc(c.outgoing)}</dd><dt>SMTP port</dt><dd>${c.smtp} (SSL) or ${c.submission} (STARTTLS)</dd><dt>Authentication</dt><dd>Required for IMAP, POP3 and SMTP</dd></dl></div></div>
      <div class="m-card"><div class="mc-h"><h3>${icon('smartphone', 'sm')} Set up a device</h3></div><div class="mc-b"><p class="muted" style="margin-top:0">On iPhone, Android, Outlook, Thunderbird or Apple Mail choose <b>Other / IMAP</b> and enter the settings on the left.</p>
      <div class="btn-row"><button class="btn light sm" data-copyall>${icon('copy', 'sm')} Copy settings</button><a class="btn light sm" href="${esc(c.webmail)}" target="_blank" rel="noopener">${icon('inbox', 'sm')} Use Webmail instead</a></div></div></div></div>`;
    $('[data-copyall]', box).onclick = () => copyText(`Username: ${a.address}\nIncoming (IMAP): ${c.incoming} port ${c.imap} SSL\nPOP3: ${c.incoming} port ${c.pop3} SSL\nOutgoing (SMTP): ${c.outgoing} port ${c.smtp} SSL or ${c.submission} STARTTLS\nAuthentication required`);
    return;
  }
  if (tab === 'settings') {
    box.innerHTML = `<div class="m-grid c2">
      <div class="m-card"><div class="mc-h"><h3>Account status</h3></div><div class="mc-b"><label class="check"><span class="switch"><input type="checkbox" data-active ${a.suspended ? '' : 'checked'}><i></i></span> Allow login and receive new mail</label><p class="muted small">Suspending blocks webmail/IMAP/POP3 login and stops new mail from arriving.</p></div></div>
      <div class="m-card"><div class="mc-h"><h3>Password</h3></div><div class="mc-b"><form class="form" data-pw>${fieldHtml({ name: 'password', label: 'New password', type: 'password', required: true })}<div><button class="btn">Change Password</button></div></form></div></div>
      <div class="m-card"><div class="mc-h"><h3>Storage quota</h3></div><div class="mc-b"><form class="form" data-quota><div class="field"><div class="input-group"><input type="number" name="quotaMb" value="${a.quota_mb || ''}" placeholder="Unlimited" min="0"><span class="addon">MB</span></div><div class="help">Leave empty or 0 for unlimited. Using ${fmtBytes(a.used)}.</div></div><div><button class="btn light">Save Quota</button></div></form></div></div>
      <div class="m-card"><div class="mc-h"><h3>Clean up mailbox</h3></div><div class="mc-b"><form class="form cols" data-purge><div class="field"><label>Folder</label><select name="folder"><option value="INBOX">Inbox</option><option value="Junk">Junk</option><option value="Trash">Trash</option><option value="Sent">Sent</option><option value="*">All folders</option></select></div><div class="field"><label>Older than (days)</label><input type="number" name="days" value="90" min="0"></div><div class="full"><button class="btn light">Delete Old Messages</button></div></form></div></div>
    </div>
    <div class="m-card" style="margin-top:16px;border-color:color-mix(in srgb,var(--m-danger) 40%,var(--m-line))"><div class="mc-h"><h3 style="color:var(--m-danger)">${icon('triangle-alert', 'sm')} Danger Zone</h3></div><div class="mc-b" style="display:flex;gap:16px;align-items:center;flex-wrap:wrap"><div style="flex:1"><b style="color:var(--m-text)">Delete this account</b><div class="muted small">The mailbox and all of its messages are permanently deleted.</div></div><button class="btn danger" data-delete>${icon('trash-2', 'sm')} Delete Account</button></div></div>`;
    bindForm(box);
    $('[data-active]', box).onchange = async (e) => { try { await PUT(U(`/email/${a.id}/status`), { active: e.target.checked }); toast(e.target.checked ? 'Account activated' : 'Account suspended'); reload(); } catch (err) { toastErr(err); e.target.checked = !e.target.checked; } };
    $('[data-pw]', box).onsubmit = async (e) => { e.preventDefault(); try { await PUT(U(`/email/${a.id}/password`), formValues(e.target)); toast('Password changed'); e.target.reset(); } catch (err) { toastErr(err); } };
    $('[data-quota]', box).onsubmit = async (e) => { e.preventDefault(); try { await PUT(U(`/email/${a.id}/quota`), { quotaMb: parseInt(formValues(e.target).quotaMb, 10) || 0 }); toast('Quota saved'); reload(); } catch (err) { toastErr(err); } };
    $('[data-purge]', box).onsubmit = async (e) => { e.preventDefault(); const v = formValues(e.target); if (!(await confirmBox(`Delete messages older than ${esc(v.days)} days from ${esc(v.folder === '*' ? 'all folders' : v.folder)}?`, { danger: true, ok: 'Delete Messages' }))) return; try { await POST(U(`/email/${a.id}/purge`), v); toast('Old messages deleted'); reload(); } catch (err) { toastErr(err); } };
    $('[data-delete]', box).onclick = async () => { if (await confirmBox(`Permanently delete <b>${esc(a.address)}</b> and all of its mail?`, { danger: true, ok: 'Delete Account', typeToConfirm: a.address })) { await DEL(U(`/email/${a.id}`)); toast('Account deleted'); location.hash = '#/email'; } };
  }
}

export async function listsPanel(box, { openNew } = {}) {
  const [lists, mail] = await Promise.all([GET(U('/lists')), GET(U('/email'))]);
  box.innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><div><b style="color:var(--m-text)">Mailing lists</b><div class="muted small">One address that delivers every message to all of its members — great for teams like sales@ or staff@.</div></div><span class="sp"></span><button class="btn" data-new ${mail.domains.length ? '' : 'disabled'}>${icon('plus', 'sm')} Create Mailing List</button></div>
    <table class="m-table"><thead><tr><th>List address</th><th>Members</th><th class="r"></th></tr></thead><tbody>${lists.length ? lists.map((l) => `<tr><td><div class="m-dom">${chip('mails', 't-purple', 'sq')}<div><span class="nm">${esc(l.address)}</span>${l.label ? `<div class="muted small">${esc(l.label)}</div>` : ''}</div></div></td><td><span class="m-tag">${l.members.length} member${l.members.length === 1 ? '' : 's'}</span> <span class="muted small">${esc(l.members.slice(0, 3).join(', '))}${l.members.length > 3 ? '…' : ''}</span></td>
      <td class="r"><button class="m-manage" data-edit="${l.id}">${icon('users')} Members</button> <button class="btn xs link danger" data-del="${l.id}" data-name="${esc(l.address)}">Delete</button></td></tr>`).join('') : `<tr><td colspan="3">${emptyState('mails', 'No mailing lists yet', 'Create a list address and add the people who should receive its mail.')}</td></tr>`}</tbody></table></div>`;
  const reload = () => listsPanel(box);
  const openCreate = () => formModal({ title: 'Create Mailing List', fields: [
    { name: 'name', label: 'List name', required: true, placeholder: 'team', help: 'The part before the @.' }, { name: 'domainId', label: 'Domain', type: 'select', options: mail.domains.map((d) => ({ value: d.id, label: d.domain })) },
    { name: 'label', label: 'Description (optional)', placeholder: 'All staff' }, { name: 'members', label: 'Members', type: 'textarea', rows: 6, placeholder: 'one@example.com\ntwo@example.com', help: 'One address per line (or comma separated).' }], submit: 'Create List',
  onSubmit: async (v) => { const r = await POST(U('/lists'), v); toast(`${r.address} created`); reload(); } });
  $('[data-new]', box).onclick = openCreate;
  box.onclick = async (e) => {
    const ed = e.target.closest('[data-edit]');
    if (ed) { const l = lists.find((x) => String(x.id) === ed.dataset.edit); formModal({ title: `Members of ${l.address}`, fields: [{ name: 'label', label: 'Description', value: l.label || '' }, { name: 'members', label: 'Members', type: 'textarea', rows: 10, value: l.members.join('\n'), help: `${l.members.length} members. One address per line.` }], submit: 'Save Members', onSubmit: async (v) => { await PUT(U(`/lists/${l.id}`), v); toast('List updated'); reload(); } }); }
    const del = e.target.closest('[data-del]');
    if (del && await confirmBox(`Delete the mailing list <b>${esc(del.dataset.name)}</b>?`, { danger: true, ok: 'Delete List' })) { await DEL(U(`/lists/${del.dataset.del}`)); reload(); }
  };
  if (openNew && mail.domains.length) openCreate();
}

// =====================================================================================
// FILES
// =====================================================================================
export async function filesHub(el, q = {}) {
  const tab = q.tab || 'manager';
  const s = state.me.summary;
  const [ftp, backups] = await Promise.all([featureOff('ftp') ? { accounts: [] } : GET(U('/ftp')).catch(() => ({ accounts: [] })), featureOff('backups') ? [] : GET(U('/backups')).catch(() => [])]);
  const last = backups[0];
  el.innerHTML = mHead({ title: 'Files', sub: 'Browse, upload and organise your files, manage file transfer accounts and backups' })
    + `<div class="m-grid auto">
      ${stat({ ic: 'hard-drive', label: 'Disk Usage', value: mb(s.disk.used), sub: s.disk.max ? `of ${mb(s.disk.max)} · ${Math.round(pctOf(s.disk.used, s.disk.max))}% used` : 'No limit', bar: s.disk.max ? mBar(s.disk.used, s.disk.max) : '', href: '#/files?tab=disk' })}
      ${stat({ ic: 'house', tone: 't-gray', label: 'Home Directory', value: `<span class="mono" style="font-size:13px">${esc(state.me.info.home)}</span>`, sub: 'Your private file space' })}
      ${featureOff('ftp') ? '' : stat({ ic: 'server', tone: 't-purple', label: 'File Transfer Accounts', value: ftp.accounts.length, sub: s.ftp.max ? `of ${s.ftp.max} allowed` : 'No limit', href: '#/files?tab=ftp' })}
      ${featureOff('backups') ? '' : stat({ ic: 'archive', tone: last ? 't-ok' : 't-warn', label: 'Last Backup', value: last ? fmtDate(last.created_at) : 'None', sub: last ? fmtBytes(last.size || 0) : 'Create one now', href: '#/files?tab=backups', cls: last ? '' : 'caution' })}
    </div><div style="height:18px"></div>`
    + tabsHtml('#/files', [...(featureOff('filemanager') ? [] : [['manager', 'File Manager', 'folder-open']]), ...(featureOff('ftp') ? [] : [['ftp', 'File Transfer Accounts', 'server']]), ['disk', 'Disk Usage', 'hard-drive'], ...(featureOff('backups') ? [] : [['backups', 'Backups', 'archive']]), ...(featureOff('git') ? [] : [['git', 'Git™', 'git-branch']])], tab)
    + '<div data-tab></div>';
  const box = $('[data-tab]', el);
  if (tab === 'manager') { box.className = 'tab-fm'; return filesV.render(box, { base: '/api/u/files', label: 'Home', path: q.path }); }
  if (tab === 'ftp') return embed(box, advV.ftp);
  if (tab === 'disk') return embed(box, advV.diskUsage);
  if (tab === 'git') return embed(box, softV.git);
  if (tab === 'backups') {
    if (q.run) { history.replaceState(null, '', '#/files?tab=backups'); const r = await POST(U('/backups')); watchJob(r.jobId, { title: 'Creating a full backup', onDone: () => filesHub(el, { tab: 'backups' }) }); }
    return embed(box, advV.backups);
  }
}

// =====================================================================================
// DATABASES
// =====================================================================================
export async function databasesHub(el, q = {}) {
  const tab = q.tab || 'databases';
  const d = await GET(U('/databases'));
  const s = state.me.summary;
  const total = d.databases.reduce((t, x) => t + (x.size || 0), 0);
  el.innerHTML = mHead({ title: 'Databases', sub: 'Create and manage MySQL® / MariaDB databases, users and remote access',
    acts: featureOff('phpmyadmin') ? '' : `<button class="btn light" data-pma>${icon('table-2', 'sm')} phpMyAdmin</button>` })
    + `<div class="m-grid auto">
      ${stat({ ic: 'database', label: 'Databases', value: d.databases.length, sub: s.dbs.max ? `of ${s.dbs.max} allowed` : 'No limit', bar: s.dbs.max ? mBar(s.dbs.used, s.dbs.max) : '' })}
      ${stat({ ic: 'users', tone: 't-info', label: 'Database Users', value: d.users.length, sub: `Prefix ${esc(d.prefix)}`, href: '#/databases?tab=users' })}
      ${stat({ ic: 'hard-drive', tone: 't-gray', label: 'Total Size', value: fmtBytes(total), sub: 'Counts toward disk usage' })}
      ${stat({ ic: 'network', tone: 't-purple', label: 'Remote Access', value: d.remoteHosts.length, sub: d.remoteHosts.length ? 'Hosts allowed' : 'Local only', href: '#/databases?tab=remote' })}
    </div><div style="height:18px"></div>`
    + tabsHtml('#/databases', [['databases', 'Databases', 'database', d.databases.length], ['users', 'Users', 'users', d.users.length], ['remote', 'Remote Access', 'network'], ['wizard', 'Database Wizard', 'wand-sparkles']], tab)
    + '<div data-tab></div>';
  const pma = $('[data-pma]', el); if (pma) pma.onclick = () => openPma();
  const box = $('[data-tab]', el);
  const reload = () => databasesHub(el, { tab });
  if (tab === 'remote') return embed(box, dbV.remote);
  if (tab === 'wizard') return embed(box, dbV.wizard);
  if (tab === 'users') {
    box.innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><b style="color:var(--m-text)">Database users</b><span class="sp"></span><button class="btn" data-adduser>${icon('user-plus', 'sm')} Add User</button></div>
      <table class="m-table"><thead><tr><th>User</th><th>Databases</th><th class="r"></th></tr></thead><tbody>${d.users.length ? d.users.map((u) => `<tr><td><div class="m-dom">${chip('user-round', 't-info', 'sq')}<span class="nm mono">${esc(u.name)}</span></div></td><td>${u.databases.map((x) => `<span class="m-tag">${esc(x)}</span>`).join('') || '<span class="muted">No access</span>'}</td>
        <td class="r"><button class="m-manage" data-pw="${esc(u.name)}">${icon('key-round')} Password</button> <button class="btn xs link danger" data-deluser="${esc(u.name)}">Delete</button></td></tr>`).join('') : '<tr><td colspan="3" class="empty">No database users yet.</td></tr>'}</tbody></table></div>`;
    $('[data-adduser]', box).onclick = () => formModal({ title: 'Add database user', fields: [{ name: 'name', label: 'Username', required: true, prefix: d.prefix }, { name: 'password', label: 'Password', type: 'password', required: true }], submit: 'Create User',
      onSubmit: async (v) => { await POST(U('/dbusers'), v); toast('User created'); reload(); } });
    box.onclick = async (e) => {
      const pw = e.target.closest('[data-pw]');
      if (pw) formModal({ title: `Change password for ${pw.dataset.pw}`, fields: [{ name: 'password', label: 'New password', type: 'password', required: true }], submit: 'Change Password', onSubmit: async (v) => { await PUT(U(`/dbusers/${encodeURIComponent(pw.dataset.pw)}/password`), v); toast('Password changed'); } });
      const du = e.target.closest('[data-deluser]');
      if (du && await confirmBox(`Delete the database user <b>${esc(du.dataset.deluser)}</b>?`, { danger: true, ok: 'Delete User' })) { await DEL(U(`/dbusers/${encodeURIComponent(du.dataset.deluser)}`)); reload(); }
    };
    return;
  }
  // Databases list
  box.innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><div class="m-filter">${icon('search')}<input placeholder="Search databases…" data-q></div><span class="sp"></span><button class="btn" data-new>${icon('plus', 'sm')} Create Database</button></div>
    <table class="m-table"><thead><tr><th>Database</th><th>Size</th><th>Users</th><th class="r"></th></tr></thead><tbody data-tb></tbody></table></div>`;
  const draw = (qq = '') => {
    const list = d.databases.filter((x) => !qq || x.name.includes(qq));
    $('[data-tb]', box).innerHTML = list.length ? list.map((x) => `<tr><td><div class="m-dom">${chip('database', '', 'sq')}<a class="nm mono" href="#/databases/${encodeURIComponent(x.name)}">${esc(x.name)}</a></div></td><td>${fmtBytes(x.size)}</td><td>${x.users.map((u) => `<span class="m-tag">${esc(u)}</span>`).join('') || '<span class="muted">No users</span>'}</td>
      <td class="r">${featureOff('phpmyadmin') ? '' : `<button class="m-manage" data-pma2>${icon('table-2')} phpMyAdmin</button> `}<a class="m-manage" href="#/databases/${encodeURIComponent(x.name)}">${icon('settings')} Manage</a></td></tr>`).join('')
      : `<tr><td colspan="4">${d.databases.length ? '<div class="m-empty">No databases match.</div>' : emptyState('database-zap', 'No databases yet', 'Most apps — WordPress, Laravel, Node — need a database. Create one in seconds.')}</td></tr>`;
  };
  $('[data-q]', box).oninput = (e) => draw(e.target.value.trim());
  box.onclick = (e) => { if (e.target.closest('[data-pma2]')) openPma(); };
  const create = () => {
    const body = document.createElement('form'); body.className = 'form';
    body.innerHTML = fieldHtml({ name: 'name', label: 'Database name', required: true, prefix: d.prefix, placeholder: 'shop' })
      + `<div class="field"><label class="check"><input type="checkbox" name="withUser" checked> Also create a user for this database</label></div>`
      + fieldHtml({ name: 'user', label: 'Username', prefix: d.prefix, placeholder: 'shop', showIf: { withUser: true } }) + fieldHtml({ name: 'password', label: 'Password', type: 'password', showIf: { withUser: true } })
      + `<div class="field" data-show-if='{"withUser":true}'><label>Privileges</label><div class="m-opts" style="grid-template-columns:1fr 1fr"><label class="m-opt on"><input type="radio" name="privs" value="all" checked><div><b>All Privileges</b><small>Full read/write — what most apps need.</small></div></label><label class="m-opt"><input type="radio" name="privs" value="ro"><div><b>Read Only</b><small>SELECT only — for reporting tools.</small></div></label></div></div>`;
    const m = modal({ title: 'Create Database', body, buttons: [{ label: 'Cancel', cls: 'light' }, { label: 'Create Database', onClick: async () => {
      const v = formValues(body);
      if (!v.name.trim()) throw new Error('Enter a database name');
      const r = await POST(U('/databases'), { name: v.name.trim() });
      if (v.withUser) {
        const uname = (v.user || v.name).trim();
        const pass = v.password || genPassword(16);
        const u = await POST(U('/dbusers'), { name: uname, password: pass });
        await POST(U('/dbgrants'), { user: u.name, db: r.name, privileges: v.privs === 'ro' ? ['SELECT'] : ['ALL'] });
        modal({ title: 'Database ready', body: `<p>Use these details in your app’s configuration (for example <span class="mono">wp-config.php</span> or <span class="mono">.env</span>).</p><dl class="m-kv"><dt>Host</dt><dd class="mono">localhost</dd><dt>Database</dt><dd class="mono">${esc(r.name)}</dd><dt>Username</dt><dd class="mono">${esc(u.name)}</dd><dt>Password</dt><dd class="mono"><span class="copy" data-copy="${esc(pass)}">${esc(pass)}</span></dd></dl>`, buttons: [{ label: 'Done' }], onOpen: (mm) => $$('[data-copy]', mm).forEach((c) => (c.onclick = () => copyText(c.dataset.copy))) });
      } else toast(`${r.name} created`);
      reload();
    } }] });
    bindForm(body);
    body.addEventListener('change', (e) => { if (e.target.name === 'privs') $$('.m-opt', body).forEach((x) => x.classList.toggle('on', $('input', x).checked)); });
    return m;
  };
  $('[data-new]', box).onclick = create;
  draw();
  if (q.new) create();
}

export async function databaseDetail(el, { name, tab = 'users' }) {
  const d = await GET(U('/databases'));
  const x = d.databases.find((y) => y.name === name);
  if (!x) throw new Error('Database not found');
  el.innerHTML = mHead({ crumbs: `<a href="#/databases">Databases</a> ${icon('chevron-right', 'sm')} <span class="mono">${esc(name)}</span>`, title: name, sub: `${fmtBytes(x.size)} · ${x.users.length} user${x.users.length === 1 ? '' : 's'}`,
    acts: featureOff('phpmyadmin') ? '' : `<button class="btn light" data-pma>${icon('table-2', 'sm')} Open in phpMyAdmin</button>` })
    + tabsHtml(`#/databases/${encodeURIComponent(name)}`, [['users', 'Users', 'users', x.users.length], ['advanced', 'Advanced', 'settings']], tab) + '<div data-tab></div>';
  const pma = $('[data-pma]', el); if (pma) pma.onclick = () => openPma();
  const box = $('[data-tab]', el);
  const reload = () => databaseDetail(el, { name, tab });
  if (tab === 'users') {
    box.innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><b style="color:var(--m-text)">Users with access</b><span class="sp"></span><button class="btn" data-grant>${icon('user-plus', 'sm')} Add User</button></div>
      <table class="m-table"><thead><tr><th>User</th><th>Privileges</th><th class="r"></th></tr></thead><tbody>${x.users.length ? x.users.map((u) => `<tr><td class="mono">${esc(u)}</td><td data-privs="${esc(u)}"><span class="spin"></span></td><td class="r"><button class="m-manage" data-edit="${esc(u)}">${icon('sliders-horizontal')} Privileges</button> <button class="btn xs link danger" data-revoke="${esc(u)}">Revoke All Access</button></td></tr>`).join('') : '<tr><td colspan="3" class="empty">No users can access this database yet.</td></tr>'}</tbody></table></div>`;
    for (const u of x.users) GET(U(`/dbgrants?user=${encodeURIComponent(u)}&db=${encodeURIComponent(name)}`)).then((r) => { const c = $(`[data-privs="${CSS.escape(u)}"]`, box); if (c) c.innerHTML = (r.privileges || []).length >= d.privileges.length ? '<span class="m-tag ok">All Privileges</span>' : (r.privileges || []).map((p) => `<span class="m-tag">${esc(p)}</span>`).join('') || '<span class="muted">None</span>'; }).catch(() => {});
    const privModal = (user, current = []) => {
      const body = document.createElement('form'); body.className = 'form';
      body.innerHTML = `${user ? '' : `<div class="field"><label>User</label><select name="user">${d.users.map((u) => `<option>${esc(u.name)}</option>`).join('')}</select><div class="help">Create users in Databases → Users.</div></div>`}
        <div class="btn-row"><button type="button" class="btn light sm" data-all>All Privileges</button><button type="button" class="btn light sm" data-ro>Read Only</button></div>
        <div class="priv-grid">${d.privileges.map((p) => `<label class="check"><input type="checkbox" name="p_${p}" ${!current.length || current.includes(p) ? 'checked' : ''}> ${esc(p)}</label>`).join('')}</div>`;
      const m = modal({ title: user ? `Privileges for ${user}` : 'Add a user to this database', size: 'lg', body, buttons: [{ label: 'Cancel', cls: 'light' }, { label: 'Save Privileges', onClick: async () => {
        const v = formValues(body);
        const privs = d.privileges.filter((p) => v[`p_${p}`]);
        await POST(U('/dbgrants'), { user: user || v.user, db: name, privileges: privs.length === d.privileges.length ? ['ALL'] : privs });
        toast('Privileges saved'); reload();
      } }] });
      $('[data-all]', body).onclick = () => $$('[type=checkbox]', body).forEach((c) => (c.checked = true));
      $('[data-ro]', body).onclick = () => $$('[type=checkbox]', body).forEach((c) => (c.checked = c.name === 'p_SELECT'));
      return m;
    };
    $('[data-grant]', box).onclick = () => (d.users.length ? privModal(null) : toast('Create a database user first (Databases → Users).', 'error'));
    box.onclick = async (e) => {
      const ed = e.target.closest('[data-edit]');
      if (ed) { const r = await GET(U(`/dbgrants?user=${encodeURIComponent(ed.dataset.edit)}&db=${encodeURIComponent(name)}`)); privModal(ed.dataset.edit, r.privileges || []); }
      const rv = e.target.closest('[data-revoke]');
      if (rv && await confirmBox(`Remove all of <b>${esc(rv.dataset.revoke)}</b>’s access to ${esc(name)}?`, { danger: true, ok: 'Revoke Access' })) { await POST(U('/dbgrants/revoke'), { user: rv.dataset.revoke, db: name }); reload(); }
    };
    return;
  }
  box.innerHTML = `<div class="m-card"><div class="mc-h"><h3>Connection details</h3></div><div class="mc-b"><dl class="m-kv"><dt>Host</dt><dd class="mono">localhost</dd><dt>Database</dt><dd class="mono">${esc(name)}</dd><dt>Port</dt><dd>3306</dd><dt>Size</dt><dd>${fmtBytes(x.size)}</dd></dl></div></div>
    <div class="m-card" style="margin-top:16px;border-color:color-mix(in srgb,var(--m-danger) 40%,var(--m-line))"><div class="mc-h"><h3 style="color:var(--m-danger)">${icon('triangle-alert', 'sm')} Danger Zone</h3></div><div class="mc-b" style="display:flex;gap:16px;align-items:center;flex-wrap:wrap"><div style="flex:1"><b style="color:var(--m-text)">Delete this database</b><div class="muted small">All tables and data are permanently deleted. Download a backup first if you might need it.</div></div><button class="btn danger" data-drop>${icon('trash-2', 'sm')} Delete Database</button></div></div>`;
  $('[data-drop]', box).onclick = async () => { if (await confirmBox(`Permanently delete <b>${esc(name)}</b> and all of its data?`, { danger: true, ok: 'Delete Database', typeToConfirm: name })) { await DEL(U(`/databases/${encodeURIComponent(name)}`)); toast('Database deleted'); location.hash = '#/databases'; } };
}

// =====================================================================================
// SECURITY
// =====================================================================================
function gauge(score) {
  const r = 40, c = 2 * Math.PI * r, color = score >= 80 ? 'var(--m-teal)' : score >= 60 ? 'var(--m-ok)' : score >= 40 ? 'var(--m-warn)' : 'var(--m-danger)';
  return `<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--m-input)" stroke-width="9"/><circle cx="50" cy="50" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(score / 100) * c} ${c}" transform="rotate(-90 50 50)"/><text x="50" y="57" text-anchor="middle" font-size="22" font-weight="700" fill="var(--m-text)" font-family="inherit">${score}</text></svg>`;
}
export async function securityHub(el, q = {}) {
  const tab = q.tab || 'ssl';
  const o = await GET(U('/overview'));
  const sec = o.security;
  const unsecured = o.sites.filter((x) => !x.ssl).length;
  const httpsMissing = o.sites.filter((x) => x.ssl && !x.force_https).length;
  const pwAge = o.pwAge;
  el.innerHTML = mHead({ title: 'Security', sub: 'SSL certificates, access control and developer access' })
    + `<div class="m-grid auto" style="grid-template-columns:repeat(auto-fill,minmax(160px,1fr))">
      <div class="m-stat m-score">${gauge(sec.score)}<div class="lbl">${esc(sec.label)}</div><small>Security Score</small></div>
      ${stat({ ic: 'shield-check', tone: unsecured ? 't-warn' : 't-ok', label: 'SSL Status', value: unsecured ? `${unsecured} not secured` : 'All Sites Secured', sub: unsecured ? 'Some sites show “Not secure”' : 'All your websites are protected', bar: mBar(sec.secured, sec.total || 1, { tone: unsecured ? 'warn' : 'teal' }), link: `<a href="#/security?tab=ssl">Manage SSL</a>`, cls: unsecured ? 'caution' : '' })}
      ${stat({ ic: 'ban', tone: 't-info', label: 'IP Blocker', value: o.counts.ipBlocks ? `${o.counts.ipBlocks} rule${o.counts.ipBlocks > 1 ? 's' : ''}` : 'No blocks', sub: 'Deny abusive visitors', link: `<a href="#/security?tab=protection">Configure</a>` })}
      ${stat({ ic: 'fingerprint', tone: o.twoFA ? 't-ok' : 't-danger', label: 'Two-Step Verification', value: o.twoFA ? 'Enabled' : 'Disabled', sub: o.twoFA ? 'Login is protected' : 'Account at risk', link: `<a href="#/2fa">${o.twoFA ? 'Manage' : 'Enable Now'}</a>`, cls: o.twoFA ? '' : 'alert' })}
      ${stat({ ic: 'key-round', tone: pwAge !== null && pwAge > 180 ? 't-warn' : 't-ok', label: 'Password Security', value: pwAge === null ? 'Unknown' : pwAge > 180 ? 'Aging' : 'Fresh', sub: pwAge === null ? '' : `Password ${pwAge} day${pwAge === 1 ? '' : 's'} old`, bar: pwAge !== null ? mBar(Math.min(pwAge, 365), 365, { tone: pwAge > 180 ? 'warn' : 'teal' }) : '', link: '<a href="#/password">Change Password</a>', cls: pwAge > 180 ? 'caution' : '' })}
      ${stat({ ic: 'lock', tone: !sec.secured ? 't-gray' : httpsMissing ? 't-warn' : 't-ok', label: 'HTTPS Redirect', value: !sec.secured ? 'Not available' : httpsMissing ? `${httpsMissing} not redirected` : 'All Redirected', sub: !sec.secured ? 'Secure a site with SSL first' : httpsMissing ? 'Visitors can still use HTTP' : 'All secured domains redirect to HTTPS', link: '<a href="#/security?tab=ssl">Manage</a>' })}
    </div>
    ${o.actions.filter((a) => /SSL|DNS|Expir/i.test(a.badge)).length ? label('Action required') + `<div class="m-grid c3">${o.actions.filter((a) => /SSL|DNS|Expir/i.test(a.badge)).slice(0, 3).map((a, i) => `<div class="m-card m-actreq ${a.level === 'danger' ? 'danger' : ''}"><div class="ah">${chip('triangle-alert', a.level === 'danger' ? 't-danger' : 't-warn')}<span class="m-pill">${esc(a.badge)}</span></div><b>${esc(a.title)}</b><p>${esc(a.text)}</p><div class="fix">${a.fix.href ? `<a class="m-fix" href="${a.fix.href}">${esc(a.fix.label)} ${icon('arrow-right', 'sm')}</a>` : `<button class="m-fix" data-issue="${a.fix.id}">${esc(a.fix.label)} ${icon('arrow-right', 'sm')}</button>`}</div></div>`).join('')}</div>` : ''}
    <div style="height:18px"></div>`
    + tabsHtml('#/security', [['ssl', 'SSL Certificates', 'shield-check'], ['protection', 'Protection', 'shield'], ['advanced', 'Advanced', 'settings']], tab) + '<div data-tab></div>';
  const box = $('[data-tab]', el);
  el.addEventListener('click', async (e) => { const b = e.target.closest('[data-issue]'); if (b) { const r = await POST(U(`/ssl/${b.dataset.issue}/issue`), { force: true }); watchJob(r.jobId, { title: 'Issuing SSL certificate', onDone: () => securityHub(el, { tab }) }); } });
  const autossl = async () => { const r = await POST(U('/ssl/autossl')); if (!r.count) return toast('Every domain already has a valid certificate'); toast(`AutoSSL started for ${r.count} domain${r.count > 1 ? 's' : ''}`); watchJob(r.jobs[0], { title: 'Running AutoSSL', onDone: () => securityHub(el, { tab: 'ssl' }) }); };
  if (tab === 'ssl') {
    const counts = { valid: 0, expiring: 0, none: 0, failed: 0 };
    o.sites.forEach((x) => { if (x.sslState === 'valid') counts.valid++; else if (x.sslState === 'expiring') counts.expiring++; else if (x.sslState === 'error' || x.sslState === 'expired') counts.failed++; else counts.none++; });
    box.innerHTML = `<div class="m-card pad" style="display:flex;align-items:center;gap:12px;margin-bottom:14px">${icon('refresh-cw', 'sm')}<span>Automatic SSL</span><span class="m-tag ok">Active</span><span class="muted small">Free Let’s Encrypt certificates are issued and renewed automatically.</span><span style="flex:1"></span><button class="btn" data-autossl>${icon('refresh-cw', 'sm')} Renew SSL automatically</button></div>
      <div class="m-tablecard" data-tc><div class="m-toolbar"><div class="m-filter">${icon('search')}<input placeholder="Filter domains…" data-q></div><span class="sp"></span><span class="muted small">${o.sites.length} domains</span></div>
      <div class="m-chips">${[['all', 'All', o.sites.length], ['valid', 'Valid', counts.valid], ['expiring', 'Expiring Soon', counts.expiring], ['none', 'No Certificate', counts.none], ['failed', 'Failed / Expired', counts.failed]].map(([k, l, n]) => `<button class="m-chip ${k === 'all' ? 'on' : ''}" data-chip="${k}">${l} <span class="n">${n}</span></button>`).join('')}</div>
      <div class="table-wrap"><table class="m-table"><thead><tr><th>Domain</th><th>Type</th><th>Issuer</th><th>Expires</th><th>HTTPS Redirect</th><th class="r"></th></tr></thead><tbody data-tb></tbody></table></div></div>`;
    const st = { q: '', chip: 'all' };
    const draw = () => {
      const list = o.sites.filter((x) => (!st.q || x.domain.includes(st.q)) && (st.chip === 'all' || (st.chip === 'failed' ? ['error', 'expired'].includes(x.sslState) : x.sslState === st.chip)));
      $('[data-tb]', box).innerHTML = list.length ? list.map((x) => `<tr><td><div class="m-dom">${icon(x.ssl ? 'shield-check' : 'shield-alert', 'sm')}<span class="nm" style="font-size:13.5px">${esc(x.domain)}</span></div></td>
        <td>${x.ssl ? `<span class="m-tag ok">${x.ssl_source === 'custom' ? 'Custom' : 'Domain Validated'}</span>` : sslCell(x)}</td><td>${x.ssl ? (x.ssl_source === 'custom' ? 'Custom CA' : 'Let’s Encrypt') : '—'}</td><td>${x.ssl_expires ? esc(String(x.ssl_expires).slice(0, 10)) : '—'}</td>
        <td><label class="switch" title="${x.ssl ? '' : 'Install a certificate first'}"><input type="checkbox" data-https="${x.id}" ${x.force_https ? 'checked' : ''} ${x.ssl ? '' : 'disabled'}><i></i></label></td>
        <td class="r">${x.ssl ? '' : `<button class="m-manage" data-issue="${x.id}">${icon('shield-check')} Issue</button> `}<a class="m-manage" href="#/websites/${x.id}?tab=ssl">${icon('settings')} Manage</a></td></tr>`).join('') : '<tr><td colspan="6" class="empty">No domains in this view.</td></tr>';
    };
    $('[data-q]', box).oninput = (e) => { st.q = e.target.value.trim().toLowerCase(); draw(); };
    $('[data-tc]', box).addEventListener('click', (e) => { const c = e.target.closest('[data-chip]'); if (c) { $$('[data-chip]', box).forEach((x) => x.classList.toggle('on', x === c)); st.chip = c.dataset.chip; draw(); } });
    box.addEventListener('change', async (e) => { const t = e.target.closest('[data-https]'); if (!t) return; try { await PUT(U(`/domains/${t.dataset.https}`), { forceHttps: t.checked }); toast(t.checked ? 'HTTPS redirect on' : 'HTTPS redirect off'); } catch (err) { toastErr(err); t.checked = !t.checked; } });
    $('[data-autossl]', box).onclick = autossl;
    draw();
    if (q.autossl) { history.replaceState(null, '', '#/security?tab=ssl'); autossl(); }
    return;
  }
  if (tab === 'protection') {
    box.innerHTML = `<div class="m-card"><div class="mc-h"><h3>${icon('ban', 'sm')} IP Blocker</h3></div><div class="mc-b" data-a></div></div>
      <div class="m-card"><div class="mc-h"><h3>${icon('link-2-off', 'sm')} Hotlink Protection</h3></div><div class="mc-b" data-b></div></div>
      <div class="m-card"><div class="mc-h"><h3>${icon('lock', 'sm')} Directory Privacy</h3></div><div class="mc-b" data-c></div></div>`;
    await Promise.all([embed($('[data-a]', box), secV.ipBlocker), embed($('[data-b]', box), webV.hotlink), embed($('[data-c]', box), secV.privacy)]);
    return;
  }
  // Advanced
  box.innerHTML = `${featureOff('ssh') ? '' : `<div class="m-card"><div class="mc-h"><h3>${icon('key-round', 'sm')} SSH Access &amp; Keys</h3></div><div class="mc-b" data-ssh></div></div>`}
    ${featureOff('api') ? '' : `<div class="m-card"><div class="mc-h"><h3>${icon('key-square', 'sm')} API Tokens</h3></div><div class="mc-b" data-tok></div></div>`}
    <div class="m-card"><div class="mc-h"><h3>${icon('fingerprint', 'sm')} Two-Step Verification</h3></div><div class="mc-b" style="display:flex;align-items:center;gap:14px"><span class="m-status ${o.twoFA ? 'ok' : 'danger'}">${o.twoFA ? 'Enabled' : 'Disabled'}</span><span class="muted small" style="flex:1">Require a code from an authenticator app when you log in.</span><a class="btn ${o.twoFA ? 'light' : ''}" href="#/2fa">${o.twoFA ? 'Manage' : 'Set Up'}</a></div></div>`;
  if (!featureOff('ssh')) embed($('[data-ssh]', box), secV.ssh);
  if (!featureOff('api')) tokensPanel($('[data-tok]', box));
}

export async function tokensPanel(box) {
  const rows = await GET(U('/tokens'));
  box.innerHTML = `<p class="muted" style="margin-top:0">Tokens let scripts and tools manage this account through the API (send <span class="mono">Authorization: Bearer &lt;token&gt;</span> to <span class="mono">${esc(location.origin)}/api/u/…</span>).</p>
    <div class="btn-row" style="margin-bottom:12px"><button class="btn" data-new>${icon('plus', 'sm')} Create Token</button></div>
    <div class="table-wrap"><table class="m-table"><thead><tr><th>Name</th><th>Created</th><th>Last used</th><th>Expires</th><th class="r"></th></tr></thead><tbody>${rows.length ? rows.map((t) => `<tr><td><b>${esc(t.name)}</b></td><td>${fmtDate(t.created_at)}</td><td>${t.last_used_at ? fmtDate(t.last_used_at) : 'Never'}</td><td>${t.expires_at ? fmtDate(t.expires_at) : 'Never'}</td><td class="r"><button class="btn xs link danger" data-del="${t.id}" data-name="${esc(t.name)}">Revoke</button></td></tr>`).join('') : '<tr><td colspan="5" class="empty">No API tokens.</td></tr>'}</tbody></table></div>`;
  $('[data-new]', box).onclick = () => formModal({ title: 'Create API token', fields: [{ name: 'name', label: 'Token name', required: true, placeholder: 'Deploy script' }, { name: 'expiresDays', label: 'Expires', type: 'select', options: [{ value: 0, label: 'Never' }, { value: 30, label: 'In 30 days' }, { value: 90, label: 'In 90 days' }, { value: 365, label: 'In 1 year' }] }], submit: 'Create Token',
    onSubmit: async (v) => { const r = await POST(U('/tokens'), v); modal({ title: 'Token created', body: `<p>Copy this token now — it won’t be shown again.</p><pre class="log" style="white-space:pre-wrap;word-break:break-all">${esc(r.token)}</pre><p class="small muted">Example: <span class="mono">curl -H "Authorization: Bearer ${esc(r.token.slice(0, 6))}…" ${esc(location.origin)}/api/u/summary</span></p>`, buttons: [{ label: 'Copy Token', onClick: () => { copyText(r.token); return false; } }, { label: 'Done', cls: 'light' }] }); tokensPanel(box); } });
  box.onclick = async (e) => { const b = e.target.closest('[data-del]'); if (b && await confirmBox(`Revoke the token <b>${esc(b.dataset.name)}</b>? Scripts using it will stop working.`, { danger: true, ok: 'Revoke' })) { await DEL(U(`/tokens/${b.dataset.del}`)); tokensPanel(box); } };
}

// =====================================================================================
// PERFORMANCE
// =====================================================================================
function sparkBars(days) {
  if (!days.length) return '<div class="muted small" style="padding:20px 0">No traffic recorded yet.</div>';
  const map = new Map(days.map((d) => [d.day, d.hits]));
  const out = []; for (let i = 29; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10); out.push([d, map.get(d) || 0]); }
  const max = Math.max(1, ...out.map((x) => x[1]));
  return `<svg viewBox="0 0 300 70" preserveAspectRatio="none" style="width:100%;height:90px;display:block">${out.map(([d, h], i) => `<rect x="${i * 10 + 1}" y="${68 - (h / max) * 64}" width="8" height="${Math.max(1, (h / max) * 64)}" rx="2" fill="var(--accent)" opacity="${h ? 0.85 : 0.18}"><title>${d}: ${h} hits</title></rect>`).join('')}</svg>
    <div class="muted small" style="display:flex;justify-content:space-between"><span>${out[0][0]}</span><span>Daily page hits · last 30 days</span><span>${out[29][0]}</span></div>`;
}
export async function performanceHub(el, q = {}) {
  const tab = q.tab || 'sites';
  const [t, res] = await Promise.all([GET(U('/insights/traffic')), GET(U('/resources')).catch(() => null)]);
  const s = state.me.summary = (res && res.summary) || state.me.summary;
  const errs = await GET(U('/insights/errors?limit=300')).catch(() => ({ errors: [], last24h: 0 }));
  const cpu = res ? res.processes.reduce((a, p) => a + p.cpu, 0) : 0, mem = res ? res.processes.reduce((a, p) => a + p.rss, 0) : 0;
  const bwPct = pctOf(s.bandwidth.used, s.bandwidth.max);
  el.innerHTML = mHead({ title: 'Performance', sub: 'Traffic, visitors, errors and resource usage for your websites' })
    + `<div class="m-grid auto">
      ${stat({ ic: 'chart-column', label: 'Bandwidth', value: mb(s.bandwidth.used), sub: s.bandwidth.max ? `of ${mb(s.bandwidth.max)} this month` : 'Unlimited · this month', bar: s.bandwidth.max ? mBar(s.bandwidth.used, s.bandwidth.max) : '', cls: bwPct >= 90 ? 'alert' : bwPct >= 75 ? 'caution' : '' })}
      ${stat({ ic: 'users', tone: 't-info', label: 'Visitors', value: `${t.totals.visitors.toLocaleString()} <small>unique</small>`, sub: `${t.totals.hits.toLocaleString()} hits this month` })}
      ${stat({ ic: 'bug', tone: errs.last24h ? 't-danger' : 't-ok', label: 'Errors', value: errs.last24h, sub: 'in the last 24 hours', href: '#/performance?tab=errors', cls: errs.last24h ? 'caution' : '' })}
      ${stat({ ic: 'cpu', tone: 't-purple', label: 'Resources', value: `${cpu.toFixed(1)}% <small>CPU</small>`, sub: `${fmtBytes(mem)} memory · ${res ? res.processes.length : 0} processes`, href: '#/performance?tab=resources' })}
    </div>
    <div class="m-card pad" style="margin-top:16px">${sparkBars(t.days)}</div><div style="height:18px"></div>`
    + tabsHtml('#/performance', [['sites', 'By Websites', 'globe'], ['errors', 'Recent Errors', 'bug', errs.errors.length], ['visitors', 'Visitor Log', 'users'], ['resources', 'Resource Usage', 'cpu'], ['raw', 'Raw Access', 'file-down']], tab)
    + '<div data-tab></div>';
  const box = $('[data-tab]', el);
  if (tab === 'sites') {
    box.innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><b style="color:var(--m-text)">This month (${esc(t.month)})</b><span class="sp"></span><span class="muted small">Sorted by bandwidth</span></div>
      <table class="m-table"><thead><tr><th>Domain</th><th>Bandwidth</th><th>Visitors</th><th>Page Hits</th><th class="r"></th></tr></thead><tbody>${t.sites.length ? t.sites.map((x) => `<tr><td><div class="m-dom">${chip(x.kind === 'sub' ? 'git-fork' : 'globe', '', 'sq')}<span class="nm">${esc(x.domain)}</span></div></td>
        <td style="min-width:160px">${fmtBytes(x.bytes)}${t.totals.bytes ? mBar(x.bytes, t.totals.bytes, { tone: 'teal' }) : ''}</td><td>${x.visitors.toLocaleString()}</td><td>${x.hits.toLocaleString()}</td><td class="r"><a class="m-manage" href="#/websites/${x.id}">${icon('settings')} Manage</a></td></tr>`).join('') : '<tr><td colspan="5" class="empty">No websites yet.</td></tr>'}</tbody></table></div>`;
    return;
  }
  if (tab === 'errors') {
    box.innerHTML = `<div class="m-tablecard"><div class="m-toolbar"><div class="m-filter">${icon('search')}<input placeholder="Search errors (file name, 404, PHP Fatal…)" data-q></div><span class="sp"></span><span class="muted small">Newest first · last ${errs.errors.length} entries</span></div>
      <table class="m-table"><thead><tr><th style="width:170px">Time</th><th style="width:160px">Source</th><th>Message</th></tr></thead><tbody data-tb></tbody></table></div>
      <div class="notice info" style="margin-top:14px">${icon('info')}<div><b>Tips:</b> 404s for unfamiliar paths are usually bots and can be ignored. For 500 errors, look for a <span class="mono">.htaccess</span> or PHP file name in the message and check it in the File Manager.</div></div>`;
    const draw = (qq = '') => {
      const list = errs.errors.filter((x) => !qq || `${x.message} ${x.domain || ''} ${x.level}`.toLowerCase().includes(qq));
      $('[data-tb]', box).innerHTML = list.length ? list.map((x) => `<tr><td class="small nowrap">${fmtDate(x.time)}</td><td><span class="m-tag ${x.source === 'php' ? 'info' : 'acc'}">${x.source === 'php' ? 'PHP' : 'Web'}</span> <span class="small">${esc(x.domain || '')}</span><div class="small muted">${esc(x.level)}</div></td><td class="mono small" style="word-break:break-word">${esc(x.message)}</td></tr>`).join('')
        : `<tr><td colspan="3">${errs.errors.length ? '<div class="m-empty">No errors match.</div>' : emptyState('circle-check', 'No recent errors', 'Your websites haven’t logged any errors recently.')}</td></tr>`;
    };
    $('[data-q]', box).oninput = (e) => draw(e.target.value.trim().toLowerCase());
    draw();
    return;
  }
  if (tab === 'visitors') return embed(box, advV.visitors);
  if (tab === 'resources') return embed(box, advV.resources);
  if (tab === 'raw') return embed(box, webV.rawAccess);
}

// =====================================================================================
// PREFERENCES & ALL TOOLS
// =====================================================================================
export async function preferences(el) {
  const ui = state.me.ui || {};
  const mode = prefs().mode || 'light';
  el.innerHTML = mHead({ title: 'Account Preferences', sub: 'Choose how your control panel looks and manage your login' })
    + `${ui.allowSwitch !== false ? `${label('Theme')}<div class="m-opts" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">
      <label class="m-opt ${uiTheme() === 'meridian' ? 'on' : ''}"><input type="radio" name="theme" value="meridian" ${uiTheme() === 'meridian' ? 'checked' : ''}>${chip('layout-dashboard', '', 'lg')}<div><b>Meridian ${uiTheme() === 'meridian' ? '<span class="m-tag ok">Active</span>' : ''}</b><small>The new goal-based layout: hubs, dashboard insights, command palette and dark mode.</small></div></label>
      <label class="m-opt ${uiTheme() === 'classic' ? 'on' : ''}"><input type="radio" name="theme" value="classic" ${uiTheme() === 'classic' ? 'checked' : ''}>${chip('layout-grid', 't-gray', 'lg')}<div><b>Classic</b><small>The familiar cPanel-style tools grid with every tool on one page.</small></div></label></div>` : ''}
    ${label('Display')}<div class="m-opts" style="grid-template-columns:repeat(auto-fill,minmax(200px,1fr))">${[['light', 'sun', 'Light'], ['system', 'monitor', 'Match system'], ['dark', 'moon', 'Dark']].map(([k, ic, l]) => `<label class="m-opt ${mode === k ? 'on' : ''}"><input type="radio" name="mode" value="${k}" ${mode === k ? 'checked' : ''}>${chip(ic, 't-gray', 'lg')}<div><b>${l}</b><small>${k === 'system' ? 'Follows your device setting' : `${l} appearance`}</small></div></label>`).join('')}</div>
    ${label('Login & security')}<div class="m-grid c3">
      <a class="m-stat" href="#/password"><div class="sh">${chip('lock-keyhole')}<span>Password</span></div><div class="ss">Change your panel and FTP/SSH password.</div></a>
      <a class="m-stat" href="#/2fa"><div class="sh">${chip('fingerprint')}<span>Two-Step Verification</span></div><div class="ss">${state.me.user.totp_enabled ? 'Enabled' : 'Add a code from your phone to your login.'}</div></a>
      <a class="m-stat" href="#/contact"><div class="sh">${chip('at-sign')}<span>Contact Information</span></div><div class="ss">${esc(state.me.user.email || 'Where we send notices and password resets.')}</div></a></div>`;
  el.addEventListener('change', async (e) => {
    if (e.target.name === 'theme') { if (e.target.value !== uiTheme()) switchTheme(e.target.value); }
    if (e.target.name === 'mode') { $$('input[name=mode]', el).forEach((i) => i.closest('.m-opt').classList.toggle('on', i.checked)); await savePrefs({ mode: e.target.value }); $$('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === e.target.value)); }
  });
}
export async function allTools(el) { return homeV.render(el); }
