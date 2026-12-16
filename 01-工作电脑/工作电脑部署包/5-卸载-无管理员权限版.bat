@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall_user_startup.ps1"
set "TRIP_RC=%ERRORLEVEL%"
echo.
if "%TRIP_RC%"=="0" (echo [OK] User startup entries removed.) else (echo [FAILED] Error code: %TRIP_RC%)
pause
exit /b %TRIP_RC%
