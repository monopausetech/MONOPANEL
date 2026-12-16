'use strict';
// Nginx (front), Apache (optional, for .htaccess sites) and per-account PHP-FPM pools.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const { run, writeFile, readFile, exists, removeFile, symlink, mkdirp, service, DRY } = require('../lib/exec');
const { phpVersions } = require('../lib/system');
const { HttpError } = require('../lib/util');

const ETC = config.etcDir;
const V6 = DRY || fs.existsSync('/proc/net/if_inet6'); // hosts booted without IPv6 cannot bind [::]
const sock = (u, ver) => `/run/php/mp-${u}-${ver}.sock`;
const nginxFile = (domain) => `${config.nginxAvailable}/mp-${domain}.conf`;
const nginxLink = (domain) => `${config.nginxEnabled}/mp-${domain}.conf`;
const apacheFile = (domain) => `${config.apacheAvailable}/mp-${domain}.conf`;
const apacheLink = (domain) => `${config.apacheEnabled}/mp-${domain}.conf`;
const htpasswdFile = (id) => `${ETC}/htpasswd/${id}`;

function defaultPhp() {
  const vers = phpVersions();
  const pref = settings.get('default_php');
  return vers.includes(pref) ? pref : vers[vers.length - 1] || '8.3';
}

// ---------------- PHP-FPM ----------------
function phpShim(ver) {
  const dir = `${ETC}/php-bin/${ver}`;
  if (!exists(`${dir}/php`)) symlink(`/usr/bin/php${ver}`, `${dir}/php`);
  return dir;
}
function poolFile(u, ver) { return `${config.phpDir}/${ver}/fpm/pool.d/mp-${u}.conf`; }
function poolConfig(user, ver) {
  const u = user.linux_user; const home = `${config.homeBase}/${u}`;
  return `; Managed by MonoPanel — account ${user.username}
[mp-${u}]
user = ${u}
group = ${u}
listen = ${sock(u, ver)}
listen.owner = www-data
listen.group = www-data
listen.mode = 0660
pm = ondemand
pm.max_children = 12
pm.process_idle_timeout = 20s
pm.max_requests = 500
chdir = /
catch_workers_output = yes
php_admin_flag[log_errors] = on
php_admin_value[error_log] = ${home}/logs/php${ver}-error.log
php_admin_value[upload_tmp_dir] = ${home}/tmp
php_admin_value[sys_temp_dir] = ${home}/tmp
php_admin_value[user_ini.cache_ttl] = 30
php_value[session.save_path] = ${home}/tmp
php_value[upload_max_filesize] = 128M
php_value[post_max_size] = 128M
php_value[memory_limit] = 256M
php_value[max_execution_time] = 120
env[PATH] = ${ETC}/php-bin/${ver}:/usr/local/bin:/usr/bin:/bin
env[TMPDIR] = ${home}/tmp
env[HOME] = ${home}
`;
}
async function ensurePool(user, ver) {
  phpShim(ver);
  const file = poolFile(user.linux_user, ver);
  const content = poolConfig(user, ver);
  if (readFile(file) === content) return;
  writeFile(file, content);
  await service('reload', `php${ver}-fpm`, { allowFail: true });
}
// Remove pools for PHP versions this account no longer uses.
async function syncPools(user) {
  const used = new Set(db.prepare(`SELECT DISTINCT php_version FROM domains WHERE user_id = ? AND type IN ('php','laravel') AND php_version IS NOT NULL`).all(user.id).map((r) => r.php_version));
  for (const ver of phpVersions()) {
    if (used.has(ver)) await ensurePool(user, ver);
    else if (exists(poolFile(user.linux_user, ver))) {
      removeFile(poolFile(user.linux_user, ver));
      await service('reload', `php${ver}-fpm`, { allowFail: true });
    }
  }
}
async function removeAllPools(linuxUser) {
  for (const ver of phpVersions()) {
    if (exists(poolFile(linuxUser, ver))) { removeFile(poolFile(linuxUser, ver)); await service('reload', `php${ver}-fpm`, { allowFail: true }); }
  }
}

