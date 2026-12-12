#!/usr/bin/env bash
# =============================================================================
#  MonoPanel installer — Ubuntu 22.04 / 24.04 (fresh server recommended)
#
#    bash install.sh
#
#  Optional environment variables:
#    MP_HOSTNAME=panel.example.com   server hostname (panel, mail, FTP)
#    MP_EMAIL=you@example.com        Let's Encrypt + admin contact email
#    MP_ADMIN_USER=admin             first administrator username
#    MP_ADMIN_PASS=...               first administrator password (random if empty)
#    MP_PHP_VERSIONS="7.4 8.1 8.2 8.3 8.4"   PHP versions to install
#    MP_UPDATE_REPO=https://github.com/monopausetech/monopanel.git   self-update source
#                                    (auto-detected when you run the installer from a git clone)
#    MP_AUTO_UPDATE=0                don't auto-install new commits (default: on when a repo is set)
#    MP_UPDATE_TOKEN=github_pat_...  token if the repo is private
#    MP_NO_VPS=1                     skip Incus (VPS) setup
#    MP_NS_BASE=example.com          nameservers become ns1.example.com / ns2.example.com (default: from the hostname)
#    MP_VPS_POOL_GB=100              size of the VPS storage pool (default: 40% of free disk)
#    MP_NONINTERACTIVE=1             never prompt
# =============================================================================
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive
trap 'echo -e "\n\033[31m✖ Installer failed at line $LINENO: $BASH_COMMAND\033[0m" >&2' ERR

C_OK="\033[32m"; C_B="\033[1m"; C_DIM="\033[2m"; C_0="\033[0m"
step() { echo -e "\n${C_B}==> $*${C_0}"; }
ok()   { echo -e "${C_OK}✔${C_0} $*"; }
warn() { echo -e "\033[33m! $*${C_0}"; }
die()  { echo -e "\033[31m✖ $*${C_0}" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
svc()  { if [ -d /run/systemd/system ]; then systemctl "$1" "$2" >/dev/null 2>&1 || true; else service "$2" "$( [ "$1" = enable ] && echo start || echo "$1")" >/dev/null 2>&1 || true; fi; }

[ "$(id -u)" -eq 0 ] || die "Run as root (sudo -i)."
. /etc/os-release
case "${ID}:${VERSION_ID}" in
  ubuntu:22.04|ubuntu:24.04) ;;
  debian:12) warn "Debian 12 is supported on a best-effort basis." ;;
  *) die "MonoPanel supports Ubuntu 22.04 / 24.04 (found ${PRETTY_NAME})." ;;
esac

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MP_DIR=/opt/monopanel
# Self-update source: default to the repository this installer was cloned from.
if [ -z "${MP_UPDATE_REPO:-}" ] && [ -d "$SRC_DIR/.git" ] && command -v git >/dev/null 2>&1; then
  MP_UPDATE_REPO="$(git -C "$SRC_DIR" remote get-url origin 2>/dev/null | sed -E 's#^git@github.com:#https://github.com/#' || true)"
fi
ETC=/etc/monopanel
DATA=/var/lib/monopanel
ACME=/var/www/monopanel-acme
SHARE=/usr/share/monopanel
PANEL_PORT=7080
PHP_VERSIONS="${MP_PHP_VERSIONS:-8.1 8.2 8.3}"
NESTED="${MP_NESTED:-0}"

