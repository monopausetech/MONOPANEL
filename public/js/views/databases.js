import { openPma } from '../app.js';
import { GET, POST, PUT, DEL, U, esc, icon, $, $$, pageHead, table, onActions, formModal, confirmBox, toast, fmtBytes, modal, fieldHtml, bindForm, formValues, genPassword, copyText } from '../core.js';

export async function databases(el) {
  const d = await GET(U('/databases'));
  const p = d.prefix;
  el.innerHTML = pageHead({ title: 'MySQL® Databases', icon: 'database', color: '#f2994a', intro: 'Create databases and users, then give users privileges on databases. Connect from your apps with host <b class="mono">localhost</b>.',
    actions: `<button class="btn light" data-act="pma">${icon('table-2', 'sm')} phpMyAdmin</button><a class="btn light" href="#/db-wizard">${icon('wand-sparkles', 'sm')} Database Wizard</a>` })
    + `<div class="grid2">
      <div class="card"><header><h2>Create New Database</h2></header><div class="body"><form class="form" data-newdb>
        ${fieldHtml({ name: 'name', label: 'New Database', prefix: p, required: true })}<div><button class="btn">Create Database</button></div></form></div></div>
      <div class="card"><header><h2>Add New User</h2></header><div class="body"><form class="form" data-newuser>
        ${fieldHtml({ name: 'name', label: 'Username', prefix: p, required: true })}${fieldHtml({ name: 'password', label: 'Password', type: 'password', required: true })}<div><button class="btn">Create User</button></div></form></div></div>
    </div>
    <div class="card"><header><h2>Current Databases</h2></header><div class="body flush">${table({ columns: [
      { label: 'Database', render: (x) => `<b class="mono">${esc(x.name)}</b>` }, { label: 'Size', render: (x) => fmtBytes(x.size) },
      { label: 'Privileged Users', render: (x) => x.users.map((u) => `<span class="badge">${esc(u)} <a href="#" data-act="revoke" data-user="${esc(u)}" data-db="${esc(x.name)}" title="Revoke">×</a></span>`).join(' ') || '<span class="muted">none</span>' },
      { label: '', cls: 'actions', render: (x) => `<button class="btn xs link danger" data-act="dropdb" data-name="${esc(x.name)}">Delete</button>` }], rows: d.databases, empty: 'No databases yet.' })}</div></div>
    <div class="card"><header><h2>Add Privileged User to Database</h2></header><div class="body"><form class="form cols" data-grant>
      ${fieldHtml({ name: 'user', label: 'User', type: 'select', options: d.users.map((u) => u.name) })}${fieldHtml({ name: 'db', label: 'Database', type: 'select', options: d.databases.map((x) => x.name) })}
      <div class="full"><button class="btn" ${d.users.length && d.databases.length ? '' : 'disabled'}>Add</button></div></form></div></div>
    <div class="card"><header><h2>Current Users</h2></header><div class="body flush">${table({ columns: [
      { label: 'User', render: (u) => `<b class="mono">${esc(u.name)}</b>` }, { label: 'Databases', render: (u) => u.databases.map(esc).join(', ') || '<span class="muted">none</span>' },
      { label: '', cls: 'actions', render: (u) => `<button class="btn xs light" data-act="pw" data-name="${esc(u.name)}">Change Password</button> <button class="btn xs link danger" data-act="dropuser" data-name="${esc(u.name)}">Delete</button>` }], rows: d.users, empty: 'No database users yet.' })}</div></div>`;
  $$('form', el).forEach(bindForm);
  const reload = () => databases(el);
  $('[data-newdb]', el).onsubmit = async (e) => { e.preventDefault(); try { await POST(U('/databases'), formValues(e.target)); toast('Database created'); reload(); } catch (err) { toast(err.message, 'error'); } };
  $('[data-newuser]', el).onsubmit = async (e) => { e.preventDefault(); try { await POST(U('/dbusers'), formValues(e.target)); toast('User created'); reload(); } catch (err) { toast(err.message, 'error'); } };
  $('[data-grant]', el).onsubmit = (e) => { e.preventDefault(); const v = formValues(e.target); privilegesDialog(d, v.user, v.db, reload); };
  onActions(el, {
    pma: () => openPma(),
    dropdb: async ({ name }) => { if (await confirmBox(`Permanently delete database <b>${esc(name)}</b> and all its data?`, { danger: true, ok: 'Delete Database', typeToConfirm: name })) { await DEL(U(`/databases/${name}`)); toast('Database deleted'); reload(); } },
    dropuser: async ({ name }) => { if (await confirmBox(`Delete database user <b>${esc(name)}</b>?`, { danger: true, ok: 'Delete User' })) { await DEL(U(`/dbusers/${name}`)); reload(); } },
    revoke: async ({ user, db }) => { if (await confirmBox(`Revoke ${esc(user)}’s privileges on ${esc(db)}?`, { ok: 'Revoke' })) { await POST(U('/dbgrants/revoke'), { user, db }); reload(); } },
    pw: ({ name }) => formModal({ title: `Password for ${name}`, fields: [{ name: 'password', label: 'New password', type: 'password', required: true }], submit: 'Change Password',
      onSubmit: async (v) => { await PUT(U(`/dbusers/${name}/password`), v); toast('Password changed'); } }),
  });
}

