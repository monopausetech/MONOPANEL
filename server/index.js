'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const settings = require('./lib/settings');
const auth = require('./lib/auth');
const jobs = require('./lib/jobs');
const { HttpError, ar, sha256 } = require('./lib/util');
const { DRY } = require('./lib/exec');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy ? 'loopback' : false);

app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// ---- Webhooks (no session; secret in URL) ----
const hooks = express.Router();
hooks.all('/git/:id/:token', ar(async (req, res) => {
  const d = db.prepare('SELECT * FROM domains WHERE id = ?').get(req.params.id);
  if (!d || !d.git_token || sha256(d.git_token) !== sha256(req.params.token)) return res.status(404).json({ error: 'Not found' });
  const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(d.user_id);
  if (owner.status !== 'active') return res.status(403).json({ error: 'Account suspended' });
  res.json({ ok: true, jobId: require('./services/git').queueDeploy(owner, d) });
}));
hooks.all('/update/:secret', ar(async (req, res) => {
  if (sha256(req.params.secret) !== sha256(settings.get('update_secret'))) return res.status(404).json({ error: 'Not found' });
  const branch = settings.get('update_branch') || 'main';
  const ref = req.body && req.body.ref;
  if (ref && ref !== `refs/heads/${branch}`) return res.json({ ok: true, skipped: `push to ${ref}` });
  res.json({ ok: true, jobId: require('./services/updater').queueUpdate() });
}));

app.use('/hooks', express.json({ limit: '5mb' }), hooks);
app.use('/json-api', express.urlencoded({ extended: false }), express.json(), require('./routes/whm'));

app.use('/api', express.json({ limit: '25mb' }), express.urlencoded({ extended: false, limit: '1mb' }), auth.authenticate);
app.use('/api', require('./routes/auth'));
app.use('/api/u', require('./routes/account'));
app.use('/api/vps', require('./routes/vps'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/reseller', require('./routes/reseller'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---- Static UI ----
const nm = (p) => path.join(config.root, 'node_modules', p);
app.use('/vendor/xterm', express.static(nm('@xterm/xterm'), { maxAge: '7d' }));
app.use('/vendor/xterm-fit', express.static(nm('@xterm/addon-fit'), { maxAge: '7d' }));
app.use('/vendor/codemirror', express.static(nm('codemirror'), { maxAge: '7d' }));
app.use('/vendor/lucide', express.static(nm('lucide-static'), { maxAge: '7d' }));
app.use('/vendor/font', express.static(nm('@fontsource-variable/plus-jakarta-sans'), { maxAge: '30d' }));
// Scripts and styles are revalidated on every load (cheap 304s), so after an update the browser never mixes
// new scripts with old styles. Images and fonts keep a short cache.
app.use(express.static(path.join(config.root, 'public'), {
  maxAge: '1h', index: false,
  setHeaders: (res, file) => { if (/\.(js|mjs|css|html|json)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); },
}));
const indexHtml = () => fs.readFileSync(path.join(config.root, 'public', 'index.html'), 'utf8');
app.get('*', (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.type('html').send(indexHtml()); });

// ---- Errors ----
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err instanceof HttpError ? err.status : err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}:`, err.stack || err.message);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: err.message || 'Server error' });
});

const server = http.createServer(app);
// Node drops any request not fully received in 5 minutes by default. nginx streams uploads to the panel as they
// arrive (proxy_request_buffering off), so a big file on a slow line was cut off midway. The panel only listens
// on 127.0.0.1 behind nginx (which has its own idle timeouts), so the whole-request limit is turned off.
server.requestTimeout = 0;
server.headersTimeout = 65000;
require('./terminal').attach(server);

// ---- Schedulers ----
function every(ms, fn, delay = 10000) {
  const run = () => Promise.resolve().then(fn).catch((e) => console.error('scheduler:', e.message));
  setTimeout(() => { run(); setInterval(run, ms).unref(); }, delay).unref();
}
const bandwidth = require('./lib/bandwidth');
every(60 * 1000, bandwidth.collect, 15000);
every(10 * 60 * 1000, () => require('./services/accounts').refreshUsage(), 20000);
every(60 * 60 * 1000, () => require('./services/files').sweepUploads(), 5 * 60000);
every(12 * 3600 * 1000, () => require('./services/ssl').sweep(), 5 * 60000);
every(10 * 60000, () => require('./services/ssl').autoSsl(), 2 * 60000);   // SSL appears by itself once DNS points here
every(5 * 60 * 1000, () => require('./services/backups').scheduledTick(), 60000);
every(6 * 3600 * 1000, () => require('./services/updater').autoTick(), 30 * 60000);
every(5 * 60 * 1000, () => require('./services/mailextras').autoresponderTick(), 20000);
every(10 * 60 * 1000, () => require('./services/pma').cleanup(), 90000);
every(24 * 3600 * 1000, () => { jobs.prune(30); bandwidth.prune(); db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()); db.prepare(`DELETE FROM audit WHERE created_at < datetime('now','-180 days')`).run(); }, 120000);

(async () => {
  try { await require('./services/webserver').ensureGlobal(); } catch (e) { console.error('nginx global config:', e.message); }
  try { require('./lib/jail').ensure(); } catch (e) { console.error('jail:', e.message); }
  require('./services/pma').ensure().catch((e) => console.error('phpMyAdmin SSO:', e.message));
  server.listen(config.port, config.host, () => {
    console.log(`MonoPanel ${config.version} listening on http://${config.host}:${config.port}${DRY ? ' (DRY-RUN: system commands are logged, not executed)' : ''}`);
    if (!db.prepare(`SELECT 1 FROM users WHERE role = 'admin'`).get()) console.log('No admin user yet. Create one with: npm run admin -- create-admin <username> <password>');
  });
})();

process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e && e.stack ? e.stack : e));
process.on('SIGTERM', () => { server.close(); process.exit(0); });
