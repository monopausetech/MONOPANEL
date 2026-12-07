'use strict';
// Account insights for the Meridian dashboard and hubs: action-required items, security score,
// per-site traffic (bandwidth, hits, unique visitors) and a merged recent-errors feed.
const fs = require('fs');
const dnsLib = require('dns');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const { run, runAs } = require('../lib/exec');

const lazy = (m) => require(`./${m}`);
const DAY = 86400000;

// ---------- DNS: does a domain resolve to this server? (cached 10 min) ----------
const dnsCache = new Map();
async function pointsHere(domain) {
  const ip = settings.get('server_ip');
  if (!ip) return null;
  const hit = dnsCache.get(domain);
  if (hit && Date.now() - hit.at < 600000) return hit.ok;
  const lookup = dnsLib.promises.resolve4(domain).catch(() => []);
  const addrs = await Promise.race([lookup, new Promise((r) => setTimeout(() => r(null), 1500))]);
  if (addrs === null) return null; // resolver too slow: unknown
  const ok = addrs.includes(ip);
  dnsCache.set(domain, { at: Date.now(), ok });
  return ok;
}

// ---------- SSL state of one domain row ----------
function sslState(d) {
  if (!d.ssl) return d.ssl_error ? 'error' : 'none';
  const exp = d.ssl_expires ? new Date(String(d.ssl_expires).replace(' ', 'T')) : null;
  if (exp && !isNaN(exp)) {
    if (exp.getTime() < Date.now()) return 'expired';
    if (exp.getTime() - Date.now() < 14 * DAY) return 'expiring';
  }
  return 'valid';
}

// Has the site got real content (not just the placeholder page)?
async function contentInfo(user, d) {
  if (!['php', 'laravel', 'static'].includes(d.type)) return { content: true, wp: false };
  const root = d.type === 'laravel' ? (d.app_root || d.doc_root) : d.doc_root;
  if (!root) return { content: false, wp: false };
  const r = await runAs(user.linux_user, 'find', [root, '-mindepth', '1', '-maxdepth', '1', '!', '-name', '.user.ini', '!', '-name', '.well-known', '!', '-name', '.htaccess', '-printf', '%f\\n'], { allowFail: true });
  const entries = r.stdout.split('\n').filter(Boolean);
  const wp = entries.includes('wp-config.php') || entries.includes('wp-login.php');
  if (!entries.length) return { content: false, wp };
  if (entries.length > 1 || entries[0] !== 'index.html') return { content: true, wp };
  const head = await runAs(user.linux_user, 'head', ['-c', '800', `${root}/index.html`], { allowFail: true });
  return { content: !/Upload your files to get started/.test(head.stdout), wp };
}

function passwordAgeDays(user) {
  const t = user.password_changed_at || user.created_at;
  const d = t ? new Date(String(t).replace(' ', 'T') + (String(t).includes('T') ? '' : 'Z')) : null;
  return d && !isNaN(d) ? Math.floor((Date.now() - d.getTime()) / DAY) : null;
}

function lastBackup(userId) {
  return db.prepare(`SELECT * FROM backups WHERE user_id = ? ORDER BY id DESC LIMIT 1`).get(userId) || null;
}

function securityScore({ sites, twoFA, pwAge, backupAgeDays }) {
  const total = sites.length || 1;
  const secured = sites.filter((s) => s.sslState === 'valid' || s.sslState === 'expiring').length;
  const redirected = sites.filter((s) => s.ssl && s.force_https).length;
  let score = 0;
  score += sites.length ? 35 * (secured / total) : 35;
  score += secured ? 15 * (redirected / secured) : 0;
  score += twoFA ? 25 : 0;
  score += pwAge === null ? 8 : pwAge <= 90 ? 15 : pwAge <= 365 ? 8 : 0;
  score += backupAgeDays !== null && backupAgeDays <= 7 ? 10 : backupAgeDays !== null && backupAgeDays <= 30 ? 5 : 0;
  score = Math.round(score);
  return { score, label: score >= 80 ? 'Excellent' : score >= 60 ? 'Good' : score >= 40 ? 'Fair' : 'At risk', secured, redirected, total: sites.length };
}

