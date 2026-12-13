#!/usr/bin/env bash
# Installs or repairs Roundcube webmail (port 2096). Run by install.sh and after every update.
# Idempotent: keeps the existing encryption key (des_key) and the webmail database.
set -euo pipefail
SHARE=/usr/share/monopanel
RC=$SHARE/roundcube
RCDATA=${MP_DATA_DIR:-/var/lib/monopanel}-roundcube
PHPV=$(ls /etc/php 2>/dev/null | grep -E '^[0-9]+\.[0-9]+$' | sort -V | tail -1)
say() { echo "  $*"; }

# PHP pieces Roundcube needs (an installer fallback could leave these out → "DATABASE ERROR" on the login page)
if [ -n "$PHPV" ]; then
  missing=""
  for ext in sqlite3 intl mbstring xml zip curl; do dpkg -s "php${PHPV}-${ext}" >/dev/null 2>&1 || missing="$missing php${PHPV}-${ext}"; done
  if [ -n "$missing" ]; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $missing >/dev/null 2>&1 && say "Installed:$missing" || say "Could not install:$missing"
    command -v systemctl >/dev/null && systemctl restart "php${PHPV}-fpm" 2>/dev/null || true
  fi
fi

# Roundcube itself (a failed download at install time leaves webmail empty)
if [ ! -f "$RC/index.php" ]; then
  TAG=$(curl -fsS --max-time 20 https://api.github.com/repos/roundcube/roundcubemail/releases/latest 2>/dev/null | jq -r .tag_name 2>/dev/null || true)
  [ -n "$TAG" ] && [ "$TAG" != null ] || TAG=1.6.9
  rm -rf /tmp/rc.tar.gz "$RC.new"
  curl -fsSL --retry 3 -o /tmp/rc.tar.gz "https://github.com/roundcube/roundcubemail/releases/download/${TAG}/roundcubemail-${TAG}-complete.tar.gz"
  mkdir -p "$RC.new" && tar -xzf /tmp/rc.tar.gz -C "$RC.new" --strip-components=1 && rm -f /tmp/rc.tar.gz
  [ -f "$RC/config/config.inc.php" ] && cp "$RC/config/config.inc.php" "$RC.new/config/" || true
  rm -rf "$RC" && mv "$RC.new" "$RC"
  say "Roundcube $TAG downloaded"
fi

mkdir -p "$RCDATA"; chown www-data:www-data "$RCDATA"; chmod 750 "$RCDATA"
KEY=$(grep -o "des_key'\] = '[0-9a-f]*" "$RC/config/config.inc.php" 2>/dev/null | sed "s/.*= '//" || true)
[ "${#KEY}" -eq 24 ] || KEY=$(openssl rand -hex 12)
cat > "$RC/config/config.inc.php.new" <<EOF
<?php
// Managed by MonoPanel (scripts/setup-roundcube.sh) — rewritten on every update.
\$config['db_dsnw'] = 'sqlite:///$RCDATA/roundcube.db?mode=0640';
\$config['imap_host'] = 'localhost:143';
\$config['smtp_host'] = 'tls://localhost:587';
\$config['smtp_user'] = '%u';
\$config['smtp_pass'] = '%p';
// Both servers run on this machine: their certificate is for the hostname, not "localhost".
\$config['imap_conn_options'] = ['ssl' => ['verify_peer' => false, 'verify_peer_name' => false]];
\$config['smtp_conn_options'] = ['ssl' => ['verify_peer' => false, 'verify_peer_name' => false]];
\$config['support_url'] = '';
\$config['product_name'] = 'Webmail';
\$config['des_key'] = '$KEY';
\$config['plugins'] = ['archive', 'zipdownload', 'markasjunk'];
\$config['skin'] = 'elastic';
\$config['enable_installer'] = false;
\$config['temp_dir'] = '$RCDATA/';
\$config['log_dir'] = '$RCDATA/';
\$config['username_domain_forced'] = false;
\$config['login_lc'] = 2;
\$config['session_lifetime'] = 120;           // minutes of inactivity before logging out (default 10)
\$config['max_message_size'] = '50M';
\$config['draft_autosave'] = 120;
\$config['mime_param_folding'] = 0;
EOF
mv -f "$RC/config/config.inc.php.new" "$RC/config/config.inc.php"
# PHP limits for webmail only (attachments up to 50 MB; PHP's default is 2 MB)
cat > "$RC/.user.ini" <<'EOF'
upload_max_filesize = 50M
post_max_size = 55M
memory_limit = 256M
max_execution_time = 300
EOF
# PHP re-reads .user.ini only every 5 minutes; reload so the limits apply now
[ -n "$PHPV" ] && { systemctl reload "php${PHPV}-fpm" 2>/dev/null || { [ -f "/run/php/php${PHPV}-fpm.pid" ] && kill -USR2 "$(cat "/run/php/php${PHPV}-fpm.pid")" 2>/dev/null; } || true; }
rm -rf "$RC/installer"
if [ ! -s "$RCDATA/roundcube.db" ]; then
  sqlite3 "$RCDATA/roundcube.db" < "$RC/SQL/sqlite.initial.sql"
  say "Webmail database created"
elif [ -x "$RC/bin/updatedb.sh" ] && command -v php >/dev/null; then
  php "$RC/bin/updatedb.sh" --package=roundcube --dir="$RC/SQL" >/dev/null 2>&1 || true   # schema of a newer Roundcube
fi
chown www-data:www-data "$RCDATA"/roundcube.db 2>/dev/null || true; chmod 640 "$RCDATA"/roundcube.db 2>/dev/null || true
chown -R root:www-data "$RC"; chmod -R g+rX "$RC"; chmod 640 "$RC/config/config.inc.php"
say "Webmail ready"
