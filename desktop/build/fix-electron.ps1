# Fallback when 'npm install' leaves node_modules\electron without electron.exe
# (the bundled extract-zip stalls under Node 26). Extracts the cached download with Expand-Archive.
$ErrorActionPreference = 'Stop'
$pkg = Join-Path $PSScriptRoot '..\node_modules\electron'
$version = (Get-Content (Join-Path $pkg 'package.json') | ConvertFrom-Json).version
$zip = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'electron\Cache') -Recurse -Filter "electron-v$version-win32-x64.zip" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $zip) {
  Push-Location (Join-Path $PSScriptRoot '..')
  $env:force_no_cache = ''
  node node_modules\electron\install.js
  Pop-Location
  $zip = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'electron\Cache') -Recurse -Filter "electron-v$version-win32-x64.zip" | Select-Object -First 1
}
$dist = Join-Path $pkg 'dist'
if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
Expand-Archive -Path $zip.FullName -DestinationPath $dist -Force
if (Test-Path (Join-Path $dist 'electron.d.ts')) { Move-Item -Force (Join-Path $dist 'electron.d.ts') (Join-Path $pkg 'electron.d.ts') }
Set-Content -NoNewline -Path (Join-Path $pkg 'path.txt') -Value 'electron.exe'
Write-Host "Electron $version bereit."