async function privilegesDialog(d, user, db, done) {
  const cur = (await GET(U(`/dbgrants?user=${encodeURIComponent(user)}&db=${encodeURIComponent(db)}`))).privileges;
  const all = cur.includes('ALL');
  const body = document.createElement('div');
  body.innerHTML = `<p>User <b>${esc(user)}</b> on database <b>${esc(db)}</b></p><label class="check mb"><input type="checkbox" data-all ${all || !cur.length ? 'checked' : ''}> <b>ALL PRIVILEGES</b></label>
    <div class="priv-grid">${d.privileges.map((p) => `<label class="check small"><input type="checkbox" data-p="${p}" ${all || !cur.length || cur.includes(p) ? 'checked' : ''}> ${p}</label>`).join('')}</div>`;
  $('[data-all]', body).onchange = (e) => $$('[data-p]', body).forEach((c) => (c.checked = e.target.checked));
  body.addEventListener('change', (e) => { if (e.target.dataset.p) $('[data-all]', body).checked = $$('[data-p]', body).every((c) => c.checked); });
  modal({ title: 'Manage User Privileges', size: 'lg', body, buttons: [{ label: 'Cancel', cls: 'light' }, { label: 'Make Changes', onClick: async () => {
    const privileges = $('[data-all]', body).checked ? ['ALL'] : $$('[data-p]', body).filter((c) => c.checked).map((c) => c.dataset.p);
    await POST(U('/dbgrants'), { user, db, privileges }); toast('Privileges updated'); done();
  } }] });
}

export async function wizard(el) {
  const d = await GET(U('/databases'));
  let step = 1; const W = {};
  const draw = () => {
    el.innerHTML = pageHead({ title: 'MySQL® Database Wizard', icon: 'wand-sparkles', color: '#f2994a', intro: 'Create a database, a user, and connect them in three steps.' })
      + `<div class="wizard-steps">${['Create a Database', 'Create Database User', 'Add User to Database', 'Done'].map((t, i) => `<div class="${i + 1 === step ? 'on' : i + 1 < step ? 'done' : ''}">Step ${i + 1}: ${t}</div>`).join('')}</div><div class="card"><div class="body" data-step></div></div>`;
    const box = $('[data-step]', el);
    if (step === 1) {
      box.innerHTML = `<form class="form" style="max-width:520px">${fieldHtml({ name: 'name', label: 'New Database', prefix: d.prefix, required: true })}<div><button class="btn">Next Step</button></div></form>`;
      $('form', box).onsubmit = async (e) => { e.preventDefault(); try { W.db = (await POST(U('/databases'), formValues(e.target))).name; step = 2; draw(); } catch (err) { toast(err.message, 'error'); } };
    } else if (step === 2) {
      box.innerHTML = `<form class="form" style="max-width:520px">${fieldHtml({ name: 'name', label: 'Username', prefix: d.prefix, required: true })}${fieldHtml({ name: 'password', label: 'Password', type: 'password', required: true, value: genPassword(16) })}<div><button class="btn">Create User</button></div></form>`;
      bindForm($('form', box));
      $('form', box).onsubmit = async (e) => { e.preventDefault(); const v = formValues(e.target); try { W.user = (await POST(U('/dbusers'), v)).name; W.pw = v.password; step = 3; draw(); } catch (err) { toast(err.message, 'error'); } };
    } else if (step === 3) {
      box.innerHTML = `<p>User <b>${esc(W.user)}</b> → Database <b>${esc(W.db)}</b></p><label class="check mb"><input type="checkbox" checked disabled> ALL PRIVILEGES</label><button class="btn" data-go>Make Changes</button>`;
      $('[data-go]', box).onclick = async () => { try { await POST(U('/dbgrants'), { user: W.user, db: W.db, privileges: ['ALL'] }); step = 4; draw(); } catch (err) { toast(err.message, 'error'); } };
    } else {
      const env = `DB_CONNECTION=mysql\nDB_HOST=127.0.0.1\nDB_PORT=3306\nDB_DATABASE=${W.db}\nDB_USERNAME=${W.user}\nDB_PASSWORD=${W.pw}`;
      box.innerHTML = `<div class="notice ok">${icon('check')} <div>User <b>${esc(W.user)}</b> was added to database <b>${esc(W.db)}</b>.</div></div><p>Laravel <span class="mono">.env</span> settings:</p><pre class="log">${esc(env)}</pre>
        <div class="btn-row mt"><button class="btn light" data-copy>${icon('copy', 'sm')} Copy</button><a class="btn light" href="#/databases">Back to MySQL Databases</a><button class="btn" data-again>Create another</button></div>`;
      $('[data-copy]', box).onclick = () => copyText(env);
      $('[data-again]', box).onclick = () => { step = 1; draw(); };
    }
  };
  draw();
}

export async function remote(el) {
  const d = await GET(U('/databases'));
  el.innerHTML = pageHead({ title: 'Remote MySQL®', icon: 'network', color: '#f2994a', intro: 'Allow external computers to connect to your databases (for example a desktop SQL client or another server). Use <b>%</b> as a wildcard. Your host must have remote MySQL enabled on the server.' })
    + `<div class="card"><header><h2>Add Access Host</h2></header><div class="body"><form class="form" style="max-width:520px" data-add>${fieldHtml({ name: 'host', label: 'Host (IP address, hostname or %)', required: true, placeholder: '203.0.113.10' })}<div><button class="btn">Add Host</button></div></form></div></div>
    <div class="card"><header><h2>Manage Access Hosts</h2></header><div class="body flush">${table({ columns: [{ label: 'Access Host', render: (h) => `<span class="mono">${esc(h.host)}</span>` },
      { label: '', cls: 'actions', render: (h) => `<button class="btn xs link danger" data-act="del" data-id="${h.id}">Delete</button>` }], rows: d.remoteHosts, empty: 'Only localhost can connect.' })}</div></div>`;
  $('[data-add]', el).onsubmit = async (e) => { e.preventDefault(); try { await POST(U('/dbremote'), formValues(e.target)); toast('Host added'); remote(el); } catch (err) { toast(err.message, 'error'); } };
  onActions(el, { del: async ({ id }) => { await DEL(U(`/dbremote/${id}`)); remote(el); } });
}
