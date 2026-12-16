#requires -Version 5.1
<#
  AutoScreenshotPro  ——  单实例 · 多区域 · 定时截图工具（无源码重写版）
  ==================================================================
  功能：
    * 一次启动即管理多个区域：主窗口表格中添加/编辑/删除任意多个区域
    * 点「全部开始」，所有启用的区域按各自间隔同时定时截图
    * 本程序所有窗口（主窗/选区遮罩/区域边框）都不会进入任何截图：
        Win10 2004+ 使用 WDA_EXCLUDEFROMCAPTURE 硬排除；
        旧系统自动退级为“截图瞬间把窗口移开”，同样不会截到自己。

  用法：
    双击 多开截图器.bat 启动 → 「添加区域」框选 → 设置间隔 → 「全部开始」
    命令行单次截图（供脚本调用，如配合自动点击器）：
      powershell -File AutoScreenshotPro.ps1 -Once                # 截取所有启用区域
      powershell -File AutoScreenshotPro.ps1 -Once -Name 区域1    # 只截指定区域
#>
param(
    [string]$Name = '',
    [string]$Output = '',
    [switch]$Once,
    [switch]$AutoStart
)

$ErrorActionPreference = 'Stop'

# ---------- DPI 感知（必须最先设置，否则多显示器/缩放下坐标错位） ----------
Add-Type -Namespace Native -Name Ux -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetProcessDpiAwarenessContext(System.IntPtr value);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(System.IntPtr hWnd, uint dwAffinity);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern int GetWindowLong(System.IntPtr hWnd, int nIndex);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern int SetWindowLong(System.IntPtr hWnd, int nIndex, int dwNewLong);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr hWnd, int nCmdShow);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint pid);
'@
$dpiOK = $false
try { $dpiOK = [bool][Native.Ux]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { }
if (-not $dpiOK) { try { [void][Native.Ux]::SetProcessDPIAware() } catch { } }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# ---------- 全局状态 ----------
$script:cfgPath   = Join-Path $PSScriptRoot 'autoscreenshot_pro_config.json'
$script:outDir    = if ($Output) { $Output } else { 'D:\TRIP\screenshot_inbox' }
$script:regions   = New-Object System.Collections.ArrayList   # @{name;x;y;w;h;interval;enabled;running;nextAt;count;frames}
$script:excludeOK = $false
$script:lastErr   = ''
$script:oldLoc    = $null

# ---------- 配置读写 ----------
if (Test-Path -LiteralPath $script:cfgPath) {
    try {
        $cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $script:cfgPath | ConvertFrom-Json
        if ($cfg.output) { $script:outDir = [string]$cfg.output }
        if ($cfg.regions) {
            foreach ($v in $cfg.regions) {
                [void]$script:regions.Add(@{
                    name = [string]$v.name; x = [int]$v.x; y = [int]$v.y; w = [int]$v.w; h = [int]$v.h
                    dir = [string]$v.dir
                    interval = 5; enabled = [bool]$v.enabled
                    running = $false; nextAt = $null; count = 0; frames = @()
                })
            }
        }
    } catch { }
}

function Save-Config {
    $list = @()
    foreach ($r in $script:regions) {
        $list += @{ name = $r.name; x = $r.x; y = $r.y; w = $r.w; h = $r.h; dir = [string]$r.dir; interval = $r.interval; enabled = [bool]$r.enabled }
    }
    $obj = [ordered]@{ output = $script:outDir; regions = $list }
    try {
        [IO.File]::WriteAllText($script:cfgPath,
            (ConvertTo-Json -InputObject $obj -Depth 6),
            (New-Object System.Text.UTF8Encoding($true)))   # 带 BOM：PS5.1 默认按 ANSI 读无 BOM 文件
    } catch { }
}

# ---------- 截图排除 / 点击穿透 ----------
function Enable-CaptureExclude {   # WDA_EXCLUDEFROMCAPTURE: 本窗口永不进入任何进程的截屏
    param($form)
    try { return [bool][Native.Ux]::SetWindowDisplayAffinity($form.Handle, 0x11) } catch { return $false }
}
function Set-ClickThrough {        # 鼠标穿透，边框不挡住下面的程序
    param($form)
    try {
        $st = [Native.Ux]::GetWindowLong($form.Handle, -20)
        [void][Native.Ux]::SetWindowLong($form.Handle, -20, ($st -bor 0x80000 -bor 0x20))
    } catch { }
}

# ---------- 核心截图 ----------
function Invoke-ScreenCapture {
    param($region)
    $dir = if ($region.dir) { $region.dir } else { $script:outDir }   # 每个区域可有自己的保存目录
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $safe = $region.name -replace '[\\/:*?"<>|]', '_'
    $bmp = New-Object System.Drawing.Bitmap($region.w, $region.h)
    try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try { $g.CopyFromScreen($region.x, $region.y, 0, 0, $bmp.Size, [System.Drawing.CopyPixelOperation]::SourceCopy) }
        finally { $g.Dispose() }
        $file = Join-Path $dir ('{0}_{1}.jpg' -f $safe, (Get-Date -Format 'yyyyMMdd_HHmmss_fff'))
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
            Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        if (-not $codec) { throw 'JPEG encoder unavailable' }
        $parameters = [System.Drawing.Imaging.EncoderParameters]::new(1)
        $pending = $file + '.' + [Guid]::NewGuid().ToString('N') + '.part'
        try {
            $parameters.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new(
                [System.Drawing.Imaging.Encoder]::Quality, [long]88)
            $bmp.Save($pending, $codec, $parameters)
            [IO.File]::Move($pending, $file)
        } finally {
            $parameters.Dispose()
            if ([IO.File]::Exists($pending)) { [IO.File]::Delete($pending) }
        }
        return $file
    } finally { $bmp.Dispose() }
}

