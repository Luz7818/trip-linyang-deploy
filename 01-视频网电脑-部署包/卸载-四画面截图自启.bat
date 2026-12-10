@echo off
setlocal
del /f /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\TRIP-Screenshot.lnk" >nul 2>&1
del /f /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\TRIP-Camera-Router.lnk" >nul 2>&1
echo [OK] Screenshot and camera-router startup shortcuts were removed.
echo Existing configuration and images were not deleted.
pause
exit /b 0
