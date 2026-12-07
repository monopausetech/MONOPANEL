import { state, GET, POST, PUT, DEL, U, esc, icon, $, pageHead, table, onActions, formModal, confirmBox, toast, fieldHtml, bindForm, formValues, modal } from '../core.js';
import { refreshMe } from '../app.js';

export async function ssh(el) {
  const d = await GET(U('/sshkeys'));
  el.innerHTML = pageHead({ title: 'SSH Access', icon: 'key-round', color: '#2d9cdb', intro: 'Log in to your account over SSH/SFTP with a key. SFTP works with FileZilla, WinSCP or Cyberduck.',
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Import Key</button>` })
    + `<div class="card"><div class="body"><dl class="kv"><dt>Host</dt><dd class="mono">${esc(d.host)}</dd><dt>Port</dt><dd class="mono">22</dd><dt>Username</dt><dd class="mono">${esc(d.user)}</dd>
      <dt>Shell access</dt><dd>${d.shellMode == 2 ? '<span class="badge ok">Full shell</span>' : d.shellMode == 1 ? '<span class="badge ok">Jailed shell</span> <span class="small muted">you see only your own files</span>' : '<span class="badge">Not included in your package</span>'}</dd>
      <dt>Example</dt><dd class="mono">ssh ${esc(d.user)}@${esc(d.host)}</dd></dl></div></div>
    <div class="card"><header><h2>Authorized Public Keys</h2></header><div class="body flush">${table({ columns: [{ label: 'Name', key: 'name' }, { label: 'Key', render: (k) => `<span class="mono small">${esc(k.preview)}…</span>` },
      { label: '', cls: 'actions', render: (k) => `<button class="btn xs link danger" data-act="del" data-id="${k.id}">Delete</button>` }], rows: d.keys, empty: 'No keys yet.' })}</div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Import SSH Key', size: 'lg', fields: [{ name: 'name', label: 'Key name', value: 'laptop' }, { name: 'key', label: 'Public key', type: 'textarea', rows: 5, required: true, placeholder: 'ssh-ed25519 AAAA… you@laptop' }], submit: 'Import',
      onSubmit: async (v) => { await POST(U('/sshkeys'), v); toast('Key added'); ssh(el); } }),
    del: async ({ id }) => { await DEL(U(`/sshkeys/${id}`)); ssh(el); },
  });
}

export async function ipBlocker(el) {
  const rows = await GET(U('/ipblocks'));
  el.innerHTML = pageHead({ title: 'IP Blocker', icon: 'ban', color: '#2d9cdb', intro: 'Block an IP address or range (CIDR, e.g. 203.0.113.0/24) from all of your websites.' })
    + `<div class="card"><header><h2>Add an IP or Range</h2></header><div class="body"><form class="form" style="max-width:520px">${fieldHtml({ name: 'ip', label: 'IP Address or Range', required: true, placeholder: '203.0.113.7' })}<div><button class="btn">Add</button></div></form></div></div>
    <div class="card"><header><h2>Currently-Blocked IP Addresses</h2></header><div class="body flush">${table({ columns: [{ label: 'IP', render: (r) => `<span class="mono">${esc(r.ip)}</span>` }, { label: 'Added', key: 'created_at' },
      { label: '', cls: 'actions', render: (r) => `<button class="btn xs link danger" data-act="del" data-id="${r.id}">Delete</button>` }], rows, empty: 'No blocked IPs.' })}</div></div>`;
  $('form', el).onsubmit = async (e) => { e.preventDefault(); try { await POST(U('/ipblocks'), formValues(e.target)); toast('IP blocked'); ipBlocker(el); } catch (err) { toast(err.message, 'error'); } };
  onActions(el, { del: async ({ id }) => { await DEL(U(`/ipblocks/${id}`)); ipBlocker(el); } });
}