detect_ip() {
  local ip
  ip=$(curl -4 -fsS --max-time 6 https://api.ipify.org 2>/dev/null || true)
  [ -n "$ip" ] || ip=$(hostname -I | tr ' ' '\n' | grep -E '^[0-9]+\.' | grep -vE '^(10|127|172\.(1[6-9]|2[0-9]|3[01])|192\.168)\.' | head -1)
  [ -n "$ip" ] || ip=$(hostname -I | awk '{print $1}')
  echo "$ip"
}
SERVER_IP="${MP_SERVER_IP:-$(detect_ip)}"
HOST="${MP_HOSTNAME:-$(hostname -f 2>/dev/null || hostname)}"
if [[ "$HOST" != *.* ]] && [ "${MP_NONINTERACTIVE:-0}" != 1 ] && [ -t 0 ]; then
  read -rp "Server hostname (e.g. panel.yourdomain.com): " HOST
fi
[[ "$HOST" == *.* ]] || HOST="server.$(echo "$SERVER_IP" | tr . -).nip.io"
EMAIL="${MP_EMAIL:-}"
if [ -n "$EMAIL" ] && ! [[ "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[A-Za-z]{2,}$ ]]; then
  warn "MP_EMAIL=$EMAIL is not an email address — continuing without it (free SSL for the hostname needs one)."
  EMAIL=""
fi
hostnamectl set-hostname "$HOST" 2>/dev/null || hostname "$HOST" || true
grep -q " $HOST" /etc/hosts || echo "127.0.1.1 $HOST ${HOST%%.*}" >> /etc/hosts
ok "Hostname $HOST, public IP $SERVER_IP"

# -----------------------------------------------------------------------------
step "Installing base packages"
apt-get update -qq
apt-get install -y -qq curl wget git unzip zip tar gzip bzip2 xz-utils rsync acl cron ca-certificates gnupg lsb-release \
  software-properties-common build-essential python3 python3-venv python3-pip openssl openssh-client openssh-server ufw logrotate dnsutils sqlite3 jq rsyslog bubblewrap fail2ban >/dev/null
ok "Base packages"

step "Installing Node.js"
# MonoPanel's database module (better-sqlite3) needs Node.js 22+; on older Node it builds but crashes.
NODE_NEED=22
node_major() { node -v 2>/dev/null | sed 's/v\([0-9]*\).*/\1/' | grep -E '^[0-9]+$' || echo 0; }
if [ "$(node_major)" -lt "$NODE_NEED" ]; then
  # Ubuntu's own npm / libnode-dev packages conflict with NodeSource's nodejs (which bundles npm).
  for p in npm libnode-dev; do dpkg -s "$p" >/dev/null 2>&1 && apt-get purge -y -qq "$p" >/dev/null 2>&1 || true; done
  curl -fsSL https://deb.nodesource.com/setup_${NODE_NEED}.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
  hash -r
fi
[ "$(node_major)" -ge "$NODE_NEED" ] || die "Node.js $NODE_NEED or newer is required, but $(command -v node) is $(node -v). Remove the old Node.js (nvm, snap or /usr/local) and run the installer again."
ok "Node $(node -v)"

step "Installing PHP ${PHP_VERSIONS}"
if [ "$ID" = ubuntu ]; then
  add-apt-repository -y ppa:ondrej/php >/dev/null 2>&1 || warn "Could not add ppa:ondrej/php — using the distro PHP only"
else
  curl -fsSL https://packages.sury.org/php/apt.gpg -o /usr/share/keyrings/sury-php.gpg && \
    echo "deb [signed-by=/usr/share/keyrings/sury-php.gpg] https://packages.sury.org/php/ ${VERSION_CODENAME} main" > /etc/apt/sources.list.d/sury-php.list || true
fi
apt-get update -qq
for v in $PHP_VERSIONS; do
  pkgs=""
  for ext in fpm cli common mysql curl mbstring xml zip gd bcmath intl readline opcache sqlite3 soap imagick redis; do pkgs="$pkgs php${v}-${ext}"; done
  apt-get install -y -qq $pkgs >/dev/null 2>&1 || apt-get install -y -qq php${v}-fpm php${v}-cli php${v}-mysql php${v}-curl php${v}-mbstring php${v}-xml php${v}-zip php${v}-gd php${v}-bcmath php${v}-intl >/dev/null 2>&1 || warn "PHP ${v} not available"
  [ -d /etc/php/$v/fpm ] && ok "PHP $v"
done
DEFAULT_PHP=$(ls /etc/php | grep -E '^[0-9]\.[0-9]$' | sort -V | tail -1)
[ -n "$DEFAULT_PHP" ] || die "No PHP version could be installed"
if ! have composer; then
  curl -fsSL https://getcomposer.org/installer | php${DEFAULT_PHP} -- --install-dir=/usr/local/bin --filename=composer >/dev/null && ok "Composer"
fi
# Ubuntu 24.04 ships an AppArmor profile for php-fpm that blocks sites in /home
for p in /etc/apparmor.d/php-fpm /etc/apparmor.d/usr.sbin.php-fpm*; do
  [ -f "$p" ] && { ln -sf "$p" /etc/apparmor.d/disable/ 2>/dev/null; apparmor_parser -R "$p" 2>/dev/null || true; }
done

step "Installing web, database, mail, DNS and FTP servers"
echo "postfix postfix/main_mailer_type select Internet Site" | debconf-set-selections
echo "postfix postfix/mailname string $HOST" | debconf-set-selections
echo "pure-ftpd pure-ftpd/standalone-or-inetd select standalone" | debconf-set-selections 2>/dev/null || true
apt-get install -y -qq nginx apache2 mariadb-server mariadb-client certbot bind9 bind9-utils postfix \
  dovecot-core dovecot-imapd dovecot-pop3d dovecot-lmtpd dovecot-sieve opendkim opendkim-tools pure-ftpd rspamd redis-server >/dev/null
ok "Services installed"

# -----------------------------------------------------------------------------
step "Configuring directories and TLS"
mkdir -p $ETC/{ssl/domains,nginx,apps,htpasswd,php-bin,dkim/keys} $DATA $ACME/.well-known/acme-challenge $SHARE/pages \
  /var/log/nginx/mp /etc/bind/monopanel/zones /etc/postfix/monopanel /etc/dovecot/monopanel ${DATA}-uploads ${DATA}-incoming
chmod 755 $ETC $ACME; chmod 700 $DATA $ETC/apps; chmod 711 ${DATA}-uploads ${DATA}-incoming
# Until $ETC/installed is written at the very end, deploy/setup treat this server as "install not finished".
date -u +%Y-%m-%dT%H:%M:%SZ > $ETC/install-started
chown root:www-data $ETC/htpasswd; chmod 750 $ETC/htpasswd
if [ ! -f $ETC/ssl/panel.crt ]; then
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 -subj "/CN=$HOST" -addext "subjectAltName=DNS:$HOST,IP:$SERVER_IP" \
    -keyout $ETC/ssl/panel.key -out $ETC/ssl/panel.crt >/dev/null 2>&1
  chmod 600 $ETC/ssl/panel.key
fi
cat $ETC/ssl/panel.key $ETC/ssl/panel.crt > /etc/ssl/private/pure-ftpd.pem; chmod 600 /etc/ssl/private/pure-ftpd.pem
cat > $ETC/nginx/ssl-params.conf <<'EOF'
# Managed by MonoPanel
ssl_protocols TLSv1.2 TLSv1.3;
ssl_prefer_server_ciphers off;
ssl_session_cache shared:MPSSL:10m;
ssl_session_timeout 1d;
add_header Strict-Transport-Security "max-age=31536000" always;
EOF
for v in $(ls /etc/php | grep -E '^[0-9]\.[0-9]$'); do mkdir -p $ETC/php-bin/$v; ln -sf /usr/bin/php$v $ETC/php-bin/$v/php; done
ok "Directories ready"

# -----------------------------------------------------------------------------
step "Configuring MariaDB"
svc enable mariadb; svc start mariadb
mysql -e "DELETE FROM mysql.global_priv WHERE User=''; DROP DATABASE IF EXISTS test; FLUSH PRIVILEGES;" 2>/dev/null || true
cat > /etc/mysql/mariadb.conf.d/99-monopanel.cnf <<'EOF'
# Managed by MonoPanel
[mysqld]
bind-address = 127.0.0.1
max_connections = 300
innodb_file_per_table = 1
EOF
svc restart mariadb
ok "MariaDB"

step "Installing phpMyAdmin and Roundcube webmail"
TOOLS_SOCK="/run/php/php${DEFAULT_PHP}-fpm.sock"
if [ ! -d $SHARE/phpmyadmin ]; then
  curl -fsSL -o /tmp/pma.tar.gz https://www.phpmyadmin.net/downloads/phpMyAdmin-latest-all-languages.tar.gz && \
    mkdir -p $SHARE/phpmyadmin && tar -xzf /tmp/pma.tar.gz -C $SHARE/phpmyadmin --strip-components=1 && rm -f /tmp/pma.tar.gz || warn "phpMyAdmin download failed"
fi
if [ -d $SHARE/phpmyadmin ]; then
  mkdir -p $DATA-pma-tmp && chown www-data:www-data $DATA-pma-tmp
  cat > $SHARE/phpmyadmin/config.inc.php <<EOF
<?php
\$cfg['blowfish_secret'] = '$(openssl rand -hex 16)';
\$cfg['Servers'][1]['auth_type'] = 'cookie';
\$cfg['Servers'][1]['host'] = 'localhost';
\$cfg['Servers'][1]['AllowNoPassword'] = false;
\$cfg['Servers'][1]['AllowRoot'] = false;
\$cfg['TempDir'] = '$DATA-pma-tmp';
\$cfg['PmaAbsoluteUri'] = '';
\$cfg['LoginCookieValidity'] = 3600;
EOF
  ok "phpMyAdmin"
fi
if [ ! -d $SHARE/roundcube ]; then
  RC_TAG=$(curl -fsS https://api.github.com/repos/roundcube/roundcubemail/releases/latest 2>/dev/null | jq -r .tag_name 2>/dev/null || true)
  [ -n "$RC_TAG" ] && [ "$RC_TAG" != null ] || RC_TAG=1.6.9
  curl -fsSL -o /tmp/rc.tar.gz "https://github.com/roundcube/roundcubemail/releases/download/${RC_TAG}/roundcubemail-${RC_TAG}-complete.tar.gz" && \
    mkdir -p $SHARE/roundcube && tar -xzf /tmp/rc.tar.gz -C $SHARE/roundcube --strip-components=1 && rm -f /tmp/rc.tar.gz || warn "Roundcube download failed"
fi
if [ -d $SHARE/roundcube ]; then
  mkdir -p $DATA-roundcube && chown www-data:www-data $DATA-roundcube && chmod 750 $DATA-roundcube
  cat > $SHARE/roundcube/config/config.inc.php <<EOF
<?php
\$config['db_dsnw'] = 'sqlite:///$DATA-roundcube/roundcube.db?mode=0640';
\$config['imap_host'] = 'localhost:143';
\$config['smtp_host'] = 'tls://localhost:587';
\$config['smtp_user'] = '%u';
\$config['smtp_pass'] = '%p';
\$config['smtp_conn_options'] = ['ssl' => ['verify_peer' => false, 'verify_peer_name' => false]];
\$config['support_url'] = '';
\$config['product_name'] = 'Webmail';
\$config['des_key'] = '$(openssl rand -hex 12)';
\$config['plugins'] = ['archive', 'zipdownload', 'managesieve', 'markasjunk'];
\$config['skin'] = 'elastic';
\$config['enable_installer'] = false;
\$config['temp_dir'] = '$DATA-roundcube/';
\$config['log_dir'] = '$DATA-roundcube/';
\$config['username_domain_forced'] = false;
EOF
  sed -i "s/'managesieve', //" $SHARE/roundcube/config/config.inc.php
  rm -rf $SHARE/roundcube/installer
  [ -f $DATA-roundcube/roundcube.db ] || { sqlite3 $DATA-roundcube/roundcube.db < $SHARE/roundcube/SQL/sqlite.initial.sql && chown www-data:www-data $DATA-roundcube/roundcube.db && chmod 640 $DATA-roundcube/roundcube.db; } || warn "Roundcube DB init failed"
  chown -R root:www-data $SHARE/roundcube; chmod -R g+rX $SHARE/roundcube
  ok "Roundcube"
fi

# -----------------------------------------------------------------------------
step "Configuring Nginx and Apache"
rm -f /etc/nginx/sites-enabled/default
cat > /etc/nginx/conf.d/monopanel.conf <<'EOF'
# Managed by MonoPanel
log_format mp_bw '$host $bytes_sent $remote_addr';
map $http_upgrade $mp_connection_upgrade { default upgrade; '' close; }
server_names_hash_bucket_size 128;
client_max_body_size 256m;
EOF
cat > /etc/nginx/sites-available/monopanel.conf <<EOF
# Managed by MonoPanel — panel (2083 = accounts, 2087 = admin), webmail (2096) and default host
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    location ^~ /.well-known/acme-challenge/ { root $ACME; default_type text/plain; }
    location = /webmail { return 302 https://\$host:2096/; }
    location / { root $SHARE/pages; try_files /index.html =404; }
}
server {
    listen 443 ssl http2 default_server;
    listen [::]:443 ssl http2 default_server;
    server_name _;
    ssl_certificate $ETC/ssl/panel.crt;
    ssl_certificate_key $ETC/ssl/panel.key;
    location ^~ /.well-known/acme-challenge/ { root $ACME; default_type text/plain; }
    location / { root $SHARE/pages; try_files /index.html =404; }
}
server {
    listen 2083 ssl http2;
    listen [::]:2083 ssl http2;
    listen 2087 ssl http2;
    listen [::]:2087 ssl http2;
    server_name _;
    ssl_certificate $ETC/ssl/panel.crt;
    ssl_certificate_key $ETC/ssl/panel.key;
    include $ETC/nginx/ssl-params.conf;
    client_max_body_size 0;
    access_log /var/log/nginx/monopanel.access.log;
    error_page 497 https://\$http_host\$request_uri;

    location ^~ /phpmyadmin/ {
        root $SHARE;
        index index.php;
        location ~ ^/phpmyadmin/(libraries|setup|templates|vendor)/ { deny all; }
        location ~ \.php\$ {
            try_files \$uri =404;
            include fastcgi_params;
            fastcgi_param SCRIPT_FILENAME \$request_filename;
            fastcgi_pass unix:$TOOLS_SOCK;
            fastcgi_read_timeout 600;
        }
    }
    location / {
        proxy_pass http://127.0.0.1:$PANEL_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-MP-Portal \$server_port;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$mp_connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_request_buffering off;
        proxy_buffering off;
    }
}
server {
    listen 2096 ssl http2;
    listen [::]:2096 ssl http2;
    server_name _;
    ssl_certificate $ETC/ssl/panel.crt;
    ssl_certificate_key $ETC/ssl/panel.key;
    include $ETC/nginx/ssl-params.conf;
    root $SHARE/roundcube;
    index index.php;
    client_max_body_size 50m;
    error_page 497 https://\$http_host\$request_uri;
    location ~ ^/(config|temp|logs|bin|SQL|installer)/ { deny all; }
    location ~ /\. { deny all; }
    location ~ \.php\$ {
        try_files \$uri =404;
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME \$document_root\$fastcgi_script_name;
        fastcgi_pass unix:$TOOLS_SOCK;
    }
}
EOF
[ -f /proc/net/if_inet6 ] || sed -i '/listen \[::\]/d' /etc/nginx/sites-available/monopanel.conf   # host without IPv6
ln -sf /etc/nginx/sites-available/monopanel.conf /etc/nginx/sites-enabled/monopanel.conf
# Apache: only on loopback, behind Nginx, for sites with .htaccess support
cat > /etc/apache2/ports.conf <<'EOF'
# Managed by MonoPanel — Apache only serves .htaccess sites behind Nginx
Listen 127.0.0.1:8081
EOF
a2dismod -q mpm_prefork php* >/dev/null 2>&1 || true
a2enmod -q mpm_event proxy proxy_fcgi rewrite headers setenvif remoteip expires deflate >/dev/null 2>&1 || true
a2dissite -q 000-default default-ssl >/dev/null 2>&1 || true
cat > /etc/apache2/conf-available/monopanel.conf <<'EOF'
# Managed by MonoPanel
RemoteIPHeader X-Forwarded-For
RemoteIPInternalProxy 127.0.0.1
ServerTokens Prod
ServerSignature Off
EOF
a2enconf -q monopanel >/dev/null 2>&1 || true
nginx -t >/dev/null 2>&1 || die "nginx config test failed: $(nginx -t 2>&1 | tail -3)"
svc enable nginx; svc restart nginx; svc enable apache2; svc restart apache2
for v in $(ls /etc/php | grep -E '^[0-9]\.[0-9]$'); do svc enable php$v-fpm; svc restart php$v-fpm; done
ok "Web servers"

# -----------------------------------------------------------------------------
step "Configuring email (Postfix, Dovecot, OpenDKIM)"
for f in vdomains vmailbox valias senders; do [ -f /etc/postfix/monopanel/$f ] || echo "# Managed by MonoPanel" > /etc/postfix/monopanel/$f; postmap /etc/postfix/monopanel/$f; done
postconf -e "myhostname = $HOST" "myorigin = \$myhostname" "mydestination = localhost" "inet_interfaces = all" "inet_protocols = all" \
  "smtpd_banner = \$myhostname ESMTP" "biff = no" "append_dot_mydomain = no" "recipient_delimiter = +" \
  "virtual_mailbox_domains = hash:/etc/postfix/monopanel/vdomains" "virtual_mailbox_maps = hash:/etc/postfix/monopanel/vmailbox" \
  "virtual_alias_maps = hash:/etc/postfix/monopanel/valias" "virtual_transport = lmtp:unix:private/dovecot-lmtp" \
  "smtpd_sender_login_maps = hash:/etc/postfix/monopanel/senders" \
  "smtpd_tls_cert_file = $ETC/ssl/panel.crt" "smtpd_tls_key_file = $ETC/ssl/panel.key" "smtpd_tls_security_level = may" \
  "smtp_tls_security_level = may" "smtpd_tls_auth_only = yes" "smtpd_sasl_type = dovecot" "smtpd_sasl_path = private/auth" \
  "smtpd_relay_restrictions = permit_mynetworks permit_sasl_authenticated defer_unauth_destination" \
  "smtpd_recipient_restrictions = permit_mynetworks, permit_sasl_authenticated, reject_unauth_destination" \
  "milter_default_action = accept" "milter_protocol = 6" "smtpd_milters = inet:127.0.0.1:11332, inet:127.0.0.1:8891" "non_smtpd_milters = inet:127.0.0.1:8891" \
  "message_size_limit = 52428800" "mailbox_size_limit = 0"
for s in submission smtps; do
  postconf -M "$s/inet=$s inet n - y - - smtpd"
  postconf -P "$s/inet/syslog_name=postfix/$s" "$s/inet/smtpd_sasl_auth_enable=yes" "$s/inet/smtpd_client_restrictions=permit_sasl_authenticated,reject" \
    "$s/inet/smtpd_sender_restrictions=reject_sender_login_mismatch" "$s/inet/smtpd_recipient_restrictions=permit_sasl_authenticated,reject" \
    "$s/inet/smtpd_relay_restrictions=permit_sasl_authenticated,reject" "$s/inet/milter_macro_daemon_name=ORIGINATING"
done
postconf -P "submission/inet/smtpd_tls_security_level=encrypt" "smtps/inet/smtpd_tls_wrappermode=yes"

touch /etc/dovecot/monopanel/passwd; chown root:dovecot /etc/dovecot/monopanel/passwd; chmod 640 /etc/dovecot/monopanel/passwd
sed -i 's/^!include auth-system.conf.ext/#!include auth-system.conf.ext/' /etc/dovecot/conf.d/10-auth.conf
cat > /etc/dovecot/conf.d/99-monopanel.conf <<EOF
# Managed by MonoPanel — virtual mailboxes stored in ~/mail/<domain>/<user> of each account
protocols = imap pop3 lmtp
listen = *$( [ -f /proc/net/if_inet6 ] && echo ', ::' )
mail_location = maildir:~
mail_privileged_group = mail
first_valid_uid = 1000
disable_plaintext_auth = yes
auth_mechanisms = plain login
ssl = yes
ssl_cert = <$ETC/ssl/panel.crt
ssl_key = <$ETC/ssl/panel.key
ssl_min_protocol = TLSv1.2
passdb {
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u /etc/dovecot/monopanel/passwd
}
userdb {
  driver = passwd-file
  args = username_format=%u /etc/dovecot/monopanel/passwd
}
service lmtp {
  unix_listener /var/spool/postfix/private/dovecot-lmtp {
    mode = 0600
    user = postfix
    group = postfix
  }
}
service auth {
  unix_listener /var/spool/postfix/private/auth {
    mode = 0660
    user = postfix
    group = postfix
  }
}
mail_plugins = \$mail_plugins quota
protocol imap {
  mail_plugins = \$mail_plugins imap_quota
}
protocol lmtp {
  mail_plugins = \$mail_plugins sieve
}
plugin {
  quota = maildir:User quota
  quota_exceeded_message = Mailbox is full
  # Per-mailbox filters/autoresponders are written by MonoPanel; spam is filed into Junk first
  sieve = file:~/sieve;active=~/.dovecot.sieve
  sieve_before = /etc/dovecot/monopanel/spam.sieve
  sieve_vacation_min_period = 1h
  sieve_extensions = +vacation-seconds
  sieve_vacation_send_from_recipient = yes
}
EOF
cat > /etc/dovecot/monopanel/spam.sieve <<'EOF'
# Managed by MonoPanel — messages marked as spam (Spam Filters) are filed into Junk
require ["fileinto", "mailbox"];
if header :is "X-Spam" "Yes" {
  fileinto :create "Junk";
  stop;
}
EOF
sievec /etc/dovecot/monopanel/spam.sieve 2>/dev/null || true

# Rspamd spam filter (milter on 127.0.0.1:11332); per-account policies are written by MonoPanel
mkdir -p /etc/rspamd/local.d
cat > /etc/rspamd/local.d/worker-proxy.inc <<'EOF'
# Managed by MonoPanel
milter = yes;
timeout = 120s;
upstream "local" { default = yes; self_scan = yes; }
bind_socket = "127.0.0.1:11332";
EOF
cat > /etc/rspamd/local.d/actions.conf <<'EOF'
# Managed by MonoPanel (per-account thresholds live in settings.conf)
reject = 15;
add_header = 6;
greylist = null;
subject = "***SPAM*** %s";
EOF
echo 'servers = "127.0.0.1";' > /etc/rspamd/local.d/redis.conf
echo 'autolearn = true;' > /etc/rspamd/local.d/classifier-bayes.conf
echo 'enabled = false;' > /etc/rspamd/local.d/dkim_signing.conf
printf 'use = ["x-spamd-bar", "x-spam-level", "authentication-results"];\nextended_spam_headers = true;\n' > /etc/rspamd/local.d/milter_headers.conf
[ -f /etc/rspamd/local.d/settings.conf ] || echo '# Managed by MonoPanel' > /etc/rspamd/local.d/settings.conf
for s in redis-server rspamd; do svc enable $s; svc restart $s; done

mkdir -p $ETC/dkim/keys; chown opendkim:opendkim $ETC/dkim/keys; chmod 750 $ETC/dkim/keys
for f in KeyTable SigningTable; do [ -f $ETC/dkim/$f ] || : > $ETC/dkim/$f; done
printf '127.0.0.1\n::1\nlocalhost\n' > $ETC/dkim/TrustedHosts
cat > /etc/opendkim.conf <<EOF
# Managed by MonoPanel
Syslog yes
UMask 007
Mode sv
Canonicalization relaxed/simple
SubDomains no
OversignHeaders From
KeyTable file:$ETC/dkim/KeyTable
SigningTable refile:$ETC/dkim/SigningTable
InternalHosts $ETC/dkim/TrustedHosts
ExternalIgnoreList $ETC/dkim/TrustedHosts
Socket inet:8891@127.0.0.1
PidFile /run/opendkim/opendkim.pid
UserID opendkim
EOF
if [ -f /etc/default/opendkim ]; then
  sed -i 's|^SOCKET=.*|SOCKET=inet:8891@127.0.0.1|' /etc/default/opendkim
  grep -q '^SOCKET=' /etc/default/opendkim || echo 'SOCKET=inet:8891@127.0.0.1' >> /etc/default/opendkim
  [ -x /lib/opendkim/opendkim.service.generate ] && /lib/opendkim/opendkim.service.generate >/dev/null 2>&1 || true
fi
[ -d /run/systemd/system ] && systemctl daemon-reload
for s in opendkim dovecot postfix; do svc enable $s; svc restart $s; done
ok "Mail server (Rspamd spam filtering, Sieve filters and autoresponders)"

# -----------------------------------------------------------------------------
# Jailed shells (bubblewrap; setuid so it works without unprivileged user namespaces)
[ -x /usr/bin/bwrap ] && chmod u+s /usr/bin/bwrap
grep -qx /usr/sbin/nologin /etc/shells || echo /usr/sbin/nologin >> /etc/shells
grep -qx /usr/local/bin/mp-jailshell /etc/shells || echo /usr/local/bin/mp-jailshell >> /etc/shells

step "Configuring DNS (BIND)"
touch /etc/bind/monopanel/zones.conf; chown -R root:bind /etc/bind/monopanel; chmod -R g+rX /etc/bind/monopanel
cat > /etc/bind/named.conf.options <<EOF
// Managed by MonoPanel — authoritative only
options {
    directory "/var/cache/bind";
    recursion no;
    allow-transfer { none; };
    dnssec-validation auto;
    listen-on { any; };
    listen-on-v6 { $( [ -f /proc/net/if_inet6 ] && echo any || echo none ); };
    version "not disclosed";
};
EOF
grep -q monopanel/zones.conf /etc/bind/named.conf.local || echo 'include "/etc/bind/monopanel/zones.conf";' >> /etc/bind/named.conf.local
svc enable named; svc restart named
ok "BIND"

step "Configuring FTP (Pure-FTPd)"
cd /etc/pure-ftpd/conf
echo yes > ChrootEveryone; echo yes > NoAnonymous; echo '30000 30100' > PassivePortRange; echo 1 > TLS
echo /etc/pure-ftpd/pureftpd.pdb > PureDB; echo 1000 > MinUID; echo yes > DontResolve; echo yes > CreateHomeDir
echo "$SERVER_IP" > ForcePassiveIP
cd - >/dev/null
ln -sf ../conf/PureDB /etc/pure-ftpd/auth/50puredb
touch /etc/pure-ftpd/pureftpd.passwd; chmod 600 /etc/pure-ftpd/pureftpd.passwd; pure-pw mkdb /etc/pure-ftpd/pureftpd.pdb -f /etc/pure-ftpd/pureftpd.passwd >/dev/null 2>&1 || true
id mpimport >/dev/null 2>&1 || useradd -M -s /usr/sbin/nologin -d ${DATA}-incoming mpimport
svc enable pure-ftpd; svc restart pure-ftpd
ok "Pure-FTPd"

# -----------------------------------------------------------------------------
if [ "$NESTED" != 1 ] && [ "${MP_NO_VPS:-0}" != 1 ]; then
  step "Installing Incus (VPS engine)"
  if ! have incus; then
    if [ "${ID}:${VERSION_ID}" = ubuntu:24.04 ]; then apt-get install -y -qq incus btrfs-progs >/dev/null
    else
      mkdir -p /etc/apt/keyrings && curl -fsSL https://pkgs.zabbly.com/key.asc -o /etc/apt/keyrings/zabbly.asc
      echo "deb [signed-by=/etc/apt/keyrings/zabbly.asc] https://pkgs.zabbly.com/incus/lts-6.0 $(. /etc/os-release; echo ${VERSION_CODENAME}) main" > /etc/apt/sources.list.d/zabbly-incus-lts-6.0.list
      apt-get update -qq && apt-get install -y -qq incus btrfs-progs >/dev/null
    fi
  fi
  svc enable incus; svc start incus
  # Set up storage, network and the default profile one piece at a time. Each step is skipped when it
  # already works and redone when an earlier (failed) attempt left it half-made, so re-running is safe.
  INCUS_LOG=/var/log/monopanel-incus.log; : > $INCUS_LOG
  inc_status() { incus query "/1.0/$1" 2>/dev/null | jq -r '.status // empty' 2>/dev/null || true; }
  inc_has_dev() { incus profile device show default 2>/dev/null | grep -q "^$1:"; }
  for i in 1 2 3 4 5 6 7 8 9 10; do incus info >/dev/null 2>&1 && break; sleep 2; done
  s=$(inc_status storage-pools/default); if [ -n "$s" ] && [ "$s" != Created ]; then incus storage delete default >>$INCUS_LOG 2>&1 || true; fi
  s=$(inc_status networks/incusbr0);     if [ -n "$s" ] && [ "$s" != Created ]; then incus network delete incusbr0 >>$INCUS_LOG 2>&1 || true; fi
  if [ "$(inc_status storage-pools/default)" != Created ]; then
    FREE_GB=$(df -BG --output=avail / | tail -1 | tr -dc 0-9)
    POOL_GB="${MP_VPS_POOL_GB:-$(( FREE_GB * 40 / 100 ))}"; [ "$POOL_GB" -ge 15 ] || POOL_GB=15
    # Cloud kernels (AWS, Azure, GCP) often keep btrfs in the "extra" modules package.
    modprobe btrfs 2>/dev/null || { apt-get install -y -qq "linux-modules-extra-$(uname -r)" >>$INCUS_LOG 2>&1 && modprobe btrfs 2>/dev/null; } || true
    if incus storage create default btrfs size=${POOL_GB}GiB >>$INCUS_LOG 2>&1; then ok "Incus storage pool ${POOL_GB} GB (btrfs)"
    elif { [ -z "$(inc_status storage-pools/default)" ] || incus storage delete default >>$INCUS_LOG 2>&1; } && incus storage create default dir >>$INCUS_LOG 2>&1; then ok "Incus storage pool (folder on the main disk — btrfs was not available)"
    fi
  fi
  if [ "$(inc_status networks/incusbr0)" != Created ]; then
    incus network create incusbr0 ipv4.address=auto ipv4.nat=true ipv6.address=none >>$INCUS_LOG 2>&1 || true
  fi
  inc_has_dev root || incus profile device add default root disk path=/ pool=default >>$INCUS_LOG 2>&1 || true
  inc_has_dev eth0 || incus profile device add default eth0 nic network=incusbr0 name=eth0 >>$INCUS_LOG 2>&1 || true
  if [ "$(inc_status storage-pools/default)" = Created ] && [ "$(inc_status networks/incusbr0)" = Created ] && inc_has_dev root && inc_has_dev eth0; then
    ok "Incus storage, network and profile ready"
  else
    warn "Incus is not fully set up, so VPS hosting stays off for now (websites, email and the rest are not affected)."
    { grep -iE 'error|fail' $INCUS_LOG | tail -3 | sed 's/^/    /'; } || true
    warn "Details: $INCUS_LOG — re-running the installer retries this step."
  fi
  ufw allow in on incusbr0 >/dev/null 2>&1 || true
  ufw route allow in on incusbr0 >/dev/null 2>&1 || true
  ufw route allow out on incusbr0 >/dev/null 2>&1 || true
  ok "Incus $(incus version 2>/dev/null | tail -1)"
fi

# -----------------------------------------------------------------------------
step "Installing MonoPanel"
if [ "$SRC_DIR" != "$MP_DIR" ]; then
  if [ -n "${MP_UPDATE_REPO:-}" ] && [ ! -f "$SRC_DIR/package.json" ]; then
    AUTH=(); [ -n "${MP_UPDATE_TOKEN:-}" ] && AUTH=(-c "http.extraHeader=Authorization: Basic $(printf 'x-access-token:%s' "$MP_UPDATE_TOKEN" | base64 -w0)")
    git "${AUTH[@]}" clone -q "$MP_UPDATE_REPO" "$MP_DIR"
  else
    mkdir -p $MP_DIR
    rsync -a --delete --exclude node_modules --exclude data "$SRC_DIR"/ $MP_DIR/
  fi
fi
cd $MP_DIR
if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1 || npm install --omit=dev --no-audit --no-fund >/dev/null; else npm install --omit=dev --no-audit --no-fund >/dev/null; fi
ok "Dependencies installed"
bash scripts/check-native.sh --fix || die "MonoPanel's database/terminal modules do not run on Node $(node -v) (details above)."
ok "Database and terminal modules work on Node $(node -v)"
[ -f $ETC/panel.env ] || cat > $ETC/panel.env <<EOF
PORT=$PANEL_PORT
MP_HOST=127.0.0.1
MP_DATA_DIR=$DATA
MP_ACME_ROOT=$ACME
EOF
chmod 600 $ETC/panel.env
cat > /etc/systemd/system/monopanel.service <<EOF
[Unit]
Description=MonoPanel hosting control panel
After=network-online.target mariadb.service nginx.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=$ETC/panel.env
WorkingDirectory=$MP_DIR
ExecStart=$(command -v node) $MP_DIR/server/index.js
Restart=always
RestartSec=2
KillMode=process
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/logrotate.d/monopanel <<'EOF'
/var/log/monopanel-auth.log {
    weekly
    rotate 8
    missingok
    notifempty
    compress
    copytruncate
}
/var/log/nginx/mp/*.log {
    daily
    rotate 14
    missingok
    notifempty
    compress
    delaycompress
    sharedscripts
    postrotate
        [ -s /run/nginx.pid ] && kill -USR1 $(cat /run/nginx.pid)
    endscript
}
EOF
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/monopanel.sh <<EOF
#!/bin/sh
# Managed by MonoPanel — reload services after certificate renewal
if [ "\$RENEWED_LINEAGE" = "/etc/letsencrypt/live/monopanel-hostname" ]; then
  cp "\$RENEWED_LINEAGE/fullchain.pem" $ETC/ssl/panel.crt
  cp "\$RENEWED_LINEAGE/privkey.pem" $ETC/ssl/panel.key && chmod 600 $ETC/ssl/panel.key
  cat $ETC/ssl/panel.key $ETC/ssl/panel.crt > /etc/ssl/private/pure-ftpd.pem
  systemctl reload postfix dovecot pure-ftpd 2>/dev/null || true
fi
systemctl reload nginx apache2 2>/dev/null || true
EOF
chmod +x /etc/letsencrypt/renewal-hooks/deploy/monopanel.sh

# Initial settings + first administrator
NS_BASE=${MP_NS_BASE:-}; [ -n "$NS_BASE" ] || NS_BASE=$(echo "$HOST" | awk -F. '{ if (NF>2) { $1=""; sub(/^ /,""); gsub(/ /,"."); print } else print }')
export MP_DATA_DIR=$DATA MP_ENV_FILE=$ETC/panel.env
node server/cli.js set hostname "$HOST" >/dev/null
node server/cli.js set server_ip "$SERVER_IP" >/dev/null
node server/cli.js set default_php "$DEFAULT_PHP" >/dev/null
[ -n "$(node server/cli.js get ns1 2>/dev/null | grep -v "^ns1.$NS_BASE$" || true)" ] || { node server/cli.js set ns1 "ns1.$NS_BASE" >/dev/null; node server/cli.js set ns2 "ns2.$NS_BASE" >/dev/null; }
[ -n "$EMAIL" ] && node server/cli.js set acme_email "$EMAIL" >/dev/null
if [ -n "${MP_UPDATE_REPO:-}" ]; then
  node server/cli.js set update_repo "$MP_UPDATE_REPO" >/dev/null
  [ "${MP_AUTO_UPDATE:-1}" = 1 ] && node server/cli.js set auto_update 1 >/dev/null
fi
[ -n "$(node server/cli.js get update_secret 2>/dev/null)" ] || node server/cli.js set update_secret "$(openssl rand -hex 20)" >/dev/null
UPDATE_SECRET="$(node server/cli.js get update_secret 2>/dev/null)"
[ -n "${MP_UPDATE_TOKEN:-}" ] && node server/cli.js set update_token "$MP_UPDATE_TOKEN" >/dev/null
[ "$NESTED" = 1 ] && node server/cli.js set vps_images '[]' >/dev/null
ADMIN_USER="${MP_ADMIN_USER:-admin}"
ADMIN_PASS="${MP_ADMIN_PASS:-$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)}"
CREATED_ADMIN=0
if node server/cli.js create-admin "$ADMIN_USER" "$ADMIN_PASS" >/dev/null 2>&1; then CREATED_ADMIN=1; fi
if [ -d /run/systemd/system ]; then systemctl daemon-reload; systemctl enable --now monopanel >/dev/null; systemctl restart monopanel; fi
ok "MonoPanel service running"

# -----------------------------------------------------------------------------
step "Configuring brute force protection (fail2ban)"
bash $MP_DIR/scripts/setup-fail2ban.sh
ok "fail2ban protecting SSH, email, FTP and the panel"

# -----------------------------------------------------------------------------
step "Configuring firewall"
# Never lock out the SSH session we're running in (custom SSH ports included).
for sp in $(sshd -T 2>/dev/null | awk '/^port /{print $2}') ${SSH_CONNECTION:+$(echo "$SSH_CONNECTION" | awk '{print $4}')}; do ufw allow "$sp/tcp" >/dev/null 2>&1 || true; done
for p in 22/tcp 80/tcp 443/tcp 2083/tcp 2087/tcp 2096/tcp 21/tcp 30000:30100/tcp 25/tcp 465/tcp 587/tcp 110/tcp 995/tcp 143/tcp 993/tcp 53/tcp 53/udp; do ufw allow $p >/dev/null 2>&1 || true; done
[ "$NESTED" = 1 ] || ufw --force enable >/dev/null 2>&1 || warn "Could not enable UFW"
ok "Firewall"

# Hostname certificate (only works once DNS for the hostname points here)
if [ -n "$EMAIL" ] && [ "$(dig +short A "$HOST" @1.1.1.1 2>/dev/null | tail -1)" = "$SERVER_IP" ]; then
  certbot certonly --webroot -w $ACME --cert-name monopanel-hostname -d "$HOST" --non-interactive --agree-tos -m "$EMAIL" >/dev/null 2>&1 && \
    RENEWED_LINEAGE=/etc/letsencrypt/live/monopanel-hostname /etc/letsencrypt/renewal-hooks/deploy/monopanel.sh && ok "Trusted SSL for $HOST" || warn "Hostname SSL not issued yet (you can do it later in Server Settings)"
fi

# Marks a finished install: deploy/setup re-runs the full installer until this file exists.
date -u +%Y-%m-%dT%H:%M:%SZ > $ETC/installed
echo
echo -e "${C_B}════════════════════════════════════════════════════════════${C_0}"
echo -e "${C_OK}${C_B}  MonoPanel is installed${C_0}"
echo -e "${C_B}════════════════════════════════════════════════════════════${C_0}"
echo -e "  Admin (WHM-style):   ${C_B}https://$HOST:2087${C_0}   (or https://$SERVER_IP:2087)"
echo -e "  Accounts (cPanel):   https://$HOST:2083"
echo -e "  Webmail:             https://$HOST:2096"
if [ "$CREATED_ADMIN" = 1 ]; then
echo -e "  Admin login:         ${C_B}$ADMIN_USER${C_0} / ${C_B}$ADMIN_PASS${C_0}   ← save this now"
fi
echo -e "  Nameservers:         ns1.$NS_BASE / ns2.$NS_BASE  → glue records to $SERVER_IP"
if [ -n "${MP_UPDATE_REPO:-}" ]; then
echo -e "  Self-update from:    $MP_UPDATE_REPO (auto-update: $( [ "${MP_AUTO_UPDATE:-1}" = 1 ] && echo on || echo off ))"
echo -e "  Instant updates:     add a GitHub webhook (Settings → Webhooks, JSON) pointing to"
echo -e "                       ${C_B}https://$HOST:2087/hooks/update/$UPDATE_SECRET${C_0}"
fi
echo -e "${C_DIM}  A self-signed certificate is used until $HOST resolves here; then use"
echo -e "  Admin → Server Settings → Issue SSL for hostname.${C_0}"
echo
