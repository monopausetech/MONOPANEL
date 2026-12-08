#!/usr/bin/env bash
# MonoPanel remote deploy — runs ON the VPS (deploy.bat / deploy.sh call it over SSH).
#
#   MP_MODE=auto     install if MonoPanel is not on this server yet, otherwise update it (default)
#   MP_MODE=install  run the full installer (safe to re-run)
#   MP_MODE=update   pull the latest code from GitHub and restart the panel
#   MP_MODE=watch    follow an install that is running in the background
#   MP_MODE=status   show versions and service health
#   MP_MODE=logs     show the last panel log lines
#   MP_MODE=creds    show the admin login printed by the installer
#   MP_MODE=reset-admin  set a new random password for the first administrator
#
# Other settings are passed straight to install.sh (MP_HOSTNAME, MP_EMAIL, MP_ADMIN_USER, MP_NO_VPS ...).
#
# setup.bat uploads the code instead of using GitHub:
#   MP_LOCAL_DIR=/root/monopanel-upload          use these uploaded files
#   MP_SETUP_ENV=/root/monopanel-setup.env       settings file (root-only, deleted after use)
#   MP_PROVISION=/root/monopanel-provision.json  accounts/mailboxes/databases/relay to create
set -euo pipefail

if [ -n "${MP_SETUP_ENV:-}" ] && [ -f "$MP_SETUP_ENV" ]; then set -a; . "$MP_SETUP_ENV"; set +a; fi

REPO="${MP_REPO:-https://github.com/monopausetech/MONOPANEL.git}"
BRANCH="${MP_BRANCH:-main}"
MODE="${MP_MODE:-auto}"
SRC="${MP_SRC:-/root/monopanel-src}"
APP="${MP_APP:-/opt/monopanel}"
LOG="${MP_LOG:-/root/monopanel-install.log}"
RUNNER=/root/.monopanel-run.sh
PROV="${MP_PROVISION:-}"
LOCAL="${MP_LOCAL_DIR:-}"

