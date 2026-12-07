# AtendeZap

Painel multi-empresa para **atendimento WhatsApp**, pedidos, catálogo, automações e campanhas.

Modelo de venda atual: **serviço gerenciado** — você opera o servidor, cria a conta do cliente, cobra Pix e libera o acesso. O cliente usa o painel no navegador. Ainda **não** é SaaS self-serve com cartão e SLA de nuvem.

Documentos complementares:

| Doc | Para quê |
|------|----------|
| [`docs/GOLIVE.md`](docs/GOLIVE.md) | Checklist para colocar cliente real no ar |
| [`docs/COMERCIAL.md`](docs/COMERCIAL.md) | Oferta, preço, SLA realista |
| [`SERVIDOR.md`](SERVIDOR.md) | PC 24h, túnel Cloudflare, energia |

---

## O que o produto faz

- **Inbox (AppChat):** conversas WhatsApp, takeover humano, transferência, tags, bloqueio
- **Pedidos:** fluxo de pedido no WhatsApp + painel de status
- **Catálogo / Loja:** cardápio, bairros, horários, Pix, status da loja
- **Fluxos / Automações:** editor visual estilo n8n + runtime no atendimento
- **Campanhas:** broadcast (respeitando billing)
- **Painel:** indicadores por atendente
- **Clientes (super_admin):** onboarding de empresas, cobrança (`pagoAte` / situação)
- **Conexão WhatsApp:** QR via **Baileys** (protocolo não oficial — risco de limitação/ban)

Há também caminho de **WhatsApp Cloud API** (webhook Meta) no código, usado como fallback/legado. No dia a dia do serviço gerenciado, o caminho principal é **Baileys + QR**.

---

## Como está organizado (monorepo)

```
atendezap/
├── apps/
│   ├── api/                 # Backend Fastify + Prisma + Baileys
│   │   ├── prisma/          # schema.prisma, seed, SQLite (dev.db)
│   │   ├── src/
│   │   │   ├── panel/       # Rotas do painel + auth (cookie)
│   │   │   ├── baileys/     # Sessões WhatsApp por empresa
│   │   │   ├── app.ts       # HTTP, CORS, CSP, rate limit, estático
│   │   │   ├── billing.ts   # Gate de cobrança (bloqueia outbound)
│   │   │   ├── fsm.ts       # Máquina de estados do bot
│   │   │   ├── automacao-*  # Fluxos JSON + runtime
│   │   │   └── ...
│   │   ├── sessions/        # Auth Baileys (NÃO versionar)
│   │   ├── uploads/         # Fotos/anexos (NÃO versionar)
│   │   └── tests/
│   └── painel/              # Frontend React + Vite
│       ├── src/pages/       # Telas (Inbox, Loja, Fluxos, etc.)
│       ├── src/App.tsx      # Shell, rotas, conta, aceite legal
│       └── dist/            # Build servido pela API em produção
├── scripts/                 # Windows: servidor, túnel, backup, autostart
├── docs/                    # Go-live e comercial
├── backups/                 # Cópias locais (NÃO versionar)
├── .env.example             # Modelo de variáveis
└── package.json             # Workspaces npm
```

### Papéis

| Perfil | Pode |
|--------|------|
| `super_admin` | Ver todas as empresas, criar clientes, billing, empresas |
| `dono` | Operar a própria empresa; criar **atendentes** (não cria super_admin) |
| `atendente` | Inbox e operação limitada |

Isolamento: quase tudo filtra por `empresaId`. `super_admin` escolhe a empresa via header/`X-Empresa-Id` (seletor no painel).

---

## Como o sistema funciona (visão rápida)

```
Cliente WhatsApp
      │
      ▼
 Baileys (QR) ──► API (Fastify) ──► SQLite (Prisma)
      │                │
      │                ├── FSM / automações / pedidos
      │                ├── billing (pode bloquear envio)
      │                └── SSE → painel (inbox ao vivo)
      │
      └── Painel (React) na mesma origem HTTPS
```

1. **Auth:** login grava cookie `httpOnly` (`az_session`). Sem JWT no `localStorage`. SSE usa cookie + `empresaId` na query (sem `?token=`).
2. **Multi-tenant:** cada empresa tem WhatsApp, config, catálogo, conversas, usuários.
3. **Billing:** `pagoAte` / situação em `Empresa`. `billing.ts` bloqueia outbound se inadimplente.
4. **Bot:** mensagens entram → FSM / blocos / automações → respostas (texto, mídia, cardápio…).
5. **Humano:** atendente assume a conversa no painel; bot pausa para aquele contato.
6. **Produção local:** `npm run build:painel` + API serve `apps/painel/dist` em `/`.

