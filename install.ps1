# Dev install: link this source folder into VS Code/Cursor extensions.
# For teammates, prefer the .vsix (see README) instead of this script.
# Usage:
#   .\install.ps1            # VS Code
#   .\install.ps1 -Cursor    # Cursor too
#   .\install.ps1 -CursorOnly
param(
  [switch]$Cursor,
  [switch]$CursorOnly
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host 'Compiling...'
npm run compile

$src = (Resolve-Path $PSScriptRoot).Path
$pkg = Get-Content (Join-Path $PSScriptRoot 'package.json') -Raw | ConvertFrom-Json
$id = "$($pkg.publisher).$($pkg.name)-$($pkg.version)"

function Install-Link([string]$extensionsRoot) {
  if (-not (Test-Path $extensionsRoot)) {
    New-Item -ItemType Directory -Path $extensionsRoot -Force | Out-Null
  }
  # Remove any prior version folders for this extension
  Get-ChildItem $extensionsRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like "$($pkg.publisher).$($pkg.name)-*" } |
    ForEach-Object {
      Write-Host "Removing old $($_.FullName)"
      cmd /c "rmdir `"$($_.FullName)`"" 2>$null | Out-Null
      if (Test-Path $_.FullName) {
        Remove-Item -LiteralPath $_.FullName -Recurse -Force
      }
    }
  $dest = Join-Path $extensionsRoot $id
  Write-Host "Linking $dest"
  Write-Host "     -> $src"
  New-Item -ItemType Junction -Path $dest -Target $src | Out-Null
}

if (-not $CursorOnly) {
  Install-Link (Join-Path $env:USERPROFILE '.vscode\extensions')
}
if ($Cursor -or $CursorOnly) {
  Install-Link (Join-Path $env:USERPROFILE '.cursor\extensions')
}

Write-Host ''
Write-Host "Installed $id. Reload Window (or fully quit/reopen), then open Infuro Dev."