async function overview(user) {
  const accounts = lazy('accounts');
  const summary = accounts.summary(user);
  const rows = lazy('domains').list(user);
  const sites = rows.filter((d) => d.kind !== 'alias');
  await Promise.all(sites.map(async (d) => {
    d.sslState = sslState(d);
    const ci = await contentInfo(user, d).catch(() => ({ content: true, wp: false }));
    d.hasContent = ci.content; d.wp = ci.wp;
    d.dnsOk = d.ssl ? true : await pointsHere(d.domain).catch(() => null);
  }));
  const counts = {
    emails: db.prepare('SELECT COUNT(*) n FROM email_accounts WHERE user_id = ?').get(user.id).n,
    forwarders: db.prepare(`SELECT COUNT(*) n FROM email_forwarders WHERE user_id = ? AND COALESCE(kind,'forward') = 'forward'`).get(user.id).n,
    lists: db.prepare(`SELECT COUNT(*) n FROM email_forwarders WHERE user_id = ? AND kind = 'list'`).get(user.id).n,
    autoresponders: db.prepare('SELECT COUNT(*) n FROM email_autoresponders a JOIN email_accounts e ON e.id = a.email_id WHERE e.user_id = ?').get(user.id).n,
    dbs: db.prepare('SELECT COUNT(*) n FROM databases WHERE user_id = ?').get(user.id).n,
    dbUsers: db.prepare('SELECT COUNT(*) n FROM db_users WHERE user_id = ?').get(user.id).n,
    ftp: db.prepare('SELECT COUNT(*) n FROM ftp_accounts WHERE user_id = ? AND system = 0').get(user.id).n,
    vps: db.prepare('SELECT COUNT(*) n FROM vps WHERE user_id = ?').get(user.id).n,
    sshKeys: db.prepare('SELECT COUNT(*) n FROM ssh_keys WHERE user_id = ?').get(user.id).n,
    ipBlocks: db.prepare('SELECT COUNT(*) n FROM ip_blocks WHERE user_id = ?').get(user.id).n,
    cron: db.prepare('SELECT COUNT(*) n FROM cron_jobs WHERE user_id = ?').get(user.id).n,
    addon: rows.filter((d) => d.kind === 'addon').length,
    sub: rows.filter((d) => d.kind === 'sub').length,
    alias: rows.filter((d) => d.kind === 'alias').length,
  };
  const lb = lastBackup(user.id);
  const backupAgeDays = lb ? Math.floor((Date.now() - new Date(String(lb.created_at).replace(' ', 'T') + 'Z').getTime()) / DAY) : null;
  const pwAge = passwordAgeDays(user);
  const twoFA = !!user.totp_enabled;
  const security = securityScore({ sites, twoFA, pwAge, backupAgeDays });

  // ---- Action required ----
  const actions = [];
  const ip = settings.get('server_ip');
  for (const d of sites) {
    if (d.sslState === 'expired') actions.push({ level: 'danger', badge: 'Expired', title: `${d.domain}’s SSL certificate has expired`, text: 'Visitors see a security warning. Renew the certificate now.', fix: { label: 'Renew', act: 'issue-ssl', id: d.id } });
    else if (d.sslState === 'expiring') actions.push({ level: 'warn', badge: 'Expiring', title: `${d.domain}’s certificate expires soon`, text: `It expires on ${String(d.ssl_expires).slice(0, 10)}. AutoSSL renews it automatically; renew now if the last attempt failed.`, fix: { label: 'Renew', act: 'issue-ssl', id: d.id } });
    else if (d.sslState === 'none' || d.sslState === 'error') {
      if (d.dnsOk === false) actions.push({ level: 'warn', badge: 'DNS', title: `${d.domain} doesn’t point to this server`, text: `Set its A record to ${ip} (or use this server’s nameservers) so the site and free SSL can work.`, fix: { label: 'View DNS', href: `#/websites/${d.id}?tab=dns` } });
      else actions.push({ level: 'warn', badge: 'No SSL', title: `${d.domain} is not secured`, text: d.ssl_error ? `Last attempt: ${String(d.ssl_error).slice(0, 140)}` : 'Browsers will show “Not secure”. Get a free trusted certificate.', fix: { label: 'Fix It', act: 'issue-ssl', id: d.id } });
    }
  }
  const pct = (u, m) => (m ? (u / m) * 100 : 0);
  if (pct(summary.disk.used, summary.disk.max) >= 90) actions.push({ level: 'danger', badge: 'Disk', title: 'Your disk space is almost full', text: `${Math.round(pct(summary.disk.used, summary.disk.max))}% used. Remove old files or backups, or ask for a bigger plan.`, fix: { label: 'Manage Files', href: '#/files?tab=disk' } });
  if (pct(summary.bandwidth.used, summary.bandwidth.max) >= 90) actions.push({ level: 'danger', badge: 'Bandwidth', title: 'You have used most of this month’s bandwidth', text: `${Math.round(pct(summary.bandwidth.used, summary.bandwidth.max))}% used.`, fix: { label: 'View Performance', href: '#/performance' } });

  return {
    summary, counts, security, twoFA, pwAge, backupAgeDays, lastBackup: lb && { id: lb.id, created_at: lb.created_at, size: lb.size },
    sites: sites.map((d) => ({ id: d.id, domain: d.domain, kind: d.kind, type: d.type, parent_id: d.parent_id, parent_domain: d.parent_domain, php_version: d.php_version,
      ssl: d.ssl, ssl_source: d.ssl_source, ssl_expires: d.ssl_expires, ssl_error: d.ssl_error, force_https: d.force_https, htaccess: d.htaccess, www: d.www,
      git_repo: d.git_repo, doc_root: d.doc_root, sslState: d.sslState, hasContent: d.hasContent, dnsOk: d.dnsOk, wp: d.wp, created_at: d.created_at })),
    aliases: rows.filter((d) => d.kind === 'alias').map((d) => ({ id: d.id, domain: d.domain, parent_id: d.parent_id, parent_domain: d.parent_domain })),
    actions,
  };
}