// ---------------- Helpers ----------------
function serverNames(d) {
  const names = [d.domain];
  if (d.www) names.push(`www.${d.domain}`);
  for (const a of db.prepare(`SELECT domain, www FROM domains WHERE parent_id = ? AND kind = 'alias'`).all(d.id)) {
    names.push(a.domain); if (a.www) names.push(`www.${a.domain}`);
  }
  return names;
}
function sslPaths(d) {
  if (!d.ssl) return null;
  if (d.ssl_source === 'custom') return { cert: `${ETC}/ssl/domains/${d.domain}.crt`, key: `${ETC}/ssl/domains/${d.domain}.key` };
  return { cert: `/etc/letsencrypt/live/${d.domain}/fullchain.pem`, key: `/etc/letsencrypt/live/${d.domain}/privkey.pem` };
}
function upstreamFor(d) {
  if (d.type === 'node' || d.type === 'python') return `http://127.0.0.1:${d.app_port}`;
  if (d.type === 'vps') return d.local_port ? `http://127.0.0.1:${d.local_port}` : null;   // port is set by vps.mapDomain right after
  if (d.type === 'proxy') return d.proxy_target.replace(/\/$/, '');
  if ((d.type === 'php' || d.type === 'laravel') && d.htaccess) return `http://127.0.0.1:${config.apachePort}`;
  return null;
}
function isPrivateTarget(url) {
  try { const h = new URL(url).hostname; return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost$)/.test(h); } catch (_) { return true; }
}

function proxyBlock(upstream, d) {
  const hostHeader = d.type === 'proxy' && !isPrivateTarget(upstream) ? '$proxy_host' : '$host';
  return `        proxy_pass ${upstream};
        proxy_http_version 1.1;
        proxy_set_header Host ${hostHeader};
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $mp_connection_upgrade;
        proxy_read_timeout 300s;
        proxy_buffering off;${upstream.startsWith('https') ? '\n        proxy_ssl_server_name on;' : ''}`;
}
function phpLocation(u, ver) {
  return `    location ~ \\.php$ {
        try_files $uri =404;
        fastcgi_split_path_info ^(.+\\.php)(/.+)$;
        fastcgi_pass unix:${sock(u, ver)};
        fastcgi_index index.php;
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
        fastcgi_param PATH_INFO $fastcgi_path_info;
        fastcgi_read_timeout 300;
        fastcgi_buffers 16 16k;
        fastcgi_buffer_size 32k;
    }`;
}

