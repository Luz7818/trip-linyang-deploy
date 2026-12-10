@echo off
rem ---------------------------------------------------------------------------
rem 溧阳交警 TRIP 前端 · 可选启动方式
rem
rem 说明：前端零依赖，双击 web\index.html 就能跑（内置模拟数据）。
rem       本脚本只是把同一套页面发布到 http://127.0.0.1:8788 ，方便需要
rem       http:// 环境的场景；没有 Python 时会自动退回「直接打开文件」。
rem ---------------------------------------------------------------------------
setlocal
cd /d "%~dp0"

set "PY="
where python >nul 2>nul && set "PY=python"
if not defined PY (
  where py >nul 2>nul && set "PY=py -3"
)

if not defined PY (
  echo [提示] 未找到 Python，直接用浏览器打开 web\index.html （模拟数据模式，无需任何服务）。
  start "" "%~dp0web\index.html"
  exit /b 0
)

echo [启动] %PY% server\api_server.py --open
%PY% "%~dp0server\api_server.py" --open
if errorlevel 1 (
  echo.
  echo [提示] 服务启动失败（端口 8788 可能被占用）。
  echo        可以改端口：%PY% server\api_server.py --port 8790 --open
  echo        或者直接双击 web\index.html 使用内置模拟数据。
  pause
)
endlocal
