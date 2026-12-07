# Túnel Cloudflare NOMEADO (URL fixa). Requer config em %USERPROFILE%\.cloudflared\config.yml
# Guia: docs\GOLIVE.md e SERVIDOR.md
$ErrorActionPreference = 'Stop'
$cfg = Join-Path $env:USERPROFILE '.cloudflared\config.yml'
if (-not (Test-Path $cfg)) {
  Write-Host 'Config não encontrada:' $cfg -ForegroundColor Red
  Write-Host '1) cloudflared tunnel login'
  Write-Host '2) cloudflared tunnel create atendezap'
  Write-Host '3) cloudflared tunnel route dns atendezap painel.SEUDOMINIO.com'
  Write-Host '4) Crie config.yml (modelo em SERVIDOR.md)'
  throw 'Configure o túnel nomeado antes.'
}
$cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cloudflared) { throw 'Instale cloudflared (winget install Cloudflare.cloudflared)' }

Write-Host 'Subindo túnel nomeado (URL fixa do config.yml)…' -ForegroundColor Cyan
cloudflared tunnel run
