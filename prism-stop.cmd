@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\prism.ps1" -Stop
if errorlevel 1 pause
