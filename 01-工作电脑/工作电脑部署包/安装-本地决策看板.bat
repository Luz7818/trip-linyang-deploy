@echo off
setlocal
cd /d "%~dp0"

echo [1/4] 检查 Python...
where python >nul 2>&1
if errorlevel 1 (
  echo [失败] 未找到 Python。请先安装 Python 3.10 或更高版本。
  pause
  exit /b 1
)

echo [2/4] 移除已停用的企业微信通知任务...
schtasks /delete /f /tn "TRIP_WeCom_Final_Notifier" >nul 2>&1

echo [3/4] 安装本地看板登录自启...
schtasks /delete /f /tn "TRIP_Local_Decision_Dashboard" >nul 2>&1
del /f /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\TRIP-本地决策看板.lnk" >nul 2>&1
schtasks /create /f /sc onlogon /tn "TRIP_Local_Decision_Dashboard" /tr "wscript.exe \"%~dp0本地决策看板\run_local_dashboard.vbs\"" >nul
if errorlevel 1 (
  echo [提示] 当前账号不能创建计划任务，改用无需管理员权限的登录启动项。
  powershell.exe -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\TRIP-本地决策看板.lnk'));$s.TargetPath=(Join-Path $env:WINDIR 'System32\wscript.exe');$s.Arguments=([char]34)+'%~dp0本地决策看板\run_local_dashboard.vbs'+([char]34);$s.WorkingDirectory='%~dp0本地决策看板';$s.Save()"
  if errorlevel 1 (
    echo [失败] 计划任务和登录启动项均创建失败。
    pause
    exit /b 1
  )
  set "START_MODE=startup"
) else (
  set "START_MODE=task"
)

echo [4/4] 启动并打开看板...
if "%START_MODE%"=="task" (
  schtasks /run /tn "TRIP_Local_Decision_Dashboard" >nul
) else (
  start "" wscript.exe "%~dp0本地决策看板\run_local_dashboard.vbs"
)
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:8787/"

echo.
echo [完成] 看板地址：http://127.0.0.1:8787/
echo [数据] D:\TRIP\yolo_output\*_ToT最终.json
echo 以后登录工作电脑后会自动启动；平时可双击“打开-本地决策看板.bat”。
pause
