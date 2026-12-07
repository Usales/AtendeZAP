# Restaura um backup criado por backup-all.ps1
# Ex.: powershell -File .\scripts\restore-backup.ps1 -Stamp 20261207-081500
param(
  [Parameter(Mandatory = $true)][string]$Stamp,
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Src = Join-Path (Join-Path $Root 'backups') $Stamp
if (-not (Test-Path $Src)) { throw "Backup não encontrado: $Src" }

if (-not $Force) {
  $ans = Read-Host "Isso sobrescreve DB/sessions/uploads. Digite SIM para continuar"
  if ($ans -ne 'SIM') { throw 'Cancelado' }
}

$Api = Join-Path $Root 'apps\api'
if (Test-Path (Join-Path $Src 'dev.db')) {
  Copy-Item (Join-Path $Src 'dev.db') (Join-Path $Api 'prisma\dev.db') -Force
}
if (Test-Path (Join-Path $Src 'sessions')) {
  $destS = Join-Path $Api 'sessions'
  if (Test-Path $destS) { Remove-Item $destS -Recurse -Force }
  Copy-Item (Join-Path $Src 'sessions') $destS -Recurse -Force
}
if (Test-Path (Join-Path $Src 'uploads')) {
  $destU = Join-Path $Api 'uploads'
  if (Test-Path $destU) { Remove-Item $destU -Recurse -Force }
  Copy-Item (Join-Path $Src 'uploads') $destU -Recurse -Force
}

Write-Host "Restore OK a partir de $Stamp. Reinicie a API e reconecte WhatsApp no painel." -ForegroundColor Green
