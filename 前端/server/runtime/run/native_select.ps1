<#
  TRIP 控制面 · 原生框选 / 目录选择会话（由 server/control/screenshot.py 生成，勿手改）
  在同一交互式桌面弹出原生选择层；结果写入 ResultPath；Esc 取消。
  ⚠️ 本脚本不读写部署包任何文件。
#>
param([string]$ResultPath, [string]$Kind)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

Add-Type -Namespace Native -Name Ux -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
try { [void][Native.Ux]::SetProcessDPIAware() } catch { }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function Write-Result {
    param([hashtable]$Data)
    $parent = Split-Path -Parent $ResultPath
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    [IO.File]::WriteAllText($ResultPath, ($Data | ConvertTo-Json -Compress),
        (New-Object System.Text.UTF8Encoding($false)))
}

if ($Kind -eq 'output_directory') {
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    $dlg.Description = '选择截图输出根目录'
    $dlg.ShowNewFolderButton = $true
    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        Write-Result @{ status = 'succeeded'; path = $dlg.SelectedPath }
    } else {
        Write-Result @{ status = 'cancelled' }
    }
    exit 0
}

$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.TopMost = $true
$form.Bounds = $vs
$form.BackColor = [System.Drawing.Color]::Black
$form.Opacity = 0.35
$form.Cursor = [System.Windows.Forms.Cursors]::Cross
$form.KeyPreview = $true

$script:start = $null
$script:cur = $null

$form.Add_MouseDown({ param($sender, $e) $script:start = $e.Location; $script:cur = $e.Location })
$form.Add_MouseMove({ param($sender, $e) if ($script:start) { $script:cur = $e.Location; $form.Invalidate() } })
$form.Add_MouseUp({
    param($sender, $e)
    if ($script:start) {
        $x = [Math]::Min($script:start.X, $e.X)
        $y = [Math]::Min($script:start.Y, $e.Y)
        $w = [Math]::Abs($e.X - $script:start.X)
        $h = [Math]::Abs($e.Y - $script:start.Y)
        if ($w -ge 5 -and $h -ge 5) {
            Write-Result @{ status = 'succeeded'; x = ($vs.X + $x); y = ($vs.Y + $y); width = $w; height = $h }
            $form.Close()
        } else {
            $script:start = $null
            $form.Invalidate()
        }
    }
})
$form.Add_Paint({
    param($sender, $e)
    if ($script:start -and $script:cur) {
        $x = [Math]::Min($script:start.X, $script:cur.X)
        $y = [Math]::Min($script:start.Y, $script:cur.Y)
        $w = [Math]::Abs($script:cur.X - $script:start.X)
        $h = [Math]::Abs($script:cur.Y - $script:start.Y)
        $e.Graphics.DrawRectangle([System.Drawing.Pens]::Lime, $x, $y, $w, $h)
    }
})
$form.Add_KeyDown({
    param($sender, $e)
    if ($e.KeyCode -eq [System.Windows.Forms.Keys]::Escape) {
        Write-Result @{ status = 'cancelled' }
        $form.Close()
    }
})

[void]$form.ShowDialog()
exit 0