# ---------- 区域框选遮罩 ----------
function Select-RegionScreen {
    param($ownerForm)
    $script:selStart = $null; $script:selCur = $null; $script:selResult = $null
    $ov = New-Object System.Windows.Forms.Form
    $ov.FormBorderStyle = 'None'
    $ov.StartPosition   = 'Manual'
    $ov.AutoScaleMode   = 'None'
    $ov.ShowInTaskbar   = $false
    $ov.TopMost         = $true
    $ov.Cursor          = 'Cross'
    $ov.KeyPreview      = $true
    $ov.Opacity         = 0.35
    $ov.BackColor       = [System.Drawing.Color]::Black
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $ov.SetBounds($vs.X, $vs.Y, $vs.Width, $vs.Height)

    $ov.Add_Shown({
        param($sender, $e)
        [void](Enable-CaptureExclude $sender)   # 遮罩本身绝不进入截图
        $sender.Activate()
    })
    $ov.Add_MouseDown({
        param($sender, $e)
        if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
            $script:selStart = $e.Location; $script:selCur = $e.Location; $sender.Invalidate()
        }
    })
    $ov.Add_MouseMove({
        param($sender, $e)
        if ($script:selStart) { $script:selCur = $e.Location; $sender.Invalidate() }
    })
    $ov.Add_MouseUp({
        param($sender, $e)
        if ($script:selStart -and $e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
            $l = [Math]::Min($script:selStart.X, $e.X); $t = [Math]::Min($script:selStart.Y, $e.Y)
            $ww = [Math]::Abs($e.X - $script:selStart.X); $hh = [Math]::Abs($e.Y - $script:selStart.Y)
            if ($ww -ge 5 -and $hh -ge 5) {
                $vs2 = [System.Windows.Forms.SystemInformation]::VirtualScreen
                $script:selResult = New-Object System.Drawing.Rectangle(($vs2.X + $l), ($vs2.Y + $t), $ww, $hh)
                $sender.Close()
            } else { $script:selStart = $null; $script:selCur = $null; $sender.Invalidate() }
        }
    })
    $ov.Add_KeyDown({
        param($sender, $e)
        if ($e.KeyCode -eq 'Escape') { $sender.Close() }
    })
    $ov.Add_Paint({
        param($sender, $e)
        $g = $e.Graphics
        $font  = New-Object System.Drawing.Font('Microsoft YaHei', 10)
        $brush = [System.Drawing.Brushes]::Lime
        $g.DrawString('拖拽框选截图区域，松开鼠标完成；Esc 取消', $font, $brush, 12, 10)
        if ($script:selStart -and $script:selCur) {
            $l = [Math]::Min($script:selStart.X, $script:selCur.X)
            $t = [Math]::Min($script:selStart.Y, $script:selCur.Y)
            $ww = [Math]::Abs($script:selCur.X - $script:selStart.X)
            $hh = [Math]::Abs($script:selCur.Y - $script:selStart.Y)
            $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::Lime, 2)
            $pen.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
            $g.DrawRectangle($pen, $l, $t, $ww, $hh)
            $g.DrawString(('{0} × {1}' -f $ww, $hh), $font, $brush, $l, [Math]::Max(4, $t - 24))
            $pen.Dispose()
        }
        $font.Dispose()
    })
    if ($ownerForm) { [void]$ov.ShowDialog($ownerForm) } else { [void]$ov.ShowDialog() }
    $ov.Dispose()
    return $script:selResult
}

