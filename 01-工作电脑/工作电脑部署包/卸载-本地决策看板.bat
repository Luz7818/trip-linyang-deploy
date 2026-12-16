@echo off
schtasks /end /tn "TRIP_Local_Decision_Dashboard" >nul 2>&1
schtasks /delete /f /tn "TRIP_Local_Decision_Dashboard" >nul 2>&1
del /f /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\TRIP-本地决策看板.lnk" >nul 2>&1
echo 本地决策看板自启任务已卸载，代码和决策数据均未删除。
pause
