Option Explicit
Dim shell, files, root, syncScript, powershell, command, result
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
syncScript = files.BuildPath(root, "sync_once.ps1")
If Not files.FileExists(syncScript) Then WScript.Quit 1
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
command = """" & powershell & """ -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & syncScript & """"
' Enter the same synchronization path and mutex as the manual and agent launches.
result = shell.Run(command, 0, True)
WScript.Quit result
