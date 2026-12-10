@echo off
schtasks /run /tn "TRIP_Local_Decision_Dashboard" >nul 2>&1
if errorlevel 1 start "" wscript.exe "%~dp0本地决策看板\run_local_dashboard.vbs"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:8787/"
