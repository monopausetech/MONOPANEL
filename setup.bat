@echo off
:: MonoPanel VPS setup wizard: asks for your VPS + panel details, uploads this folder,
:: installs everything and creates your first account, mailbox and database.
setlocal
title MonoPanel VPS Setup
cd /d "%~dp0"
echo.
echo  Starting the MonoPanel VPS setup wizard ...

:: Opened straight from inside the zip, Windows extracts only this one file.
if not exist "%~dp0scripts\setup-vps.ps1" goto :notextracted
if not exist "%~dp0install.sh" goto :notextracted

where powershell >nul 2>nul
if errorlevel 1 goto :nopowershell

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-vps.ps1"
set "RC=%errorlevel%"
if "%RC%"=="0" exit /b 0
echo.
echo  [X] The setup wizard stopped with code %RC%.
echo      The lines above say why. Send a screenshot of this window if it is not clear.
echo.
pause
exit /b %RC%

:notextracted
echo.
echo  [X] The rest of the MonoPanel files are not next to setup.bat:
echo      %~dp0
echo.
echo      This happens when setup.bat is opened from inside the zip file.
echo      1. Right-click MonoPanel-setup.zip and choose "Extract All..."
echo      2. Open the extracted MonoPanel folder
echo      3. Double-click setup.bat in that folder
echo.
pause
exit /b 1

:nopowershell
echo.
echo  [X] Windows PowerShell was not found on this PC, so the wizard cannot run.
echo      Use deploy.bat instead: it only needs the built-in SSH client.
echo.
pause
exit /b 1
