@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0tools\xurl" || exit /b 1
set "HOME=%~dp0data\prism\x-auth"
set "USERPROFILE=%HOME%"
set "APPDATA=%HOME%\roaming"
set "LOCALAPPDATA=%HOME%\local"
set "TEMP=%HOME%\tmp"
set "TMP=%TEMP%"
set "REDIRECT_URI="
for %%d in ("%HOME%" "%APPDATA%" "%LOCALAPPDATA%" "%TEMP%") do if not exist "%%~d" mkdir "%%~d" || exit /b 1
"%~dp0.cache\prism-venv\Scripts\python.exe" -I -B -c "import hashlib, pathlib, sys; sys.exit(hashlib.sha256(pathlib.Path('xurl.exe').read_bytes()).hexdigest() != 'ed293ebdd170ad1b01c9f68f7fd3086466bf32ab02b4b701cc7224bc4cff9bca')"
if errorlevel 1 (
  echo The project X client failed its integrity check.
  exit /b 1
)
if /I "%~1"=="--check" (
  .\xurl.exe --version
  exit /b
)
.\xurl.exe auth apps add --help
echo.
echo Use .\xurl.exe in this console only. Do not share secrets, console output or your auth folder.
echo Close this window when finished and return to Prism to sign in.
"%ComSpec%" /d /k
