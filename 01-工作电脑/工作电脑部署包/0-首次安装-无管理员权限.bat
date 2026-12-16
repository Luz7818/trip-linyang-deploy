@echo off
setlocal
cd /d "%~dp0"
echo ==============================================================
echo  TRIP first-time setup without administrator permission
echo  Installs sync, cleanup and ToT analyzer logon startup.
echo ==============================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_no_admin.ps1"
set "TRIP_RC=%ERRORLEVEL%"
echo.
if "%TRIP_RC%"=="0" (echo [OK] Setup completed.) else (echo [FAILED] Error code: %TRIP_RC%)
pause
exit /b %TRIP_RC%