---

## Pré-requisitos

- Windows 10/11 (scripts `.ps1` prontos) ou Linux/macOS (mesmos comandos npm; adapte túnel/autostart)
- **Node.js 20+**
- npm 10+
- (Produção) Cloudflare Tunnel + domínio
- (Produção) PC/servidor que não suspende

---

## Setup em máquina nova (do zero)

### 1) Clonar e instalar

```powershell
cd C:\caminho\desejado
git clone <URL_DO_REPO> atendezap
cd atendezap
copy .env.example .env
npm install
```

### 2) Configurar `.env` (obrigatório)

Edite `.env` na raiz (nunca commite esse arquivo):

| Variável | Importância |
|----------|-------------|
| `JWT_SECRET` | ≥32 caracteres aleatórios |
| `PAINEL_SENHA_INICIAL` | Senha dos usuários criados no **primeiro** seed |
| `WHATSAPP_DRY_RUN` | `false` para enviar de verdade (Baileys) |
| `ATENDEZAP_PROD` | `1` no servidor de clientes |
| `PUBLIC_URL` | `https://painel.seudominio.com` |
| `ALLOWED_ORIGINS` | Mesma URL (CORS) |
| `ALLOW_TRYCLOUDFLARE` | `0` em produção |
| `SUPPORT_WHATSAPP` | Número do seu suporte |
| `SUPPORT_HOURS` / `PRICE_LABEL` | Texto no login / info pública |
| `COMPANY_LEGAL_NAME` | Razão social nos textos |

Gerar segredo (PowerShell):

```powershell
[Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }))
```

### 3) Banco e seed

```powershell
cd apps\api
npx prisma db push
npx tsx prisma/seed.ts
cd ..\..
```

O seed:

- Cria empresas demo (`don-salerno`, `empresa-demo`)
- Cria `admin@atendezap.local` e `dono@donsalerno.local` **só se ainda não existirem**
- **Não sobrescreve** senha de quem já existe
- Em produção (`ATENDEZAP_PROD=1`) exige senha forte e **não imprime** a senha no console

Logins iniciais (senha = `PAINEL_SENHA_INICIAL` do seu `.env`):

- `admin@atendezap.local` — super admin  
- `dono@donsalerno.local` — dono da pizzaria demo  

**Troque essas senhas** antes de dar acesso a qualquer cliente.

### 4) Subir em desenvolvimento

Terminal 1 — API:

```powershell
npm run dev
```

Terminal 2 — painel (hot reload):

```powershell
npm run dev:painel
```

- API: http://127.0.0.1:3000  
- Painel Vite: http://127.0.0.1:5173 (proxy `/api` → 3000)  
- Health: http://127.0.0.1:3000/health  

### 5) Subir em “produção local” (um processo)

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\servidor.ps1
```

Isso define `ATENDEZAP_PROD=1`, builda o painel e sobe a API servindo o frontend em http://0.0.0.0:3000.

---

## Colocar no ar para clientes (servidor dedicado)

Ordem recomendada (detalhes em `docs/GOLIVE.md` e `SERVIDOR.md`):

1. **PC 24h** — desligar suspensão na tomada  
2. **`.env` de produção** — `ATENDEZAP_PROD=1`, `ALLOW_TRYCLOUDFLARE=0`, domínio, suporte  
3. **`scripts\servidor.ps1`** — sobe API+painel  
4. **Autostart** (Admin): `scripts\instalar-autostart.ps1`  
5. **Túnel nomeado Cloudflare** (URL fixa):  
   - `cloudflared tunnel login`  
   - criar túnel + DNS `painel.seudominio.com`  
   - config em `%USERPROFILE%\.cloudflared\config.yml`  
   - `scripts\tunel-nomeado.ps1` (ou serviço Windows do cloudflared)  
6. **Backup diário** (Admin): `scripts\instalar-backup.ps1`  
7. **Testar restore 1×:** `scripts\restore-backup.ps1 -Stamp <pasta>`  
8. **Monitor:** UptimeRobot → `https://painel.seudominio.com/health`  
9. Onboarding do cliente via painel **Clientes** (super admin)