// ---------- Traffic ----------
function traffic(user, month = new Date().toISOString().slice(0, 7)) {
  const doms = db.prepare(`SELECT id, domain, kind FROM domains WHERE user_id = ? AND kind != 'alias' ORDER BY domain`).all(user.id);
  const aliasOf = db.prepare(`SELECT domain FROM domains WHERE parent_id = ? AND kind = 'alias'`);
  const bw = db.prepare(`SELECT COALESCE(SUM(bytes),0) bytes, COALESCE(SUM(hits),0) hits FROM bandwidth WHERE month = ? AND domain IN (SELECT value FROM json_each(?))`);
  const uniq = db.prepare(`SELECT COUNT(*) n FROM visitor_ips WHERE substr(day,1,7) = ? AND domain IN (SELECT value FROM json_each(?))`);
  const series = db.prepare(`SELECT day, SUM(hits) hits FROM visitor_days WHERE day >= date('now','-29 days') AND domain IN (SELECT value FROM json_each(?)) GROUP BY day ORDER BY day`);
  const all = [];
  const sites = doms.map((d) => {
    const names = [d.domain, `www.${d.domain}`, ...aliasOf.all(d.id).map((a) => a.domain)];
    all.push(...names);
    const j = JSON.stringify(names);
    const b = bw.get(month, j);
    return { id: d.id, domain: d.domain, kind: d.kind, bytes: b.bytes, hits: b.hits, visitors: uniq.get(month, j).n };
  }).sort((a, b) => b.bytes - a.bytes || a.domain.localeCompare(b.domain));
  const days = series.all(JSON.stringify(all));
  const totals = sites.reduce((t, s) => ({ bytes: t.bytes + s.bytes, hits: t.hits + s.hits, visitors: t.visitors + s.visitors }), { bytes: 0, hits: 0, visitors: 0 });
  return { month, sites, totals, days };
}

// ---------- Recent errors (nginx + PHP), newest first ----------
const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
function parseErrorLine(line, source, domain) {
  let m = /^(\d{4})\/(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d) \[(\w+)\] \d+#\d+: (?:\*\d+ )?(.*)$/.exec(line); // nginx
  if (m) return { time: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), level: m[7], message: m[8].replace(/, client: .*$/, (x) => x.slice(0, 160)), source, domain };
  m = /^\[(\d\d)-(\w{3})-(\d{4}) (\d\d):(\d\d):(\d\d)(?: [^\]]+)?\] (?:PHP )?([\w ]+?):\s+(.*)$/.exec(line); // PHP
  if (m) return { time: Date.UTC(+m[3], MON[m[2]] ?? 0, +m[1], +m[4], +m[5], +m[6]), level: m[7].toLowerCase(), message: m[8], source, domain };
  return null;
}
async function recentErrors(user, { limit = 300, q = '' } = {}) {
  const doms = db.prepare(`SELECT id, domain, php_version FROM domains WHERE user_id = ? AND kind != 'alias'`).all(user.id);
  const home = lazy('accounts').home(user.linux_user);
  const out = [];
  const tail = async (file, source, domain) => {
    if (!fs.existsSync(file)) return;
    const r = await run('tail', ['-n', '400', file], { allowFail: true });
    for (const line of r.stdout.split('\n')) { const e = line && parseErrorLine(line, source, domain); if (e) out.push(e); }
  };
  await Promise.all(doms.map((d) => tail(`${config.nginxLogDir}/${d.domain}.error.log`, 'web', d.domain)));
  const phpLogs = [...new Set(doms.map((d) => d.php_version).filter(Boolean))].map((ver) => `${home}/logs/php${ver}-error.log`);
  await Promise.all(phpLogs.map((f) => tail(f, 'php', null)));
  const needle = String(q || '').toLowerCase();
  const list = out.filter((e) => !needle || `${e.message} ${e.domain || ''} ${e.level}`.toLowerCase().includes(needle))
    .sort((a, b) => b.time - a.time).slice(0, Math.min(1000, limit));
  const since = Date.now() - DAY;
  return { errors: list, last24h: out.filter((e) => e.time >= since).length };
}

module.exports = { overview, traffic, recentErrors, sslState, pointsHere, securityScore };
