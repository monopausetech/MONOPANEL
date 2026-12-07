# MonoPanel

A self-hosted hosting control panel with a cPanel-style account panel and a WHM-style admin panel. One Ubuntu server can host websites and apps, carve out VPS servers, run email and DNS, and import accounts from cPanel.

| Portal | URL | Who uses it |
|---|---|---|
| **MonoPanel** (cPanel-style) | `https://your-hostname:2083` | Hosting customers / accounts |
| **MonoPanel Admin** (WHM-style) | `https://your-hostname:2087` | You, the server owner |
| **Webmail** (Roundcube) | `https://your-hostname:2096` | Mailbox users |

---

## Install

On a **fresh Ubuntu 22.04 or 24.04** VPS (2 GB RAM minimum, 4 GB+ recommended), as root:

```bash
# from a release zip
unzip monopanel.zip && cd monopanel
MP_HOSTNAME=panel.yourdomain.com MP_EMAIL=you@yourdomain.com bash install.sh

# or straight from GitHub (private repo: add MP_UPDATE_TOKEN=github_pat_...)
git clone https://github.com/monopausetech/monopanel.git && cd monopanel
MP_HOSTNAME=panel.yourdomain.com MP_EMAIL=you@yourdomain.com \
MP_UPDATE_REPO=https://github.com/monopausetech/monopanel.git bash install.sh
```

The installer sets up Nginx, Apache (for `.htaccess` sites), PHP-FPM (8.1–8.3 by default, any of 7.4–8.4 with `MP_PHP_VERSIONS`), MariaDB, phpMyAdmin, Postfix + Dovecot + OpenDKIM + Roundcube, BIND, Pure-FTPd, Certbot, Incus (VPS), UFW and MonoPanel itself (systemd service `monopanel`). At the end it prints the admin login.

| Variable | Purpose |
|---|---|
| `MP_HOSTNAME` | Server hostname (panel, mail MX, FTP). Must resolve to the server for trusted SSL. |
| `MP_EMAIL` | Let's Encrypt account email. |
| `MP_ADMIN_USER` / `MP_ADMIN_PASS` | First administrator (password is random if empty). |
| `MP_PHP_VERSIONS` | e.g. `"7.4 8.1 8.2 8.3 8.4"` |
| `MP_UPDATE_REPO` / `MP_UPDATE_TOKEN` | GitHub repo for self-updates (+ token if private). |
| `MP_NO_VPS=1` | Skip Incus. |
| `MP_VPS_POOL_GB` | Size of the VPS storage pool (default 40% of free disk). |

### After installing

1. **DNS for the server:** create an `A` record for your hostname → server IP. To use your own nameservers, register `ns1`/`ns2.yourdomain.com` as glue records at your registrar pointing to the server IP. Then point customer domains at those nameservers, or just add `A` records.
2. **Trusted panel certificate:** go to *Admin → Server Settings → Issue SSL for hostname*. Mail and FTP use it too.
3. **Reverse DNS (PTR):** ask your VPS provider to set the IP's PTR record to your hostname. This matters for email delivery.
4. **Port 25 blocked?** Many providers block outbound SMTP. Set a relay in *Admin → Server Settings → Outgoing mail relay*. Zoho, Brevo, Mailgun and SES all work.
5. Create packages, then accounts. You can also import them from cPanel.

---

## What's inside

