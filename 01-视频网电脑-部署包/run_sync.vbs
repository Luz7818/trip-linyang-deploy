' 后台隐藏运行 WinSCP 同步脚本（供计划任务 TRIP_Sync_5min 每5分钟调用）
' 优先用当前用户安装的 WinSCP，再找全局安装位置
Dim fso, sh, dir, winscp
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)

winscp = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\WinSCP\WinSCP.com"
If Not fso.FileExists(winscp) Then winscp = "C:\Program Files (x86)\WinSCP\WinSCP.com"
If Not fso.FileExists(winscp) Then winscp = "C:\Program Files\WinSCP\WinSCP.com"
If Not fso.FileExists(winscp) Then WScript.Quit 1

If Not fso.FolderExists(dir & "\logs") Then fso.CreateFolder(dir & "\logs")

sh.Run """" & winscp & """ /script=""" & dir & "\winscp_sync.txt"" /log=""" & dir & "\logs\winscp_sync.log""", 0, False
