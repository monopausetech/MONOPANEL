#!/usr/bin/env bash
# Runs after every self-update (Admin → Updates). Keep it idempotent.
# Regenerates nginx/apache/php-fpm/mail/DNS/FTP config so template changes in a new release take effect.
set -e
cd "$(dirname "$0")/.."
node server/cli.js rebuild >/dev/null 2>&1 || true
