'use strict';
// Spam filtering (Rspamd per-account policies), per-mailbox Sieve (autoresponders + filters) and Track Delivery.
const fs = require('fs');
const db = require('../db');
const settings = require('../lib/settings');
const { run, runAs, writeFile, readFile, exists, service, DRY } = require('../lib/exec');
const { v, bad, fail } = require('../lib/util');

const RSPAMD_SETTINGS = '/etc/rspamd/local.d/settings.conf';
const lazy = (m) => require(`./${m}`);
const hasRspamd = () => DRY || fs.existsSync('/etc/rspamd');

// ======================= Spam filters =======================
function spamGet(user) {
  const u = db.prepare('SELECT spam_enabled, spam_score, spam_move, spam_delete, spam_delete_score FROM users WHERE id = ?').get(user.id);
  return {
    enabled: !!u.spam_enabled, score: u.spam_score, move: !!u.spam_move, del: !!u.spam_delete, delScore: u.spam_delete_score,
    white: db.prepare(`SELECT id, entry FROM spam_lists WHERE user_id = ? AND kind = 'white' ORDER BY entry`).all(user.id),
    black: db.prepare(`SELECT id, entry FROM spam_lists WHERE user_id = ? AND kind = 'black' ORDER BY entry`).all(user.id),
    available: hasRspamd() && settings.bool('spam_enabled'),
  };
}
async function spamUpdate(user, b) {
  const score = Number(b.score ?? 6), delScore = Number(b.delScore ?? 15);
  if (!(score >= 1 && score <= 30)) bad('Spam threshold must be between 1 and 30');
  if (b.del && !(delScore > score && delScore <= 50)) bad('The auto-delete score must be higher than the spam threshold');
  db.prepare('UPDATE users SET spam_enabled = ?, spam_score = ?, spam_move = ?, spam_delete = ?, spam_delete_score = ? WHERE id = ?')
    .run(b.enabled ? 1 : 0, score, b.move ? 1 : 0, b.del ? 1 : 0, delScore, user.id);
  await spamSync();
}
function normEntry(e) {
  e = String(e || '').trim().toLowerCase().replace(/^\*@/, '@');
  if (/^@[a-z0-9.-]+\.[a-z]{2,}$/.test(e)) return e;
  return v.email(e);
}
async function spamListAdd(user, kind, entry) {
  if (!['white', 'black'].includes(kind)) bad('Invalid list');
  const e = normEntry(entry);
  if (db.prepare('SELECT 1 FROM spam_lists WHERE user_id = ? AND kind = ? AND entry = ?').get(user.id, kind, e)) bad('Already in the list');
  db.prepare('INSERT INTO spam_lists (user_id, kind, entry) VALUES (?,?,?)').run(user.id, kind, e);
  await spamSync();
}
async function spamListRemove(user, id) {
  db.prepare('DELETE FROM spam_lists WHERE id = ? AND user_id = ?').run(id, user.id);
  await spamSync();
}

const ucl = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
function actionsBlock(u, threshold) {
  const tag = u.spam_move ? `"add header" = ${threshold}; "rewrite subject" = null;` : `"rewrite subject" = ${threshold}; "add header" = null;`;
  return `actions { ${tag} reject = ${u.spam_delete ? u.spam_delete_score : 'null'}; greylist = null; }`;
}
let spamChain = Promise.resolve();
function spamSync() { spamChain = spamChain.then(doSpamSync, doSpamSync); return spamChain; }
async function doSpamSync() {
  if (!hasRspamd()) return;
  const out = ['# Managed by MonoPanel — per-account spam policies (Spam Filters)'];
  for (const u of db.prepare(`SELECT * FROM users WHERE role = 'user'`).all()) {
    const doms = db.prepare(`SELECT domain FROM domains WHERE user_id = ? AND kind IN ('main','addon','alias')`).all(u.id).map((d) => `@${d.domain}`);
    if (!doms.length) continue;
    const rcpt = `rcpt = [${doms.map(ucl).join(', ')}];`;
    const white = db.prepare(`SELECT entry FROM spam_lists WHERE user_id = ? AND kind = 'white'`).all(u.id).map((r) => r.entry);
    const black = db.prepare(`SELECT entry FROM spam_lists WHERE user_id = ? AND kind = 'black'`).all(u.id).map((r) => r.entry);
    if (white.length) out.push(`mp_u${u.id}_white { priority = 30; ${rcpt} from = [${white.map(ucl).join(', ')}]; want_spam = yes; }`);
    if (black.length && u.spam_enabled) out.push(`mp_u${u.id}_black { priority = 20; ${rcpt} from = [${black.map(ucl).join(', ')}]; apply { ${actionsBlock(u, -999)} } }`);
    out.push(u.spam_enabled ? `mp_u${u.id} { priority = 10; ${rcpt} apply { ${actionsBlock(u, u.spam_score)} } }` : `mp_u${u.id} { priority = 10; ${rcpt} want_spam = yes; }`);
  }
  const content = out.join('\n') + '\n';
  if (readFile(RSPAMD_SETTINGS) === content) return;
  const prev = readFile(RSPAMD_SETTINGS);
  writeFile(RSPAMD_SETTINGS, content);
  if (!DRY) {
    const t = await run('rspamadm', ['configtest'], { allowFail: true });
    if (t.code !== 0) { if (prev !== null) writeFile(RSPAMD_SETTINGS, prev); bad(`Spam filter config rejected: ${t.stdout.slice(-300)}`); }
  }
  await service('reload', 'rspamd', { allowFail: true });
}

