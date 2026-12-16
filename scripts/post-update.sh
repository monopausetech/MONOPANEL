#!/usr/bin/env bash
# Runs after every self-update (Admin → Updates). Keep it idempotent.
# Regenerates nginx/apache/php-fpm/mail/DNS/FTP config so template changes in a new release take effect.
set -e
cd "$(dirname "$0")/.."
node server/cli.js rebuild >/dev/null 2>&1 || true
# v1.2+: brute force protection (installs fail2ban on servers set up with an older version)
[ -f /etc/fail2ban/jail.d/monopanel.conf ] || bash scripts/setup-fail2ban.sh >/dev/null 2>&1 || true
# v1.2.1+: webmail repair (missing Roundcube or PHP modules, 2 MB attachment limit, 10-minute logout)
bash scripts/setup-roundcube.sh >/dev/null 2>&1 || true
# v1.3.2+: site files uploaded by older releases were saved private (600) and answered 403 Forbidden
node server/cli.js fixperms >/dev/null 2>&1 || true
# v1.3.5+: GMP, bz2, pgsql, ldap, tidy, imap, apcu, memcached… for every installed PHP version (and anything the old installer skipped)
bash scripts/setup-php.sh >/dev/null 2>&1 || true
