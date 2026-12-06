# Cópia diária do SQLite (guarde fora do PC se puder)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Db = Join-Path $Root 'apps\api\prisma\dev.db'
$DestDir = Join-Path $Root 'backups'
New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Dest = Join-Path $DestDir "dev-$stamp.db"
Copy-Item $Db $Dest
# mantém só os 14 mais recentes
Get-ChildItem $DestDir -Filter 'dev-*.db' | Sort-Object LastWriteTime -Descending | Select-Object -Skip 14 | Remove-Item -Force
Write-Host "Backup: $Dest"
