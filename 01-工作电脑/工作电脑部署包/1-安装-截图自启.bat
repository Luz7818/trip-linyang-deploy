@echo off
setlocal
cd /d "%~dp0"

echo ==============================================================
echo  Installing TRIP camera screenshot startup tasks...
echo ==============================================================

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_screenshot_autostart.ps1"
set "TRIP_RC=%ERRORLEVEL%"

if not "%TRIP_RC%"=="0" (
  echo.
  echo [FAILED] Installation failed. Error code: %TRIP_RC%
  pause
  exit /b %TRIP_RC%
)

echo.
echo [OK] Installation completed.
echo Configure three or four capture regions. Each camera captures one image every 5 seconds.
pause
exit /b 0
