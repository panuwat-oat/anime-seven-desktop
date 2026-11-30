# Build a signed NSIS installer + latest.json for the Tauri updater, then print the gh release command.
# Usage: powershell -File tools\release.ps1 -Version 1.0.0 -Notes "first release"
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$Notes = ""
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# Toolchain on this PC: x86_64-pc-windows-gnu needs scoop MinGW first on PATH; cargo dir for npx tauri.
$mingw = Join-Path $env:USERPROFILE 'scoop\apps\mingw\current\bin'
$cargo = Join-Path $env:USERPROFILE '.cargo\bin'
$env:PATH = "$mingw;$cargo;$env:PATH"

$key = Join-Path $env:USERPROFILE '.tauri-keys\anime-seven.key'
if (-not (Test-Path $key)) { throw "updater key missing: $key" }
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $key -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''

# Bump version in all three manifests.
$conf = 'src-tauri\tauri.conf.json'
(Get-Content $conf -Raw) -replace '"version":\s*"[^"]+"', "`"version`": `"$Version`"" | Set-Content $conf -Encoding utf8 -NoNewline
$pkg = 'package.json'
(Get-Content $pkg -Raw) -replace '(?m)^(\s*"version":\s*)"[^"]+"', "`$1`"$Version`"" | Set-Content $pkg -Encoding utf8 -NoNewline
$cargoToml = 'src-tauri\Cargo.toml'
$lines = Get-Content $cargoToml
$done = $false
$lines = $lines | ForEach-Object { if (-not $done -and $_ -match '^version\s*=') { $done = $true; "version = `"$Version`"" } else { $_ } }
Set-Content $cargoToml $lines -Encoding utf8

npx tauri build
if ($LASTEXITCODE -ne 0) { throw "tauri build failed" }

$nsis = 'src-tauri\target\release\bundle\nsis'
$exe = Get-ChildItem $nsis -Filter "*_${Version}_x64-setup.exe" | Select-Object -First 1
if (-not $exe) { throw "installer for $Version not found in $nsis" }
$sig = Get-Content "$($exe.FullName).sig" -Raw

$out = Join-Path $root 'release'
New-Item -ItemType Directory -Force $out | Out-Null
$asset = "AnimeSeven-Setup-$Version.exe"
Copy-Item $exe.FullName (Join-Path $out $asset) -Force
$latest = [ordered]@{
  version  = $Version
  notes    = $Notes
  pub_date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  platforms = [ordered]@{
    'windows-x86_64' = [ordered]@{
      signature = $sig.Trim()
      url       = "https://github.com/panuwat-oat/anime-seven-desktop/releases/download/v$Version/$asset"
    }
  }
}
$latest | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $out 'latest.json') -Encoding utf8

Write-Host ""
Write-Host "Built release\$asset and release\latest.json"
Write-Host "Commit the version bump, push, then run:"
Write-Host "gh release create v$Version release/$asset release/latest.json --repo panuwat-oat/anime-seven-desktop --title v$Version --notes `"$Notes`""
