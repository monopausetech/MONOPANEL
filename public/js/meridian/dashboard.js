// Meridian Dashboard: greeting, Action Required, Suggested Next Actions, Resource Usage, Account Overview.
import { state, GET, POST, U, esc, icon, $, $$, fmtDate, toast, watchJob, copyText } from '../core.js';
import { prefs, savePrefs, openAssistant } from './shell.js';
import { label, chip, mBar, pctOf, mb, go, greeting } from './ui.js';

const SSL_TXT = (o) => {
  const v = o.sites.filter((s) => s.sslState === 'valid').length, x = o.sites.filter((s) => s.sslState === 'expiring').length;
  const none = o.sites.length - v - x;
  return v || x ? `${v} Valid${x ? ` · ${x} Expiring` : ''}${none ? ` · ${none} Missing` : ''}` : o.sites.length ? 'None' : '—';
};

export async function dashboard(el) {
  const o = await GET(U('/overview'));
  state.me.summary = o.summary;
  state.me.features = o.features;
  const s = o.summary;
  const dismissed = prefs().dismissed || [];
  const live = o.sites.filter((x) => x.hasContent).length;
  const candidates = [
    live === 0 ? ['build-site', 'rocket', 'Build Your Website', 'Choose a builder — WordPress, Laravel, Node.js, your own code — and launch in minutes.', 'Get Started', '#/websites?add=1']
      : ['add-website', 'globe', 'Add Website', 'Add a new domain or subdomain to your account.', 'Add domain', '#/websites?add=1'],
    o.counts.emails === 0 && !o.features.includes('email') ? ['create-email', 'mail-plus', 'Create an Email Address', 'Get a professional address like you@yourdomain.', 'Create Email', '#/email?new=1'] : null,
    (o.backupAgeDays === null || o.backupAgeDays > 7) && !o.features.includes('backups') ? ['create-backup', 'archive', 'Create Backup', 'Protect your data with a backup.', 'Back Up Now', '#/files?tab=backups&run=1'] : null,
    !o.twoFA ? ['enable-2fa', 'fingerprint', 'Turn On Two-Step Verification', 'Protect your login with a code from your phone.', 'Enable Now', '#/2fa'] : null,
    ['view-performance', 'fast-forward', 'View Performance', 'Check your site traffic and performance.', 'View Stats', '#/performance'],
    o.counts.dbs === 0 && !o.features.includes('databases') ? ['create-db', 'database', 'Create a Database', 'Most apps (WordPress, Laravel) need a MySQL database.', 'Create Database', '#/databases?new=1'] : null,
    !o.features.includes('git') ? ['deploy-git', 'git-branch', 'Deploy from GitHub', 'Connect a repository and deploy with one click or on every push.', 'Set Up', '#/websites?add=1&build=git'] : null,
    s.vps.max > 0 && o.counts.vps === 0 && !o.features.includes('vps') ? ['create-vps', 'boxes', 'Launch a VPS', `Your plan includes ${s.vps.max} VPS server${s.vps.max > 1 ? 's' : ''} with full root access.`, 'Create VPS', '#/vps?create=1'] : null,
  ].filter((c) => c && !dismissed.includes(c[0])).slice(0, 3);

  const showRate = !dismissed.includes('rate-setup') && o.sites.length <= 1 && Date.now() - new Date(String(state.me.user.created_at || '').replace(' ', 'T') + 'Z').getTime() < 14 * 86400000;
  const ov = [
    ['shield-check', 't-ok', 'SSL Certificates', SSL_TXT(o), '#/security'],
    ['fingerprint', 't-yellow', 'Two-Step Verification', o.twoFA ? 'Enabled' : 'Disabled', '#/2fa'],
    ['globe', 't-info', 'Domains', o.sites.length, '#/websites'],
    ['mail', 't-info', 'Email Accounts', o.counts.emails, '#/email'],
    ['database', 't-danger', 'Databases', o.counts.dbs, '#/databases'],
    ['archive', 't-yellow', 'Backups', o.lastBackup ? fmtDate(o.lastBackup.created_at) : 'None', '#/files?tab=backups'],
    ['server', 't-purple', 'File Transfer Accounts', o.counts.ftp, '#/files?tab=ftp'],
    ['calendar-clock', 't-teal', 'Cron Jobs', o.counts.cron, '#/cron'],
    ...(s.vps.max > 0 ? [['boxes', 't-pink', 'VPS Servers', `${o.counts.vps} of ${s.vps.max}`, '#/vps']] : []),
    ['gauge', 't-gray', 'Security Score', `${o.security.score}/100 · ${o.security.label}`, '#/security'],
  ];
  const info = state.me.info;
  el.innerHTML = `<div class="m-hello"><h1>${greeting()}, ${esc(state.me.user.username)} <span class="wave">👋</span></h1><p>Here’s your account overview.</p></div>
    ${showRate ? `<div class="m-card m-rate" data-rate><div><b style="color:var(--m-text)">How was your setup experience?</b><div class="muted small">Rate your onboarding experience</div></div><div class="faces">${['😣', '🙁', '😐', '🙂', '😄'].map((f, i) => `<button data-rate-v="${i + 1}" title="${i + 1} / 5">${f}</button>`).join('')}</div><button class="m-icon-btn" data-dismiss="rate-setup">${icon('x', 'sm')}</button></div>` : ''}
    ${o.actions.length ? `${label(`Action required (${o.actions.length})`, o.actions.length > 6 ? ` <a class="m-go" style="margin-left:auto;text-transform:none;letter-spacing:0" href="#/security">View all ${icon('chevron-right', 'sm')}</a>` : '')}<div class="m-grid c3">${o.actions.slice(0, 6).map((a, i) => `<div class="m-card m-actreq ${a.level === 'danger' ? 'danger' : ''}">
        <div class="ah">${chip(a.level === 'danger' ? 'circle-alert' : 'triangle-alert', a.level === 'danger' ? 't-danger' : 't-warn')}<span class="m-pill">${esc(a.badge)}</span></div>
        <b>${esc(a.title)}</b><p>${esc(a.text)}</p>
        <div class="fix">${a.fix.href ? `<a class="m-fix" href="${a.fix.href}">${esc(a.fix.label)} ${icon('arrow-right', 'sm')}</a>` : `<button class="m-fix" data-fix="${i}">${esc(a.fix.label)} ${icon('arrow-right', 'sm')}</button>`}</div></div>`).join('')}</div>` : ''}
    ${candidates.length ? `${label('Suggested next actions')}<div class="m-grid c3">${candidates.map(([id, ic, t, d, l, h]) => `<div class="m-card m-sugg" data-sugg="${id}"><div class="st">${chip(ic, '', 'sq')}<b>${esc(t)}</b><button class="x" data-dismiss="${id}" title="Dismiss">${icon('x', 'sm')}</button></div><p>${esc(d)}</p><div class="go">${go(l, h)}</div></div>`).join('')}</div>` : ''}
    ${label('Resource usage')}
    <div class="m-grid c2">
      <div class="m-card m-usage"><span class="ul">Disk Usage</span><span class="uv">${mb(s.disk.used)}${s.disk.max ? ` <small>/ ${mb(s.disk.max)}</small>` : ''}</span><span class="us">${s.disk.max ? `${Math.round(pctOf(s.disk.used, s.disk.max))}% used` : 'Unlimited'}</span>${mBar(s.disk.used, s.disk.max)}${go('Manage Files', '#/files')}</div>
      <div class="m-card m-usage"><span class="ul">Bandwidth</span><span class="uv">${mb(s.bandwidth.used)}${s.bandwidth.max ? ` <small>/ ${mb(s.bandwidth.max)}</small>` : ''}</span><span class="us">${s.bandwidth.max ? `${Math.round(pctOf(s.bandwidth.used, s.bandwidth.max))}% used this month` : 'Unlimited · this month'}</span>${mBar(s.bandwidth.used, s.bandwidth.max)}${go('View Performance', '#/performance')}</div>
    </div>
    ${label('Account overview')}
    <div class="m-card pad"><div class="m-ov">${ov.map(([ic, tone, l, v, h]) => `<a href="${h}">${chip(ic, tone)}<div><small>${esc(l)}</small><b>${esc(String(v))}</b></div></a>`).join('')}</div></div>
    ${label('General information')}
    <div class="m-card pad"><dl class="m-kv">
      <dt>Current user</dt><dd>${esc(state.me.user.username)} · ${esc(s.package)} plan</dd>
      <dt>Primary domain</dt><dd>${info.mainDomain ? `<a href="http://${esc(info.mainDomain)}" target="_blank" rel="noopener">${esc(info.mainDomain)} ${icon('external-link', 'sm')}</a>` : '—'}</dd>
      <dt>Shared IP address</dt><dd><span class="copy mono" data-copy="${esc(info.ip)}">${esc(info.ip)}</span></dd>
      <dt>Nameservers</dt><dd class="mono">${info.nameservers.map(esc).join(' · ')}</dd>
      <dt>Home directory</dt><dd class="mono">${esc(info.home)}</dd>
      <dt>Last login</dt><dd>${info.lastIp ? `${esc(info.lastIp)} · ${fmtDate(info.lastLogin)}` : '—'}</dd>
    </dl></div>
    ${o.ai ? `<div class="m-card pad" style="margin-top:16px;display:flex;gap:14px;align-items:center">${chip('sparkles', '', 'lg')}<div style="flex:1"><b style="color:var(--m-text)">Not sure where to start?</b><div class="muted small">The AI Assistant knows your websites, SSL, email and recent errors.</div></div><button class="btn light" data-ai>Ask AI</button></div>` : ''}`;

  $$('[data-dismiss]', el).forEach((b) => (b.onclick = async () => {
    const id = b.dataset.dismiss; (b.closest('[data-sugg]') || b.closest('[data-rate]')).remove();
    await savePrefs({ dismissed: [...new Set([...(prefs().dismissed || []), id])] });
  }));
  $$('[data-rate-v]', el).forEach((b) => (b.onclick = async () => { toast('Thanks for the feedback!'); $('[data-rate]', el).remove(); await savePrefs({ dismissed: [...new Set([...(prefs().dismissed || []), 'rate-setup'])] }); }));
  $$('[data-fix]', el).forEach((b) => (b.onclick = async () => {
    const a = o.actions[+b.dataset.fix];
    if (a.fix.act === 'issue-ssl') { const r = await POST(U(`/ssl/${a.fix.id}/issue`), { force: true }); watchJob(r.jobId, { title: 'Issuing SSL certificate', onDone: () => dashboard(el) }); }
  }));
  $$('[data-copy]', el).forEach((c) => (c.onclick = () => copyText(c.dataset.copy)));
  const ai = $('[data-ai]', el); if (ai) ai.onclick = () => openAssistant();
}