// ======================= Sieve: autoresponders + filters =======================
const sq = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const FIELDS = { from: '"from"', to: '["to","cc"]', subject: '"subject"', reply_to: '"reply-to"', list_id: '"list-id"' };
const OPS = ['contains', 'is', 'matches', 'regex', 'not_contains'];
const ACTIONS = ['move', 'discard', 'forward', 'redirect', 'reject', 'stop'];

function boxRow(id) {
  return db.prepare(`SELECT e.*, d.domain, u.linux_user, u.id AS uid_owner FROM email_accounts e JOIN domains d ON d.id = e.domain_id JOIN users u ON u.id = e.user_id WHERE e.id = ?`).get(id);
}
function ownedBox(user, id) {
  const b = boxRow(id);
  if (!b || b.user_id !== user.id) fail(404, 'Email account not found');
  return b;
}
function autoresponderActive(a, now = new Date()) {
  if (!a || !a.enabled) return false;
  if (a.start_at && new Date(a.start_at) > now) return false;
  if (a.stop_at && new Date(a.stop_at) < now) return false;
  return true;
}
function condition(f) {
  const val = sq(f.value);
  if (f.field === 'body') {
    const m = { contains: ':contains', is: ':is', matches: ':matches', regex: ':regex', not_contains: ':contains' }[f.op];
    return `${f.op === 'not_contains' ? 'not ' : ''}body :text ${m} ${val}`;
  }
  const m = { contains: ':contains', is: ':is', matches: ':matches', regex: ':regex', not_contains: ':contains' }[f.op];
  return `${f.op === 'not_contains' ? 'not ' : ''}header ${m} ${FIELDS[f.field]} ${val}`;
}
function actionLine(f) {
  switch (f.action) {
    case 'move': return `fileinto :create ${sq(f.arg)};`;
    case 'discard': return 'discard;';
    case 'forward': return `redirect :copy ${sq(f.arg)};`;
    case 'redirect': return `redirect ${sq(f.arg)};`;
    case 'reject': return `reject ${sq(f.arg || 'Message rejected')};`;
    default: return '';
  }
}
function buildScript(box) {
  const filters = db.prepare('SELECT * FROM email_filters WHERE email_id = ? ORDER BY position, id').all(box.id);
  const ar = db.prepare('SELECT * FROM email_autoresponders WHERE email_id = ?').get(box.id);
  const active = autoresponderActive(ar);
  if (!filters.length && !active) return null;
  const L = ['# Managed by MonoPanel — Email Filters and Autoresponder (edit in the panel)',
    'require ["fileinto", "mailbox", "copy", "reject", "body", "regex", "vacation", "vacation-seconds"];', ''];
  for (const f of filters) {
    L.push(`# ${String(f.name || 'filter').replace(/[\r\n]/g, ' ')}`);
    L.push(`if ${condition(f)} {`);
    const a = actionLine(f); if (a) L.push(`  ${a}`);
    L.push('  stop;', '}');
  }
  if (active) {
    const addr = `${box.local}@${box.domain}`;
    const from = ar.from_name ? `${ar.from_name.replace(/[<>"\r\n]/g, '')} <${addr}>` : addr;
    L.push('', '# Autoresponder');
    L.push(`vacation :seconds ${Math.max(3600, (ar.interval_hours || 8) * 3600)} :subject ${sq(ar.subject)} :from ${sq(from)} :addresses [${sq(addr)}] ${sq(ar.body)};`);
  }
  return L.join('\n') + '\n';
}
async function writeSieve(boxId) {
  const box = boxRow(boxId);
  if (!box) return;
  const home = lazy('email').mailboxPath(box.linux_user, box.domain, box.local);
  const script = buildScript(box);
  const u = box.linux_user;
  await runAs(u, 'mkdir', ['-p', '--', `${home}/sieve`], { allowFail: true });
  if (!script) { await runAs(u, 'rm', ['-f', '--', `${home}/.dovecot.sieve`, `${home}/.dovecot.svbin`], { allowFail: true }); return; }
  await runAs(u, 'dd', [`of=${home}/sieve/monopanel.sieve`, 'status=none'], { input: script });
  await runAs(u, 'ln', ['-sfn', 'sieve/monopanel.sieve', `${home}/.dovecot.sieve`]);
  const c = await runAs(u, 'sievec', [`${home}/sieve/monopanel.sieve`], { allowFail: true });
  if (c.code !== 0 && !/command not found|ENOENT/.test(c.stderr)) bad(`Filter script error: ${(c.stderr || c.stdout).trim().split('\n').slice(-2).join(' ')}`);
}

