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

Write-Host 'Túnel RÁPIDO (URL muda a cada restart) → http://127.0.0.1:3000' -ForegroundColor Cyan
Write-Host 'NÃO use trycloudflare com cliente pagante. Para URL fixa: scripts\tunel-nomeado.ps1' -ForegroundColor Red
Write-Host 'Deixe este terminal aberto. A URL https://….trycloudflare.com aparece abaixo.' -ForegroundColor Yellow
cloudflared tunnel --url http://127.0.0.1:3000
