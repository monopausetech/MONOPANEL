#!/usr/bin/env bash
# MonoPanel one-click deploy for macOS / Linux (same as deploy.bat on Windows).
#   ./deploy.sh            menu (deploys automatically after 10 seconds)
#   ./deploy.sh deploy     install or update, no menu
#   ./deploy.sh install | update | status | logs | watch | creds | reset-admin | ssh-key | open | setup
set -uo pipefail
cd "$(dirname "$0")"
CFG="$PWD/deploy.cfg"
REPO="https://github.com/monopausetech/MONOPANEL.git"
RAW="https://raw.githubusercontent.com/monopausetech/MONOPANEL"
API="https://api.github.com/repos/monopausetech/MONOPANEL"
ACTION="${1:-}"

command -v ssh >/dev/null || { echo "ssh is required"; exit 1; }

ask() { local v; read -rp "  $1 [${!2:-}]: " v; [ -n "$v" ] && printf -v "$2" '%s' "$v"; return 0; }
setup() {
  echo; echo " MonoPanel deploy — setup (Enter keeps the value in [brackets])"; echo
  VPS_PORT="${VPS_PORT:-22}"; VPS_USER="${VPS_USER:-root}"; BRANCH="${BRANCH:-main}"; ADMIN_USER="${ADMIN_USER:-admin}"; ENABLE_VPS="${ENABLE_VPS:-Y}"
  while [ -z "${VPS_HOST:-}" ]; do ask "VPS IP address" VPS_HOST; done
  ask "SSH port" VPS_PORT; ask "SSH user (root or a sudo user)" VPS_USER
  echo "  Panel hostname, e.g. panel.yourdomain.com (point its A record to $VPS_HOST)"
  ask "Panel hostname" PANEL_HOST; ask "Your email (free SSL + admin contact)" ADMIN_EMAIL
  ask "First administrator username" ADMIN_USER; ask "Enable VPS hosting (Incus)? Y/N" ENABLE_VPS; ask "GitHub branch" BRANCH
  cat > "$CFG" <<EOF
# MonoPanel deploy settings - edit freely or run: ./deploy.sh setup
VPS_HOST=$VPS_HOST
VPS_PORT=$VPS_PORT
VPS_USER=$VPS_USER
PANEL_HOST=${PANEL_HOST:-}
ADMIN_EMAIL=${ADMIN_EMAIL:-}
ADMIN_USER=$ADMIN_USER
ENABLE_VPS=$ENABLE_VPS
BRANCH=$BRANCH
EOF
  echo "  Saved to deploy.cfg"
}
load() { while IFS='=' read -r k v; do [[ "$k" =~ ^[A-Z_]+$ ]] && printf -v "$k" '%s' "${v%$'\r'}"; done < "$CFG"; }

[ -f "$CFG" ] && load
if [ "$ACTION" = setup ] || [ ! -f "$CFG" ]; then setup; [ "$ACTION" = setup ] && ACTION=""; load; fi
VPS_PORT="${VPS_PORT:-22}"; VPS_USER="${VPS_USER:-root}"; BRANCH="${BRANCH:-main}"; ADMIN_USER="${ADMIN_USER:-admin}"
TARGET="$VPS_USER@$VPS_HOST"
SSHOPTS=(-p "$VPS_PORT" -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ServerAliveCountMax=6)
EXTRA=""
[[ "${ENABLE_VPS:-Y}" =~ ^[Nn] ]] && EXTRA="MP_NO_VPS=1"
[ -n "${PANEL_HOST:-}" ] && EXTRA="$EXTRA MP_HOSTNAME=$PANEL_HOST"
[ -n "${ADMIN_EMAIL:-}" ] && EXTRA="$EXTRA MP_EMAIL=$ADMIN_EMAIL"