// Autoresponders
function listAutoresponders(user) {
  return db.prepare(`SELECT a.*, e.local || '@' || d.domain AS address FROM email_autoresponders a JOIN email_accounts e ON e.id = a.email_id JOIN domains d ON d.id = e.domain_id WHERE e.user_id = ? ORDER BY address`).all(user.id)
    .map((a) => ({ ...a, active: autoresponderActive(a) }));
}
async function saveAutoresponder(user, b) {
  const box = ownedBox(user, b.emailId);
  const subject = v.noNewline(b.subject, 'Subject', 200).trim();
  const body = String(b.body || '').slice(0, 10000);
  if (!subject || !body.trim()) bad('Subject and message are required');
  const interval = v.int(b.intervalHours ?? 8, 1, 720, 'Interval');
  const iso = (x) => (x ? new Date(x).toISOString() : null);
  for (const x of [b.startAt, b.stopAt]) if (x && isNaN(new Date(x))) bad('Invalid date');
  db.prepare(`INSERT INTO email_autoresponders (email_id, from_name, subject, body, interval_hours, start_at, stop_at, enabled) VALUES (?,?,?,?,?,?,?,1)
    ON CONFLICT(email_id) DO UPDATE SET from_name = excluded.from_name, subject = excluded.subject, body = excluded.body, interval_hours = excluded.interval_hours, start_at = excluded.start_at, stop_at = excluded.stop_at, enabled = 1`)
    .run(box.id, v.noNewline(b.fromName || '', 'From', 100), subject, body, interval, iso(b.startAt), iso(b.stopAt));
  await writeSieve(box.id);
}
async function deleteAutoresponder(user, id) {
  const a = db.prepare('SELECT a.*, e.user_id FROM email_autoresponders a JOIN email_accounts e ON e.id = a.email_id WHERE a.id = ?').get(id);
  if (!a || a.user_id !== user.id) fail(404, 'Autoresponder not found');
  db.prepare('DELETE FROM email_autoresponders WHERE id = ?').run(id);
  await writeSieve(a.email_id);
}

