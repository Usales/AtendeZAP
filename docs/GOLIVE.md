# Go-live AtendeZap — serviço gerenciado (amanhã)

Modelo: **você** cria a conta do cliente, cobra Pix, marca `pagoAte`. Cliente usa o painel.  
Não é SaaS self-serve / cartão / SLA 99,9%.

## Checklist técnico (obrigatório)

1. `.env` com `JWT_SECRET` ≥32 chars, `PAINEL_SENHA_INICIAL` forte, `ATENDEZAP_PROD=1` no servidor 24h
2. `PUBLIC_URL` + `ALLOWED_ORIGINS` = domínio fixo HTTPS
3. `ALLOW_TRYCLOUDFLARE=0` em produção
4. Túnel **nomeado** (`scripts\tunel-nomeado.ps1`) — não use trycloudflare para cliente
5. Autostart API: `scripts\instalar-autostart.ps1` (Admin)
6. Backup diário: `scripts\instalar-backup.ps1` + rode `backup-all.ps1` 1× e teste `restore-backup.ps1`
7. Monitor: UptimeRobot → `https://SEU_DOMINIO/health` (ou `health-watch.ps1`)
8. PC: nunca suspender na tomada; após reboot → API sobe → reconectar WhatsApp no painel

## Onboarding de 1 cliente

1. Super admin → **Clientes** → cria empresa + dono + `pagoAte` / situação
2. Envia e-mail/senha por canal seguro (não WhatsApp público)
3. Cliente aceita Termos + aviso Baileys no primeiro acesso
4. Cliente → **Conexão** → escaneia QR (número dedicado)
5. Você confirma envio de mensagem de teste

## Comercial / jurídico

- Páginas no painel: `/termos` `/privacidade` `/dpa` `/aviso-whatsapp`
- Modelos editáveis — revise com advogado
- Cobrança: Pix; atualize `pagoAte` no painel
- Aceite Baileys é registrado no usuário (`aceiteBaileysAt`)

## LGPD

- Export: `GET /api/lgpd/export` (dono/super_admin, com empresa selecionada)
- Exclusão: processo manual via suporte (apagar empresa / dados sob pedido)

## Runbook rápido

| Problema | Ação |
|----------|------|
| Painel fora | Ver Task Scheduler / `servidor.ps1`; `/health` |
| Túnel caiu | `tunel-nomeado.ps1` ou serviço cloudflared |
| WhatsApp desconectado | Painel → Conexão → novo QR |
| Dados corrompidos | `restore-backup.ps1 -Stamp …` + reiniciar API |
| Cliente inadimplente | Situação / `pagoAte` (bloqueia outbound) |

## O que NÃO prometer ainda

- WhatsApp Cloud API oficial Meta
- Uptime 99,9% / multi-região
- Cadastro self-serve + cartão
- MFA / reset de senha por e-mail
