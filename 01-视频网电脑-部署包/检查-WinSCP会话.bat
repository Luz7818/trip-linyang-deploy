@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0winscp_preflight.ps1" -Interactive
set "TRIP_RC=%ERRORLEVEL%"
echo.
echo Exit code: %TRIP_RC%  (0=passed, nonzero=failed)
pause
exit /b %TRIP_RC%
