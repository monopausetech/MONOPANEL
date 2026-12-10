<#
  MonoPanel VPS setup wizard (Windows). Started by setup.bat.

  Asks for your VPS and panel details, uploads this MonoPanel folder to the server,
  installs everything, then creates your first hosting account, mailbox, database
  and mail relay. Re-run it any time: on a server that already has MonoPanel it
  uploads your files as an update and creates anything new you add.
#>
#Requires -Version 5.1
$ErrorActionPreference = 'Continue'   # native tools (ssh/scp/tar) report through exit codes
$Root = Split-Path -Parent $PSScriptRoot
$CfgFile = Join-Path $Root 'setup.cfg'
$Repo = 'https://github.com/monopausetech/MONOPANEL.git'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$Host.UI.RawUI.WindowTitle = 'MonoPanel VPS Setup'

# ---------------------------------------------------------------- helpers
function Title($t) { Write-Host ''; Write-Host "  $t" -ForegroundColor Cyan; Write-Host ('  ' + ('-' * $t.Length)) -ForegroundColor DarkCyan }
function Info($t) { Write-Host "  $t" -ForegroundColor Gray }
function Good($t) { Write-Host "  [OK] $t" -ForegroundColor Green }
function Warn($t) { Write-Host "  [!] $t" -ForegroundColor Yellow }
function Fail($t) { Write-Host ''; Write-Host "  [X] $t" -ForegroundColor Red; Write-Host ''; Read-Host '  Press Enter to close' | Out-Null; exit 1 }

