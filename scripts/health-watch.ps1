# Monitor de /health — exige ok=true e db=ok; alerta se WA open=0 com sessions>0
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
    $j = $r.Content | ConvertFrom-Json
    if (-not $j.ok) { throw "ok=false db=$($j.db)" }
    if ($j.db -and $j.db -ne 'ok') { throw "db=$($j.db)" }
    $waNote = ''
    if ($j.whatsapp) {
      $waNote = " wa open=$($j.whatsapp.open)/$($j.whatsapp.sessions)"
      if ($j.whatsapp.sessions -gt 0 -and $j.whatsapp.open -eq 0) {
        Write-Host ("{0:HH:mm:ss} DEGRADADO: DB ok, nenhuma sessão WA open{1}" -f (Get-Date), $waNote) -ForegroundColor Yellow
      } else {
        Write-Host ("{0:HH:mm:ss} OK{1}" -f (Get-Date), $waNote) -ForegroundColor Green
      }
    } else {
      Write-Host ("{0:HH:mm:ss} OK" -f (Get-Date)) -ForegroundColor Green
    }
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