function siteBody(d, user, privacy, redirects) {
  const u = user.linux_user;
  const L = [];
  for (const r of redirects) L.push(`    location = ${r.path} { return ${r.code} ${r.target}; }`);
  if (d.type === 'redirect') {
    L.push(`    location / { return ${d.redirect_code || 301} ${d.redirect_url.replace(/\/$/, '')}${d.redirect_keep_path ? '$request_uri' : ''}; }`);
    return L.join('\n');
  }
  const upstream = upstreamFor(d);
  // A VPS site whose forward port is not assigned yet (it is, moments later, by vps.mapDomain).
  if (d.type === 'vps' && !upstream) { L.push('    location / { return 503; }'); return L.join('\n'); }
  const isPhp = (d.type === 'php' || d.type === 'laravel') && !d.htaccess;
  if (d.doc_root && d.type !== 'proxy' && d.type !== 'vps') L.push(`    root ${d.doc_root};`);
  const hl = JSON.parse(user.hotlink || '{}');
  if (hl.enabled && !upstream) {
    // Each domain plus its subdomains; skip names already covered by a wildcard (nginx rejects overlaps)
    const all = [...new Set([...db.prepare('SELECT domain FROM domains WHERE user_id = ?').all(user.id).map((x) => x.domain), ...(hl.extra || []).map((x) => x.replace(/^\*\./, ''))])];
    const roots = all.filter((x) => !all.some((y) => y !== x && x.endsWith('.' + y)));
    const names = roots.flatMap((x) => [x, `*.${x}`]);
    const exts = String(hl.exts || 'jpg,jpeg,gif,png,bmp,webp').split(',').map((e) => e.trim().toLowerCase()).filter((e) => /^[a-z0-9]{1,8}$/.test(e));
    L.push(`    location ~* \\.(${exts.join('|')})$ {\n        valid_referers ${hl.allowEmpty === false ? '' : 'none '}blocked ${names.join(' ')};\n        if ($invalid_referer) { return 403; }\n        try_files $uri =404;\n        expires 7d;\n        access_log off;\n    }`);
  }
  if (upstream) {
    L.push(`    location / {\n${proxyBlock(upstream, d)}\n    }`);
    L.push(`    location @mp_upstream {\n${proxyBlock(upstream, d)}\n    }`);
  } else if (isPhp) {
    L.push('    index index.php index.html index.htm default.html default.htm home.html home.htm;');
    L.push('    location / {\n        try_files $uri $uri/ /index.php?$query_string;\n    }');
    L.push(phpLocation(u, d.php_version));
    L.push('    location ~* \\.(?:css|js|mjs|jpg|jpeg|gif|png|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm)$ {\n        expires 7d;\n        access_log off;\n        try_files $uri /index.php?$query_string;\n    }');
    L.push('    location ~ /\\.(?!well-known) { deny all; }');
  } else {
    L.push('    index index.html index.htm default.html default.htm home.html home.htm;');
    L.push('    location / {\n        try_files $uri $uri/ =404;\n    }');
    L.push('    location ~ /\\.(?!well-known) { deny all; }');
  }
  // Per-folder rules: Directory Privacy (auth) and Indexes (listing) merged per path.
  const paths = new Map();
  for (const p of privacy) paths.set(p.path.replace(/\/?$/, '/'), { privacy: p });
  for (const x of db.prepare('SELECT * FROM dir_indexes WHERE domain_id = ?').all(d.id)) {
    const k = x.path.replace(/\/?$/, '/'); paths.set(k, { ...(paths.get(k) || {}), index: true });
  }
  for (const [loc, o] of paths) {
    const inner = upstream ? proxyBlock(upstream, d)
      : isPhp ? `        try_files $uri $uri/ /index.php?$query_string;\n    ${phpLocation(u, d.php_version).replace(/\n/g, '\n    ')}`
        : '        try_files $uri $uri/ =404;';
    const auth = o.privacy ? `        auth_basic "${(o.privacy.label || 'Restricted').replace(/["\\]/g, '')}";\n        auth_basic_user_file ${htpasswdFile(o.privacy.id)};\n` : '';
    const idx = o.index && !upstream ? '        autoindex on;\n        autoindex_localtime on;\n' : '';
    L.push(`    location ^~ ${loc} {\n${auth}${idx}${inner}\n    }`);
  }
  // Custom error pages (files <code>.html in the document root)
  if (!upstream) {
    const ep = JSON.parse(d.error_pages || '{}');
    for (const code of Object.keys(ep).filter((c) => ep[c])) L.push(`    error_page ${code} /${code}.html;`);
  }
  return L.join('\n');
}

