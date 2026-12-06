# AtendeZap — sobe API + painel (produção local) em http://0.0.0.0:3000
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host '=== AtendeZap servidor ===' -ForegroundColor Cyan
Write-Host "Pasta: $Root"

# Evita hibernar o PC enquanto o servidor roda (requer admin para permanente — aqui só sessão)
powercfg /change standby-timeout-ac 0 2>$null
powercfg /change hibernate-timeout-ac 0 2>$null
powercfg /change standby-timeout-dc 0 2>$null

Write-Host 'Build do painel...' -ForegroundColor Yellow
npm run build:painel
if ($LASTEXITCODE -ne 0) { throw 'Falha no build do painel' }

Write-Host 'Iniciando API (painel em / )...' -ForegroundColor Green
npm run start:prod -w @atendezap/api
