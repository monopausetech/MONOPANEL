#!/usr/bin/env bash
# Standard PHP extensions for every installed PHP version (or only the versions given as arguments):
#   setup-php.sh            → all versions in /etc/php that have php-fpm
#   setup-php.sh 8.4        → installs PHP 8.4 itself with the standard extensions
# Packages are checked one by one, so one that doesn't exist for a version never blocks the others
# (the old installer fell back to a minimal set when any single package was missing).
# Idempotent; run by install.sh, post-update.sh and WHM → PHP Versions & Extensions.
# MP_PHP_STD_EXTS replaces the list.
set -u
export DEBIAN_FRONTEND=noninteractive
STD="${MP_PHP_STD_EXTS:-cli fpm common mysql curl mbstring xml zip gd bcmath intl readline opcache sqlite3 soap imagick redis gmp bz2 pgsql ldap tidy imap apcu igbinary msgpack memcached}"
LOCK=(-o DPkg::Lock::Timeout=300)
APT=(apt-get -y -q "${LOCK[@]}" -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)

if [ $# -gt 0 ]; then
  VERSIONS="$*"
else
  VERSIONS=""
  for d in /etc/php/*/fpm; do [ -d "$d" ] && VERSIONS="$VERSIONS $(basename "$(dirname "$d")")"; done
fi
for v in $VERSIONS; do [[ "$v" =~ ^[0-9]\.[0-9]$ ]] || { echo "Bad PHP version: $v" >&2; exit 2; }; done
VERSIONS="$(echo $VERSIONS)"
[ -n "$VERSIONS" ] || { echo "No PHP versions installed"; exit 0; }

installed() { dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q "install ok installed"; }
known() { apt-cache show "$1" >/dev/null 2>&1; }

want=()
for v in $VERSIONS; do for e in $STD; do installed "php$v-$e" || want+=("php$v-$e"); done; done
if [ ${#want[@]} -eq 0 ]; then echo "PHP $VERSIONS: all standard extensions present"; exit 0; fi

# refresh the package lists once if something isn't known yet (new PPA, new version)
for p in "${want[@]}"; do known "$p" || { apt-get update -q "${LOCK[@]}" >/dev/null 2>&1; break; }; done
get=(); missing=()
for p in "${want[@]}"; do if known "$p"; then get+=("$p"); else missing+=("$p"); fi; done

if [ ${#get[@]} -gt 0 ]; then
  if ! "${APT[@]}" install "${get[@]}" >/dev/null 2>&1; then
    # one bad package must not block the rest: retry one at a time
    for p in "${get[@]}"; do "${APT[@]}" install "$p" >/dev/null 2>&1 || missing+=("$p"); done
  fi
fi

changed=""
for v in $VERSIONS; do
  added=""; for p in "${get[@]}"; do case "$p" in "php$v-"*) installed "$p" && added="$added ${p#php$v-}" ;; esac; done
  if [ -n "$added" ]; then
    echo "PHP $v: added$added"; changed="$changed $v"
  fi
done
[ ${#missing[@]} -gt 0 ] && echo "Not available here: ${missing[*]}"

# a package built for another PHP build fails to load and prints a warning on every PHP command: switch it off
for v in $changed; do
  for m in $(php$v -m 2>&1 | grep -o "Unable to load dynamic library '[^']*'" | sed "s/.*'\(.*\)'/\1/; s/\.so\$//" | xargs -r -n1 basename | sort -u); do
    [[ "$m" =~ ^[a-z0-9_]+$ ]] || continue
    phpdismod -v "$v" -s fpm "$m" 2>/dev/null; phpdismod -v "$v" -s cli "$m" 2>/dev/null
    echo "PHP $v: $m does not work with this build, switched off"
  done
done
# new extensions are switched on by their packages; restart PHP-FPM so websites see them
for v in $changed; do
  if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then systemctl reload-or-restart "php$v-fpm" 2>/dev/null || true
  else service "php$v-fpm" restart >/dev/null 2>&1 || true; fi
done
exit 0
