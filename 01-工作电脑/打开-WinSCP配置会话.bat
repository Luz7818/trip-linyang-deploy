@echo off
chcp 936 >nul
setlocal
set "WINSCP_EXE=%~dp0runtime\winscp\WinSCP.exe"
set "WINSCP_INI=%~dp0runtime\winscp\WinSCP.ini"
if not exist "%WINSCP_EXE%" (
  echo [失败] 未找到内置 WinSCP：%WINSCP_EXE%
  echo 请确认已完整解压部署包，且未删除 runtime\winscp 目录。
  pause
  endlocal
  exit /b 1
)
echo [提示] 正在启动内置便携版 WinSCP。
echo [提示] 保存后的会话将写入：runtime\winscp\WinSCP.ini（随文件夹携带，无需安装）。
echo [提示] 默认同步脚本会话名：root@192.168.1.100（可在 01-视频网电脑-部署包\winscp_sync.txt 修改）。
start "" "%WINSCP_EXE%" /ini="%WINSCP_INI%"
endlocal
exit /b 0
