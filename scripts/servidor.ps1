# AtendeZap — sobe API + painel (produção local) em http://0.0.0.0:3000
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host '=== AtendeZap servidor ===' -ForegroundColor Cyan
Write-Host "Pasta: $Root"

$busy = netstat -ano | Select-String -Pattern '[:.]3000\s+.*LISTENING'
if ($busy) {
  throw "Porta 3000 já está em uso. Não rode servidor.ps1 de novo — ou mate o Node antigo e tente outra vez."
}

# Evita hibernar o PC enquanto o servidor roda (requer admin para permanente — aqui só sessão)
powercfg /change standby-timeout-ac 0 2>$null
powercfg /change hibernate-timeout-ac 0 2>$null
powercfg /change standby-timeout-dc 0 2>$null

# Endurece runtime (JWT obrigatório forte, HSTS, CORS prod)
$env:ATENDEZAP_PROD = '1'
$env:NODE_ENV = 'production'

Write-Host 'Build API + painel...' -ForegroundColor Yellow
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Falha no build' }

Write-Host 'Iniciando API (dist + painel em / )...' -ForegroundColor Green
npm run start:prod -w @atendezap/api
