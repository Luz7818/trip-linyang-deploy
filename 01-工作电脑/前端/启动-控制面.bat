@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"

call :find_python
if not defined PY_EXE (
  echo [失败] 未找到内置或系统 Python 解释器。
  echo        请确认已完整解压部署包，且根目录的 runtime\python 与“前端”在同一目录下。
  pause
  endlocal
  exit /b 1
)

echo [TRIP] Python: %PY_EXE% %PY_ARGS%
echo [TRIP] 正在启动前端静态服务与控制面（端口 8788）...
echo [TRIP] 本服务只读部署包，运行状态写入 server\runtime
"%PY_EXE%" %PY_ARGS% "%~dp0server\api_server.py" --control-plane --open %*
echo.
echo [TRIP] 服务已停止，按任意键关闭窗口。
pause >nul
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
