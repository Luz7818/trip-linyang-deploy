#requires -Version 5.1
<#
  TRIP WinSCP 会话预检
  ============================================================
  解决"识别不到主机 openeuler"一类问题:
    winscp_sync.txt 里的 `open openeuler` 指的是 WinSCP 里保存的【会话名】,
    不是主机名。若本机没有恰好叫这个名字的已保存会话,WinSCP 会把 openeuler
    当域名去解析,报"无法解析主机名"。

  本脚本做四件事:
    1. 找到本机 WinSCP.com;
    2. 列出【当前Windows账号】下已保存的全部 WinSCP 会话名;
    3. 读出 winscp_sync.txt 里 open 那行的会话名,真实连一次验证;
    4. -Interactive 模式下可直接把正确会话名写回 winscp_sync.txt(保留原编码)。

  由 检查-WinSCP会话.bat 调用(带 -Interactive);
  2-安装-同步任务.bat / 安装-无管理员权限.ps1 也会非交互调用它做预检。
#>
param(
    [switch]$Interactive,
    [string]$Pkg = $PSScriptRoot
)

$ErrorActionPreference = 'Continue'
function OK([string]$m)   { Write-Host ("  [通过] " + $m) -ForegroundColor Green }
function BAD([string]$m)  { Write-Host ("  [失败] " + $m) -ForegroundColor Red }
function INFO([string]$m) { Write-Host ("         " + $m) -ForegroundColor Gray }
function HINT([string]$m) { Write-Host ("         → " + $m) -ForegroundColor Yellow }

function Test-TcpPort([string]$HostName, [int]$Port, [int]$TimeoutMs = 4000) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) { return $false }
        $client.EndConnect($async)
        return $true
    } catch { return $false }
    finally { try { $client.Close() } catch { } }
}

Write-Host "==================== WinSCP 会话预检 ===================="
Write-Host ("  当前Windows账号: {0}\{1}" -f $env:USERDOMAIN, $env:USERNAME)
Write-Host ""

# ---------- 1. 找 WinSCP ----------
$cands = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\WinSCP\WinSCP.com'),
    'C:\Program Files (x86)\WinSCP\WinSCP.com',
    'C:\Program Files\WinSCP\WinSCP.com'
)
$winscp = $cands | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $winscp) {
    BAD "未找到 WinSCP.com"
    HINT "请先安装 WinSCP(https://winscp.net),装完后重跑本检查"
    exit 1
}
OK "WinSCP: $winscp"

# Windows PowerShell 5.1 的 Test-Connection 没有 -Port 参数，直接用.NET探测SSH端口。
$tcp22 = Test-TcpPort '192.168.1.100' 22
if ($tcp22) { OK 'TCP 192.168.1.100:22 可达（香橙派SSH端口正常）' }
else { BAD 'TCP 192.168.1.100:22 不可达（新SSH连接确实无法建立）' }

# ---------- 2. 列出已保存会话 ----------
$sessions = @()
try {
    $sessions = @(Get-ChildItem 'HKCU:\Software\Martin Prikryl\WinSCP 2\Sessions' -ErrorAction Stop |
        Select-Object -ExpandProperty PSChildName)
} catch { $sessions = @() }

Write-Host ""
if ($sessions.Count -eq 0) {
    BAD "当前Windows账号下没有任何已保存的 WinSCP 会话"
    HINT "请在 WinSCP 图形界面连接香橙派(主机=香橙派IP, 用户名=HwHiAiUser, 勾选保存密码),"
    HINT "连接成功后 会话 → 保存会话 → 名称填 openeuler → 确定。然后重跑本检查。"
} else {
    OK ("已保存的会话名({0}个): {1}" -f $sessions.Count, ($sessions -join '  |  '))
    if ($sessions -notcontains 'openeuler') {
        HINT "注意: 其中没有叫 openeuler 的会话 —— winscp_sync.txt 要么改用上面某个名字,"
        HINT "      要么在图形界面里另存一个名为 openeuler 的会话。"
    }
}

# ---------- 3. 读 open 行并实测 ----------
$syncFile = Join-Path $Pkg 'winscp_sync.txt'
if (-not (Test-Path -LiteralPath $syncFile)) {
    BAD "找不到 $syncFile"
    exit 1
}
$lines = @(Get-Content -LiteralPath $syncFile -Encoding UTF8)
$openLine = $lines | Where-Object { $_ -match '^\s*open\s+' } | Select-Object -First 1
if (-not $openLine) {
    BAD "winscp_sync.txt 里找不到 open 行"
    exit 1
}
$openName = ($openLine -replace '^\s*open\s+', '').Trim()
INFO "winscp_sync.txt 使用的会话名: '$openName'"