# ---------- 区域边框（不挡鼠标、不进截图） ----------
function Remove-RegionFrames {
    param($region)
    foreach ($f in $region.frames) { try { $f.Dispose() } catch { } }
    $region.frames = @()
}
function New-RegionFrames {
    param($region)
    Remove-RegionFrames $region
    if (-not $chkFrame.Checked) { return }
    # 单窗口 + 透明色键：中间全透明，四周 3px 绿色边框；整个窗口鼠标穿透、不进截图
    $f = New-Object System.Windows.Forms.Form
    $f.FormBorderStyle = 'None'; $f.ShowInTaskbar = $false
    $f.TopMost = $true; $f.StartPosition = 'Manual'; $f.AutoScaleMode = 'None'
    $magic = [System.Drawing.Color]::FromArgb(255, 1, 2, 3)
    $f.BackColor = $magic
    $f.TransparencyKey = $magic
    $f.SetBounds(($region.x - 3), ($region.y - 3), ($region.w + 6), ($region.h + 6))
    $f.Add_Paint({
        param($sender, $e)
        $g = $e.Graphics
        $b = [System.Drawing.Brushes]::Lime
        $W = $sender.ClientSize.Width; $H = $sender.ClientSize.Height
        $g.FillRectangle($b, 0, 0, $W, 3)
        $g.FillRectangle($b, 0, $H - 3, $W, 3)
        $g.FillRectangle($b, 0, 0, 3, $H)
        $g.FillRectangle($b, $W - 3, 0, 3, $H)
    })
    $h = $f.Handle                      # 强制创建句柄
    [void](Enable-CaptureExclude $f)
    Set-ClickThrough $f
    [void][Native.Ux]::ShowWindow($h, 8)   # SW_SHOWNOACTIVATE
    $region.frames = @($f)
}

# ---------- 单次截图模式（-Once，供脚本/测试调用） ----------
if ($Once) {
    if (-not (Test-Path -LiteralPath $script:cfgPath)) { Write-Host '未找到配置文件，请先用界面添加区域。'; exit 1 }
    $targets = @()
    if ($Name) { $targets = @($script:regions | Where-Object { $_.name -eq $Name }) }
    else       { $targets = @($script:regions | Where-Object { $_.enabled }) }
    if (-not $targets) { Write-Host '没有匹配的区域（-Name 未找到，或没有启用的区域）。'; exit 1 }
    $fail = 0
    foreach ($r in $targets) {
        try { Write-Host "已保存: $(Invoke-ScreenCapture $r)" }
        catch { Write-Host "[$($r.name)] 截图失败: $($_.Exception.Message)"; $fail++ }
    }
    exit $(if ($fail) { 2 } else { 0 })
}

# ---------- UI 模式：隐藏随附控制台（仅当控制台属于本进程，双击 bat 启动的场景） ----------
if (-not $Once) {
    try {
        $cw = [Native.Ux]::GetConsoleWindow()
        if ($cw -ne [IntPtr]::Zero) {
            $cpid = [uint32]0
            [void][Native.Ux]::GetWindowThreadProcessId($cw, [ref]$cpid)
            if ($cpid -eq $PID) { [void][Native.Ux]::ShowWindow($cw, 0) }   # SW_HIDE
        }
    } catch { }
}

