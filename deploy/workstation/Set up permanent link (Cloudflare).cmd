@echo off
rem Set up a permanent Cloudflare link on your own domain (once), or remove it.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-permanent-link.ps1" %*
pause