function Ask([string]$Label, [string]$Default = '', [switch]$Required, [switch]$Lower, [scriptblock]$Check) {
  while ($true) {
    $shown = if ($Default) { " [$Default]" } else { '' }
    $v = Read-Host "  $Label$shown"
    if ([string]::IsNullOrWhiteSpace($v)) { $v = $Default }
    $v = "$v".Trim()
    if ($Lower) { $v = $v.ToLower() -replace '^https?://', '' -replace '/.*$', '' }
    if ($Required -and -not $v) { Warn 'This is required.'; continue }
    if ($Check -and $v) { $err = & $Check $v; if ($err) { Warn $err; continue } }
    return $v
  }
}
function AskYes([string]$Label, [bool]$Default = $true) {
  $d = if ($Default) { 'Y' } else { 'N' }
  while ($true) {
    $v = (Read-Host "  $Label (Y/N) [$d]").Trim()
    if (-not $v) { return $Default }
    if ($v -match '^(y|yes)$') { return $true }
    if ($v -match '^(n|no)$') { return $false }
  }
}
function New-Password([int]$Len = 16) {
  $sets = @('ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '-_+=@')
  $all = -join $sets
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] ($Len * 2)
  $rng.GetBytes($buf)
  $chars = for ($i = 0; $i -lt $Len; $i++) { $all[$buf[$i] % $all.Length] }
  for ($i = 0; $i -lt 4; $i++) { $chars[$i] = $sets[$i][$buf[$Len + $i] % $sets[$i].Length] }  # one of each kind
  $order = 0..($Len - 1) | Sort-Object { $buf[($_ + 7) % $buf.Length] + (Get-Random -Maximum 1000) }
  return -join ($order | ForEach-Object { $chars[$_] })
}
function AskPassword([string]$Label, [int]$Min = 10) {
  while ($true) {
    $s = Read-Host "  $Label (Enter = generate a strong one)" -AsSecureString
    $p = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
    if (-not $p) { $g = New-Password; Info "    Generated: $g"; return $g }
    if ($p.Length -lt $Min) { Warn "Use at least $Min characters."; continue }
    if ($p -match "['`"\\`$]") { Warn 'Please avoid quotes, backslashes and $ in passwords.'; continue }
    $s2 = Read-Host '  Type it again' -AsSecureString
    $p2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s2))
    if ($p -ne $p2) { Warn 'The passwords did not match.'; continue }
    return $p
  }
}
$IsDomain = { param($v) if ($v -notmatch '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$') { 'Enter a domain like example.com (lowercase, no http://).' } }
$IsHost = { param($v) if ($v -notmatch '^[A-Za-z0-9.:-]+$') { 'Enter an IP address or hostname.' } }
$IsEmail = { param($v) if ($v -notmatch '^[^@\s]+@[^@\s]+\.[a-z]{2,}$') { 'Enter a valid email address.' } }
$IsUser = { param($v) if ($v -cnotmatch '^[a-z][a-z0-9]{1,15}$') { '2-16 lowercase letters/digits, starting with a letter.' } }
$IsPort = { param($v) if ($v -notmatch '^\d+$' -or [int]$v -lt 1 -or [int]$v -gt 65535) { 'Enter a port number.' } }
function Sh([string]$v) { "'" + ($v -replace "'", "'\''") + "'" }   # bash single-quote
function Write-Lf([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, ($Text -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding($false))) }

# ---------------------------------------------------------------- checks
Clear-Host
Write-Host ''
Write-Host '   __  __                   ____                  _ ' -ForegroundColor DarkYellow
Write-Host '  |  \/  | ___  _ __   ___ |  _ \ __ _ _ __   ___| |' -ForegroundColor DarkYellow
Write-Host '  | |\/| |/ _ \| ''_ \ / _ \| |_) / _` | ''_ \ / _ \ |' -ForegroundColor DarkYellow
Write-Host '  | |  | | (_) | | | | (_) |  __/ (_| | | | |  __/ |' -ForegroundColor DarkYellow
Write-Host '  |_|  |_|\___/|_| |_|\___/|_|   \__,_|_| |_|\___|_|' -ForegroundColor DarkYellow
Write-Host ''
Write-Host '  VPS setup wizard - answers a few questions, uploads MonoPanel and sets up everything.' -ForegroundColor White
foreach ($tool in 'ssh', 'scp', 'tar') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    if ($tool -eq 'tar') { Fail 'tar.exe was not found (it ships with Windows 10 1803+ and Windows 11).' }
    Fail "The Windows OpenSSH client ($tool) was not found. Settings > System > Optional features > Add a feature > OpenSSH Client, then run setup.bat again."
  }
}
if (-not (Test-Path (Join-Path $Root 'install.sh'))) { Fail "Run setup.bat from inside the MonoPanel folder (install.sh not found in $Root)." }
$Version = (Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json).version

# saved answers (no passwords)
$C = @{}
if (Test-Path $CfgFile) { Get-Content $CfgFile | Where-Object { $_ -match '^\s*([A-Z_]+)=(.*)$' } | ForEach-Object { if ($_ -match '^\s*([A-Z_]+)=(.*)$') { $C[$Matches[1]] = $Matches[2] } } }
function D($k, $fallback = '') { if ($C.ContainsKey($k) -and $C[$k]) { $C[$k] } else { $fallback } }

# ---------------------------------------------------------------- questions
Title '1. Your VPS'
Info 'A fresh Ubuntu 22.04 or 24.04 server (2 GB RAM minimum, 4 GB+ recommended).'
$VpsHost = Ask 'VPS IP address' (D 'VPS_HOST') -Required -Check $IsHost
$VpsPort = Ask 'SSH port' (D 'VPS_PORT' '22') -Check $IsPort
$VpsUser = Ask 'SSH user (root or a sudo user)' (D 'VPS_USER' 'root')

Title '2. The control panel'
Info 'The panel hostname is where you open WHM/cPanel, e.g. panel.yourdomain.com.'
Info "Point its DNS A record to $VpsHost (you can do this later; free SSL is issued once it resolves)."
$PanelHost = Ask 'Panel hostname' (D 'PANEL_HOST') -Required -Lower -Check $IsDomain
$guessNs = if (($PanelHost -split '\.').Count -gt 2) { ($PanelHost -split '\.', 2)[1] } else { $PanelHost }
$NsBase = Ask 'Nameserver domain (you get ns1.<this> and ns2.<this>)' (D 'NS_BASE' $guessNs) -Lower -Check $IsDomain
$AdminEmail = Ask 'Your email (SSL certificates + admin contact)' (D 'ADMIN_EMAIL') -Required -Lower -Check $IsEmail
$AdminUser = Ask 'Administrator (WHM) username' (D 'ADMIN_USER' 'admin') -Lower -Check $IsUser
$AdminPass = AskPassword 'Administrator password'
$Php = Ask 'PHP versions to install' (D 'PHP_VERSIONS' '8.3 8.2 8.1 7.4')
$EnableVps = AskYes 'Enable VPS hosting (Incus containers) on this server?' ((D 'ENABLE_VPS' 'Y') -eq 'Y')
$AutoUpdate = AskYes 'Keep MonoPanel updated automatically from GitHub?' ((D 'AUTO_UPDATE' 'Y') -eq 'Y')
if ($AutoUpdate) { Info '    (Later GitHub updates replace files you change only on the server.)' }

Title '3. Sending email'
Info 'Many VPS providers block port 25. A relay (Brevo, Mailgun, Amazon SES, Zoho...) makes mail deliver reliably.'
$Relay = $null
if (AskYes 'Use an outgoing mail relay (smarthost)?' ((D 'RELAY_HOST') -ne '')) {
  $Relay = [ordered]@{
    host = Ask 'Relay server' (D 'RELAY_HOST' 'smtp-relay.brevo.com') -Required -Check $IsHost
    port = [int](Ask 'Relay port' (D 'RELAY_PORT' '587') -Check $IsPort)
    user = Ask 'Relay username' (D 'RELAY_USER') -Required
  }
  $s = Read-Host '  Relay password / API key' -AsSecureString
  $Relay.pass = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
}

Title '4. First hosting account (optional)'
Info 'Creates a cPanel account with its website, and optionally a mailbox and a MySQL database.'
$Acct = $null
if (AskYes 'Create a hosting account now?' $true) {
  $dom = Ask 'Website domain' (D 'ACCT_DOMAIN') -Required -Lower -Check $IsDomain
  $defUser = (($dom -split '\.')[0] -replace '[^a-z0-9]', '')
  if ($defUser -notmatch '^[a-z]') { $defUser = "u$defUser" }
  if ($defUser.Length -gt 16) { $defUser = $defUser.Substring(0, 16) }
  if ($defUser.Length -lt 2) { $defUser = 'site1' }
  $user = Ask 'cPanel username' (D 'ACCT_USER' $defUser) -Lower -Check $IsUser
  $pass = AskPassword 'cPanel password'
  $pkg = Ask 'Package (Starter, Business, Unlimited)' (D 'ACCT_PACKAGE' 'Business') -Check { param($v) if ($v -notmatch '^(starter|business|unlimited)$') { 'Choose Starter, Business or Unlimited.' } }
  $Acct = [ordered]@{ username = $user; password = $pass; email = $AdminEmail; domain = $dom; package = $pkg; mailboxes = @(); databases = @() }
  if (AskYes "Create a mailbox (e.g. info@$dom)?" $true) {
    $local = Ask 'Mailbox name (before the @)' 'info' -Lower -Check { param($v) if ($v -notmatch '^[a-z0-9]([a-z0-9._+-]*[a-z0-9])?$') { 'Use letters, digits, dots or dashes.' } }
    $mp = AskPassword "Password for $local@$dom"
    $Acct.mailboxes = @([ordered]@{ local = $local; password = $mp; quotaMb = 2048 })
  }
  if (AskYes 'Create a MySQL database for your app?' $true) {
    $Acct.databases = @([ordered]@{ name = 'main'; user = 'main'; password = (New-Password 20) })
    Info "    Database ${user}_main with user ${user}_main (password generated)."
  }
}

# save answers (no passwords)
$save = @"
# MonoPanel setup answers (no passwords) - delete this file to start fresh
VPS_HOST=$VpsHost
VPS_PORT=$VpsPort
VPS_USER=$VpsUser
PANEL_HOST=$PanelHost
NS_BASE=$NsBase
ADMIN_EMAIL=$AdminEmail
ADMIN_USER=$AdminUser
PHP_VERSIONS=$Php
ENABLE_VPS=$(if ($EnableVps) { 'Y' } else { 'N' })
AUTO_UPDATE=$(if ($AutoUpdate) { 'Y' } else { 'N' })
RELAY_HOST=$(if ($Relay) { $Relay.host })
RELAY_PORT=$(if ($Relay) { $Relay.port })
RELAY_USER=$(if ($Relay) { $Relay.user })
ACCT_DOMAIN=$(if ($Acct) { $Acct.domain })
ACCT_USER=$(if ($Acct) { $Acct.username })
ACCT_PACKAGE=$(if ($Acct) { $Acct.package })
"@
Set-Content -Path $CfgFile -Value $save -Encoding ASCII
# deploy.bat uses the same server afterwards
if (-not (Test-Path (Join-Path $Root 'deploy.cfg'))) {
  Set-Content -Path (Join-Path $Root 'deploy.cfg') -Encoding ASCII -Value @"
# MonoPanel deploy settings - edit freely or run: deploy.bat setup
VPS_HOST=$VpsHost
VPS_PORT=$VpsPort
VPS_USER=$VpsUser
PANEL_HOST=$PanelHost
ADMIN_EMAIL=$AdminEmail
ADMIN_USER=$AdminUser
ENABLE_VPS=$(if ($EnableVps) { 'Y' } else { 'N' })
BRANCH=main
"@
}

# ---------------------------------------------------------------- review
Title 'Review'
Write-Host "    Server:        $VpsUser@${VpsHost}:$VpsPort"
Write-Host "    MonoPanel:     v$Version from $Root"
Write-Host "    Panel:         https://${PanelHost}:2087  (admin: $AdminUser)"
Write-Host "    Nameservers:   ns1.$NsBase / ns2.$NsBase"
Write-Host "    PHP:           $Php"
Write-Host "    VPS hosting:   $(if ($EnableVps) { 'yes' } else { 'no' })      Auto-updates: $(if ($AutoUpdate) { 'yes' } else { 'no' })"
Write-Host "    Mail relay:    $(if ($Relay) { "$($Relay.host):$($Relay.port)" } else { 'none (direct delivery)' })"
if ($Acct) {
  Write-Host "    Account:       $($Acct.username) - $($Acct.domain) ($($Acct.package))"
  if ($Acct.mailboxes.Count) { Write-Host "    Mailbox:       $($Acct.mailboxes[0].local)@$($Acct.domain)" }
  if ($Acct.databases.Count) { Write-Host "    Database:      $($Acct.username)_main" }
}
Write-Host ''
Warn 'On a fresh server this installs Nginx, Apache, PHP, MariaDB, mail, DNS, FTP, firewall and more.'
if (-not (AskYes 'Start now?' $true)) { Info 'Nothing was changed. Your answers are saved in setup.cfg.'; Read-Host '  Press Enter to close' | Out-Null; exit 0 }

$Target = "$VpsUser@$VpsHost"
$SshOpts = @('-p', $VpsPort, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=10')
$ScpOpts = @('-P', $VpsPort, '-o', 'StrictHostKeyChecking=accept-new')

# ---------------------------------------------------------------- SSH key (one password prompt)
Title 'Connecting'
$KeyDir = Join-Path $env:USERPROFILE '.ssh'
$Key = Join-Path $KeyDir 'id_ed25519'
if (-not (Test-Path $KeyDir)) { New-Item -ItemType Directory -Path $KeyDir | Out-Null }
if (-not (Test-Path "$Key.pub")) {
  Info 'Creating an SSH key for password-free connections...'
  Start-Process -FilePath 'ssh-keygen' -ArgumentList "-q -t ed25519 -N `"`" -C monopanel-setup -f `"$Key`"" -NoNewWindow -Wait
}
$probe = (& ssh @SshOpts -o BatchMode=yes -o ConnectTimeout=15 $Target 'true' 2>&1 | Out-String)
if ($probe -match 'IDENTIFICATION HAS CHANGED') {
  Warn "This server's identity changed (normal after reinstalling the VPS)."
  if (AskYes "Forget the old key for $VpsHost and continue?" $true) {
    $known = if ($VpsPort -eq '22') { $VpsHost } else { "[$VpsHost]:$VpsPort" }
    & ssh-keygen -R $known 2>&1 | Out-Null
    $probe = (& ssh @SshOpts -o BatchMode=yes -o ConnectTimeout=15 $Target 'true' 2>&1 | Out-String)
  } else { Fail ("Stopped. Remove the old key with: ssh-keygen -R $VpsHost") }
}
& ssh @SshOpts -o BatchMode=yes -o ConnectTimeout=15 $Target 'true' 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
  if ($probe -match 'timed out|Connection refused|Could not resolve|No route') { Fail "Can't reach ${VpsHost}:$VpsPort ($($probe.Trim())). Check the IP, the SSH port and that the VPS is running." }
  Info "Type the SSH password for $Target once (nothing shows while you type):"
  Get-Content "$Key.pub" | & ssh @SshOpts $Target 'umask 077; mkdir -p ~/.ssh; tr -d ''\r'' >> ~/.ssh/authorized_keys; sort -u -o ~/.ssh/authorized_keys ~/.ssh/authorized_keys'
  if ($LASTEXITCODE -ne 0) { Fail "Could not log in to $Target. Check the IP, port, user and password." }
  & ssh @SshOpts -o BatchMode=yes -o ConnectTimeout=15 $Target 'true' 2>&1 | Out-Null
  if ($LASTEXITCODE -eq 0) { Good 'SSH key installed - no more password prompts.' } else { Warn 'Key login is not accepted by the server; you may be asked for the password a few more times.' }
} else { Good "Connected to $Target" }

# Finished install = the installer's marker file (or, for older installs, an enabled panel service).
# A half-finished install (for example one that stopped with an error) is installed again from the start.
$State = (& ssh @SshOpts $Target 'E=/etc/monopanel; if [ -f /opt/monopanel/server/index.js ] && [ -f $E/panel.env ] && { [ -f $E/installed ] || { [ ! -f $E/install-started ] && { systemctl is-enabled --quiet monopanel 2>/dev/null || curl -fsS --max-time 3 http://127.0.0.1:7080/api/meta >/dev/null 2>&1; }; }; }; then echo MP_INSTALLED; elif [ -d /opt/monopanel ] || [ -f $E/install-started ]; then echo MP_PARTIAL; fi' 2>&1 | Out-String)
$Existing = ($State -match 'MP_INSTALLED')
if ($State -match 'MP_PARTIAL') {
  Write-Host ''
  Warn 'An earlier MonoPanel install on this server did not finish.'
  Info 'The full installer will run again and finish it (safe to repeat).'
}
if ($Existing) {
  Write-Host ''
  Warn 'MonoPanel is already installed on this server.'
  Info 'Your files will be uploaded as an UPDATE (a backup of the current code is kept on the server),'
  Info 'and the account/mailbox/database/relay you entered will be created if they do not exist yet.'
  Info 'The existing administrator password is NOT changed (deploy.bat > "Reset the admin password" does that).'
  if (-not (AskYes 'Continue with the update?' $true)) { Info 'Nothing was changed.'; Read-Host '  Press Enter to close' | Out-Null; exit 0 }
}

# ---------------------------------------------------------------- package + upload
Title 'Uploading MonoPanel'
$Tmp = Join-Path $env:TEMP ("monopanel-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $Tmp | Out-Null
$Tgz = Join-Path $Tmp 'mp-src.tgz'
& tar -czf $Tgz --exclude=node_modules --exclude=./data --exclude=.git --exclude=deploy.cfg --exclude=setup.cfg --exclude='*.zip' -C $Root .
if ($LASTEXITCODE -ne 0) { Fail 'Could not package the MonoPanel folder.' }
Info ("Package: {0:N1} MB" -f ((Get-Item $Tgz).Length / 1MB))

$envText = @(
  '# MonoPanel setup - removed from the server after use'
  "MP_HOSTNAME=$(Sh $PanelHost)"
  "MP_EMAIL=$(Sh $AdminEmail)"
  "MP_ADMIN_USER=$(Sh $AdminUser)"
  "MP_ADMIN_PASS=$(Sh $AdminPass)"
  "MP_NS_BASE=$(Sh $NsBase)"
  "MP_PHP_VERSIONS=$(Sh $Php)"
  $(if (-not $EnableVps) { 'MP_NO_VPS=1' })
  $(if ($AutoUpdate) { "MP_UPDATE_REPO=$(Sh $Repo)"; 'MP_AUTO_UPDATE=1' } else { 'MP_AUTO_UPDATE=0' })
) -join "`n"
Write-Lf (Join-Path $Tmp 'mp-setup.env') ($envText + "`n")
$prov = [ordered]@{ panel = [ordered]@{ default_ui = 'meridian' }; accounts = @() }
if ($Relay) { $prov.relay = $Relay }
if ($Acct) { $prov.accounts = @($Acct) }
Write-Lf (Join-Path $Tmp 'mp-provision.json') ($prov | ConvertTo-Json -Depth 8)

Push-Location $Tmp
& scp @ScpOpts -q 'mp-src.tgz' 'mp-setup.env' 'mp-provision.json' "${Target}:/tmp/"
$up = $LASTEXITCODE
Pop-Location
Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
if ($up -ne 0) { Fail 'Upload failed.' }
Good 'Uploaded'

# ---------------------------------------------------------------- run on the server
Title 'Installing on the server'
Info 'This takes 10-20 minutes on a fresh server. It keeps running on the server even if this window closes;'
Info 'run deploy.bat and choose "Watch a running install" to follow it again.'
Write-Host ''
$remote = 'S=; [ $(id -u) -eq 0 ] || S=sudo; $S bash -c ''set -e; rm -rf /root/monopanel-upload; mkdir -p /root/monopanel-upload; tar -xzf /tmp/mp-src.tgz -C /root/monopanel-upload; install -m 600 /tmp/mp-setup.env /root/monopanel-setup.env; install -m 600 /tmp/mp-provision.json /root/monopanel-provision.json; rm -f /tmp/mp-src.tgz /tmp/mp-setup.env /tmp/mp-provision.json; MP_MODE=auto MP_LOCAL_DIR=/root/monopanel-upload MP_SETUP_ENV=/root/monopanel-setup.env MP_PROVISION=/root/monopanel-provision.json bash /root/monopanel-upload/scripts/remote-deploy.sh'''
& ssh -t @SshOpts $Target $remote
$rc = $LASTEXITCODE

# ---------------------------------------------------------------- summary
Write-Host ''
if ($rc -ne 0) {
  Warn "The server reported a problem (exit code $rc). Scroll up for the details."
  Info 'If the connection dropped, run deploy.bat and choose 4 to watch the install finish.'
  Write-Host ''
  Read-Host '  Press Enter to close' | Out-Null
  exit $rc
}
$lines = @(
  "MonoPanel - $PanelHost ($VpsHost)   set up $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
  ''
  $(if ($Existing) { "WHM (admin)     https://${PanelHost}:2087    (existing administrator login - unchanged)" } else { "WHM (admin)     https://${PanelHost}:2087    user: $AdminUser   password: $AdminPass" })
  "cPanel          https://${PanelHost}:2083"
  "Webmail         https://${PanelHost}:2096"
  "By IP           https://${VpsHost}:2087   (until DNS + SSL are ready; accept the browser warning)"
)
if ($Acct) {
  $lines += ''
  $lines += "Hosting account $($Acct.username)   password: $($Acct.password)   site: http://$($Acct.domain)"
  foreach ($m in $Acct.mailboxes) { $lines += "Mailbox         $($m.local)@$($Acct.domain)   password: $($m.password)   (IMAP/SMTP host: $PanelHost)" }
  foreach ($d in $Acct.databases) { $lines += "MySQL           database $($Acct.username)_$($d.name)   user $($Acct.username)_$($d.user)   password: $($d.password)   host: localhost" }
}
$lines += ''
$lines += 'DNS to set at your domain registrar:'
$lines += "  A      $PanelHost  ->  $VpsHost"
$lines += "  Glue   ns1.$NsBase and ns2.$NsBase  ->  $VpsHost   (only if you want to use your own nameservers)"
if ($Acct) { $lines += "  $($Acct.domain): set its nameservers to ns1.$NsBase / ns2.$NsBase, or an A record to $VpsHost" }
Write-Host ''
Write-Host '  ================================================================' -ForegroundColor Green
foreach ($l in $lines) { Write-Host "  $l" }
Write-Host '  ================================================================' -ForegroundColor Green
Write-Host ''
if (AskYes 'Save these logins to MonoPanel-logins.txt on your Desktop? (keep that file private)' $true) {
  $f = Join-Path ([Environment]::GetFolderPath('Desktop')) 'MonoPanel-logins.txt'
  Set-Content -Path $f -Value $lines -Encoding UTF8
  Good "Saved to $f"
}
if (AskYes 'Open WHM in your browser now?' $true) { Start-Process "https://${VpsHost}:2087" }
Write-Host ''
Info 'Next time, double-click deploy.bat to update the server, check its status or see logs.'
Read-Host '  Press Enter to close' | Out-Null