// Filters
function listFilters(user, emailId) {
  ownedBox(user, emailId);
  return db.prepare('SELECT * FROM email_filters WHERE email_id = ? ORDER BY position, id').all(emailId);
}
async function addFilter(user, b) {
  const box = ownedBox(user, b.emailId);
  if (!(b.field in FIELDS) && b.field !== 'body') bad('Choose what to check');
  if (!OPS.includes(b.op)) bad('Choose a condition');
  if (!ACTIONS.includes(b.action)) bad('Choose an action');
  const value = v.noNewline(b.value, 'Value', 500);
  if (!value) bad('Enter a value to match');
  if (b.op === 'regex') { try { new RegExp(value); } catch (_) { bad('Invalid regular expression'); } }
  let arg = null;
  if (b.action === 'move') { arg = String(b.arg || '').trim(); if (!/^[A-Za-z0-9 _.-]{1,60}$/.test(arg) || arg.startsWith('.')) bad('Folder name: letters, digits, space, . _ -'); }
  if (b.action === 'forward' || b.action === 'redirect') arg = v.email(b.arg);
  if (b.action === 'reject') arg = v.noNewline(b.arg || 'Message rejected', 'Reject message', 200);
  const pos = (db.prepare('SELECT MAX(position) m FROM email_filters WHERE email_id = ?').get(box.id).m || 0) + 1;
  const id = db.prepare('INSERT INTO email_filters (email_id, name, field, op, value, action, arg, position) VALUES (?,?,?,?,?,?,?,?)')
    .run(box.id, v.noNewline(b.name || 'Filter', 'Name', 80), b.field, b.op, value, b.action, arg, pos).lastInsertRowid;
  try { await writeSieve(box.id); } catch (e) { db.prepare('DELETE FROM email_filters WHERE id = ?').run(id); await writeSieve(box.id).catch(() => {}); throw e; }
}
async function deleteFilter(user, id) {
  const f = db.prepare('SELECT f.*, e.user_id FROM email_filters f JOIN email_accounts e ON e.id = f.email_id WHERE f.id = ?').get(id);
  if (!f || f.user_id !== user.id) fail(404, 'Filter not found');
  db.prepare('DELETE FROM email_filters WHERE id = ?').run(id);
  await writeSieve(f.email_id);
}

// Re-write scripts whose autoresponder window opened/closed (runs every few minutes).
const lastState = new Map();
async function autoresponderTick() {
  for (const a of db.prepare('SELECT * FROM email_autoresponders').all()) {
    const st = autoresponderActive(a);
    if (lastState.get(a.id) !== st) { lastState.set(a.id, st); await writeSieve(a.email_id).catch(() => {}); }
  }
}

// ======================= Track Delivery =======================
async function trackDelivery(user, q = '') {
  const domains = new Set(db.prepare('SELECT domain FROM domains WHERE user_id = ?').all(user.id).map((d) => d.domain));
  let text = '';
  if (fs.existsSync('/var/log/mail.log')) text = (await run('tail', ['-n', '30000', '/var/log/mail.log'], { allowFail: true })).stdout;
  else text = (await run('journalctl', ['--no-pager', '-o', 'short-iso', '-n', '30000', 'SYSLOG_FACILITY=2'], { allowFail: true })).stdout;
  const rx = /^(\S+(?:\s+\d+\s+[\d:]+)?)\s+\S+\s+postfix\/([\w/-]+)\[\d+\]:\s+([0-9A-Za-z]{8,}|NOQUEUE):\s+(.*)$/;
  const from = new Map(); const out = [];
  for (const line of text.split('\n')) {
    const m = rx.exec(line); if (!m) continue;
    const [, time, proc, qid, msg] = m;
    let x;
    if ((x = /^from=<([^>]*)>/.exec(msg))) { from.set(qid, x[1]); continue; }
    if ((x = /^to=<([^>]*)>.*?relay=([^,]+).*?status=(\w+) \((.*)\)$/.exec(msg))) {
      out.push({ time, qid, from: from.get(qid) || '', to: x[1], relay: x[2], status: x[3], info: x[4].slice(0, 300), via: proc });
    } else if (qid === 'NOQUEUE' && (x = /reject: \S+ from ([^:]+): (\d{3} [^;]+);.*from=<([^>]*)> to=<([^>]*)>/.exec(msg))) {
      out.push({ time, qid: '—', from: x[3], to: x[4], relay: x[1], status: 'rejected', info: x[2].slice(0, 300), via: proc });
    }
  }
  const dom = (a) => String(a).split('@')[1] || '';
  const needle = String(q).toLowerCase();
  return out.filter((r) => (domains.has(dom(r.to).toLowerCase()) || domains.has(dom(r.from).toLowerCase())) && (!needle || `${r.from} ${r.to} ${r.status} ${r.info}`.toLowerCase().includes(needle)))
    .reverse().slice(0, 400);
}

module.exports = {
  spamGet, spamUpdate, spamListAdd, spamListRemove, spamSync,
  listAutoresponders, saveAutoresponder, deleteAutoresponder, listFilters, addFilter, deleteFilter, writeSieve, autoresponderTick, trackDelivery,
};
