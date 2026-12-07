// Email extras: Spam Filters, Autoresponders, Email Filters, Track Delivery.
import { GET, POST, PUT, DEL, U, esc, icon, $, pageHead, table, onActions, formModal, confirmBox, toast, fmtDate, fieldHtml, bindForm, formValues } from '../core.js';

export async function spam(el) {
  const s = await GET(U('/spam'));
  el.innerHTML = pageHead({ title: 'Spam Filters', icon: 'shield-ban', color: '#eb5757', intro: 'Incoming mail is scored by the spam filter. Choose how strict it is and what happens to spam. Lower scores catch more spam (and more false positives).' })
    + (s.available ? '' : `<div class="notice warn">${icon('triangle-alert')} <div>Spam filtering is not enabled on this server.</div></div>`)
    + `<div class="card"><header><h2>Settings</h2></header><div class="body"><form class="form" style="max-width:640px">
      <label class="check"><span class="switch"><input type="checkbox" name="enabled" ${s.enabled ? 'checked' : ''}><i></i></span> <b>Process New Emails and Mark them as Spam</b></label>
      ${fieldHtml({ name: 'score', label: 'Spam Threshold Score', type: 'number', value: s.score, help: 'Default 6. Try 4–5 for stricter filtering, 8+ if real mail is marked as spam.' })}
      <label class="check"><span class="switch"><input type="checkbox" name="move" ${s.move ? 'checked' : ''}><i></i></span> Move New Spam to a Separate Folder (“Junk”). If off, spam stays in the inbox with “***SPAM***” added to the subject.</label>
      <label class="check"><span class="switch"><input type="checkbox" name="del" ${s.del ? 'checked' : ''}><i></i></span> Automatically Delete New Spam (rejected before delivery)</label>
      ${fieldHtml({ name: 'delScore', label: 'Auto-delete score', type: 'number', value: s.delScore, help: 'Only messages scoring this high are rejected. Default 15.' })}
      <div><button class="btn">${icon('save', 'sm')} Save</button></div></form></div></div>
    <div class="grid2">${['white', 'black'].map((k) => `<div class="card"><header><h2>${k === 'white' ? 'Whitelist (never spam)' : 'Blacklist (always spam)'}</h2><button class="btn sm" data-act="add" data-k="${k}">${icon('plus', 'sm')} Add</button></header><div class="body flush">${table({ columns: [
      { label: 'Sender', render: (x) => `<span class="mono">${esc(x.entry)}</span>` }, { label: '', cls: 'actions', render: (x) => `<button class="btn xs link danger" data-act="rm" data-id="${x.id}">Remove</button>` }], rows: s[k], empty: 'Empty' })}</div></div>`).join('')}</div>`;
  const f = $('form', el);
  f.onsubmit = async (e) => { e.preventDefault(); try { await PUT(U('/spam'), formValues(f)); toast('Spam settings saved'); } catch (err) { toast(err.message, 'error'); } };
  onActions(el, {
    add: ({ k }) => formModal({ title: k === 'white' ? 'Add to Whitelist' : 'Add to Blacklist', fields: [{ name: 'entry', label: 'Email address or @domain', required: true, placeholder: 'boss@partner.com or @partner.com' }], submit: 'Add',
      onSubmit: async (v) => { await POST(U('/spam/lists'), { kind: k, entry: v.entry }); spam(el); } }),
    rm: async ({ id }) => { await DEL(U(`/spam/lists/${id}`)); spam(el); },
  });
}

async function mailboxes() { return (await GET(U('/email'))).accounts; }