**MonoPanel: the account panel (cPanel-style)**
- **Files:** File Manager in the cPanel layout (tree, full toolbar, drag-and-drop/folder upload, code editor, visual HTML Editor, permissions, zip/tar, trash and restore, search), Disk Usage, FTP Accounts, Backups (full: files, DBs, mail, DNS, settings; restore whole or in parts), Git deploy with webhooks and deploy keys.
- **Databases:** MySQL databases, users, privileges, Database Wizard, phpMyAdmin with one-click sign-in (temporary MySQL user scoped to the account's databases), Remote MySQL.
- **Domains:** addon domains, subdomains, aliases (parked) and path redirects. A site can be PHP, Laravel, static, Node.js, Python, a reverse proxy, a redirect, or **point to a VPS**.
- **Email:** accounts with quotas, forwarders, catch-all, email routing (local/remote), autoresponders, email filters (Sieve), **Spam Filters** (Rspamd: threshold, Junk folder or subject tag, auto-delete, whitelist/blacklist), Track Delivery, deliverability checks (SPF/DKIM/DMARC/PTR with one-click repair), Webmail.
- **Metrics:** visitors, errors (Nginx + PHP), bandwidth per domain, raw access log downloads, resource usage and processes.
- **Security:** AutoSSL (Let's Encrypt) and custom certificates, SSH keys, IP Blocker, Directory Privacy, Hotlink Protection, 2FA (TOTP).
- **Software:** MultiPHP Manager, MultiPHP INI Editor (`.user.ini`), Node.js and Python apps (systemd-managed, auto-restart), Laravel Manager (artisan, queue worker, scheduler, `.env`), WordPress installer.
- **Advanced:** web Terminal, Cron Jobs, Indexes (directory listing), custom Error Pages, Process Manager, Jobs & Logs.
- **VPS Manager:**
  - Incus system containers with their own root, CPU/RAM/disk limits and an SSH port.
  - Templates: Clean, LEMP, Node.js, Docker, or a full **MonoPanel inside** the VPS.
  - Web console, VPS file manager, port forwards, domains routed into the VPS with free SSL, snapshots, resize and rebuild.

**MonoPanel Admin (WHM-style)**
- Live server dashboard; accounts (create, modify, suspend, unsuspend, terminate, log in as); packages (limits + shell mode: none / jailed / full).
- **Resellers:** reseller logins with their own WHM-style portal. They create and manage only their own accounts, up to a set number, using the packages you allow.
- **cPanel Transfer Tool:** connect to WHM/cPanel with an API token, or upload/URL/server-path a backup. It imports domains, files, DBs with their users and passwords, mailboxes with their passwords, forwarders, cron, DNS (old IP swapped for the new one), SSL, DKIM keys and FTP accounts. Imported sites get `.htaccess` support turned on.
- Service Manager, UFW firewall, root terminal, server file manager, DNS zones, backups and schedule, activity log, administrators, branding (name, logo, colour).
- **API tokens + WHM-compatible API** (`/json-api/createacct`, `suspendacct`, `unsuspendacct`, `removeacct`, `changepackage`, `passwd`, `listaccts`, `accountsummary`, `listpkgs`) with `Authorization: whm admin:TOKEN`. Plug in your Paystack billing.
- **Self-update from GitHub** (see below).

---

## Self-update from GitHub

1. Push this folder to a GitHub repo (e.g. `monopausetech/monopanel`):
   ```bash
   cd monopanel
   git remote add origin https://github.com/monopausetech/monopanel.git
   git push -u origin main
   ```
2. In *Admin → Updates*, set the repo URL and branch. For a private repo, add a fine-grained token with read-only **Contents** access.
3. Choose how updates arrive:
   - **Instant:** add the webhook URL shown on that page to GitHub (*Settings → Webhooks*, push events). Every push to the branch updates every server.
   - **Automatic:** tick *Install updates automatically*. Servers check every 6 hours.
   - **Manual:** *Check for updates → Update now*. *Roll back* returns to the previous commit.

The updater runs `git reset --hard` to the branch, reinstalls npm packages if `package.json`/`package-lock.json` changed, runs `scripts/post-update.sh` if present, then restarts the panel. Hosted sites keep running. Your data lives outside the code folder (`/var/lib/monopanel`, `/etc/monopanel`), so updates never touch it.

---

## Layout on the server

| Path | What |
|---|---|
| `/opt/monopanel` | Panel code (git checkout) |
| `/etc/monopanel/panel.env` | Panel environment (port, data dir) |
| `/var/lib/monopanel/monopanel.db` | Panel database (SQLite) |
| `/var/lib/monopanel/backups/<user>/` | Account backups |
| `/home/<user>/` | Account home: `public_html`, addon domain folders, `mail/<domain>/<box>`, `logs`, `tmp` |
| `/etc/nginx/sites-available/mp-<domain>.conf` | Generated vhosts (do not edit by hand) |
| `/etc/php/<v>/fpm/pool.d/mp-<user>.conf` | Per-account PHP-FPM pools |
| `/etc/bind/monopanel/` | DNS zones |
| `/etc/postfix/monopanel/`, `/etc/dovecot/monopanel/passwd` | Mail maps |

Each account is a separate Linux user. PHP runs as that user in its own FPM pool, homes are `750` with only the web server in the group, and every File Manager action runs as the account user. Accounts cannot read each other's files.

### CLI

```bash
cd /opt/monopanel
npm run admin -- create-admin <username> <password>
npm run admin -- reset-password <username> <password>
npm run admin -- disable-2fa <username>
npm run admin -- set <setting> <value>      # e.g. set hostname panel.example.com
npm run admin -- rebuild                     # regenerate all web/mail/DNS/FTP config
systemctl restart monopanel
journalctl -u monopanel -f
```

### Development (any OS)

```bash
npm install
npm run dev   # dry-run mode: http://127.0.0.1:7080, system commands are logged, not executed
MP_DRY_RUN=1 MP_DATA_DIR=./data node server/cli.js create-admin admin 'devpassword1'
```

---

## Notes and limits

- **Nginx is the front web server.** Sites with `.htaccess` support enabled (the default for cPanel imports) are passed to Apache on `127.0.0.1:8081`. `php_value` lines in `.htaccess` (mod_php only) must move to the MultiPHP INI Editor. The importer flags them.
- **Disk quotas** are measured every 30 minutes and enforced on uploads and new resources. Filesystem-level quotas are not used.
- **VPS servers are system containers** (Incus). Each is a full Ubuntu/Debian system with its own root and systemd, sharing the host kernel. They can't run Windows or custom kernels. Docker and MonoPanel-inside templates enable nesting.
- **Shell access per package:** *None*, *Jailed* (bubblewrap sandbox — the account sees only its own home, its own processes and a read-only system; used for the web terminal, SSH/SFTP and cron), or *Full* (normal shell, trusted customers only).
- **Spam filtering** uses Rspamd as a Postfix milter. Spam is tagged per account policy and filed into the mailbox's *Junk* folder by a global Sieve script. The GTUBE test string is always rejected by Rspamd by design.
