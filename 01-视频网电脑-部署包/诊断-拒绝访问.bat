@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0diagnose_permissions.ps1" -TestRoot "D:\TRIP"
set "TRIP_RC=%ERRORLEVEL%"
echo.
echo Exit code: %TRIP_RC%
pause
exit /b %TRIP_RC%
