@echo off
setlocal
title TRIP 测试截图一次
rem 调用 AutoScreenshotPro 的 -Once 模式:按已保存的配置把所有启用区域各截一张,截完即退
rem 前提: 已在截图器里配置过区域(配置存在同目录 autoscreenshot_pro_config.json)
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0AutoScreenshotPro.ps1" -Once
echo.
echo 退出码: %errorlevel%  (0=成功, 1=未配置区域, 2=有区域截图失败)
echo 若提示未配置区域,请先运行 多开截图器.bat 添加区域
pause
