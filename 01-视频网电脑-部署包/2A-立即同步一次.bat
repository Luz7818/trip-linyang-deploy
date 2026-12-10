@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0sync_once.ps1"
set "TRIP_RC=%ERRORLEVEL%"
echo.
if "%TRIP_RC%"=="0" (echo [OK] Sync completed.) else (echo [FAILED] Sync failed. Error code: %TRIP_RC%)
pause
exit /b %TRIP_RC%
