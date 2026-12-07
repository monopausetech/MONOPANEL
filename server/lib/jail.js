'use strict';
// Jailed shell (like cPanel's jailshell) built on bubblewrap: the account sees only its own home directory,
// a read-only system (/usr, /etc) and its own processes. Used for the web terminal, SSH/SFTP logins and cron.
const fs = require('fs');
const { writeFile, readFile, DRY } = require('./exec');

const JAIL = '/usr/local/bin/mp-jailshell';
const BWRAP = '/usr/bin/bwrap';

const SCRIPT = `#!/bin/bash
# Managed by MonoPanel — jailed shell: the account sees only its own home directory.
U="$(id -un)"; H="$(getent passwd "$U" | cut -d: -f6)"
[ -n "$H" ] && [ -d "$H" ] || { echo "mp-jailshell: no home directory" >&2; exit 1; }
A=(--die-with-parent --unshare-pid --unshare-ipc --unshare-uts --hostname "jail"
   --ro-bind /usr /usr --ro-bind /etc /etc --proc /proc --dev /dev
   --tmpfs /tmp --tmpfs /var --tmpfs /run --tmpfs /home --tmpfs /root --tmpfs /opt --tmpfs /srv --tmpfs /mnt
   --bind "$H" "$H" --setenv HOME "$H" --setenv USER "$U" --setenv LOGNAME "$U" --setenv SHELL /bin/bash --chdir "$H")
for d in bin sbin lib lib32 lib64 libx32; do
  if [ -L "/$d" ]; then A+=(--symlink "$(readlink "/$d")" "/$d"); elif [ -d "/$d" ]; then A+=(--ro-bind "/$d" "/$d"); fi
done
for d in /etc/monopanel /etc/ssl/private /etc/letsencrypt /etc/dovecot /etc/postfix /etc/pure-ftpd /etc/bind /etc/opendkim /etc/rspamd /etc/sudoers.d; do
  [ -d "$d" ] && A+=(--tmpfs "$d")
done
for f in /etc/mysql/debian.cnf /etc/shadow /etc/gshadow /etc/opendkim.conf; do [ -f "$f" ] && A+=(--ro-bind /dev/null "$f"); done
for d in /run/mysqld /run/systemd/resolve /usr/share/zoneinfo; do [ -e "$d" ] && A+=(--bind "$d" "$d"); done
[ -d "$H/tmp" ] && A+=(--bind "$H/tmp" /tmp)
if [ $# -eq 0 ]; then exec ${BWRAP} "\${A[@]}" /bin/bash -l; else exec ${BWRAP} "\${A[@]}" /bin/bash "$@"; fi
`;

const available = () => !DRY && fs.existsSync(BWRAP) && fs.existsSync(JAIL);

// Write/refresh the jail script (called at start-up so panel updates propagate).
function ensure() {
  if (DRY || !fs.existsSync(BWRAP)) return false;
  if (readFile(JAIL) !== SCRIPT) writeFile(JAIL, SCRIPT, { mode: 0o755 });
  try {
    const st = fs.statSync(BWRAP);
    if (!(st.mode & 0o4000)) fs.chmodSync(BWRAP, st.mode | 0o4000); // setuid: works without unprivileged user namespaces
    const shells = fs.readFileSync('/etc/shells', 'utf8');
    const add = [JAIL, '/usr/sbin/nologin'].filter((s) => !shells.split('\n').includes(s));
    if (add.length) fs.appendFileSync('/etc/shells', add.join('\n') + '\n');
  } catch (_) {}
  return true;
}

// Package shell modes: 0 = none, 1 = jailed, 2 = full shell.
function loginShell(mode) {
  if (+mode === 2) return '/bin/bash';
  if (+mode === 1) return available() ? JAIL : '/bin/bash';
  return '/usr/sbin/nologin';
}

module.exports = { JAIL, ensure, available, loginShell };
