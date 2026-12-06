# Agenda o AtendeZap para iniciar no logon do Windows (Task Scheduler).
# Execute como Administrador uma vez.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$TaskName = 'AtendeZap-Servidor'
$Script = Join-Path $PSScriptRoot 'servidor.ps1'

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host "Tarefa '$TaskName' criada: sobe o servidor no logon." -ForegroundColor Green
Write-Host 'Lembrete: desligue suspensão do Windows (Configurações → Sistema → Energia).' -ForegroundColor Yellow
Write-Host "Para o túnel 24h, rode scripts\tunel.ps1 (ou tunnel nomeado — SERVIDOR.md) também no logon." -ForegroundColor Yellow
