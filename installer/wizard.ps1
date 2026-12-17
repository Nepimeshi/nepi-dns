param(
  [Parameter(Mandatory=$true)][string]$PayloadZip
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression.FileSystem

# Enable crisp Per-Monitor v2 DPI awareness before any WinForms UI is created
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DpiHelper {
  [DllImport("user32.dll")]
  private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();
  public static void Enable() {
    try {
      if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
        SetProcessDPIAware();
      }
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }
}
"@
[DpiHelper]::Enable()

$g = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero)
$script:dpiScale = [Math]::Max(1.0, $g.DpiX / 96.0)
$g.Dispose()
function S([int]$v) { return [int][Math]::Round($v * $script:dpiScale) }

[System.Windows.Forms.Application]::EnableVisualStyles()

$bgDark = [System.Drawing.Color]::FromArgb(11, 15, 25)
$bgCard = [System.Drawing.Color]::FromArgb(20, 27, 45)
$accent = [System.Drawing.Color]::FromArgb(99, 102, 241)
$emerald = [System.Drawing.Color]::FromArgb(16, 185, 129)
$textLight = [System.Drawing.Color]::FromArgb(238, 242, 255)
$textMuted = [System.Drawing.Color]::FromArgb(148, 163, 184)

$form = New-Object System.Windows.Forms.Form
$form.Text = "Nepi DNS Setup Wizard"
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::None
$form.Size = New-Object System.Drawing.Size((S 540), (S 420))
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.BackColor = $bgDark
$form.ForeColor = $textLight
$form.Font = New-Object System.Drawing.Font("Segoe UI", 9.5)

# Header Banner
$header = New-Object System.Windows.Forms.Panel
$header.Dock = "Top"
$header.Height = S 82
$header.BackColor = $bgCard
$form.Controls.Add($header)

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = "NEPI DNS  v1.2.0"
$lblTitle.Font = New-Object System.Drawing.Font("Segoe UI", 16, [System.Drawing.FontStyle]::Bold)
$lblTitle.ForeColor = $textLight
$lblTitle.Location = New-Object System.Drawing.Point((S 24), (S 14))
$lblTitle.AutoSize = $true
$header.Controls.Add($lblTitle)

$lblSub = New-Object System.Windows.Forms.Label
$lblSub.Text = "Gaming V2Ray Client • TUN Mode • Per-App Proxy • Network Monitor"
$lblSub.Font = New-Object System.Drawing.Font("Segoe UI", 9)
$lblSub.ForeColor = $emerald
$lblSub.Location = New-Object System.Drawing.Point((S 26), (S 48))
$lblSub.AutoSize = $true
$header.Controls.Add($lblSub)

# Body Container
$lblDir = New-Object System.Windows.Forms.Label
$lblDir.Text = "Destination Folder:"
$lblDir.Location = New-Object System.Drawing.Point((S 24), (S 104))
$lblDir.AutoSize = $true
$form.Controls.Add($lblDir)

$txtDir = New-Object System.Windows.Forms.TextBox
$txtDir.Text = "$env:ProgramFiles\Nepi DNS"
$txtDir.Location = New-Object System.Drawing.Point((S 24), (S 128))
$txtDir.Size = New-Object System.Drawing.Size((S 392), (S 26))
$txtDir.BackColor = $bgCard
$txtDir.ForeColor = $textLight
$txtDir.BorderStyle = "FixedSingle"
$form.Controls.Add($txtDir)

$btnBrowse = New-Object System.Windows.Forms.Button
$btnBrowse.Text = "Browse..."
$btnBrowse.Location = New-Object System.Drawing.Point((S 424), (S 126))
$btnBrowse.Size = New-Object System.Drawing.Size((S 82), (S 28))
$btnBrowse.FlatStyle = "Flat"
$btnBrowse.BackColor = $bgCard
$btnBrowse.ForeColor = $textLight
$btnBrowse.Add_Click({
  $fbd = New-Object System.Windows.Forms.FolderBrowserDialog
  $fbd.SelectedPath = $txtDir.Text
  if ($fbd.ShowDialog() -eq "OK") {
    $txtDir.Text = Join-Path $fbd.SelectedPath "Nepi DNS"
  }
})
$form.Controls.Add($btnBrowse)

