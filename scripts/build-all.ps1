$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force -Path "$root\bin", "$root\dist-app", "$root\dist-installer" | Out-Null

# 1. Download sing-box if missing
if (-not (Test-Path "$root\bin\sing-box.exe")) {
  Write-Host "Downloading latest sing-box..."
  $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/SagerNet/sing-box/releases/latest" -Headers @{"User-Agent"="NepiDNS"}
  $asset = $rel.assets | Where-Object { $_.name -match "windows-amd64\.zip$" -and $_.name -notmatch "legacy" } | Select-Object -First 1
  $zip = "$root\bin\sing-box.zip"
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath "$root\bin\tmp" -Force
  $exe = Get-ChildItem -Path "$root\bin\tmp" -Recurse -Filter "sing-box.exe" | Select-Object -First 1
  Move-Item -Path $exe.FullName -Destination "$root\bin\sing-box.exe" -Force
  Remove-Item -Path $zip, "$root\bin\tmp" -Recurse -Force
}

# 2. Download Xray-core if missing
if (-not (Test-Path "$root\bin\xray.exe")) {
  Write-Host "Downloading latest Xray-core..."
  $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/XTLS/Xray-core/releases/latest" -Headers @{"User-Agent"="NepiDNS"}
  $asset = $rel.assets | Where-Object { $_.name -eq "Xray-windows-64.zip" } | Select-Object -First 1
  $zip = "$root\bin\xray.zip"
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath "$root\bin\xtmp" -Force
  Move-Item -Path "$root\bin\xtmp\xray.exe" -Destination "$root\bin\xray.exe" -Force
  Remove-Item -Path $zip, "$root\bin\xtmp" -Recurse -Force
}

# 3. Generate icon if missing
if (-not (Test-Path "$root\assets\icon.ico")) {
  node "$root\scripts\make-icon.js"
}

# 4. Assemble standalone Nepi DNS.exe
$out = "$root\dist-app\Nepi DNS"
Remove-Item -Recurse -Force $out -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path "$out\resources\app", "$out\resources\bin" | Out-Null
Copy-Item -Path "$root\node_modules\electron\dist\*" -Destination $out -Recurse -Force
Rename-Item -Path "$out\electron.exe" -NewName "Nepi DNS.exe" -Force
Copy-Item -Path "$root\src", "$root\assets", "$root\package.json" -Destination "$out\resources\app" -Recurse -Force
Copy-Item -Path "$root\bin\sing-box.exe", "$root\bin\xray.exe" -Destination "$out\resources\bin" -Force
if (Test-Path "$root\bin\openvpn.exe") {
  Copy-Item -Path "$root\bin\openvpn.exe" -Destination "$out\resources\bin" -Force
}
if (Test-Path "$root\bin\wintun.dll") {
  Copy-Item -Path "$root\bin\wintun.dll" -Destination "$out\resources\bin" -Force
}
Remove-Item -Path "$out\resources\default_app.asar" -ErrorAction SilentlyContinue

# 5. Build Nepi DNS Setup.exe installer wizard
$payload = "$root\installer\payload.zip"
Remove-Item -Force $payload -ErrorAction SilentlyContinue
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($out, $payload, [System.IO.Compression.CompressionLevel]::Optimal, $false)
Push-Location "$root\installer"
go build -ldflags="-H=windowsgui -s -w" -o "$root\dist-installer\Nepi DNS Setup.exe" .
Pop-Location
Remove-Item -Force $payload -ErrorAction SilentlyContinue
Copy-Item -Path "$root\dist-installer\Nepi DNS Setup.exe" -Destination "$root\Nepi DNS Setup.exe" -Force

Write-Host "Build complete: $root\Nepi DNS Setup.exe"
