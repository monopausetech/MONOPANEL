#!/usr/bin/env bash
# Brute force protection for SSH, email, FTP and the MonoPanel login (WHM → Security → Brute Force Protection).
# Idempotent: safe to run on every update.
set -u
command -v fail2ban-client >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq fail2ban python3-systemd >/dev/null 2>&1 || { echo 'fail2ban could not be installed'; exit 0; }
svc() { if [ -d /run/systemd/system ]; then systemctl "$1" "$2" >/dev/null 2>&1 || true; else service "$2" "$( [ "$1" = enable ] && echo start || echo "$1")" >/dev/null 2>&1 || true; fi; }
touch /var/log/monopanel-auth.log /var/log/mail.log; chmod 640 /var/log/monopanel-auth.log
mkdir -p /etc/fail2ban/filter.d /etc/fail2ban/jail.d
cat > /etc/fail2ban/filter.d/monopanel.conf <<'EOF'
# Managed by MonoPanel — failed logins to the control panel (ports 2083/2087/2096)
[Definition]
failregex = ^\s*MonoPanel login failed user=\S* ip=<HOST>\s*$
ignoreregex =
EOF
cat > /etc/fail2ban/jail.d/monopanel.conf <<'EOF'
# Managed by MonoPanel — WHM → Security → Brute Force Protection
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 6

[sshd]
enabled = true
backend = SSHD_BACKEND

[monopanel]
enabled  = true
port     = 2083,2087,2096,80,443
filter   = monopanel
logpath  = /var/log/monopanel-auth.log
backend  = auto
maxretry = 8

[dovecot]
enabled = true
logpath = /var/log/mail.log
backend = auto

[postfix-sasl]
enabled = true
logpath = /var/log/mail.log
backend = auto

[pure-ftpd]
enabled = true
backend = auto
EOF
# Use the systemd journal for SSH when available (Ubuntu default), otherwise auth.log.
if python3 -c 'import systemd.journal' 2>/dev/null && [ -d /run/systemd/system ]; then SSHD_BACKEND=systemd; else SSHD_BACKEND="auto\nlogpath = /var/log/auth.log"; touch /var/log/auth.log; fi
sed -i "s#^backend = SSHD_BACKEND#backend = ${SSHD_BACKEND}#" /etc/fail2ban/jail.d/monopanel.conf
[ -f /etc/fail2ban/jail.d/monopanel-ignore.local ] || printf '[DEFAULT]\nignoreip = 127.0.0.1/8 ::1\n' > /etc/fail2ban/jail.d/monopanel-ignore.local
svc enable fail2ban; svc restart fail2ban
