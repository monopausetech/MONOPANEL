'use strict';
// UFW firewall management (admin).
const { run, DRY } = require('../lib/exec');
const { v, bad } = require('../lib/util');

const PROTECTED = ['22', '2083', '2087'];

async function status() {
  const r = await run('ufw', ['status', 'numbered'], { allowFail: true });
  const active = /Status: active/.test(r.stdout);
  const rules = [];
  for (const l of r.stdout.split('\n')) {
    const m = /^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)\s+(IN|OUT|FWD)?\s*(.*)$/.exec(l);
    if (m) rules.push({ num: +m[1], to: m[2].trim(), action: m[3], direction: m[4] || 'IN', from: m[5].trim() });
  }
  return { active, rules, available: r.code === 0 || DRY, raw: r.stdout };
}

async function addRule({ action, port, protocol, from }) {
  action = ['allow', 'deny', 'reject', 'limit'].includes(action) ? action : 'allow';
  const p = String(port || '').trim();
  if (!/^\d{1,5}(:\d{1,5})?$/.test(p)) bad('Port must be a number or range like 30000:30100');
  const proto = ['tcp', 'udp'].includes(protocol) ? protocol : 'any';
  const args = [action];
  if (from) args.push('from', v.ip(from)); else args.push('from', 'any');
  args.push('to', 'any', 'port', p);
  if (proto !== 'any') args.push('proto', proto);
  else if (p.includes(':')) bad('Port ranges need a protocol (tcp or udp)');
  await run('ufw', args);
}

async function deleteRule(num) {
  const st = await status();
  const rule = st.rules.find((r) => r.num === +num);
  if (!rule) bad('Rule not found');
  if (rule.action === 'ALLOW' && PROTECTED.some((p) => new RegExp(`^${p}(/tcp)?( \\(v6\\))?$`).test(rule.to)) && st.rules.filter((r) => r.to.split(' ')[0].replace('/tcp', '') === rule.to.split(' ')[0].replace('/tcp', '') && r.action === 'ALLOW').length <= 2) {
    bad(`Port ${rule.to} keeps SSH / the panel reachable. Refusing to delete it.`);
  }
  await run('ufw', ['--force', 'delete', String(num)]);
}

async function setEnabled(on) {
  if (on) {
    for (const p of ['22/tcp', '80/tcp', '443/tcp', '2083/tcp', '2087/tcp']) await run('ufw', ['allow', p], { allowFail: true });
    await run('ufw', ['--force', 'enable']);
  } else await run('ufw', ['disable']);
}

module.exports = { status, addRule, deleteRule, setEnabled };
