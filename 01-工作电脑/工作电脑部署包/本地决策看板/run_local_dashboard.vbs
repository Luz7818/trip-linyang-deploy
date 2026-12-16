Option Explicit
Dim shell, fso, baseDir, pythonExe, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
pythonExe = shell.ExpandEnvironmentStrings("%LocalAppData%") & "\Programs\Python\Python313\python.exe"
If Not fso.FileExists(pythonExe) Then pythonExe = "python"
command = """" & pythonExe & """ """ & baseDir & "\dashboard_server.py"" --root ""D:\TRIP\yolo_output"" --log """ & baseDir & "\dashboard.log"""
shell.Run command, 0, False
