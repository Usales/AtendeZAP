# Go-live AtendeZap — serviço gerenciado (amanhã)

Modelo: **você** cria a conta do cliente, cobra Pix, marca `pagoAte`. Cliente usa o painel.  
Não é SaaS self-serve / cartão / SLA 99,9%.

## Checklist técnico (obrigatório)

1. `.env` com `JWT_SECRET` ≥32 chars, `PAINEL_SENHA_INICIAL` forte, `ATENDEZAP_PROD=1` no servidor 24h
2. `PUBLIC_URL` + `ALLOWED_ORIGINS` = domínio fixo HTTPS
3. `ALLOW_TRYCLOUDFLARE=0` em produção
4. Túnel **nomeado** (`scripts\tunel-nomeado.ps1`) — não use trycloudflare para cliente
5. Autostart API: `scripts\instalar-autostart.ps1` (Admin)
6. Backup diário: `scripts\instalar-backup.ps1` + rode `backup-all.ps1` 1× (usa `VACUUM INTO`) e teste `restore-backup.ps1` **com a API parada** (`-StopApi` se precisar)
7. Monitor: UptimeRobot → `https://SEU_DOMINIO/health` (JSON: `ok` + `db`; `whatsapp.open`) ou `health-watch.ps1`
8. PC: nunca suspender na tomada; após reboot → API sobe → reconectar WhatsApp no painel

## Onboarding de 1 cliente

1. Super admin → **Clientes** → cria empresa + dono + `pagoAte` / situação
2. Envia e-mail/senha por canal seguro (não WhatsApp público)
3. Cliente aceita Termos + aviso Baileys no primeiro acesso
4. Cliente → **Conexão** → escaneia QR (número dedicado)
5. Você confirma envio de mensagem de teste

WhatsApp: go-live é **Baileys (QR)**. Deixe `CLOUD_API_ENABLED=0` (padrão). Só ligue `=1` se for usar webhook/envio Graph (legado).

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
| Dados corrompidos | Pare a API → `restore-backup.ps1 -Stamp …` (ou `-StopApi`) → subir de novo |
| Cliente inadimplente | Situação / `pagoAte` (bloqueia outbound) |

## Auth / contas (operação)

- **Sem MFA** por enquanto — contas = e-mail + senha + cookie `httpOnly`.
- **Reset de senha:** dono/super_admin via `POST /api/usuarios/:id/reset-senha` (`senhaNova`); usuário logado troca a própria em Configuração (senha atual obrigatória). Sem “esqueci minha senha” por e-mail.
- Entregue senha inicial por canal seguro; force troca no primeiro acesso quando possível.

## O que NÃO prometer ainda

- WhatsApp Cloud API oficial Meta
- Uptime 99,9% / multi-região
- Cadastro self-serve + cartão
- MFA / 2FA
- Reset de senha self-serve por e-mail
