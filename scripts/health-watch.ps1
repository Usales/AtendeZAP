# Monitor simples de /health — alerta no console (e opcional webhook)
# Use UptimeRobot apontando para https://SEU_DOMINIO/health em produção.
param(
  [string]$Url = 'http://127.0.0.1:3000/health',
  [int]$IntervalSec = 60,
  [string]$WebhookUrl = ''
)
$ErrorActionPreference = 'Continue'
Write-Host "Monitorando $Url a cada ${IntervalSec}s" -ForegroundColor Cyan
while ($true) {
  try {
    $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 10
    if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode)" }
    Write-Host ("{0:HH:mm:ss} OK" -f (Get-Date)) -ForegroundColor Green
  } catch {
    Write-Host ("{0:HH:mm:ss} FALHA: {1}" -f (Get-Date), $_.Exception.Message) -ForegroundColor Red
    if ($WebhookUrl) {
      try {
        Invoke-RestMethod -Method Post -Uri $WebhookUrl -ContentType 'application/json' -Body (@{ text = "AtendeZap DOWN: $Url" } | ConvertTo-Json)
      } catch { }
    }
  }
  Start-Sleep -Seconds $IntervalSec
}
