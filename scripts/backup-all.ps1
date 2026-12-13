# Backup: SQLite (VACUUM INTO) + sessions Baileys + uploads
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$DestRoot = Join-Path $Root 'backups'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Dest = Join-Path $DestRoot $stamp
New-Item -ItemType Directory -Force -Path $Dest | Out-Null

$Db = Join-Path $Root 'apps\api\prisma\dev.db'
$DestDb = Join-Path $Dest 'dev.db'
if (Test-Path $Db) {
  # Snapshot consistente (inclui WAL) — não use Copy-Item em DB quente
  $backupJs = Join-Path $PSScriptRoot 'backup-sqlite.mjs'
  & node $backupJs $Db $DestDb
  if ($LASTEXITCODE -ne 0) { throw "Backup SQLite falhou (VACUUM INTO)" }
} else {
  Write-Warning "DB não encontrado: $Db"
}

$Sessions = Join-Path $Root 'apps\api\sessions'
if (Test-Path $Sessions) {
  Copy-Item $Sessions (Join-Path $Dest 'sessions') -Recurse -Force
}

$Uploads = Join-Path $Root 'apps\api\uploads'
if (Test-Path $Uploads) {
  Copy-Item $Uploads (Join-Path $Dest 'uploads') -Recurse -Force
}

# Mantém 14 pastas de backup
Get-ChildItem $DestRoot -Directory | Sort-Object LastWriteTime -Descending | Select-Object -Skip 14 | Remove-Item -Recurse -Force

Write-Host "Backup OK: $Dest" -ForegroundColor Green
Write-Host 'Teste restore: scripts\restore-backup.ps1 -Stamp PASTA' -ForegroundColor Yellow
