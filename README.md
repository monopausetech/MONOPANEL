# MonoPanel

A self-hosted hosting control panel with a cPanel-style account panel and a WHM-style admin panel. One Ubuntu server can host websites and apps, carve out VPS servers, run email and DNS, and import accounts from cPanel.

| Portal | URL | Who uses it |
|---|---|---|
| **MonoPanel** (cPanel-style) | `https://your-hostname:2083` | Hosting customers / accounts |
| **MonoPanel Admin** (WHM-style) | `https://your-hostname:2087` | You, the server owner |
| **Webmail** (Roundcube) | `https://your-hostname:2096` | Mailbox users |

---

## Setup wizard (Windows): `setup.bat`

The easiest way to get a server running. Download this folder to your PC and double-click **`setup.bat`**. It asks for:

1. **Your VPS:** IP address, SSH port and user.
2. **The panel:** hostname (e.g. `panel.yourdomain.com`), nameserver domain (`ns1`/`ns2`), your email, administrator username and password (or a generated one), PHP versions, VPS hosting on/off, automatic updates on/off.
3. **Email sending (optional):** an outgoing relay such as Brevo, Mailgun or Amazon SES, for providers that block port 25.
4. **Your first hosting account (optional):** domain, cPanel username and password, package, a mailbox (e.g. `info@`) and a MySQL database.

Then it **uploads this folder** to the server (no GitHub needed) and installs everything. It also creates the account, mailbox, database and relay. At the end it prints every login and the DNS records to set at your registrar, and can save them to your Desktop.

- You type the SSH password once. The wizard installs an SSH key so later connections don't ask again.
- The install runs in the background on the server, so a dropped connection doesn't stop it (`deploy.bat` → *Watch a running install*).
- Your answers (never passwords) are saved in `setup.cfg`, so re-running only needs Enter.
- **If an install stops with an error:** fix the cause (or update this folder) and run `setup.bat` again. An install that did not reach the end is run again from the start (every step is safe to repeat); only a finished install is treated as "already installed".
- **Re-run it on a server that already has MonoPanel:** it uploads your local files as an update (a backup is kept on the server) and creates any new account you enter.

## One-click deploy from your computer

You need a **fresh Ubuntu 22.04 or 24.04** VPS (2 GB RAM minimum, 4 GB+ recommended) and its root (or sudo) SSH login.

**Windows:** double-click **`deploy.bat`**. **macOS / Linux:** run `./deploy.sh`. (`deploy` installs/updates from **GitHub**; `setup.bat` uploads **your local folder**.)

The first run asks for the VPS IP, SSH port/user, panel hostname and your email, and saves them in `deploy.cfg` (no passwords are stored). Then it connects over SSH (you type the SSH password; option 9 installs an SSH key so you never have to again) and:

- **New server:** downloads MonoPanel from GitHub and runs the full installer. The installer runs in the background on the server, so a dropped connection doesn't stop it (option 4 re-attaches). At the end it prints the admin login.
- **Already installed:** pulls the latest commit from GitHub, installs dependencies, applies config changes and restarts the panel. If `npm` fails it rolls back automatically.
- If you have local commits that aren't on GitHub yet, it offers to push them first.

The menu also has server status, panel logs, “show admin login”, “reset admin password” and “open the panel”. Every option works without the menu too, e.g. `deploy.bat deploy`, `deploy.bat status`, `./deploy.sh update`.

> Self-updates after that are automatic: the server checks GitHub every 6 hours, and the installer prints a webhook URL. Add it to GitHub (*Settings → Webhooks*) and every push updates the server within seconds.

## Install by hand

On a **fresh Ubuntu 22.04 or 24.04** VPS (2 GB RAM minimum, 4 GB+ recommended), as root:

```bash
# from a release zip
unzip monopanel.zip && cd monopanel
MP_HOSTNAME=panel.yourdomain.com MP_EMAIL=you@yourdomain.com bash install.sh

# or straight from GitHub (self-updates come from the repo you cloned)
git clone https://github.com/monopausetech/MONOPANEL.git && cd MONOPANEL
MP_HOSTNAME=panel.yourdomain.com MP_EMAIL=you@yourdomain.com bash install.sh
```

The installer installs **Node.js 22** (NodeSource) if the server has an older version, then checks that the panel's database and terminal modules really run on it (rebuilding them from source if needed). It sets up Nginx, Apache (for `.htaccess` sites), PHP-FPM (8.1–8.3 by default, any of 7.4–8.4 with `MP_PHP_VERSIONS`), MariaDB, phpMyAdmin, Postfix + Dovecot + OpenDKIM + Roundcube, BIND, Pure-FTPd, Certbot, Incus (VPS), UFW and MonoPanel itself (systemd service `monopanel`). At the end it prints the admin login.