# ---------- 主窗口 ----------
$mainForm = New-Object System.Windows.Forms.Form
$mainForm.Text = 'AutoScreenshotPro - 多区域定时截图'
$mainForm.FormBorderStyle = 'FixedDialog'
$mainForm.MaximizeBox = $false
$mainForm.AutoScaleMode = 'None'
$mainForm.StartPosition = 'CenterScreen'
$mainForm.ClientSize = New-Object System.Drawing.Size(680, 440)
$mainForm.TopMost = $true

$lblDir = New-Object System.Windows.Forms.Label
$lblDir.Text = '保存目录:'; $lblDir.SetBounds(12, 18, 62, 20); $mainForm.Controls.Add($lblDir)
$txtOutput = New-Object System.Windows.Forms.TextBox
$txtOutput.Text = $script:outDir; $txtOutput.SetBounds(80, 15, 490, 22); $mainForm.Controls.Add($txtOutput)
$btnBrowse = New-Object System.Windows.Forms.Button
$btnBrowse.Text = '浏览...'; $btnBrowse.SetBounds(578, 13, 90, 25); $mainForm.Controls.Add($btnBrowse)

$grid = New-Object System.Windows.Forms.DataGridView
$grid.SetBounds(12, 48, 656, 230)
$grid.RowHeadersVisible = $false
$grid.AllowUserToAddRows = $false
$grid.AllowUserToDeleteRows = $false
$grid.AllowUserToResizeRows = $false
$grid.SelectionMode = 'FullRowSelect'
$grid.MultiSelect = $true
$grid.BackgroundColor = [System.Drawing.Color]::White
$grid.AutoSizeColumnsMode = 'Fill'
$mainForm.Controls.Add($grid)
foreach ($c in @(
    @{ n = 'name';     t = '名称';      ro = $false; wt = 12 },
    @{ n = 'rect';     t = '区域';      ro = $true;  wt = 17 },
    @{ n = 'dir';      t = '保存目录';  ro = $false; wt = 17 },
    @{ n = 'browse';   t = '浏览';      ro = $true;  wt = 6;  btn = $true },
    @{ n = 'interval'; t = '间隔(秒)';  ro = $true; wt = 8 },
    @{ n = 'enabled';  t = '启用';      ro = $false; wt = 6;  cb = $true },
    @{ n = 'count';    t = '已保存';    ro = $true;  wt = 8 },
    @{ n = 'state';    t = '状态';      ro = $true;  wt = 26 }
)) {
    $col = if ($c.btn) { New-Object System.Windows.Forms.DataGridViewButtonColumn }
           elseif ($c.cb) { New-Object System.Windows.Forms.DataGridViewCheckBoxColumn }
           else { New-Object System.Windows.Forms.DataGridViewTextBoxColumn }
    $col.Name = $c.n; $col.HeaderText = $c.t; $col.ReadOnly = $c.ro; $col.FillWeight = $c.wt
    if ($c.btn) { $col.Text = '...'; $col.UseColumnTextForButtonValue = $true }
    [void]$grid.Columns.Add($col)
}

$chkFrame = New-Object System.Windows.Forms.CheckBox
$chkFrame.Text = '显示区域边框'; $chkFrame.Checked = $true; $chkFrame.SetBounds(12, 288, 110, 24); $mainForm.Controls.Add($chkFrame)
$chkTopMost = New-Object System.Windows.Forms.CheckBox
$chkTopMost.Text = '窗口置顶'; $chkTopMost.Checked = $true; $chkTopMost.SetBounds(130, 288, 90, 24); $mainForm.Controls.Add($chkTopMost)
$lblHint = New-Object System.Windows.Forms.Label
$lblHint.Text = '固定每5秒一张；3或4个启用区域须绑定不同球机目录'
$lblHint.SetBounds(228, 290, 440, 20); $mainForm.Controls.Add($lblHint)