$chkDesktop = New-Object System.Windows.Forms.CheckBox
$chkDesktop.Text = "Create Desktop Shortcut (Run as Administrator for TUN Gaming Mode)"
$chkDesktop.Checked = $true
$chkDesktop.Location = New-Object System.Drawing.Point((S 26), (S 172))
$chkDesktop.AutoSize = $true
$form.Controls.Add($chkDesktop)

$chkStartMenu = New-Object System.Windows.Forms.CheckBox
$chkStartMenu.Text = "Create Start Menu Shortcut"
$chkStartMenu.Checked = $true
$chkStartMenu.Location = New-Object System.Drawing.Point((S 26), (S 200))
$chkStartMenu.AutoSize = $true
$form.Controls.Add($chkStartMenu)

$chkLaunch = New-Object System.Windows.Forms.CheckBox
$chkLaunch.Text = "Launch Nepi DNS after installation"
$chkLaunch.Checked = $true
$chkLaunch.Location = New-Object System.Drawing.Point((S 26), (S 228))
$chkLaunch.AutoSize = $true
$form.Controls.Add($chkLaunch)

$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Text = "Ready to install Nepi DNS on your PC."
$lblStatus.ForeColor = $textMuted
$lblStatus.Location = New-Object System.Drawing.Point((S 24), (S 268))
$lblStatus.Size = New-Object System.Drawing.Size((S 480), (S 22))
$form.Controls.Add($lblStatus)

$progress = New-Object System.Windows.Forms.ProgressBar
$progress.Location = New-Object System.Drawing.Point((S 24), (S 294))
$progress.Size = New-Object System.Drawing.Size((S 482), (S 18))
$progress.Minimum = 0
$progress.Maximum = 100
$form.Controls.Add($progress)

$btnCancel = New-Object System.Windows.Forms.Button
$btnCancel.Text = "Cancel"
$btnCancel.Location = New-Object System.Drawing.Point((S 312), (S 334))
$btnCancel.Size = New-Object System.Drawing.Size((S 90), (S 34))
$btnCancel.FlatStyle = "Flat"
$btnCancel.BackColor = $bgCard
$btnCancel.ForeColor = $textMuted
$btnCancel.Add_Click({ $form.Close() })
$form.Controls.Add($btnCancel)

$btnInstall = New-Object System.Windows.Forms.Button
$btnInstall.Text = "Install Now"
$btnInstall.Location = New-Object System.Drawing.Point((S 412), (S 334))
$btnInstall.Size = New-Object System.Drawing.Size((S 94), (S 34))
$btnInstall.FlatStyle = "Flat"
$btnInstall.BackColor = $accent
$btnInstall.ForeColor = [System.Drawing.Color]::White
$btnInstall.Font = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$form.Controls.Add($btnInstall)

function New-AdminShortcut {
  param([string]$LinkPath, [string]$TargetPath, [string]$IconPath, [string]$WorkDir)
  $ws = New-Object -ComObject WScript.Shell
  $sc = $ws.CreateShortcut($LinkPath)
  $sc.TargetPath = $TargetPath
  $sc.WorkingDirectory = $WorkDir
  if (Test-Path $IconPath) { $sc.IconLocation = $IconPath }
  $sc.Save()
  # Set RunAsAdministrator byte (0x20 at offset 0x15)
  $bytes = [System.IO.File]::ReadAllBytes($LinkPath)
  $bytes[0x15] = $bytes[0x15] -bor 0x20
  [System.IO.File]::WriteAllBytes($LinkPath, $bytes)
}

$script:installed = $false
$script:installedExe = ""

