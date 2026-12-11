# Installs the packaged app for the current user (no admin rights):
# copies dist\Tombola-win32-x64 to %LOCALAPPDATA%\Programs\Tombola
# and creates Start menu and desktop shortcuts.
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'dist\Tombola-win32-x64'
if (-not (Test-Path (Join-Path $source 'Tombola.exe'))) {
  throw "Kein Build gefunden. Erst 'npm run package' ausfuehren."
}
$target = Join-Path $env:LOCALAPPDATA 'Programs\Tombola'

Get-Process -Name 'Tombola' -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path $target) { Remove-Item -Recurse -Force $target }
New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
Copy-Item -Recurse $source $target

$exe = Join-Path $target 'Tombola.exe'
$shell = New-Object -ComObject WScript.Shell
$links = @(
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Tombola.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Tombola.lnk')
)
foreach ($link in $links) {
  $s = $shell.CreateShortcut($link)
  $s.TargetPath = $exe
  $s.WorkingDirectory = $target
  $s.IconLocation = "$exe,0"
  $s.Description = 'Schul-Tombola'
  $s.Save()
}
Write-Host "Installiert: $exe"
Write-Host 'Verknuepfungen im Startmenue und auf dem Desktop angelegt.'