$btnAdd = New-Object System.Windows.Forms.Button
$btnAdd.Text = '添加区域'; $btnAdd.SetBounds(12, 322, 100, 32); $mainForm.Controls.Add($btnAdd)
$btnReselect = New-Object System.Windows.Forms.Button
$btnReselect.Text = '重选区域'; $btnReselect.SetBounds(120, 322, 100, 32); $mainForm.Controls.Add($btnReselect)
$btnDelete = New-Object System.Windows.Forms.Button
$btnDelete.Text = '删除选中'; $btnDelete.SetBounds(228, 322, 100, 32); $mainForm.Controls.Add($btnDelete)
$btnOnce = New-Object System.Windows.Forms.Button
$btnOnce.Text = '立即截图'; $btnOnce.SetBounds(336, 322, 100, 32); $mainForm.Controls.Add($btnOnce)
$btnStart = New-Object System.Windows.Forms.Button
$btnStart.Text = '全部开始'; $btnStart.SetBounds(456, 322, 100, 32); $mainForm.Controls.Add($btnStart)
$btnStop = New-Object System.Windows.Forms.Button
$btnStop.Text = '全部停止'; $btnStop.Enabled = $false; $btnStop.SetBounds(564, 322, 100, 32); $mainForm.Controls.Add($btnStop)

$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.SetBounds(12, 364, 656, 64)
$mainForm.Controls.Add($lblStatus)

# ---------- 托盘 ----------
$bmpIco = New-Object System.Drawing.Bitmap(16, 16)
$gIco = [System.Drawing.Graphics]::FromImage($bmpIco)
$gIco.Clear([System.Drawing.Color]::DodgerBlue)
$gIco.FillRectangle([System.Drawing.Brushes]::White, 3, 4, 10, 7)
$gIco.Dispose()
$ni = New-Object System.Windows.Forms.NotifyIcon
$ni.Icon = [System.Drawing.Icon]::FromHandle($bmpIco.GetHicon())
$ni.Text = $mainForm.Text
$ni.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
[void]$menu.Items.Add('显示窗口', $null, { param($s, $e) $mainForm.Show(); $mainForm.WindowState = 'Normal'; $mainForm.Activate() })
[void]$menu.Items.Add('立即截图(全部启用区域)', $null, {
    param($s, $e)
    if (@($script:regions | Where-Object { $_.running }).Count -eq 0) {
        Capture-Regions ($script:regions | Where-Object { $_.enabled })
    }
})
[void]$menu.Items.Add('退出', $null, { param($s, $e) $mainForm.Close() })
$ni.ContextMenuStrip = $menu
$ni.Add_DoubleClick({ $mainForm.Show(); $mainForm.WindowState = 'Normal'; $mainForm.Activate() })
$mainForm.Add_Resize({ if ($mainForm.WindowState -eq 'Minimized') { $mainForm.Hide() } })

# ---------- 表格 <-> 数据 ----------
function Add-RegionToGrid {
    param($r, [int]$index)
    [void]$grid.Rows.Add($r.name, ('{0}, {1}   {2} × {3}' -f $r.x, $r.y, $r.w, $r.h), $r.dir, '', [string]$r.interval, $r.enabled, '0', '')
    $grid.Rows[$index].Cells['name'].Tag = $r.name     # 用于编辑校验回退
    $grid.Rows[$index].Cells['interval'].Tag = [string]$r.interval
}
for ($i = 0; $i -lt $script:regions.Count; $i++) { Add-RegionToGrid $script:regions[$i] $i }

$grid.Add_CurrentCellDirtyStateChanged({
    if ($grid.IsCurrentCellDirty) { $grid.CommitEdit([System.Windows.Forms.DataGridViewDataErrorContexts]::Commit) }
})
$grid.Add_CellValueChanged({
    param($sender, $e)
    if ($e.RowIndex -lt 0 -or $e.RowIndex -ge $script:regions.Count) { return }
    $r = $script:regions[$e.RowIndex]
    $val = $grid.Rows[$e.RowIndex].Cells[$e.ColumnIndex].Value
    switch ($grid.Columns[$e.ColumnIndex].Name) {
        'name' {
            $nn = [string]$val
            if (-not $nn.Trim()) { $nn = [string]$grid.Rows[$e.RowIndex].Cells['name'].Tag }
            elseif ($script:regions | Where-Object { $_.name -eq $nn -and $_ -ne $r }) { $nn = [string]$grid.Rows[$e.RowIndex].Cells['name'].Tag }
            $r.name = $nn.Trim()
            $grid.Rows[$e.RowIndex].Cells['name'].Value = $r.name
            $grid.Rows[$e.RowIndex].Cells['name'].Tag = $r.name
            Save-Config
        }
        'dir' {
            $dv = ([string]$val).Trim()
            if ($dv -eq '(全局)') { $dv = '' }
            if ($r.dir -ne $dv) { $r.dir = $dv; Save-Config }
        }
        'interval' {
            $iv = 0
            if (-not [int]::TryParse([string]$val, [ref]$iv) -or $iv -lt 1) {
                $grid.Rows[$e.RowIndex].Cells['interval'].Value = [string]$grid.Rows[$e.RowIndex].Cells['interval'].Tag
            } else {
                $r.interval = $iv
                $grid.Rows[$e.RowIndex].Cells['interval'].Value = [string]$iv
                $grid.Rows[$e.RowIndex].Cells['interval'].Tag = [string]$iv
                Save-Config
            }
        }
        'enabled' {
            $r.enabled = [bool]$val
            if ($r.enabled) { New-RegionFrames $r } else { Remove-RegionFrames $r; $r.running = $false }
            Save-Config
        }
    }
})