$btnInstall.Add_Click({
  if ($script:installed) {
    if ($chkLaunch.Checked -and (Test-Path $script:installedExe)) {
      Start-Process -FilePath $script:installedExe -Verb RunAs
    }
    $form.Close()
    return
  }

  $targetDir = $txtDir.Text.Trim()
  if (-not $targetDir) { return }

  $btnInstall.Enabled = $false
  $btnBrowse.Enabled = $false
  $txtDir.Enabled = $false
  $btnCancel.Enabled = $false
  $lblStatus.Text = "Stopping any running Nepi DNS instances..."
  [System.Windows.Forms.Application]::DoEvents()

  Get-Process -Name "Nepi DNS", "sing-box" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 300

  try {
    New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
    $zip = [System.IO.Compression.ZipFile]::OpenRead($PayloadZip)
    $total = $zip.Entries.Count
    $i = 0

    foreach ($entry in $zip.Entries) {
      $i++
      $destPath = Join-Path $targetDir $entry.FullName
      if ($entry.FullName.EndsWith("/") -or $entry.FullName.EndsWith("\")) {
        New-Item -ItemType Directory -Force -Path $destPath | Out-Null
      } else {
        $parent = Split-Path -Parent $destPath
        if ($parent -and -not (Test-Path $parent)) {
          New-Item -ItemType Directory -Force -Path $parent | Out-Null
        }
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)
      }
      if ($i % 5 -eq 0 -or $i -eq $total) {
        $pct = [Math]::Min(90, [int](($i / [Math]::Max(1, $total)) * 90))
        $progress.Value = $pct
        $lblStatus.Text = "Extracting files ($i / $total)..."
        [System.Windows.Forms.Application]::DoEvents()
      }
    }
    $zip.Dispose()

    $exePath = Join-Path $targetDir "Nepi DNS.exe"
    $iconPath = Join-Path $targetDir "resources\app\assets\icon.ico"
    $script:installedExe = $exePath

    # Write Uninstaller
    $uninstBat = Join-Path $targetDir "Uninstall Nepi DNS.bat"
    @"
@echo off
taskkill /F /IM "Nepi DNS.exe" 2>nul
taskkill /F /IM "sing-box.exe" 2>nul
del /F /Q "%PUBLIC%\Desktop\Nepi DNS.lnk" 2>nul
del /F /Q "%USERPROFILE%\Desktop\Nepi DNS.lnk" 2>nul
rmdir /S /Q "%ProgramData%\Microsoft\Windows\Start Menu\Programs\Nepi DNS" 2>nul
reg delete "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\NepiDNS" /f 2>nul
start /b "" cmd /c "timeout /t 2 >nul & rmdir /S /Q `"$targetDir`""
"@ | Set-Content -Path $uninstBat -Encoding ASCII

    $lblStatus.Text = "Creating shortcuts & registering with Windows..."
    $progress.Value = 95
    [System.Windows.Forms.Application]::DoEvents()

    if ($chkDesktop.Checked) {
      $deskLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Nepi DNS.lnk"
      New-AdminShortcut -LinkPath $deskLnk -TargetPath $exePath -IconPath $iconPath -WorkDir $targetDir
    }

    if ($chkStartMenu.Checked) {
      $smDir = Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs\Nepi DNS"
      New-Item -ItemType Directory -Force -Path $smDir | Out-Null
      New-AdminShortcut -LinkPath (Join-Path $smDir "Nepi DNS.lnk") -TargetPath $exePath -IconPath $iconPath -WorkDir $targetDir
    }

    # Register in Add/Remove Programs
    $regKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\NepiDNS"
    New-Item -Path $regKey -Force | Out-Null
    Set-ItemProperty -Path $regKey -Name "DisplayName" -Value "Nepi DNS"
    Set-ItemProperty -Path $regKey -Name "DisplayVersion" -Value "1.2.0"
    Set-ItemProperty -Path $regKey -Name "Publisher" -Value "Nepi DNS"
    Set-ItemProperty -Path $regKey -Name "InstallLocation" -Value $targetDir
    Set-ItemProperty -Path $regKey -Name "DisplayIcon" -Value $iconPath
    Set-ItemProperty -Path $regKey -Name "UninstallString" -Value "`"$uninstBat`""

    $progress.Value = 100
    $lblStatus.Text = "Nepi DNS installed successfully!"
    $lblStatus.ForeColor = $emerald
    $script:installed = $true
    $btnInstall.Text = "Finish"
    $btnInstall.BackColor = $emerald
    $btnInstall.Enabled = $true
  } catch {
    $lblStatus.Text = "Installation error: $($_.Exception.Message)"
    $lblStatus.ForeColor = [System.Drawing.Color]::FromArgb(248, 113, 113)
    $btnInstall.Enabled = $true
    $btnCancel.Enabled = $true
  }
})

[void]$form.ShowDialog()
