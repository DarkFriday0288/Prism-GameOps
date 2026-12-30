@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\prism.ps1" -Headless -Check
set "RC=%errorlevel%"
pause
exit /b %RC%
