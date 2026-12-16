@echo off
chcp 936 >nul
rem ---------------------------------------------------------------------------
rem 启动 TRIP 前端（优先使用部署包内置的 Python 3.13 离线便携环境）
rem
rem 说明：前端也支持直接双击 web\index.html 浏览（离线模拟数据）；
rem       本脚本会把页面发布到 http://127.0.0.1:8788（支持传入 --port 等参数）。
rem ---------------------------------------------------------------------------
setlocal
cd /d "%~dp0"

call :find_python

if not defined PY_EXE (
  echo [提示] 未找到内置或系统 Python，直接用浏览器打开 web\index.html（模拟数据模式，无需任何服务）。
  echo        如需使用本地服务，请保留部署包根目录的 runtime\python 目录。
  start "" "%~dp0web\index.html"
  endlocal
  exit /b 0
)

echo [Python] %PY_EXE% %PY_ARGS%
echo [启动] server\api_server.py --open %*
"%PY_EXE%" %PY_ARGS% "%~dp0server\api_server.py" --open %*
if errorlevel 1 (
  echo.
  echo [提示] 本地服务启动失败，端口 8788 可能被占用。
  echo        可以改端口："%PY_EXE%" %PY_ARGS% "%~dp0server\api_server.py" --port 8790 --open
  echo        或者直接双击 web\index.html 使用离线模拟数据。
  pause
)
endlocal
exit /b 0

:find_python
set "PY_EXE="
set "PY_ARGS="
if exist "%~dp0runtime\python\python.exe" set "PY_EXE=%~dp0runtime\python\python.exe"
if not defined PY_EXE if exist "%~dp0..\runtime\python\python.exe" set "PY_EXE=%~dp0..\runtime\python\python.exe"
if not defined PY_EXE if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" set "PY_EXE=%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
if not defined PY_EXE (
  for /f "delims=" %%I in ('where python 2^>nul') do call :try_py "%%~I"
)
if not defined PY_EXE (
  where py >nul 2>nul
  if not errorlevel 1 (
    set "PY_EXE=py"
    set "PY_ARGS=-3"
  )
)
exit /b 0

:try_py
if defined PY_EXE exit /b 0
echo "%~1" | findstr /i /l "Microsoft\WindowsApps" >nul
if not errorlevel 1 exit /b 0
if exist "%~1" set "PY_EXE=%~1"
exit /b 0
