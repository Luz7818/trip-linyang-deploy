@echo off
chcp 936 >nul
cd /d "%~dp0"
echo [TRIP] 正在启动前端静态服务与控制面（端口 8788）...
echo [TRIP] 控制面只读部署包，运行期状态写入 server\runtime
python server\api_server.py --control-plane --open
echo.
echo [TRIP] 服务已停止。按任意键关闭窗口。
pause >nul