push_first() {
  command -v git >/dev/null && [ -d .git ] || return 0
  git fetch -q origin "$BRANCH" 2>/dev/null
  local dirty ahead; dirty=$(git status --porcelain 2>/dev/null | wc -l | tr -d ' '); ahead=$(git rev-list --count "origin/$BRANCH..HEAD" 2>/dev/null || echo 0)
  [ "$dirty" != 0 ] && echo " [i] $dirty uncommitted change(s) here. Only committed + pushed code is deployed."
  if [ "$ahead" != 0 ]; then read -rp " Push $ahead local commit(s) to GitHub before deploying? [Y/n] " a; [[ "$a" =~ ^[Nn] ]] || git push origin "HEAD:$BRANCH"; fi
}
links() {
  [ -n "${PANEL_HOST:-}" ] && printf '  Admin (WHM):       https://%s:2087\n  Accounts (cPanel): https://%s:2083\n  Webmail:           https://%s:2096\n' "$PANEL_HOST" "$PANEL_HOST" "$PANEL_HOST"
  echo "  By IP:             https://$VPS_HOST:2087"
}
run() {
  local mode="$1"
  [ "$mode" = auto ] || [ "$mode" = update ] && push_first
  echo; echo "==> Connecting to $TARGET (mode: $mode) …"; echo
  ssh -t "${SSHOPTS[@]}" "$TARGET" "S=; [ \$(id -u) -eq 0 ] || S=sudo; (curl -fsSL -H Accept:application/vnd.github.raw $API/contents/scripts/remote-deploy.sh?ref=$BRANCH 2>/dev/null || curl -fsSL $RAW/$BRANCH/scripts/remote-deploy.sh 2>/dev/null || wget -qO- $RAW/$BRANCH/scripts/remote-deploy.sh) > /tmp/mp-deploy.sh && \$S env MP_MODE=$mode MP_REPO=$REPO MP_BRANCH=$BRANCH MP_ADMIN_USER=$ADMIN_USER $EXTRA bash /tmp/mp-deploy.sh"
  local rc=$?
  echo
  if [ $rc = 0 ]; then echo " [OK] Done."; case "$mode" in auto|install|update) links ;; esac
  else echo " [X] The server reported a problem (exit $rc). If the connection dropped during an install, run ./deploy.sh watch"; fi
  return $rc
}
sshkey() {
  local key="$HOME/.ssh/id_ed25519"
  [ -f "$key.pub" ] || ssh-keygen -t ed25519 -N "" -C monopanel-deploy -f "$key"
  ssh "${SSHOPTS[@]}" "$TARGET" "umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys; sort -u -o ~/.ssh/authorized_keys ~/.ssh/authorized_keys; echo Key installed." < "$key.pub"
}
open_panel() { local u="https://${PANEL_HOST:-$VPS_HOST}:2087"; (command -v xdg-open >/dev/null && xdg-open "$u") || (command -v open >/dev/null && open "$u") || echo "$u"; }

case "$ACTION" in
  deploy) run auto; exit $? ;;
  install|update|status|logs|watch|creds|reset-admin) run "$ACTION"; exit $? ;;
  ssh-key) sshkey; exit $? ;;
  open) open_panel; exit 0 ;;
esac

clear 2>/dev/null
cat <<EOF

 ============================================================
  MonoPanel deploy   $TARGET  port $VPS_PORT
  Panel: ${PANEL_HOST:-—}     Branch: $BRANCH
 ============================================================
   1  Deploy now (install if new, otherwise update)
   2  Full install / repair
   3  Update to the latest GitHub version
   4  Watch a running install
   5  Server status
   6  Panel logs
   7  Show the admin login from the install
   8  Reset the admin password
   9  Set up an SSH key (no more password prompts)
   o  Open the panel in your browser
   s  Change settings
   q  Quit
EOF
read -rt 10 -n 1 -p "  Choose [1 in 10s]: " c; echo; c="${c:-1}"
case "$c" in
  1) run auto ;; 2) run install ;; 3) run update ;; 4) run watch ;; 5) run status ;; 6) run logs ;; 7) run creds ;; 8) run reset-admin ;;
  9) sshkey ;; o|O) open_panel ;; s|S) setup ;; *) exit 0 ;;
esac
