# Restaura um backup criado por backup-all.ps1
# Ex.: powershell -File .\scripts\restore-backup.ps1 -Stamp 20261207-081500
# A API deve estar parada — sobrescrever DB/sessions com o processo rodando corrompe estado.
param(
  [Parameter(Mandatory = $true)][string]$Stamp,
  [switch]$Force,
  [switch]$StopApi
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Src = Join-Path (Join-Path $Root 'backups') $Stamp
if (-not (Test-Path $Src)) { throw "Backup não encontrado: $Src" }

function Get-AtendezapApiPids {
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -and (
        $_.CommandLine -match 'atendezap\\apps\\api' -or
        $_.CommandLine -match 'atendezap/apps/api' -or
        $_.CommandLine -match '@atendezap/api' -or
        ($_.CommandLine -match 'tsx' -and $_.CommandLine -match 'src[/\\]index\.ts')
      )
    } |
    Select-Object -ExpandProperty ProcessId
}

$apiPids = @(Get-AtendezapApiPids)
if ($apiPids.Count -gt 0) {
  if (-not $StopApi) {
    throw @"
API parece em execução (PID: $($apiPids -join ', ')).
Pare o servidor antes do restore, ou rode com -StopApi (mata esses PIDs).
"@
  }
  Write-Host "Parando API (PID: $($apiPids -join ', '))..." -ForegroundColor Yellow
  foreach ($procId in $apiPids) {
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 2
  $still = @(Get-AtendezapApiPids)
  if ($still.Count -gt 0) {
    throw "Não foi possível parar a API (PID: $($still -join ', '))"
  }
}

if (-not $Force) {
  $ans = Read-Host "Isso sobrescreve DB/sessions/uploads. Digite SIM para continuar"
  if ($ans -ne 'SIM') { throw 'Cancelado' }
}

$Api = Join-Path $Root 'apps\api'
if (Test-Path (Join-Path $Src 'dev.db')) {
  Copy-Item (Join-Path $Src 'dev.db') (Join-Path $Api 'prisma\dev.db') -Force
  # Remove WAL/SHM órfãos do processo anterior
  foreach ($suf in @('-wal', '-shm')) {
    $f = Join-Path $Api ("prisma\dev.db$suf")
    if (Test-Path $f) { Remove-Item $f -Force }
  }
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

Write-Host "Restore OK a partir de $Stamp. Suba a API de novo e reconecte WhatsApp no painel." -ForegroundColor Green