$grid.Add_CellFormatting({
    param($sender, $e)
    if ($grid.Columns[$e.ColumnIndex].Name -eq 'dir' -and -not $e.Value) {
        $e.Value = '(全局)'; $e.FormattingApplied = $true
    }
})
$grid.Add_CellContentClick({
    param($sender, $e)
    if ($grid.Columns[$e.ColumnIndex].Name -eq 'browse' -and $e.RowIndex -ge 0) {
        $fb = New-Object System.Windows.Forms.FolderBrowserDialog
        $cur = [string]$grid.Rows[$e.RowIndex].Cells['dir'].Value
        if ($cur -and (Test-Path -LiteralPath $cur)) { $fb.SelectedPath = $cur }
        if ($fb.ShowDialog($mainForm) -eq 'OK') {
            $grid.Rows[$e.RowIndex].Cells['dir'].Value = $fb.SelectedPath
        }
    }
})

# ---------- 批量截图 ----------
function Capture-Regions {
    param($list)
    $ok = 0; $fail = 0
    foreach ($r in @($list)) {
        try { $f = Invoke-ScreenCapture $r; $r.count++; $ok++ } catch { $script:lastErr = $_.Exception.Message; $fail++ }
    }
    return @{ ok = $ok; fail = $fail }
}
function Get-SelectedRegions {
    $set = @()
    foreach ($cell in $grid.SelectedCells) { $set += $cell.RowIndex }
    return @($set | Sort-Object -Unique | ForEach-Object { $script:regions[$_] })
}

