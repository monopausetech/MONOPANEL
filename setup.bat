@echo off
:: MonoPanel VPS setup wizard: asks for your VPS + panel details, uploads this folder,
:: installs everything and creates your first account, mailbox and database.
title MonoPanel VPS Setup
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-vps.ps1"
exit /b %errorlevel%
