@echo off
:: ============================================================================
::  MonoPanel one-click deploy for Windows
::  Double-click: installs MonoPanel on your VPS the first time, then updates it
::  to the latest GitHub version on every later run.
::
::  Usage:  deploy.bat            menu (deploys automatically after 10 seconds)
::          deploy.bat deploy     install or update, no menu
::          deploy.bat install | update | status | logs | watch | creds
::          deploy.bat reset-admin | ssh-key | open | setup
::
::  Needs the Windows OpenSSH client (built into Windows 10/11).
::  Your settings are saved in deploy.cfg next to this file (no passwords).
:: ============================================================================
setlocal EnableExtensions EnableDelayedExpansion
title MonoPanel Deploy
cd /d "%~dp0"
set "CFG=%~dp0deploy.cfg"
set "REPO=https://github.com/monopausetech/MONOPANEL.git"
set "RAW=https://raw.githubusercontent.com/monopausetech/MONOPANEL"
set "API=https://api.github.com/repos/monopausetech/MONOPANEL"

where ssh >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [X] The OpenSSH client was not found.
  echo      Windows Settings ^> System ^> Optional features ^> Add a feature ^> "OpenSSH Client",
  echo      then run this file again.
  echo.
  pause
  exit /b 1
)

set "ACTION=%~1"
if /i "%ACTION%"=="setup" goto :setup
if not exist "%CFG%" goto :setup
goto :load

:: ---------------------------------------------------------------------------
:setup
echo.
echo  ============================================================
echo   MonoPanel deploy - first-time setup
echo  ============================================================
echo   Press Enter to keep the value shown in [brackets].
echo.
if not defined VPS_HOST set "VPS_HOST="
if not defined VPS_PORT set "VPS_PORT=22"
if not defined VPS_USER set "VPS_USER=root"
if not defined BRANCH set "BRANCH=main"
if not defined ADMIN_USER set "ADMIN_USER=admin"
if not defined ENABLE_VPS set "ENABLE_VPS=Y"
:ask_host
set /p "VPS_HOST=  VPS IP address [%VPS_HOST%]: "
if "%VPS_HOST%"=="" goto :ask_host
set /p "VPS_PORT=  SSH port [%VPS_PORT%]: "
set /p "VPS_USER=  SSH user (root or a sudo user) [%VPS_USER%]: "
echo.
echo   The panel hostname is the address you will open the panel on, for example
echo   panel.yourdomain.com. Point its DNS A record to %VPS_HOST% (it can be done later).
set /p "PANEL_HOST=  Panel hostname [%PANEL_HOST%]: "
set "BADEMAIL="
:ask_email
set /p "ADMIN_EMAIL=  Your email (for free SSL + admin contact) [%ADMIN_EMAIL%]: "
if defined ADMIN_EMAIL if "!ADMIN_EMAIL:@=!"=="!ADMIN_EMAIL!" (
  echo   That is not an email address. Example: admin@yourdomain.com
  set "ADMIN_EMAIL="
  goto :ask_email
)
set /p "ADMIN_USER=  First administrator username [%ADMIN_USER%]: "
set /p "ENABLE_VPS=  Enable VPS hosting (Incus) on this server? Y/N [%ENABLE_VPS%]: "
set /p "BRANCH=  GitHub branch to deploy [%BRANCH%]: "
(
  echo # MonoPanel deploy settings - edit freely or run: deploy.bat setup
  echo VPS_HOST=!VPS_HOST!
  echo VPS_PORT=!VPS_PORT!
  echo VPS_USER=!VPS_USER!
  echo PANEL_HOST=!PANEL_HOST!
  echo ADMIN_EMAIL=!ADMIN_EMAIL!
  echo ADMIN_USER=!ADMIN_USER!
  echo ENABLE_VPS=!ENABLE_VPS!
  echo BRANCH=!BRANCH!
) > "%CFG%"
echo.
echo   Saved to deploy.cfg
if /i "%ACTION%"=="setup" set "ACTION="

