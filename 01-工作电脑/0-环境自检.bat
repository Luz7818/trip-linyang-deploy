@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp00-»·¾³×Ô¼ì.ps1"
set "RC=%ERRORLEVEL%"
echo.
pause
endlocal
exit /b %RC%