export async function autoresponders(el) {
  const [rows, boxes] = await Promise.all([GET(U('/autoresponders')), mailboxes()]);
  el.innerHTML = pageHead({ title: 'Autoresponders', icon: 'message-square-reply', color: '#eb5757', intro: 'Send an automatic reply (for example “out of office”) to people who email one of your mailboxes. Each sender gets at most one reply per interval.',
    actions: `<button class="btn" data-act="add">${icon('plus', 'sm')} Add Autoresponder</button>` })
    + `<div class="card"><div class="body flush">${table({ columns: [
      { label: 'Email', render: (a) => `<b>${esc(a.address)}</b>` }, { label: 'Subject', render: (a) => esc(a.subject) },
      { label: 'Window', render: (a) => `<span class="small">${a.start_at ? fmtDate(a.start_at) : 'Now'} → ${a.stop_at ? fmtDate(a.stop_at) : 'Never'}</span>` },
      { label: 'Status', render: (a) => (a.active ? '<span class="badge ok">Active</span>' : '<span class="badge">Scheduled / ended</span>') },
      { label: '', cls: 'actions', render: (a) => `<button class="btn xs light" data-act="edit" data-id="${a.id}">Edit</button> <button class="btn xs link danger" data-act="del" data-id="${a.id}">Delete</button>` }], rows, empty: 'No autoresponders.' })}</div></div>`;
  const local = (iso) => (iso ? new Date(iso).toISOString().slice(0, 16) : '');
  const form = (a = {}) => [
    { name: 'emailId', label: 'Email', type: 'select', options: boxes.map((b) => ({ value: b.id, label: b.address })), value: a.email_id },
    { name: 'fromName', label: 'From (name)', value: a.from_name || '' },
    { name: 'subject', label: 'Subject', value: a.subject || 'Out of office', required: true },
    { name: 'body', label: 'Message', type: 'textarea', rows: 6, value: a.body || 'Thank you for your email. I am currently away and will reply as soon as possible.', required: true },
    { name: 'intervalHours', label: 'Interval (hours between replies to the same sender)', type: 'number', value: a.interval_hours || 8 },
    { name: 'startAt', label: 'Start (empty = immediately)', type: 'datetime-local', value: local(a.start_at) },
    { name: 'stopAt', label: 'Stop (empty = never)', type: 'datetime-local', value: local(a.stop_at) }];
  const save = async (v) => { await POST(U('/autoresponders'), { ...v, startAt: v.startAt ? new Date(v.startAt).toISOString() : null, stopAt: v.stopAt ? new Date(v.stopAt).toISOString() : null }); toast('Autoresponder saved'); autoresponders(el); };
  onActions(el, {
    add: () => (boxes.length ? formModal({ title: 'Add Autoresponder', size: 'lg', fields: form(), submit: 'Create', onSubmit: save }) : toast('Create an email account first', 'error')),
    edit: ({ id }) => formModal({ title: 'Edit Autoresponder', size: 'lg', fields: form(rows.find((a) => a.id === +id)), submit: 'Save', onSubmit: save }),
    del: async ({ id }) => { if (await confirmBox('Delete this autoresponder?', { danger: true, ok: 'Delete' })) { await DEL(U(`/autoresponders/${id}`)); autoresponders(el); } },
  });
}

