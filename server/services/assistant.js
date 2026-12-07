'use strict';
// "Ask AI" hosting assistant. The administrator connects an AI provider (Anthropic or any
// OpenAI-compatible API) in WHM → Server Settings. The assistant answers questions using the
// account's real context (sites, SSL, DNS, usage, recent errors). It gives guidance only: it
// cannot change anything on the server.
const settings = require('../lib/settings');
const db = require('../db');
const { bad, HttpError } = require('../lib/util');

const lazy = (m) => require(`./${m}`);
const usage = new Map(); // userId -> [timestamps]
const LIMIT_PER_HOUR = 40;

function available() { return settings.get('ai_enabled') === '1' && !!settings.get('ai_api_key'); }

function throttle(userId) {
  const now = Date.now();
  const list = (usage.get(userId) || []).filter((t) => now - t < 3600000);
  if (list.length >= LIMIT_PER_HOUR) throw new HttpError(429, 'You have asked a lot of questions this hour. Please try again a little later.');
  list.push(now); usage.set(userId, list);
}

async function accountContext(user) {
  const o = await lazy('insights').overview(user);
  const errs = await lazy('insights').recentErrors(user, { limit: 15 }).catch(() => ({ errors: [] }));
  const s = o.summary;
  const lim = (x) => (x.max ? `${x.used} of ${x.max}` : `${x.used} (unlimited)`);
  const lines = [
    `Account: ${user.username} (package ${s.package}). Server hostname ${settings.get('hostname')}, IP ${settings.get('server_ip')}, nameservers ${settings.get('ns1')} and ${settings.get('ns2')}.`,
    `Disk ${lim(s.disk)} MB; bandwidth this month ${lim(s.bandwidth)} MB; domains ${lim(s.domains)}; email accounts ${lim(s.emails)}; databases ${lim(s.dbs)}; VPS ${s.vps.used} of ${s.vps.max}. Shell access: ${['none', 'jailed', 'full'][s.shellMode] || 'none'}.`,
    `Security score ${o.security.score}/100. Two-step verification ${o.twoFA ? 'on' : 'off'}. Password age ${o.pwAge ?? '?'} days. Last backup: ${o.lastBackup ? o.lastBackup.created_at : 'never'}.`,
    'Websites:',
    ...o.sites.map((d) => `- ${d.domain} [${d.kind}] type=${d.type}${d.php_version ? ` php=${d.php_version}` : ''} ssl=${d.sslState}${d.force_https ? ' https-forced' : ''}${d.dnsOk === false ? ' DNS-NOT-POINTING-HERE' : ''}${d.wp ? ' wordpress' : ''}${d.git_repo ? ' git-deploy' : ''} docroot=${d.doc_root || '-'}`),
    ...(o.aliases.length ? ['Aliases: ' + o.aliases.map((a) => `${a.domain}→${a.parent_domain}`).join(', ')] : []),
    ...(o.actions.length ? ['Open issues:', ...o.actions.map((a) => `- ${a.title}`)] : []),
    ...(errs.errors.length ? ['Recent errors (newest first):', ...errs.errors.slice(0, 15).map((e) => `- ${new Date(e.time).toISOString()} ${e.domain || 'php'} ${e.level}: ${String(e.message).slice(0, 220)}`)] : []),
  ];
  return lines.join('\n');
}
async function adminContext() {
  const sys = require('../lib/system');
  const st = sys.stats();
  const services = await sys.servicesStatus().catch(() => []);
  const n = db.prepare(`SELECT COUNT(*) n FROM users WHERE role = 'user'`).get().n;
  return [`Server ${settings.get('hostname')} (${settings.get('server_ip')}). ${n} hosting accounts.`,
    `Load ${JSON.stringify(st.load || st.loadavg || '')}; memory ${JSON.stringify(st.mem || '')}; disk ${JSON.stringify(st.disk || '')}.`,
    'Services: ' + services.map((x) => `${x.name}=${x.active ? 'running' : 'stopped'}`).join(', ')].join('\n');
}

const GUIDE = `MonoPanel layout (use these names when giving directions):
- Dashboard: action-required items, suggestions, usage.
- Websites & Apps: add websites (WordPress, Laravel, PHP, Node.js/Python apps from Git, static sites, reverse proxy, point to a VPS), Manage → Overview, SSL, DNS, Files, Git, App, Aliases, Settings (PHP version, .htaccess support, force HTTPS, redirects, remove domain).
- Email: accounts, forwarders, mailing lists, autoresponders, filters, spam filters, deliverability (SPF/DKIM/DMARC), routing, track delivery, webmail.
- Files: File Manager, File Transfer (FTP) accounts, disk usage, backups and restores.
- Databases: MySQL/MariaDB databases, users, privileges, remote access, phpMyAdmin.
- Security: SSL certificates (free Let’s Encrypt via AutoSSL), HTTPS redirect, IP blocker, hotlink protection, directory privacy, SSH keys, API tokens, two-step verification.
- Performance: bandwidth, visitors, page hits, recent errors, resource usage.
- Develop: Terminal, VPS servers, Cron jobs, Git™ version control. All classic cPanel-style tools are under "All Tools" or the search (Ctrl+K).`;

async function ask(user, { messages, page }) {
  if (!available()) bad('The AI Assistant is not enabled on this server.');
  throttle(user.id);
  const msgs = (Array.isArray(messages) ? messages : []).slice(-12)
    .filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') bad('Ask a question first');
  const ctx = user.role === 'admin' ? await adminContext() : await accountContext(user);
  const system = `You are the ${settings.get('panel_name') || 'MonoPanel'} hosting assistant, built into a cPanel-style control panel.
You help ${user.role === 'admin' ? 'the server administrator (WHM side)' : 'a hosting customer'} understand and fix their hosting: websites, DNS, SSL, email deliverability, PHP, databases, apps, backups and errors.
Be concise and practical. Give numbered steps that use the panel's menu names. Use the account data below to answer specifically; if something is not in the data, say so.
You cannot make changes yourself; tell the user exactly where to click. Never ask for passwords. The user is currently on: ${String(page || 'Dashboard').slice(0, 80)}.

${GUIDE}

Live account data:
${ctx}`;
  const provider = settings.get('ai_provider') || 'anthropic';
  const key = settings.get('ai_api_key');
  const base = (settings.get('ai_base_url') || '').replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    if (provider === 'openai') {
      const res = await fetch(`${base || 'https://api.openai.com'}/v1/chat/completions`, {
        method: 'POST', signal: ctrl.signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: settings.get('ai_model') || 'gpt-4o-mini', max_tokens: 1200, messages: [{ role: 'system', content: system }, ...msgs] }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new HttpError(502, `AI provider error: ${(data.error && data.error.message) || res.status}`);
      return { reply: (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '' };
    }
    const res = await fetch(`${base || 'https://api.anthropic.com'}/v1/messages`, {
      method: 'POST', signal: ctrl.signal, headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: settings.get('ai_model') || 'claude-haiku-5-5', max_tokens: 1200, system, messages: msgs }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new HttpError(502, `AI provider error: ${(data.error && data.error.message) || res.status}`);
    return { reply: (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n') };
  } catch (e) {
    if (e.name === 'AbortError') throw new HttpError(504, 'The AI provider took too long to answer. Try again.');
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, `Could not reach the AI provider: ${e.message}`);
  } finally { clearTimeout(timer); }
}

module.exports = { available, ask };
