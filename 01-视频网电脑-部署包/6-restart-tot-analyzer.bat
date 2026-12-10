@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart_tot_analyzer.ps1"
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo Restart failed. Check the message above.
pause
exit /b %RC%