const FIELD_L = { from: 'From', to: 'To / Cc', subject: 'Subject', body: 'Body', reply_to: 'Reply-To', list_id: 'List-Id' };
const OP_L = { contains: 'contains', not_contains: 'does not contain', is: 'equals', matches: 'matches (* wildcards)', regex: 'matches regex' };
const ACT_L = { move: 'Deliver to Folder', discard: 'Discard Message', forward: 'Forward a copy to', redirect: 'Redirect to Email', reject: 'Fail with Message', stop: 'Stop Processing Rules' };
export async function filters(el, { box }) {
  const boxes = await mailboxes();
  const id = box || (boxes[0] || {}).id;
  el.innerHTML = pageHead({ title: 'Email Filters', icon: 'filter', color: '#eb5757', intro: 'Rules applied to incoming mail for a mailbox, in order. The first rule that matches wins.',
    actions: id ? `<button class="btn" data-act="add">${icon('plus', 'sm')} Create a New Filter</button>` : '' })
    + `<div class="card"><header><select class="input" style="max-width:340px" data-box>${boxes.map((b) => `<option value="${b.id}" ${+id === b.id ? 'selected' : ''}>${esc(b.address)}</option>`).join('')}</select></header><div class="body flush" data-t>${id ? '<div class="loading"><span class="spin"></span></div>' : '<p class="muted" style="padding:16px">Create an email account first.</p>'}</div></div>`;
  if (!id) return;
  $('[data-box]', el).onchange = (e) => filters(el, { box: e.target.value });
  const rows = await GET(U(`/email/${id}/filters`));
  $('[data-t]', el).innerHTML = table({ columns: [
    { label: 'Filter', render: (f) => `<b>${esc(f.name)}</b>` },
    { label: 'Rule', render: (f) => `${FIELD_L[f.field]} ${OP_L[f.op]} “<span class="mono">${esc(f.value)}</span>”` },
    { label: 'Action', render: (f) => `${ACT_L[f.action]}${f.arg ? ` <span class="mono">${esc(f.arg)}</span>` : ''}` },
    { label: '', cls: 'actions', render: (f) => `<button class="btn xs link danger" data-act="del" data-id="${f.id}">Delete</button>` }], rows, empty: 'No filters for this mailbox.' });
  onActions(el, {
    add: () => formModal({ title: 'Create a New Filter', fields: [
      { name: 'name', label: 'Filter Name', required: true, value: 'My filter' },
      { name: 'field', label: 'Rules', type: 'select', options: Object.entries(FIELD_L).map(([value, label]) => ({ value, label })) },
      { name: 'op', label: 'Condition', type: 'select', options: Object.entries(OP_L).map(([value, label]) => ({ value, label })) },
      { name: 'value', label: 'Value', required: true },
      { name: 'action', label: 'Actions', type: 'select', options: Object.entries(ACT_L).map(([value, label]) => ({ value, label })) },
      { name: 'arg', label: 'Folder / email address / message', showIf: { action: ['move', 'forward', 'redirect', 'reject'] }, placeholder: 'Newsletters' }], submit: 'Create',
    onSubmit: async (v) => { await POST(U(`/email/${id}/filters`), v); toast('Filter created'); filters(el, { box: id }); } }),
    del: async ({ id: fid }) => { await DEL(U(`/filters/${fid}`)); filters(el, { box: id }); },
  });
}

export async function track(el, { q = '' }) {
  el.innerHTML = pageHead({ title: 'Track Delivery', icon: 'route', color: '#eb5757', intro: 'See what happened to recent messages sent to or from your domains — delivered, deferred, bounced or rejected.' })
    + `<div class="card"><header><form class="flex" data-f style="width:100%"><input class="input" name="q" placeholder="Filter by address or status" value="${esc(q)}" style="max-width:360px"><button class="btn sm">Run Report</button></form></header><div class="body flush" data-t><div class="loading"><span class="spin"></span></div></div></div>`;
  $('[data-f]', el).onsubmit = (e) => { e.preventDefault(); track(el, { q: e.target.q.value }); };
  const rows = await GET(U(`/email/track?q=${encodeURIComponent(q)}`));
  const badge = (s) => ({ sent: 'ok', deferred: 'warn', bounced: 'danger', rejected: 'danger' }[s] || '');
  $('[data-t]', el).innerHTML = table({ columns: [
    { label: 'Time', render: (r) => `<span class="small nowrap">${esc(r.time.replace('T', ' ').slice(0, 19))}</span>` },
    { label: 'Status', render: (r) => `<span class="badge ${badge(r.status)}">${esc(r.status)}</span>` },
    { label: 'Sender', render: (r) => `<span class="mono small">${esc(r.from || '—')}</span>` }, { label: 'Recipient', render: (r) => `<span class="mono small">${esc(r.to)}</span>` },
    { label: 'Result', render: (r) => `<span class="small" style="white-space:normal;display:inline-block;max-width:420px">${esc(r.info)}</span>` }], rows, empty: 'No deliveries found in the recent mail log.' });
}