:: ---------------------------------------------------------------------------
:load
for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%CFG%") do set "%%a=%%b"
:: Tidy hand-edited values: Y/N is the first letter only; an email needs an @.
if defined ENABLE_VPS set "ENABLE_VPS=!ENABLE_VPS:~0,1!"
set "BADEMAIL="
if defined ADMIN_EMAIL if "!ADMIN_EMAIL:@=!"=="!ADMIN_EMAIL!" (
  set "BADEMAIL=!ADMIN_EMAIL!"
  set "ADMIN_EMAIL="
)
if not defined VPS_PORT set "VPS_PORT=22"
if not defined VPS_USER set "VPS_USER=root"
if not defined BRANCH set "BRANCH=main"
if not defined ADMIN_USER set "ADMIN_USER=admin"
set "TARGET=!VPS_USER!@!VPS_HOST!"
set "SSHOPTS=-p !VPS_PORT! -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ServerAliveCountMax=6"
set "EXTRA="
if /i "!ENABLE_VPS!"=="N" set "EXTRA=MP_NO_VPS=1"
if defined PANEL_HOST set "EXTRA=!EXTRA! MP_HOSTNAME=!PANEL_HOST!"
if defined ADMIN_EMAIL set "EXTRA=!EXTRA! MP_EMAIL=!ADMIN_EMAIL!"

if /i "%ACTION%"=="deploy"      ( set "MODE=auto"        & goto :run )
if /i "%ACTION%"=="install"     ( set "MODE=install"     & goto :run )
if /i "%ACTION%"=="update"      ( set "MODE=update"      & goto :run )
if /i "%ACTION%"=="status"      ( set "MODE=status"      & goto :run )
if /i "%ACTION%"=="logs"        ( set "MODE=logs"        & goto :run )
if /i "%ACTION%"=="watch"       ( set "MODE=watch"       & goto :run )
if /i "%ACTION%"=="creds"       ( set "MODE=creds"       & goto :run )
if /i "%ACTION%"=="reset-admin" ( set "MODE=reset-admin" & goto :run )
if /i "%ACTION%"=="ssh-key"     goto :sshkey
if /i "%ACTION%"=="open"        goto :open

:: ---------------------------------------------------------------------------
:menu
cls
echo.
echo  ============================================================
echo   MonoPanel deploy   !TARGET!  port !VPS_PORT!
echo   Panel: !PANEL_HOST!     Branch: !BRANCH!
echo  ============================================================
if defined BADEMAIL (
  echo.
  echo   [X] ADMIN_EMAIL=!BADEMAIL! in deploy.cfg is not an email address, so it is not used.
  echo       Press S to fix it - example: admin@yourdomain.com
)
echo.
echo    1  Deploy now  (install if new, otherwise update)
echo    2  Full install / repair
echo    3  Update to the latest GitHub version
echo    4  Watch a running install
echo    5  Server status
echo    6  Panel logs
echo    7  Show the admin login from the install
echo    8  Reset the admin password
echo    9  Set up an SSH key (no more password prompts)
echo    O  Open the panel in your browser
echo    S  Change settings
echo    Q  Quit
echo.
choice /c 123456789OSQ /n /t 10 /d 1 /m "  Choose [1 in 10s]: "
set "C=%errorlevel%"
if "%C%"=="1"  ( set "MODE=auto"        & goto :run )
if "%C%"=="2"  ( set "MODE=install"     & goto :run )
if "%C%"=="3"  ( set "MODE=update"      & goto :run )
if "%C%"=="4"  ( set "MODE=watch"       & goto :run )
if "%C%"=="5"  ( set "MODE=status"      & goto :run )
if "%C%"=="6"  ( set "MODE=logs"        & goto :run )
if "%C%"=="7"  ( set "MODE=creds"       & goto :run )
if "%C%"=="8"  ( set "MODE=reset-admin" & goto :run )
if "%C%"=="9"  goto :sshkey
if "%C%"=="10" goto :open
if "%C%"=="11" ( set "ACTION=" & goto :setup )
exit /b 0

