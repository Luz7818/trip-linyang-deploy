#requires -Version 5.1
<#
  TRIP 权限与依赖诊断 —— 逐项定位"拒绝访问"/"识别不到主机"的来源
  由 诊断-拒绝访问.bat 调用,也可手工运行:
    powershell -File diagnose_permissions.ps1 [-TestRoot D:\TRIP]
  说明: 除目录读写测试外,本脚本会【临时创建并立即删除】一个测试计划任务,
        以及【临时连接一次】WinSCP 会话验证;不改动任何业务数据。
#>
param(
    [string]$TestRoot = 'D:\TRIP'
)

$ErrorActionPreference = 'Continue'
$pkg = $PSScriptRoot
function OK([string]$m)   { Write-Host ("  [通过] " + $m) -ForegroundColor Green }
function BAD([string]$m)  { Write-Host ("  [失败] " + $m) -ForegroundColor Red }
function INFO([string]$m) { Write-Host ("         " + $m) -ForegroundColor Gray }
function HINT([string]$m) { Write-Host ("         → " + $m) -ForegroundColor Yellow }

Write-Host "==================== TRIP 权限与依赖诊断 ===================="
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Write-Host ("  当前用户: {0}\{1}   管理员身份: {2}    PowerShell: {3}" -f `
    $env:USERDOMAIN, $env:USERNAME, $isAdmin, $PSVersionTable.PSVersion)
Write-Host ("  部署包位置: {0}" -f $pkg)
Write-Host ""

Write-Host "1) 部署包目录可写?(截图器的配置文件保存在这里)"
$t1 = Join-Path $pkg ('_写测试_{0}.tmp' -f (Get-Random))
try {
    'x' | Set-Content -LiteralPath $t1 -Encoding ASCII
    Remove-Item -LiteralPath $t1 -Force
    OK ("部署包目录可写: $pkg")
} catch {
    BAD ("部署包目录不可写: {0} ({1})" -f $pkg, $_.Exception.Message)
    HINT "部署包可能还在U盘/网络盘/只读位置。请把整个部署包拷到本机硬盘(如 D:\TRIP\部署包)再运行。"
}
Write-Host ""

Write-Host "2) 截图保存目录可创建可写?($TestRoot\screenshot 与 $TestRoot\output)"
foreach ($d in @((Join-Path $TestRoot 'screenshot\诊断测试'), (Join-Path $TestRoot 'output'))) {
    try {
        New-Item -ItemType Directory -Path $d -Force -ErrorAction Stop | Out-Null
        $t2 = Join-Path $d '_t.tmp'
        'x' | Set-Content -LiteralPath $t2 -ErrorAction Stop
        Remove-Item -LiteralPath $t2 -Force
        if ($d -like '*诊断测试') { Remove-Item -LiteralPath $d -Force }
        OK "$d 可创建可写"
    } catch {
        BAD ("{0} 无法创建/写入: {1}" -f $d, $_.Exception.Message)
        HINT "管理员提权运行一次 安装-无管理员权限版.bat 或 1-安装-截图自启.bat;"
        HINT "或请IT创建 $TestRoot\screenshot 与 $TestRoot\output 并开放写权限;"
        HINT "或更换部署根目录到可写位置(需同步修改 winscp_sync.txt 两处路径)。"
    }
}
Write-Host ""

Write-Host "3) 文件是否带'网络下载'拦截标记(会阻止脚本运行)"
$blocked = @(Get-ChildItem -Path (Join-Path $pkg '*') -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { Get-Item -LiteralPath $_.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue })
if ($blocked.Count -eq 0) {
    OK "无下载拦截标记"
} else {
    BAD ("{0} 个文件带拦截标记(来自网络下载/压缩包):" -f $blocked.Count)
    $blocked | Select-Object -First 5 -ExpandProperty FullName | ForEach-Object { Write-Host "    $_" }
    HINT "右键部署包文件夹 → 属性 → 勾选'解除锁定' → 确定;或管理员运行: Get-ChildItem '$pkg' -Recurse | Unblock-File"
}
Write-Host ""

Write-Host "4) 计划任务创建能力(1~4安装bat需要;报'拒绝访问'的就是这一项)"
$tn = 'TRIP_权限测试_临时'
$out = & schtasks /create /f /tn $tn /sc once /st 00:00 /tr 'cmd.exe' 2>&1 | Out-String
$code = $LASTEXITCODE
if ($code -eq 0) {
    & schtasks /delete /f /tn $tn 2>&1 | Out-Null
    OK "本机可创建计划任务(测试任务已自动删除),1~4安装bat可用"
} else {
    BAD ("无法创建计划任务(退出码 {0}): {1}" -f $code, ($out.Trim()))
    HINT "本机限制普通用户创建计划任务 → 请改用【安装-无管理员权限版.bat】"
    HINT "(登录启动方式,不需要管理员,功能与计划任务等价)"
    HINT "另有管理员账号可用时: 用【当前这个Windows账号】提权后跑1~4安装bat"
}
Write-Host ""

Write-Host "5) WinSCP 会话与连通性(02安装/识别不到主机 问题看这里)"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkg 'winscp_preflight.ps1')
if ($LASTEXITCODE -eq 0) { OK "WinSCP 预检通过" } else {
    BAD "WinSCP 预检未通过(详见上面输出)"
    HINT "双击【检查-WinSCP会话.bat】可交互式修正会话名"
}
Write-Host ""

Write-Host "6) 实测截图工具(-Once 模式)"
Write-Host "  退出码含义: 0=成功  1=未配置区域(还没框选)  2=有区域截图/保存失败"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File (Join-Path $pkg '截图工具\AutoScreenshotPro.ps1') -Once
Write-Host ("  实测退出码: {0}" -f $LASTEXITCODE)
if ($LASTEXITCODE -eq 2) {
    HINT "上面每行'截图失败:'后面的就是真实原因;若为'访问被拒绝',对应区域的保存目录不可写。"
}
Write-Host ""
Write-Host "==================== 诊断结束 ===================="
