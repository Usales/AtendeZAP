# AtendeZap no seu PC (24h + internet)

Clientes acessam só pelo **navegador**. Dados ficam no SQLite deste PC (`apps/api/prisma/dev.db`). A internet entra via **Cloudflare Tunnel** (sem abrir porta no modem).

## 1) Subir o servidor local

```powershell
cd c:\Users\gabri\Desktop\Desenvolvimento\atendezap
powershell -ExecutionPolicy Bypass -File .\scripts\servidor.ps1
```

Painel + API: `http://127.0.0.1:3000` (e na LAN pelo IP do PC).

## 2) Expor na internet (rápido)

Em **outro** terminal, com o servidor já rodando:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\tunel.ps1
```

Copie a URL `https://….trycloudflare.com` e abra no celular (4G).  
Essa URL **muda** cada vez que reinicia o túnel.

## 3) URL fixa (recomendado)

1. Conta gratuita em [dash.cloudflare.com](https://dash.cloudflare.com)
2. Instale: `winget install Cloudflare.cloudflared`
3. Login e túnel nomeado:

```powershell
cloudflared tunnel login
cloudflared tunnel create atendezap
cloudflared tunnel route dns atendezap painel.SEUDOMINIO.com
```

Crie `%USERPROFILE%\.cloudflared\config.yml`:

```yaml
tunnel: atendezap
credentials-file: C:\Users\SEU_USUARIO\.cloudflared\UUID.json

ingress:
  - hostname: painel.SEUDOMINIO.com
    service: http://127.0.0.1:3000
  - service: http_status:404
```

Rode: `cloudflared tunnel run atendezap`  
Instale como serviço Windows: `cloudflared service install` (depois de ter o config).

## 4) PC ligado 24h

- Configurações → Sistema → Energia → **Nunca** suspender (na tomada)
- Autostart do app: rode `scripts\instalar-autostart.ps1` **como Administrador**
- Deixe o túnel (passo 2 ou 3) também sempre aberto / como serviço

## 5) Segurança

- `JWT_SECRET` e `PAINEL_SENHA_INICIAL` já devem estar fortes no `.env` (rode `npx tsx prisma/seed.ts` após mudar a senha)
- Sessão: cookie `httpOnly` + JWT 12h + logout por ociosidade no painel
- Backup do banco: `powershell -File .\scripts\backup-db.ps1`
- Não compartilhe a URL trycloudflare com quem não deve entrar no painel
- Ainda pendente de infra: URL fixa (Cloudflare nomeado), PC sem suspender, MFA, e-mail de reset
