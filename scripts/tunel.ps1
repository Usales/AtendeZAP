# AtendeZap — túnel público (Cloudflare) apontando para http://127.0.0.1:3000
# 1ª vez: instale cloudflared (winget install Cloudflare.cloudflared)
# URL temporária: este script
# URL fixa: veja SERVIDOR.md (tunnel nomeado)
$ErrorActionPreference = 'Stop'

$cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cloudflared) {
  Write-Host 'cloudflared não encontrado. Instalando via winget...' -ForegroundColor Yellow
  winget install --id Cloudflare.cloudflared -e --accept-package-agreements --accept-source-agreements
  $env:Path = [System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
    [System.Environment]::GetEnvironmentVariable('Path', 'User')
  $cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
  if (-not $cloudflared) { throw 'Instale cloudflared e reabra o terminal.' }
}

Write-Host 'Túnel rápido Cloudflare → http://127.0.0.1:3000' -ForegroundColor Cyan
Write-Host 'Deixe este terminal aberto. A URL https://….trycloudflare.com aparece abaixo.' -ForegroundColor Yellow
Write-Host 'Com a API rodando (scripts\servidor.ps1), abra essa URL no celular/fora da rede.' -ForegroundColor Yellow
cloudflared tunnel --url http://127.0.0.1:3000
