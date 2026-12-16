@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_tot_analyzer.ps1"
set "TRIP_RC=%ERRORLEVEL%"
echo.
if "%TRIP_RC%"=="0" (echo [OK] ToT analyzer setup completed.) else (echo [FAILED] Error code: %TRIP_RC%)
pause
exit /b %TRIP_RC%