| Variable | Purpose |
|---|---|
| `MP_HOSTNAME` | Server hostname (panel, mail MX, FTP). Must resolve to the server for trusted SSL. |
| `MP_EMAIL` | Let's Encrypt account email. |
| `MP_ADMIN_USER` / `MP_ADMIN_PASS` | First administrator (password is random if empty). |
| `MP_PHP_VERSIONS` | e.g. `"7.4 8.1 8.2 8.3 8.4"` |
| `MP_UPDATE_REPO` / `MP_UPDATE_TOKEN` | GitHub repo for self-updates (+ token if private). Defaults to the repo you cloned. |
| `MP_AUTO_UPDATE=0` | Don't install new commits automatically (on by default when a repo is set). |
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

**Two interfaces (each account can switch in Account Preferences; the admin picks the default):**
- **Meridian** (default) — the new goal-based cPanel layout: a dashboard with *Action Required*, *Suggested Next Actions*, resource usage and account overview; six hubs (**Websites & Apps, Email, Files, Databases, Security, Performance**) plus Develop (Terminal, VPS, Cron, All Tools); an **Add Website** wizard (WordPress, Laravel, Node.js, Python, Git, custom code, static, proxy, VPS, redirect); a per-site *Manage* page; a security score; a command palette (**Ctrl/⌘ K**); light, dark and system modes; a collapsible sidebar; and an optional **Ask AI** assistant.
- **Classic** — the familiar tools grid with every tool on one page.

**MonoPanel: the account panel (cPanel-style)**
- **Files:** File Manager in the cPanel layout (tree, full toolbar, drag-and-drop/folder upload, code editor, visual HTML Editor, permissions, zip/tar, trash and restore, search), Disk Usage, FTP Accounts, Backups (full: files, DBs, mail, DNS, settings; restore whole or in parts), Git deploy with webhooks and deploy keys.
- **Databases:** MySQL databases, users, privileges, Database Wizard, phpMyAdmin with one-click sign-in (temporary MySQL user scoped to the account's databases), Remote MySQL.
- **Domains:** addon domains, subdomains, aliases (parked) and path redirects. A site can be PHP, Laravel, static, Node.js, Python, a reverse proxy, a redirect, or **point to a VPS**.
- **Email:** accounts with quotas (suspend, clean up old mail, connect-devices settings), forwarders, **mailing lists**, catch-all, address importer (CSV), email disk usage, email routing (local/remote), autoresponders, email filters (Sieve), **Spam Filters** (Rspamd: threshold, Junk folder or subject tag, auto-delete, whitelist/blacklist), Track Delivery, deliverability checks (SPF/DKIM/DMARC/PTR with one-click repair), Webmail.
- **Metrics:** bandwidth, unique visitors and page hits per site (30-day chart), a merged recent-errors feed (Nginx + PHP), visitor log, raw access log downloads, resource usage and processes.
- **Security:** AutoSSL (Let's Encrypt) with one-click “renew all”, per-site HTTPS redirect, custom certificates, SSH keys, **API tokens** (`Authorization: Bearer …` on `/api/u/*`), IP Blocker, Directory Privacy, Hotlink Protection, 2FA (TOTP), security score.
- **Domains:** Track DNS (live lookups of A/AAAA/MX/TXT/NS/CAA, “does it point here?”).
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
- Service Manager, **Process Manager**, **Disk Usage**, **Power Options** (reload Nginx, restart panel, reboot), UFW firewall, root terminal, server file manager, DNS zones, backups and schedule, activity log, administrators, branding (name, logo, colour, Meridian accent).
- **Feature Manager:** switch tools on/off per package (File Manager, FTP, Email, Databases, phpMyAdmin, DNS, SSL, Backups, Git, Node/Python apps, WordPress, Cron, Terminal, SSH, VPS, API tokens, AI, Metrics). Switched-off tools disappear and their API is blocked.
- **Mail Queue Manager** (view, retry, hold/release, delete, flush), **MySQL Processes** (kill slow queries).
- **Brute Force Protection** (fail2ban): jails for SSH, Dovecot, Postfix SASL, Pure-FTPd and the panel login itself; see and unblock banned IPs, block manually, trusted-IP list.
- **AI Assistant** (optional): connect Anthropic or any OpenAI-compatible API in *Server Settings*. Accounts get an *Ask AI* button that answers with their live data (sites, SSL, DNS, usage, recent errors). It gives guidance only and can't change anything.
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