function Test-Open([string]$name) {
    $tmpScript = Join-Path $env:TEMP ('trip_winscp_test_{0}.txt' -f (Get-Random))
    $tmpLog    = Join-Path $env:TEMP ('trip_winscp_test_{0}.log' -f (Get-Random))
    try {
        # UTF-8带BOM写入,WinSCP可正确读取(会话名可能含中文)
        [System.IO.File]::WriteAllText($tmpScript, "open $name`r`npwd`r`nexit`r`n",
            (New-Object System.Text.UTF8Encoding($true)))
        $out = & $winscp "/script=$tmpScript" "/log=$tmpLog" "/loglevel=1" 2>&1 | Out-String
        $exitCode = $LASTEXITCODE
        $logText = (Get-Content -LiteralPath $tmpLog -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -Last 30 | Out-String)
        $persistentLogDir = Join-Path $Pkg 'logs'
        New-Item -ItemType Directory -Path $persistentLogDir -Force -ErrorAction SilentlyContinue | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $persistentLogDir 'winscp_preflight_last.log'),
            ($out + "`r`n" + $logText), (New-Object System.Text.UTF8Encoding($true)))
        return @{ code = $exitCode; out = $out; log = $logText }
    } finally {
        Remove-Item -LiteralPath $tmpScript, $tmpLog -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ""
Write-Host "  正在实测连接(约5-20秒)..."
$r = Test-Open $openName
if ($r.code -eq 0) {
    OK "会话 '$openName' 连接成功,同步脚本配置正确,无需任何修改"
    exit 0
}

BAD ("会话 '{0}' 实测失败(WinSCP退出码 {1})" -f $openName, $r.code)
$detail = ($r.out + "`n" + $r.log)
if ($detail -match '无法解析|不能解析|resolve|no such host|Host .* not found|找不到主机') {
    HINT "原因: WinSCP 把 '$openName' 当成【主机名】做了网络解析 —— 说明本机没有名为 '$openName' 的已保存会话。"
    HINT "修法A(推荐): WinSCP图形界面里把香橙派连接【另存为】名字恰好为 $openName 的会话(含密码)"
    HINT "修法B: 把 winscp_sync.txt 里 'open $openName' 改成你已保存的会话名"
} elseif (-not $tcp22 -and $detail -match '拒绝|refused|不可达|unreachable|timed? ?out|超时|network|网络') {
    HINT "原因: 会话本身没问题,是到香橙派的网络不通 —— 检查香橙派是否开机、IP是否变化、网络是否可通。"
} elseif ($detail -match '密码|password|Authentication|验证|auth') {
    HINT "原因: 会话存在但密码未保存/不正确 —— WinSCP图形界面重新连接,勾选保存密码后重试。"
} else {
    if ($tcp22) {
        HINT 'SSH端口可达，问题位于WinSCP保存会话：常见原因是密码未保存、启用了主密码、主机指纹待确认，或当前GUI连接并非从该已保存会话重新打开。'
    }
}
Write-Host ''
HINT "WinSCP原始诊断已保存: $(Join-Path $Pkg 'logs\winscp_preflight_last.log')"
INFO ($detail | Out-String)

# ---------- 4. Interactive: 改写 winscp_sync.txt ----------
if ($Interactive -and $sessions.Count -gt 0) {
    Write-Host ""
    Write-Host ("  本机已保存的会话: {0}" -f ($sessions -join '  |  '))
    $newName = Read-Host "  输入要写回 winscp_sync.txt 的会话名(直接回车跳过)"
    if (-not [string]::IsNullOrWhiteSpace($newName)) {
        $newName = $newName.Trim()
        $newLines = $lines | ForEach-Object { if ($_ -match '^\s*open\s+') { "open $newName" } else { $_ } }
        [System.IO.File]::WriteAllLines($syncFile, $newLines, (New-Object System.Text.UTF8Encoding($true)))
        Write-Host ("  已写回(UTF-8带BOM): open $newName")
        Write-Host "  重新实测..."
        $r2 = Test-Open $newName
        if ($r2.code -eq 0) {
            Write-Host ""
            OK "会话 '$newName' 连接成功,同步脚本已修正"
            exit 0
        } else {
            BAD "改名后仍失败,请把上面输出发给我"
            exit 1
        }
    }
}
exit 1
