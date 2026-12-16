@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_sync_task.ps1" -RunNow
set "TRIP_RC=%ERRORLEVEL%"
echo.
if "%TRIP_RC%"=="0" (echo [OK] Sync setup completed.) else (echo [FAILED] Sync setup failed. Error code: %TRIP_RC%)
pause
exit /b %TRIP_RC%