> Túnel rápido (`scripts\tunel.ps1` / trycloudflare) é só para teste. A URL muda e não deve ir para cliente pagante.

---

## Scripts operacionais (`scripts/`)

| Script | Função |
|--------|--------|
| `servidor.ps1` | Build painel + API produção |
| `instalar-autostart.ps1` | Sobe no logon do Windows |
| `tunel.ps1` | Túnel temporário (dev) |
| `tunel-nomeado.ps1` | Túnel com domínio fixo |
| `backup-all.ps1` | Copia DB + `sessions/` + `uploads/` |
| `instalar-backup.ps1` | Agenda backup diário 03:15 |
| `restore-backup.ps1` | Restaura um stamp de backup |
| `health-watch.ps1` | Monitor local de `/health` |

---

## Painel — mapa de telas

| Rota | Uso |
|------|-----|
| `/` | Inbox |
| `/dashboard` | Indicadores |
| `/pedidos` | Pedidos |
| `/whatsapp` | QR / status da conexão |
| `/config` | Loja (horário, Pix, status) |
| `/cardapio` | Catálogo |
| `/automacao` | Lista de fluxos |
| `/automacao/:id/montar` | Editor n8n (Voltar / Cancelar desfaz / Salvar) |
| `/campanhas` | Broadcasts |
| `/clientes` | Onboarding + billing (super_admin) |
| `/empresas` | Lista fina de empresas (super_admin) |
| `/termos` `/privacidade` `/dpa` `/aviso-whatsapp` | Legal |
| `/suporte` | Canal de suporte |

No primeiro login o usuário precisa aceitar **Termos** + **aviso Baileys** (gravado em `aceiteTermosAt` / `aceiteBaileysAt`).

---

## Dados importantes no disco

| Caminho | Conteúdo | Cuidado |
|---------|----------|--------|
| `apps/api/prisma/dev.db` | Banco SQLite | Backup diário |
| `apps/api/sessions/` | Sessões WhatsApp (Baileys) | = posse do número; backup + acesso restrito |
| `apps/api/uploads/` | Fotos e anexos | Backup |
| `backups/` | Snapshots | Preferir cópia offsite |
| `.env` | Segredos | Nunca no git |

LGPD — export JSON da empresa (dono/super_admin):

```http
GET /api/lgpd/export
Cookie: az_session=…
X-Empresa-Id: <id>
```

---

## Comandos úteis

```powershell
npm run dev              # API (tsx watch)
npm run dev:painel       # Vite
npm run build:painel     # Só frontend
npm run start:server     # Build painel + API prod
npm test                 # Testes da API
npm run db:push          # Aplica schema Prisma
npm run db:seed          # Seed (não reseta senhas existentes)
```

---

## Segurança (baseline atual)

- Cookie de sessão `httpOnly` + `SameSite=lax` (+ `Secure` em HTTPS)
- `JWT_SECRET` obrigatório forte quando `ATENDEZAP_PROD=1`
- Rate limit de login + rate limit geral `/api`
- CORS allowlist (localhost, domínio, trycloudflare opcional)
- Headers CSP / XFO / nosniff / HSTS em prod
- Uploads com limite de tamanho; paths com `basename`
- Dono não escala para `super_admin`
- Logs redigem senha/token/cookie

Pendências conscientes (pós-lançamento): MFA, encrypt-at-rest das sessões, Postgres gerenciado, Cloud API oficial, pagamento automático.

---

## Modelo para vender o serviço

1. Você sobe **1 servidor** (ou poucos) com domínio fixo  
2. Cria o cliente em **Clientes** + usuário dono + `pagoAte`  
3. Envia credenciais por canal seguro  
4. Cliente escaneia QR com **número dedicado** ao negócio  
5. Cobra Pix; se atrasar, o gate de billing corta envio  

Prometa com honestidade: Baileys não é oficial Meta; SLA é best-effort em máquina dedicada. Textos em `/termos` e `docs/COMERCIAL.md` — revise com advogado.

---

## Testes

```powershell
npm test
```

Cobrem assinatura de webhook, fluxos de pedido/conversa, horário, foto de usuário, etc.  
Alguns testes de webhook Cloud API podem falhar se o FSM/demo divergiu do cenário antigo — o caminho Baileys + painel é o foco operacional.

---

## Licença / propriedade

Repositório privado do produto AtendeZap. Não publique `.env`, `sessions/`, `uploads/` nem backups com dados de clientes.
