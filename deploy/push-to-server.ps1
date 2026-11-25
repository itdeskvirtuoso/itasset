# =====================================================================
#  Windows -> Ubuntu server push (run from the project root in PowerShell)
#    .\deploy\push-to-server.ps1 -Server ubuntu@192.168.1.50
#  Sends backend/ + frontend/ + deploy/ (no node_modules, no .git)
# =====================================================================
param(
  [Parameter(Mandatory=$true)][string]$Server,   # user@ip
  [string]$AppDir = "/opt/itasset"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "==> Packing project (excluding node_modules/.git)..." -ForegroundColor Cyan
$tgz = Join-Path $env:TEMP "itasset.tgz"
tar --exclude=node_modules --exclude=.git --exclude="*.log" -czf $tgz backend frontend deploy

Write-Host "==> Copying to $Server ..." -ForegroundColor Cyan
scp $tgz "${Server}:/tmp/itasset.tgz"

Write-Host "==> Unpacking into $AppDir and restarting service..." -ForegroundColor Cyan
ssh $Server "sudo mkdir -p $AppDir && sudo tar -xzf /tmp/itasset.tgz -C $AppDir && sudo chown -R itasset:itasset $AppDir && rm /tmp/itasset.tgz && (sudo systemctl restart itasset 2>/dev/null; true) && echo OK"

Write-Host "==> Done." -ForegroundColor Green
Write-Host "   First time only, now run on the server:  sudo bash $AppDir/deploy/setup-ubuntu.sh"