:: ---------------------------------------------------------------------------
:run
if /i "!MODE!"=="auto"   call :pushfirst
if /i "!MODE!"=="update" call :pushfirst
echo.
if defined BADEMAIL echo  [X] ADMIN_EMAIL in deploy.cfg is not an email address - continuing without it ^(no free SSL for the hostname yet^).
echo  ==^> Connecting to !TARGET! (mode: !MODE!) ...
echo      If asked, type the SSH password for !VPS_USER! (nothing shows while typing).
echo.
set "REMOTE=S=; [ $(id -u) -eq 0 ] || S=sudo; (curl -fsSL -H Accept:application/vnd.github.raw !API!/contents/scripts/remote-deploy.sh?ref=!BRANCH! 2>/dev/null || curl -fsSL !RAW!/!BRANCH!/scripts/remote-deploy.sh 2>/dev/null || wget -qO- !RAW!/!BRANCH!/scripts/remote-deploy.sh) > /tmp/mp-deploy.sh && $S env MP_MODE=!MODE! MP_REPO=!REPO! MP_BRANCH=!BRANCH! MP_ADMIN_USER=!ADMIN_USER! !EXTRA! bash /tmp/mp-deploy.sh"
ssh -t !SSHOPTS! !TARGET! "!REMOTE!"
set "RC=!errorlevel!"
echo.
if "!RC!"=="0" (
  echo  [OK] Done.
  if /i "!MODE!"=="auto"    call :links
  if /i "!MODE!"=="install" call :links
  if /i "!MODE!"=="update"  call :links
) else (
  echo  [X] The server reported a problem ^(exit code !RC!^). Scroll up for details.
  echo      If the connection dropped during an install, run this again and choose 4 to watch it.
)
echo.
if "%ACTION%"=="" pause
exit /b !RC!

:links
echo.
if defined PANEL_HOST (
  echo   Admin ^(WHM^):     https://!PANEL_HOST!:2087
  echo   Accounts ^(cPanel^): https://!PANEL_HOST!:2083
  echo   Webmail:          https://!PANEL_HOST!:2096
)
echo   By IP:            https://!VPS_HOST!:2087
exit /b 0

:: Push local commits to GitHub first, so the VPS gets exactly what you have here.
:pushfirst
where git >nul 2>nul || exit /b 0
if not exist "%~dp0.git" exit /b 0
git -C "%~dp0." fetch -q origin !BRANCH! >nul 2>nul
for /f %%n in ('git -C "%~dp0." status --porcelain 2^>nul ^| find /c /v ""') do set "DIRTY=%%n"
if not "!DIRTY!"=="0" (
  echo.
  echo  [i] You have !DIRTY! uncommitted change^(s^) here. Only committed + pushed code is deployed.
)
set "AHEAD=0"
for /f %%n in ('git -C "%~dp0." rev-list --count origin/!BRANCH!..HEAD 2^>nul') do set "AHEAD=%%n"
if "!AHEAD!"=="0" exit /b 0
echo.
choice /c YN /n /m "  Push !AHEAD! local commit(s) to GitHub before deploying? [Y/N]: "
if errorlevel 2 exit /b 0
git -C "%~dp0." push origin HEAD:!BRANCH!
exit /b 0

:: ---------------------------------------------------------------------------
:sshkey
set "KEY=%USERPROFILE%\.ssh\id_ed25519"
if not exist "%USERPROFILE%\.ssh" mkdir "%USERPROFILE%\.ssh"
if not exist "!KEY!.pub" (
  echo  ==^> Creating an SSH key ...
  ssh-keygen -t ed25519 -N "" -C "monopanel-deploy" -f "!KEY!"
)
echo  ==^> Copying the key to !TARGET! - type the SSH password once.
type "!KEY!.pub" | ssh !SSHOPTS! !TARGET! "umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys; sort -u -o ~/.ssh/authorized_keys ~/.ssh/authorized_keys; echo Key installed - future deploys will not ask for a password."
echo.
if "%ACTION%"=="" pause
goto :eof

:open
if defined PANEL_HOST ( start "" "https://!PANEL_HOST!:2087" ) else ( start "" "https://!VPS_HOST!:2087" )
goto :eof
