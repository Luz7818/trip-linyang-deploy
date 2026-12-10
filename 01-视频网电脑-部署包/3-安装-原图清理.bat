@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_cleanup_task.ps1"
set "TRIP_RC=%ERRORLEVEL%"
echo.
if "%TRIP_RC%"=="0" (echo [OK] Cleanup setup completed.) else (echo [FAILED] Error code: %TRIP_RC%)
pause
exit /b %TRIP_RC%