function nginxConfig(d, user) {
  const names = serverNames(d).join(' ');
  const blocks = db.prepare('SELECT ip FROM ip_blocks WHERE user_id = ?').all(user.id).map((b) => `    deny ${b.ip};`).join('\n');
  const privacy = db.prepare('SELECT * FROM dir_privacy WHERE domain_id = ?').all(d.id);
  const redirects = db.prepare('SELECT * FROM redirects WHERE domain_id = ? ORDER BY id').all(d.id);
  const suspended = user.status === 'suspended';
  const upstream = upstreamFor(d);
  const acme = `    location ^~ /.well-known/acme-challenge/ {\n        root ${config.acmeRoot};\n        default_type text/plain;\n        try_files $uri ${upstream && !suspended ? '@mp_upstream' : '=404'};\n    }`;
  const logs = `    access_log ${config.nginxLogDir}/${d.domain}.access.log combined;\n    access_log ${config.nginxLogDir}/bandwidth.log mp_bw;\n    error_log ${config.nginxLogDir}/${d.domain}.error.log warn;`;
  const body = suspended
    ? `    root /usr/share/monopanel/pages;\n    location / { try_files /suspended.html =503; }`
    : siteBody(d, user, privacy, redirects);
  const ssl = sslPaths(d);
  const out = [`# Managed by MonoPanel — do not edit (changes are overwritten). Account: ${user.username}, domain #${d.id}`];
  out.push(`server {
    listen 80;${V6 ? '\n    listen [::]:80;' : ''}
    server_name ${names};
${logs}
${blocks}
${acme}
${ssl && d.force_https && !suspended ? '    location / { return 301 https://$host$request_uri; }' : body}
}`);
  if (ssl) {
    out.push(`server {
    listen 443 ssl http2;${V6 ? '\n    listen [::]:443 ssl http2;' : ''}
    server_name ${names};
    ssl_certificate ${ssl.cert};
    ssl_certificate_key ${ssl.key};
    include ${ETC}/nginx/ssl-params.conf;
${logs}
${blocks}
${acme}
${body}
}`);
  }
  return out.join('\n\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

function apacheExtras(d, user, root) {
  const out = [];
  for (const x of db.prepare('SELECT * FROM dir_indexes WHERE domain_id = ?').all(d.id)) out.push(`    <Directory ${root}${x.path.replace(/\/$/, '')}>\n        Options +Indexes\n    </Directory>`);
  const ep = JSON.parse(d.error_pages || '{}');
  for (const code of Object.keys(ep).filter((c) => ep[c])) out.push(`    ErrorDocument ${code} /${code}.html`);
  const hl = JSON.parse(user.hotlink || '{}');
  if (hl.enabled) {
    const doms = db.prepare('SELECT domain FROM domains WHERE user_id = ?').all(user.id).map((x) => x.domain.replace(/\./g, '\\.'));
    const extra = (hl.extra || []).map((x) => x.replace(/^\*\./, '').replace(/\./g, '\\.'));
    const exts = String(hl.exts || 'jpg,jpeg,gif,png,bmp,webp').split(',').map((e) => e.trim().toLowerCase()).filter((e) => /^[a-z0-9]{1,8}$/.test(e));
    out.push('    RewriteEngine On');
    if (hl.allowEmpty !== false) out.push('    RewriteCond %{HTTP_REFERER} !^$');
    out.push(`    RewriteCond %{HTTP_REFERER} !^https?://([^/]+\\.)?(${[...doms, ...extra].join('|')})(/|:|$) [NC]`);
    out.push(`    RewriteRule \\.(${exts.join('|')})$ - [F,NC]`);
  }
  return out.length ? out.join('\n') + '\n' : '';
}

function apacheConfig(d, user) {
  const names = serverNames(d);
  const root = d.doc_root;
  return `# Managed by MonoPanel — do not edit. Account: ${user.username}
<VirtualHost 127.0.0.1:${config.apachePort}>
    ServerName ${names[0]}
${names.length > 1 ? `    ServerAlias ${names.slice(1).join(' ')}\n` : ''}    DocumentRoot ${root}
    <Directory ${root}>
        Options -Indexes +SymLinksIfOwnerMatch
        AllowOverride All
        Require all granted
    </Directory>
    <FilesMatch "\\.php$">
        SetHandler "proxy:unix:${sock(user.linux_user, d.php_version)}|fcgi://localhost"
    </FilesMatch>
    DirectoryIndex index.php index.html index.htm
${apacheExtras(d, user, root)}    SetEnvIf X-Forwarded-Proto "^https$" HTTPS=on
    ErrorLog ${config.nginxLogDir}/${d.domain}.apache-error.log
    CustomLog /dev/null common
</VirtualHost>
`;
}

// ---------------- Apply / test / rollback ----------------
let chain = Promise.resolve();
const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

async function testNginx() {
  if (DRY) return;
  const r = await run('nginx', ['-t'], { allowFail: true });
  if (r.code !== 0) throw new HttpError(500, `Nginx config test failed: ${r.stderr.split('\n').filter((l) => /emerg|error/.test(l)).join(' ').slice(0, 600)}`);
}
async function testApache() {
  if (DRY || !fs.existsSync('/usr/sbin/apache2ctl')) return;
  const r = await run('apache2ctl', ['configtest'], { allowFail: true });
  if (r.code !== 0) throw new HttpError(500, `Apache config test failed: ${r.stderr.slice(0, 600)}`);
}

// changes: [{file, content}] (content null = delete), links: [{target, link}] / [{link, remove:true}]
async function applyFiles(changes, { nginx = true, apache = false } = {}) {
  return serial(async () => {
    const backup = changes.map((c) => ({ file: c.file, prev: readFile(c.file), link: c.link, linkExisted: c.link ? exists(c.link) : false }));
    try {
      for (const c of changes) {
        if (c.content === null) { removeFile(c.file); if (c.link) removeFile(c.link); }
        else { writeFile(c.file, c.content); if (c.link) symlink(c.file, c.link); }
      }
      if (nginx) await testNginx();
      if (apache) await testApache();
    } catch (e) {
      for (const b of backup) {
        if (b.prev === null) { removeFile(b.file); if (b.link && !b.linkExisted) removeFile(b.link); }
        else { writeFile(b.file, b.prev); if (b.link && b.linkExisted) symlink(b.file, b.link); }
      }
      throw e;
    }
    if (nginx) await service('reload', 'nginx');
    if (apache) await service('reload', 'apache2', { allowFail: true });
  });
}

async function applyDomain(domainId) {
  const d = db.prepare('SELECT * FROM domains WHERE id = ?').get(domainId);
  if (!d) return;
  if (d.kind === 'alias') return applyDomain(d.parent_id); // aliases live in the parent's server block
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(d.user_id);
  if ((d.type === 'php' || d.type === 'laravel')) await ensurePool(user, d.php_version);
  const useApache = (d.type === 'php' || d.type === 'laravel') && !!d.htaccess;
  const changes = [{ file: nginxFile(d.domain), link: nginxLink(d.domain), content: nginxConfig(d, user) }];
  const hadApache = exists(apacheFile(d.domain));
  if (useApache) changes.push({ file: apacheFile(d.domain), link: apacheLink(d.domain), content: apacheConfig(d, user) });
  else if (hadApache) changes.push({ file: apacheFile(d.domain), link: apacheLink(d.domain), content: null });
  await applyFiles(changes, { nginx: true, apache: useApache || hadApache });
}

async function removeDomainConfig(domain) {
  const hadApache = exists(apacheFile(domain));
  await applyFiles([
    { file: nginxFile(domain), link: nginxLink(domain), content: null },
    ...(hadApache ? [{ file: apacheFile(domain), link: apacheLink(domain), content: null }] : []),
  ], { nginx: true, apache: hadApache });
}

async function rebuildUser(userId) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return;
  for (const d of db.prepare(`SELECT id FROM domains WHERE user_id = ? AND kind != 'alias'`).all(userId)) await applyDomain(d.id);
  await syncPools(user);
}

// htpasswd for Directory Privacy
async function writeHtpasswd(privacy) {
  const users = JSON.parse(privacy.users || '[]');
  writeFile(htpasswdFile(privacy.id), users.map((x) => `${x.u}:${x.hash}`).join('\n') + '\n', { mode: 0o640 });
  if (!DRY) { try { const gid = Number((await run('id', ['-g', 'www-data'])).stdout.trim()); fs.chownSync(htpasswdFile(privacy.id), 0, gid); } catch (_) {} }
}
async function apr1(password) {
  const r = await run('openssl', ['passwd', '-apr1', '-stdin'], { input: password + '\n', dryStdout: '$apr1$dry$hash' });
  return r.stdout.trim();
}

// The MonoPanel logo files (public/img), inlined into pages nginx serves without the panel.
function readBrand(file) {
  try { return fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', file), 'utf8').replace(/<title>[^<]*<\/title>/, '').trim(); } catch (_) { return ''; }
}
// Shown at https://<hostname>/ and for any name that is not a website here. Links are built from the
// address the visitor used, so it works for the hostname and the bare IP alike.
const LANDING = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MonoPanel</title><link rel="icon" href="data:image/svg+xml,${encodeURIComponent(readBrand('favicon.svg'))}"><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:radial-gradient(600px 320px at 20% 10%,#e3f4fd,transparent 70%),#f3f8fd;color:#1c3352}
main{width:min(440px,92vw);background:#fff;border:1px solid #e3ecf5;border-radius:24px;padding:32px;box-shadow:0 30px 70px rgba(0,54,99,.12)}
h1{margin:0 0 14px}h1 svg{display:block;height:58px;width:auto;margin:0 auto}p{margin:0 0 20px;color:#5c6575;text-align:center}
a{display:block;text-decoration:none;color:inherit;border:1px solid #e3ecf5;border-radius:14px;padding:14px 16px;margin-top:10px;transition:transform .15s,border-color .15s}a:hover{transform:translateY(-1px)}
a:hover{border-color:#0877c2}b{display:block}span{color:#6b7380;font-size:14px}
</style></head><body><main><h1>${readBrand('monopanel-logo.svg')}</h1><p>Sign in to:</p>
<a id="cp" href="#"><b>cPanel</b><span>Websites, email, files and databases</span></a>
<a id="whm" href="#"><b>WHM</b><span>Server administration</span></a>
<a id="wm" href="#"><b>Webmail</b><span>Read and send email</span></a>
</main><script>var h=location.hostname;document.getElementById('cp').href='https://'+h+':2083/';document.getElementById('whm').href='https://'+h+':2087/';document.getElementById('wm').href='https://'+h+':2096/';</script></body></html>
`;

// Global nginx pieces every MonoPanel vhost relies on. Written at panel start-up (idempotent).
async function ensureGlobal() {
  mkdirp(config.nginxLogDir, 0o755);
  mkdirp(config.acmeRoot + '/.well-known/acme-challenge', 0o755);
  mkdirp(`${ETC}/htpasswd`, 0o750);
  if (!DRY) { try { const gid = Number((await run('id', ['-g', 'www-data'])).stdout.trim()); fs.chownSync(`${ETC}/htpasswd`, 0, gid); fs.chmodSync(ETC, 0o755); } catch (_) {} }
  const conf = `# Managed by MonoPanel
log_format mp_bw '$host $bytes_sent $remote_addr';
map $http_upgrade $mp_connection_upgrade { default upgrade; '' close; }
server_names_hash_bucket_size 128;
client_max_body_size ${settings.get('upload_limit_mb') || 256}m;
`;
  const sslParams = `# Managed by MonoPanel
ssl_protocols TLSv1.2 TLSv1.3;
ssl_prefer_server_ciphers off;
ssl_session_cache shared:MPSSL:10m;
ssl_session_timeout 1d;
add_header Strict-Transport-Security "max-age=31536000" always;
`;
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>Account Suspended</title><style>body{font-family:system-ui,sans-serif;background:#f4f6f9;color:#333;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}div{text-align:center}h1{font-weight:600}</style></head><body><div><h1>This Account Has Been Suspended</h1><p>Please contact the site owner or hosting provider.</p></div></body></html>`;
  writeFile('/usr/share/monopanel/pages/suspended.html', page);
  writeFile('/usr/share/monopanel/pages/index.html', LANDING);
  const changes = [];
  // Older installs closed https://<hostname>/ (return 444 — browsers show ERR_HTTP2_PROTOCOL_ERROR) and gave
  // http://<hostname>/ a 404. Both now show the landing page with links to cPanel, WHM and Webmail.
  const site = '/etc/nginx/sites-available/monopanel.conf';
  const cur = readFile(site);
  if (cur) {
    const next = cur
      .replace('    location / { return 404; }', `    location / { root /usr/share/monopanel/pages; try_files /index.html =404; }`)
      .replace('    return 444;', `    location ^~ /.well-known/acme-challenge/ { root ${config.acmeRoot}; default_type text/plain; }\n    location / { root /usr/share/monopanel/pages; try_files /index.html =404; }`);
    if (next !== cur) changes.push({ file: site, content: next });
  }
  if (readFile('/etc/nginx/conf.d/monopanel.conf') !== conf) changes.push({ file: '/etc/nginx/conf.d/monopanel.conf', content: conf });
  if (readFile(`${ETC}/nginx/ssl-params.conf`) !== sslParams) changes.push({ file: `${ETC}/nginx/ssl-params.conf`, content: sslParams });
  if (changes.length && exists('/etc/nginx/nginx.conf')) await applyFiles(changes, { nginx: true });
  else for (const c of changes) writeFile(c.file, c.content);
}

// .user.ini (MultiPHP INI Editor)
const INI_KEYS = ['memory_limit', 'upload_max_filesize', 'post_max_size', 'max_execution_time', 'max_input_time', 'max_input_vars',
  'display_errors', 'error_reporting', 'session.gc_maxlifetime', 'date.timezone', 'output_buffering', 'short_open_tag', 'zlib.output_compression'];

module.exports = {
  defaultPhp, ensureGlobal, ensurePool, syncPools, removeAllPools, applyDomain, removeDomainConfig, rebuildUser, applyFiles,
  writeHtpasswd, apr1, htpasswdFile, serverNames, sslPaths, phpShim, INI_KEYS, nginxConfig, testNginx, sock,
};