c_b=$'\e[1m'; c_ok=$'\e[32m'; c_warn=$'\e[33m'; c_err=$'\e[31m'; c_0=$'\e[0m'
say()  { echo "${c_b}==> $*${c_0}"; }
ok()   { echo "${c_ok}  ✔ $*${c_0}"; }
warn() { echo "${c_warn}  ! $*${c_0}"; }
die()  { echo "${c_err}  ✖ $*${c_0}" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Run as root (or a sudo user)."
. /etc/os-release 2>/dev/null || true
[ "${ID:-}" = ubuntu ] || warn "MonoPanel is built for Ubuntu 22.04/24.04 (this is ${PRETTY_NAME:-unknown})."

# Installed = the installer reached its end. Its marker file, or (installs from before the marker existed)
# an enabled panel service. A half-finished install counts as "not installed", so a re-run finishes it.
installed() {
  [ -f /etc/monopanel/panel.env ] && [ -f "$APP/server/index.js" ] || return 1
  [ -f /etc/monopanel/installed ] && return 0
  [ -f /etc/monopanel/install-started ] && return 1      # this installer started but did not reach the end
  # Installs made before the marker files existed
  systemctl is-enabled --quiet monopanel 2>/dev/null || curl -fsS --max-time 3 http://127.0.0.1:7080/api/meta >/dev/null 2>&1
}
# npm ci + make sure the native modules really run (a mismatch crashes node instead of failing npm).
npm_deps() {
  npm ci --omit=dev --no-audit --no-fund >/tmp/mp-npm.log 2>&1 || return 1
  bash scripts/check-native.sh --fix >>/tmp/mp-npm.log 2>&1 || return 1
}
svc_restart() { if [ -d /run/systemd/system ]; then systemctl restart monopanel; else (cd "$APP" && set -a && . /etc/monopanel/panel.env && set +a && pkill -f "node server/index.js" || true; nohup node server/index.js >/var/log/monopanel.log 2>&1 &); fi; }
version() { node -p "require('$APP/package.json').version" 2>/dev/null || echo "?"; }

ensure_git() {
  if ! command -v git >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
    say "Installing git and curl"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq && apt-get install -y -qq git curl ca-certificates >/dev/null
  fi
}

fetch_source() {
  if [ -n "$LOCAL" ]; then
    if [ -d "$LOCAL" ]; then rm -rf "$SRC"; mv "$LOCAL" "$SRC"; fi
    [ -f "$SRC/install.sh" ] || die "The uploaded files are incomplete ($SRC/install.sh missing)."
    ok "Using the uploaded MonoPanel $(grep -o '"version": *"[^"]*"' "$SRC/package.json" | head -1 | cut -d'"' -f4)"
    return
  fi
  ensure_git
  if [ -d "$SRC/.git" ]; then
    say "Updating source in $SRC ($BRANCH)"
    git -C "$SRC" remote set-url origin "$REPO"
    git -C "$SRC" fetch --depth 1 origin "$BRANCH"
    git -C "$SRC" reset --hard "origin/$BRANCH" >/dev/null
  else
    say "Downloading MonoPanel from $REPO ($BRANCH)"
    rm -rf "$SRC"
    git clone --depth 1 --branch "$BRANCH" "$REPO" "$SRC"
  fi
  ok "Source at $(git -C "$SRC" log -1 --format='%h %s' | cut -c1-80)"
}

running() { pgrep -f "$RUNNER" >/dev/null 2>&1 || pgrep -f "$SRC/install.sh" >/dev/null 2>&1; }

# Create accounts, mailboxes, databases and the mail relay from the setup file.
provision_now() {
  [ -n "$PROV" ] && [ -f "$PROV" ] || return 0
  say "Creating your accounts, mailboxes and databases"
  (cd "$APP" && set -a && . /etc/monopanel/panel.env && set +a && node server/cli.js provision "$PROV") || warn "Some items could not be created (see above)."
  rm -f "$PROV"
}

# Print the install log as it grows until the installer writes its exit marker.
follow() {
  local n=0 total code
  [ -f "$LOG" ] || die "No install is running and no log exists ($LOG)."
  while :; do
    total=$(wc -l < "$LOG")
    if [ "$total" -gt "$n" ]; then sed -n "$((n + 1)),${total}p" "$LOG" | grep -av '^__MP_EXIT__=' || true; n=$total; fi
    grep -aq '^__MP_EXIT__=' "$LOG" && break
    if ! running && ! grep -aq '^__MP_EXIT__=' "$LOG"; then sleep 3; grep -aq '^__MP_EXIT__=' "$LOG" || { warn "The installer stopped without finishing."; return 1; }; fi
    sleep 2
  done
  code=$(grep -ao '^__MP_EXIT__=[0-9]*' "$LOG" | tail -1 | cut -d= -f2)
  return "${code:-1}"
}

do_install() {
  if running; then
    warn "An install is already running — showing its progress."
    follow; exit $?
  fi
  fetch_source
  if [ -z "$LOCAL" ] && [ -z "${MP_REEXEC:-}" ] && ! cmp -s "$0" "$SRC/scripts/remote-deploy.sh" 2>/dev/null; then export MP_REEXEC=1; exec bash "$SRC/scripts/remote-deploy.sh"; fi
  say "Running the MonoPanel installer (10–20 minutes on a fresh server)"
  echo "  It runs in the background on the server: if this window closes, it keeps going."
  echo "  Re-run the deploy and choose “Watch install” to follow it again."
  export MP_NONINTERACTIVE=1
  [ -n "$LOCAL" ] || export MP_UPDATE_REPO="${MP_UPDATE_REPO:-$REPO}"
  : > "$LOG"; chmod 600 "$LOG"   # root-only: it contains the first admin password
  # The installer (+ provisioning) runs detached so a dropped SSH session can't stop it.
  cat > "$RUNNER" <<RUN
bash "$SRC/install.sh"; rc=\$?
if [ \$rc -eq 0 ] && [ -n "$PROV" ] && [ -f "$PROV" ]; then
  echo; echo "==> Creating your accounts, mailboxes and databases"
  (cd "$APP" && set -a && . /etc/monopanel/panel.env && set +a && node server/cli.js provision "$PROV") || echo "  ! Some items could not be created"
fi
[ -n "$PROV" ] && rm -f "$PROV"
[ -n "${MP_SETUP_ENV:-}" ] && rm -f "${MP_SETUP_ENV:-}"
echo "__MP_EXIT__=\$rc"
RUN
  chmod 700 "$RUNNER"
  setsid bash "$RUNNER" >> "$LOG" 2>&1 < /dev/null &
  sleep 1
  follow; exit $?
}

do_update_local() {
  local before after bk
  before="$(version)"
  say "Updating MonoPanel $before with the uploaded files"
  bk="/root/monopanel-backup-$(date +%Y%m%d-%H%M%S).tgz"
  tar -czf "$bk" --exclude=node_modules -C "$APP" . && ok "Backup of the current code: $bk"
  command -v rsync >/dev/null 2>&1 || apt-get install -y -qq rsync >/dev/null 2>&1 || true
  rsync -a --delete --exclude node_modules --exclude data --exclude .git --exclude deploy.cfg --exclude setup.cfg "$LOCAL/" "$APP/"
  rm -rf "$LOCAL"
  cd "$APP"
  say "Installing dependencies"
  if ! npm_deps; then
    tail -20 /tmp/mp-npm.log
    warn "Dependencies failed — restoring the previous code"
    tar -xzf "$bk" -C "$APP"; npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1 || true; svc_restart
    die "Update failed (see above). The previous version is running again."
  fi
  [ -f scripts/post-update.sh ] && { say "Applying configuration changes"; (set -a; . /etc/monopanel/panel.env; set +a; bash scripts/post-update.sh) || warn "post-update reported a problem"; }
  svc_restart; sleep 3
  provision_now
  if [ -n "${MP_SETUP_ENV:-}" ]; then rm -f "$MP_SETUP_ENV"; fi
  after="$(version)"
  if curl -fsS --max-time 5 http://127.0.0.1:7080/api/meta >/dev/null 2>&1; then ok "MonoPanel $after is running (was $before)"; else warn "The panel did not answer yet — check: journalctl -u monopanel -n 50"; fi
}

do_update() {
  installed || die "MonoPanel is not installed here yet — run the deploy in install mode."
  if [ -n "$LOCAL" ]; then do_update_local; return; fi
  ensure_git
  local before after
  before="$(version)"
  say "Updating MonoPanel $before from $REPO ($BRANCH)"
  cd "$APP"
  if [ ! -d .git ]; then git init -q; fi
  git remote remove origin >/dev/null 2>&1 || true
  git remote add origin "$REPO"
  git fetch --depth 50 origin "$BRANCH"
  local prev; prev="$(git rev-parse --verify -q HEAD || true)"
  git reset --hard "origin/$BRANCH" >/dev/null
  # Always finish with the deploy script from the code we just pulled.
  if [ -z "${MP_REEXEC:-}" ] && ! cmp -s "$0" "$APP/scripts/remote-deploy.sh" 2>/dev/null; then export MP_REEXEC=1; exec bash "$APP/scripts/remote-deploy.sh"; fi
  ok "Code at $(git log -1 --format='%h %s' | cut -c1-80)"
  say "Installing dependencies"
  if ! npm_deps; then
    tail -20 /tmp/mp-npm.log
    if [ -n "$prev" ]; then warn "Dependencies failed — rolling back to ${prev:0:7}"; git reset --hard "$prev" >/dev/null; npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1 || true; svc_restart; fi
    die "Update failed (see above). The previous version is still running."
  fi
  [ -f scripts/post-update.sh ] && { say "Applying configuration changes"; (set -a; . /etc/monopanel/panel.env; set +a; bash scripts/post-update.sh) || warn "post-update reported a problem"; }
  (set -a; . /etc/monopanel/panel.env; set +a; node server/cli.js set update_repo "$REPO"; node server/cli.js set update_branch "$BRANCH") >/dev/null 2>&1 || true
  svc_restart
  sleep 3
  after="$(version)"
  if curl -fsS --max-time 5 http://127.0.0.1:7080/api/meta >/dev/null 2>&1; then ok "MonoPanel $after is running (was $before)"; else warn "The panel did not answer yet — check: journalctl -u monopanel -n 50"; fi
  provision_now
}

do_status() {
  if ! installed; then warn "MonoPanel is not installed on this server."; return; fi
  echo "  MonoPanel version: $(version) ($(git -C "$APP" log -1 --format='%h, %cr' 2>/dev/null || echo 'no git'))"
  echo "  Hostname:          $(cd "$APP" && set -a && . /etc/monopanel/panel.env && set +a && node server/cli.js get hostname 2>/dev/null)"
  echo "  Self-update:       $(cd "$APP" && set -a && . /etc/monopanel/panel.env && set +a && node server/cli.js get update_repo 2>/dev/null) (auto: $(cd "$APP" && set -a && . /etc/monopanel/panel.env && set +a && node server/cli.js get auto_update 2>/dev/null))"
  for s in monopanel nginx apache2 mariadb postfix dovecot named pure-ftpd rspamd fail2ban incus; do
    if [ -d /run/systemd/system ]; then st="$(systemctl is-active "$s" 2>/dev/null || true)"; else st="?"; fi
    printf '  %-18s %s\n' "$s" "$st"
  done
  df -h / | tail -1 | awk '{print "  Disk /:             "$3" used of "$2" ("$5")"}'
  free -h | awk '/^Mem/{print "  Memory:            "$3" used of "$2}'
}

case "$MODE" in
  auto)        if installed; then do_update; else do_install; fi ;;
  install)     do_install ;;
  update)      do_update ;;
  status)      do_status ;;
  watch)       follow ;;
  logs)        if [ -d /run/systemd/system ]; then journalctl -u monopanel -n 80 --no-pager; else tail -n 80 /var/log/monopanel.log; fi ;;
  creds)       if [ -f "$LOG" ]; then grep -aE "Admin \(WHM|Accounts \(cPanel|Webmail|Admin login|Nameservers|webhook|hooks/update" "$LOG" | sed 's/\x1b\[[0-9;]*m//g'; else warn "No install log found ($LOG)."; fi ;;
  reset-admin) installed || die "MonoPanel is not installed."
               U="${MP_ADMIN_USER:-admin}"; P="$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)"
               (cd "$APP" && set -a && . /etc/monopanel/panel.env && set +a && node server/cli.js reset-password "$U" "$P" >/dev/null && node server/cli.js disable-2fa "$U" >/dev/null) || die "Could not reset — is \"$U\" the admin username?"
               ok "New login for $U: ${c_b}$P${c_0}   (two-step verification was turned off; turn it back on after logging in)" ;;
  *)           die "Unknown MP_MODE: $MODE" ;;
esac
