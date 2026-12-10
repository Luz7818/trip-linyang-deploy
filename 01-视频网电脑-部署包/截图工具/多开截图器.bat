@echo off
rem AutoScreenshotPro launcher - starts ONE instance that manages MULTIPLE regions.
rem Add/edit regions in the table, then click the start button: all enabled
rem regions capture in parallel, each into its own folder.
start "AutoScreenshotPro" powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0AutoScreenshotPro.ps1" %*