function Test-StakeDirectories {
    param($list)
    $registryPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'camera_channels.json'
    if (-not (Test-Path -LiteralPath $registryPath -PathType Leaf)) {
        return @{ ok = $false; message = "缺少球机通道清单：$registryPath" }
    }
    try {
        $registered = @((Get-Content -LiteralPath $registryPath -Raw -Encoding UTF8 | ConvertFrom-Json).channels |
            ForEach-Object { ([string]$_.folder).ToUpperInvariant() })
    } catch {
        return @{ ok = $false; message = "球机通道清单格式错误：$($_.Exception.Message)" }
    }
    $dirs = @()
    foreach ($r in @($list)) {
        $dir = ([string]$r.dir).Trim().TrimEnd('\')
        $parent = Split-Path -Path $dir -Parent
        $leaf = Split-Path -Path $dir -Leaf
        if ($parent -ine 'D:\TRIP\screenshot_inbox' -or $registered -notcontains $leaf.ToUpperInvariant()) {
            return @{ ok = $false; message = "区域「$($r.name)」必须绑定到 camera_channels.json 已登记的方向通道目录" }
        }
        $dirs += $dir.ToUpperInvariant()
    }
    if (@($dirs | Sort-Object -Unique).Count -ne @($dirs).Count) {
        return @{ ok = $false; message = '各区域须绑定不同的球机方向通道目录' }
    }
    return @{ ok = $true; message = '' }
}

# ---------- 事件 ----------
$mainForm.Add_Shown({
    param($sender, $e)
    $script:excludeOK = Enable-CaptureExclude $sender
    if ($script:excludeOK) {
        $lblStatus.Text = "✓ 截图排除已启用：本窗口、选区遮罩、区域边框都不会进入任何截图。`n共 $($script:regions.Count) 个区域，保存到: $($script:outDir)"
    } else {
        $lblStatus.Text = "⚠ 当前系统不支持截图硬排除，截图瞬间会自动把本窗口移开。`n共 $($script:regions.Count) 个区域，保存到: $($script:outDir)"
    }
    foreach ($r in $script:regions) { if ($r.enabled) { New-RegionFrames $r } }
    if ($AutoStart) {
        $enabledRegions = @($script:regions | Where-Object { $_.enabled })
        $check = Test-StakeDirectories $enabledRegions
        $started = 0
        foreach ($r in $script:regions) {
            if ($r.enabled) {
                $r.running = $true
                $r.nextAt = (Get-Date).AddSeconds(2)
                $started++
            }
        }
        if ($started -in 3,4 -and $check.ok) {
            $btnStart.Enabled = $false; $btnStop.Enabled = $true
            $btnOnce.Enabled = $false
            $btnAdd.Enabled = $false; $btnReselect.Enabled = $false; $btnDelete.Enabled = $false
            $lblStatus.Text = "登录自启：$started 个球机区域正在截图，并直接保存到各自方向通道目录"
        } else {
            foreach ($r in $script:regions) { $r.running = $false; $r.nextAt = $null }
            $lblStatus.Text = if (-not $check.ok) { "自启未开始：$($check.message)" } else { "自启未开始：须启用3或4个球机区域，当前为 $started 个" }
        }
    }
})
$chkTopMost.Add_CheckedChanged({ $mainForm.TopMost = $chkTopMost.Checked })
$chkFrame.Add_CheckedChanged({
    foreach ($r in $script:regions) {
        if ($chkFrame.Checked -and $r.enabled) { New-RegionFrames $r } else { Remove-RegionFrames $r }
    }
})
$btnBrowse.Add_Click({
    $fb = New-Object System.Windows.Forms.FolderBrowserDialog
    $fb.SelectedPath = $txtOutput.Text
    if ($fb.ShowDialog($mainForm) -eq 'OK') { $txtOutput.Text = $fb.SelectedPath; $script:outDir = $fb.SelectedPath; Save-Config }
})
$btnAdd.Add_Click({
    $r0 = Select-RegionScreen $mainForm
    if (-not $r0) { return }
    $n = 1
    while ($script:regions | Where-Object { $_.name -eq ('区域{0}' -f $n) }) { $n++ }
    $r = @{
        name = '区域{0}' -f $n; x = $r0.X; y = $r0.Y; w = $r0.Width; h = $r0.Height; dir = ''
        interval = 5; enabled = $true; running = $false; nextAt = $null; count = 0; frames = @()
    }
    [void]$script:regions.Add($r)
    Add-RegionToGrid $r ($script:regions.Count - 1)
    if ($r.enabled) { New-RegionFrames $r }
    Save-Config
})
$btnReselect.Add_Click({
    $sel = Get-SelectedRegions
    if ($sel.Count -ne 1) { $lblStatus.Text = '请先在表格中选中一行（只能选一个）再重选区域'; return }
    $r = $sel[0]
    $idx = $script:regions.IndexOf($r)
    $r0 = Select-RegionScreen $mainForm
    if (-not $r0) { return }
    $r.x = $r0.X; $r.y = $r0.Y; $r.w = $r0.Width; $r.h = $r0.Height
    $grid.Rows[$idx].Cells['rect'].Value = '{0}, {1}   {2} × {3}' -f $r.x, $r.y, $r.w, $r.h
    New-RegionFrames $r
    Save-Config
})
$btnDelete.Add_Click({
    $sel = @(Get-SelectedRegions | Sort-Object { $script:regions.IndexOf($_) } -Descending)
    if (-not $sel) { $lblStatus.Text = '请先选中要删除的行'; return }
    foreach ($r in $sel) {
        Remove-RegionFrames $r
        $idx = $script:regions.IndexOf($r)
        $script:regions.RemoveAt($idx)
        $grid.Rows.RemoveAt($idx)
    }
    Save-Config
})
$btnOnce.Add_Click({
    $sel = Get-SelectedRegions
    $list = if ($sel) { $sel } else { @($script:regions | Where-Object { $_.enabled }) }
    if (-not $list) { $lblStatus.Text = '没有可截图的区域（未选中行，也没有启用的区域）'; return }
    $check = Test-StakeDirectories $list
    if (-not $check.ok) { $lblStatus.Text = $check.message; return }
    $res = Capture-Regions $list
    if ($res.fail) { $lblStatus.Text = "完成: $($res.ok) 张成功, $($res.fail) 张失败  $($script:lastErr)" }
    else           { $lblStatus.Text = "完成: 每个球机1张，共$($res.ok)张，已保存到各自桩号目录" }
})
$btnStart.Add_Click({
    $enabledRegions = @($script:regions | Where-Object { $_.enabled })
    $check = Test-StakeDirectories $enabledRegions
    if (-not $check.ok) { $lblStatus.Text = $check.message; return }
    $started = 0
    foreach ($r in $script:regions) {
        if ($r.enabled) {
            $r.running = $true
            $r.interval = 5
            $r.nextAt = (Get-Date).AddSeconds(5)
            $started++
        }
    }
    if ($started -notin 3,4) {
        foreach ($r in $script:regions) { $r.running = $false; $r.nextAt = $null }
        $lblStatus.Text = "须启用3或4个球机区域，当前为 $started 个"
        return
    }
    Save-Config
    $btnStart.Enabled = $false; $btnStop.Enabled = $true
    $btnOnce.Enabled = $false
    $btnAdd.Enabled = $false; $btnReselect.Enabled = $false; $btnDelete.Enabled = $false
    $lblStatus.Text = "定时截图已开始：$started 个区域并行运行中"
})
$btnStop.Add_Click({
    foreach ($r in $script:regions) { $r.running = $false; $r.nextAt = $null }
    $grid.Rows | ForEach-Object { $_.Cells['state'].Value = '' }
    $btnStart.Enabled = $true; $btnStop.Enabled = $false
    $btnOnce.Enabled = $true
    $btnAdd.Enabled = $true; $btnReselect.Enabled = $true; $btnDelete.Enabled = $true
    $lblStatus.Text = '已停止'
})

# ---------- 定时器：所有区域并行调度 ----------
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 500
$timer.Add_Tick({
    param($sender, $e)
    $now = Get-Date
    $due = @($script:regions | Where-Object { $_.running -and $_.nextAt -and $_.nextAt -le $now })
    if ($due.Count) {
        $moved = $false
        try {
            if (-not $script:excludeOK -and $mainForm.Visible) {
                $script:oldLoc = $mainForm.Location
                $mainForm.Location = New-Object System.Drawing.Point(-20000, -20000)
                $moved = $true
            }
            $res = Capture-Regions $due
            if ($res.fail) { $lblStatus.Text = "定时截图: $($res.ok) 成功, $($res.fail) 失败  $($script:lastErr)" }
            else { $lblStatus.Text = "定时截图完成: $($due.Count)个球机，共$($res.ok)张" }
        } finally {
            if ($moved) { $mainForm.Location = $script:oldLoc }
        }
        foreach ($r in $due) { $r.nextAt = (Get-Date).AddSeconds(5) }
    }
    # 刷新状态列
    for ($i = 0; $i -lt $script:regions.Count; $i++) {
        $r = $script:regions[$i]
        if ($r.running -and $r.nextAt) {
            $left = [Math]::Max([int][Math]::Ceiling(($r.nextAt - (Get-Date)).TotalSeconds), 0)
            $grid.Rows[$i].Cells['state'].Value = "▶ ${left}s"
        } elseif ($r.enabled) {
            $grid.Rows[$i].Cells['state'].Value = '就绪'
        }
        if ($grid.Rows[$i].Cells['count'].Value -ne [string]$r.count) {
            $grid.Rows[$i].Cells['count'].Value = [string]$r.count
        }
    }
})
$timer.Start()

$mainForm.Add_FormClosing({ Save-Config })
$mainForm.Add_FormClosed({
    $timer.Stop()
    foreach ($r in $script:regions) { Remove-RegionFrames $r }
    $ni.Visible = $false; $ni.Dispose()
    $bmpIco.Dispose()
})

[void][System.Windows.Forms.Application]::Run($mainForm)