export async function privacy(el) {
  const [rows, domains] = await Promise.all([GET(U('/privacy')), GET(U('/domains'))]);
  el.innerHTML = pageHead({ title: 'Directory Privacy', icon: 'lock', color: '#2d9cdb', intro: 'Password-protect a folder of your website (for example /admin). Visitors must log in with a username and password you create here.',
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Protect a Folder</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Protected URL', render: (p) => `<span class="mono">${esc(p.domain)}${esc(p.path)}</span>` }, { label: 'Name', key: 'label' },
      { label: 'Authorized users', render: (p) => p.users.map((u) => `<span class="badge">${esc(u)} <a href="#" data-act="rmuser" data-id="${p.id}" data-u="${esc(u)}">×</a></span>`).join(' ') || '<span class="muted">none — add a user</span>' },
      { label: '', cls: 'actions', render: (p) => `<button class="btn xs light" data-act="adduser" data-id="${p.id}">${icon('user-plus', 'sm')} Add User</button> <button class="btn xs link danger" data-act="del" data-id="${p.id}">Remove</button>` }], rows, empty: 'No protected folders.' })}</div></div>`;
  onActions(el, {
    add: () => formModal({ title: 'Protect a Folder', fields: [
      { name: 'domainId', label: 'Domain', type: 'select', options: domains.filter((d) => d.kind !== 'alias').map((d) => ({ value: d.id, label: d.domain })) },
      { name: 'path', label: 'URL path', required: true, placeholder: '/admin' }, { name: 'label', label: 'Name shown in the login prompt', value: 'Restricted Area' }], submit: 'Save',
    onSubmit: async (v) => { const r = await POST(U('/privacy'), v); toast('Folder protected — now add a user'); privacy(el); } }),
    adduser: ({ id }) => formModal({ title: 'Add Authorized User', fields: [{ name: 'username', label: 'Username', required: true }, { name: 'password', label: 'Password', type: 'password', required: true }], submit: 'Save',
      onSubmit: async (v) => { await POST(U(`/privacy/${id}/users`), v); toast('User saved'); privacy(el); } }),
    rmuser: async ({ id, u }) => { await DEL(U(`/privacy/${id}/users/${encodeURIComponent(u)}`)); privacy(el); },
    del: async ({ id }) => { if (await confirmBox('Remove password protection from this folder?', { ok: 'Remove' })) { await DEL(U(`/privacy/${id}`)); privacy(el); } },
  });
}

export async function twofa(el) {
  await refreshMe();
  const on = !!state.me.user.totp_enabled;
  el.innerHTML = pageHead({ title: 'Two-Factor Authentication', icon: 'fingerprint', color: '#2d9cdb', intro: 'Protect your login with a 6-digit code from Google Authenticator, Microsoft Authenticator, Authy or 1Password.' })
    + `<div class="card"><div class="body">${on ? `<div class="notice ok">${icon('shield-check')} <div>Two-factor authentication is <b>enabled</b>.</div></div><button class="btn danger" data-act="off">Disable Two-Factor Authentication</button>`
      : `<div class="notice warn">${icon('triangle-alert')} <div>Two-factor authentication is <b>not enabled</b>.</div></div><button class="btn" data-act="setup">${icon('fingerprint', 'sm')} Set Up Two-Factor Authentication</button>`}</div></div>`;
  onActions(el, {
    setup: async () => {
      const s = await POST('/api/me/2fa/setup');
      const m = modal({ title: 'Set up two-factor authentication', body: `<ol style="padding-left:18px"><li>Scan this QR code with your authenticator app:</li></ol><div style="text-align:center">${s.svg}</div>
        <p class="small muted">Or enter this key manually: <b class="mono">${esc(s.secret.match(/.{1,4}/g).join(' '))}</b></p><ol start="2" style="padding-left:18px"><li>Enter the 6-digit code it shows:</li></ol>
        <div class="field"><input type="text" class="input" data-code inputmode="numeric" maxlength="6" placeholder="123456" style="max-width:180px;font-size:18px;letter-spacing:3px"></div>`,
      buttons: [{ label: 'Cancel', cls: 'light' }, { label: 'Configure Two-Factor Authentication', onClick: async ({ el: mel }) => { await POST('/api/me/2fa/enable', { secret: s.secret, code: $('[data-code]', mel).value }); toast('Two-factor authentication enabled'); twofa(el); } }] });
      return m;
    },
    off: () => formModal({ title: 'Disable Two-Factor Authentication', fields: [{ name: 'password', label: 'Confirm with your password', type: 'password', generate: false, required: true }], submit: 'Disable', danger: true,
      onSubmit: async (v) => { await POST('/api/me/2fa/disable', v); toast('Two-factor authentication disabled'); twofa(el); } }),
  });
}

export async function password(el) {
  const imp = !!state.me.impersonator;
  el.innerHTML = pageHead({ title: 'Password & Security', icon: 'lock-keyhole', color: '#6b7280', intro: state.me.user.role === 'user' ? 'Changing your password also changes your SSH/SFTP and main FTP password.' : 'Change the password for your administrator login.' })
    + `<div class="card"><div class="body"><form class="form" style="max-width:520px">${imp ? '' : fieldHtml({ name: 'current', label: 'Old Password', type: 'password', generate: false, required: true })}
      ${fieldHtml({ name: 'password', label: 'New Password', type: 'password', required: true })}<div><button class="btn">Change your password now!</button></div></form>
      <p class="small muted mt"><a href="#/2fa">${icon('fingerprint', 'sm')} Two-factor authentication</a></p></div></div>`;
  const f = $('form', el); bindForm(f);
  f.onsubmit = async (e) => { e.preventDefault(); try { await POST('/api/me/password', formValues(f)); toast('Password changed'); f.reset(); } catch (err) { toast(err.message, 'error'); } };
}

export async function contact(el) {
  await refreshMe();
  el.innerHTML = pageHead({ title: 'Contact Information', icon: 'at-sign', color: '#6b7280', intro: 'Where we send notices about your account (quota warnings, SSL problems, backup reports).' })
    + `<div class="card"><div class="body"><form class="form" style="max-width:520px">${fieldHtml({ name: 'email', label: 'Contact email address', type: 'email', value: state.me.user.email || '' })}<div><button class="btn">Save</button></div></form></div></div>`;
  $('form', el).onsubmit = async (e) => { e.preventDefault(); try { await PUT('/api/me/contact', formValues(e.target)); toast('Saved'); } catch (err) { toast(err.message, 'error'); } };
}
