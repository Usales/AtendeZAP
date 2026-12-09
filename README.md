# AtendeZap

Painel **multi-empresa (multi-tenant)** para atendimento via WhatsApp: inbox estilo AppChat, pedidos, cardápio, automações (editor visual), campanhas, billing e suporte.

**Modelo de negócio atual:** serviço **gerenciado** — o operador sobe o servidor, cria a conta do cliente, cobra Pix e libera acesso. O cliente usa o painel no navegador. **Não** é SaaS self-serve com cartão e SLA de nuvem.

> **Para IAs / novos contribuidores:** leia primeiro as seções [Visão do sistema](#visão-do-sistema-para-humanos-e-ias), [Mapa do monorepo](#mapa-do-monorepo), [Núcleo de domínio](#núcleo-de-domínio) e [Fluxos críticos](#fluxos-críticos). Elas descrevem *como o código realmente funciona*, não só o pitch comercial.

---

## Índice

1. [Documentos complementares](#documentos-complementares)
2. [O que o produto faz](#o-que-o-produto-faz)
3. [Stack](#stack)
4. [Visão do sistema (para humanos e IAs)](#visão-do-sistema-para-humanos-e-ias)
5. [Mapa do monorepo](#mapa-do-monorepo)
6. [Papéis e isolamento multi-tenant](#papéis-e-isolamento-multi-tenant)
7. [Núcleo de domínio](#núcleo-de-domínio)
8. [Fluxos críticos](#fluxos-críticos)
9. [Inbox / Conversas (regras importantes)](#inbox--conversas-regras-importantes)
10. [Identidade WhatsApp (PN × LID)](#identidade-whatsapp-pn--lid)
11. [API — mapa de rotas](#api--mapa-de-rotas)
12. [Painel — mapa de telas](#painel--mapa-de-telas)
13. [Módulos da API (arquivo → responsabilidade)](#módulos-da-api-arquivo--responsabilidade)
14. [Modelo de dados (Prisma)](#modelo-de-dados-prisma)
15. [Pré-requisitos e setup](#pré-requisitos-e-setup)
16. [Variáveis de ambiente](#variáveis-de-ambiente)
17. [Desenvolvimento e produção local](#desenvolvimento-e-produção-local)
18. [Servidor 24h / go-live](#servidor-24h--go-live)
19. [Scripts operacionais](#scripts-operacionais)
20. [Dados no disco e backup](#dados-no-disco-e-backup)
21. [Segurança](#segurança)
22. [Testes](#testes)
23. [Convenções para mudanças no código](#convenções-para-mudanças-no-código)
24. [Modelo comercial](#modelo-comercial)
25. [Licença / propriedade](#licença--propriedade)

---

## Documentos complementares

| Doc | Para quê |
|-----|----------|
| [`docs/GOLIVE.md`](docs/GOLIVE.md) | Checklist para colocar cliente real no ar |
| [`docs/COMERCIAL.md`](docs/COMERCIAL.md) | Oferta, preço, SLA realista |
| [`SERVIDOR.md`](SERVIDOR.md) | PC 24h, túnel Cloudflare, energia |
| [`.env.example`](.env.example) | Modelo de variáveis (copiar para `.env`) |

---

## O que o produto faz

| Área | Capacidade |
|------|------------|
| **Inbox (AppChat)** | Conversas WhatsApp, takeover humano, transferência, tags, bloqueio, fixar, notas internas, grupos/canais/comunidades |
| **Pedidos** | Fluxo de pedido no WhatsApp + kanban no painel (status → mensagem automática) |
| **Catálogo / Loja** | Cardápio, bairros/taxa, horários, Pix, status (aberta/pausada/lotada) |
| **Automações** | Editor visual (estilo n8n) + runtime; blocos por fase; anexos |
| **Campanhas** | Broadcast com filtros e throttle anti-ban |
| **Dashboard** | Indicadores por fila / atendente |
| **Clientes** | Onboarding de empresas + billing (`pagoAte` / situação) — `super_admin` |
| **WhatsApp** | Conexão por **QR (Baileys)** — caminho principal; Cloud API (webhook Meta) existe como legado/fallback |
| **Conta oficial WA** | Contato sentinela `telefone=0` / nome `WhatsApp` — foto, selo verificado, subtítulo “Conta oficial do WhatsApp” |
| **Suporte** | Chat empresa ↔ operador; páginas legais + aceite Termos/Baileys no 1º login |

---

## Stack

| Camada | Tecnologia |
|--------|------------|
| Monorepo | npm workspaces (`apps/*`) |
| API | Node.js 20+, **Fastify**, TypeScript (`tsx` em prod/dev) |
| ORM / DB | **Prisma** + **SQLite** (`apps/api/prisma/dev.db`) — schema pronto para trocar para Postgres |
| WhatsApp | **Baileys** (`@whiskeysockets/baileys`) por empresa; sessões em `apps/api/sessions/` |
| Painel | **React** + **Vite** + React Router |
| Auth | Cookie `httpOnly` `az_session` (JWT assinado); **sem** token no `localStorage` |
| Tempo real | **SSE** `GET /api/events?empresaId=…` |
| Deploy típico | Um processo Node serve API + `apps/painel/dist` em `/`; Cloudflare Tunnel na frente |

---

## Visão do sistema (para humanos e IAs)

```
┌─────────────────┐     QR / sessão      ┌──────────────────────────────┐
│  WhatsApp       │◄────────────────────►│  Baileys manager             │
│  (celular)      │   msgs in/out        │  apps/api/src/baileys/       │
└─────────────────┘                      └──────────────┬───────────────┘
                                                        │
                                                        ▼
┌─────────────────┐   cookie + /api/*    ┌──────────────────────────────┐
│  Painel React   │◄────────────────────►│  Fastify (app.ts + panel/)   │
│  apps/painel    │   SSE events         │  FSM / automações / pedidos  │
└─────────────────┘                      │  billing gate                │
                                         └──────────────┬───────────────┘
                                                        │
                                                        ▼
                                         ┌──────────────────────────────┐
                                         │  SQLite (Prisma)             │
                                         │  Empresa → Cliente/Conversas │
                                         │  Mensagem, Pedido, Automacao │
                                         └──────────────────────────────┘
```

### Ciclo de vida de uma mensagem inbound

1. Baileys recebe o evento da sessão da **empresa**.
2. Resolve identidade do peer (**PN** canônico vs **LID** temporário) via `peer-identity.ts` / `mergePeerIdentity`.
3. Upsert `Cliente` + `Conversas`; grava `Mensagem` (`direcao=in`).
4. Atualiza preview da conversa (`conversa-preview.ts`).
5. Se **não** está em `atendimentoHumano` e billing permite comunicar → FSM / automação / order-flow responde.
6. Publica evento SSE → painel atualiza lista/bolhas.

### Ciclo de vida de uma mensagem outbound (painel)

1. Atendente chama `POST /api/conversas/:id/responder`.
2. `billing.ts` pode **bloquear** se a empresa estiver inadimplente / suspensa.
3. `whatsapp-client.ts` / Baileys envia; grava `Mensagem` (`direcao=out`).
4. Atualiza preview + SSE.

### Princípios de isolamento

- Quase toda query filtra por `empresaId`.
- `super_admin` escolhe a empresa ativa via header `X-Empresa-Id` (seletor no painel).
- Sessão Baileys é **por empresa** (pasta em `sessions/`).
- Contatos/conversas de uma empresa **nunca** devem vazar para outra.

---

## Mapa do monorepo

```
atendezap/
├── apps/
│   ├── api/                      # Backend
│   │   ├── prisma/
│   │   │   ├── schema.prisma     # Modelo de dados
│   │   │   ├── seed.ts           # Empresas/usuários demo
│   │   │   └── dev.db            # SQLite (NÃO versionar conteúdo sensível)
│   │   ├── src/
│   │   │   ├── index.ts          # Bootstrap
│   │   │   ├── app.ts            # HTTP, CORS, CSP, rate limit, estático painel
│   │   │   ├── config.ts         # Env tipado
│   │   │   ├── db.ts             # Prisma client
│   │   │   ├── panel/            # Auth + rotas do painel
│   │   │   │   ├── auth-plugin.ts
│   │   │   │   └── routes.ts     # Maior superfície HTTP do produto
│   │   │   ├── baileys/
│   │   │   │   ├── manager.ts    # Sessões, QR, send, grupos, fotos, history
│   │   │   │   └── history-sync.ts
│   │   │   ├── peer-identity.ts  # LID↔PN, nomes, conta oficial WA
│   │   │   ├── fsm.ts            # Máquina de estados do bot
│   │   │   ├── automacao-*.ts    # Fluxos JSON + runtime
│   │   │   ├── order-flow.ts     # Pedido pelo WhatsApp
│   │   │   ├── billing.ts        # Gate de cobrança
│   │   │   ├── events.ts         # SSE / publishEmpresa
│   │   │   └── …                 # ver seção Módulos
│   │   ├── sessions/             # Auth Baileys (NÃO versionar)
│   │   ├── uploads/              # Mídia/fotos (NÃO versionar)
│   │   ├── scripts/              # Utilitários one-shot (probes, etc.)
│   │   └── tests/                # node:test via tsx
│   └── painel/                   # Frontend
│       ├── public/               # Assets estáticos (ex.: whatsapp-oficial.svg)
│       ├── src/
│       │   ├── App.tsx           # Shell, rotas, rail, conta, aceite
│       │   ├── api.ts            # fetch + cookie + X-Empresa-Id + SSE
│       │   ├── pages/            # Uma tela por domínio
│       │   ├── components/       # WaFormattedText, EditableStoreTitle, …
│       │   ├── styles.css        # Design system do painel
│       │   └── ui-prefs.ts       # Preferências locais + sync
│       └── dist/                 # Build servido pela API em produção
├── scripts/                      # Windows: servidor, túnel, backup, autostart
├── docs/                         # Go-live e comercial
├── backups/                      # Snapshots locais (NÃO versionar)
├── .env.example
├── SERVIDOR.md
└── package.json                  # Workspaces + scripts raiz
```

---

## Papéis e isolamento multi-tenant

| Perfil | Escopo | Pode |
|--------|--------|------|
| `super_admin` | Todas as empresas | Criar/editar clientes (tenants), billing, empresas, suporte operador |
| `dono` | Uma `empresaId` | Operar loja, inbox, catálogo, automações; criar **atendentes** (não vira `super_admin`) |
| `atendente` | Uma `empresaId` | Inbox e operação limitada (vê próprias + fila sem dono) |

**Auth:**

- Login → cookie `az_session` (`httpOnly`, `SameSite=lax`, `Secure` em HTTPS).
- Middleware: `requireAuth` / `requireEmpresa`.
- SSE: cookie + `empresaId` na query (**sem** `?token=`).

**Header importante:** `X-Empresa-Id` — obrigatório para `super_admin` ao operar um tenant; o painel envia automaticamente via `api.ts`.

---

## Núcleo de domínio

### Empresa (tenant)

Unidade de isolamento. Tem WhatsApp próprio, config de loja, catálogo, conversas, usuários, automações, campanhas.

Campos de billing relevantes: `situacao` (`paga|teste|suspensa`), `pagoAte`, `trialFim`, `cicloDiaIni/Fim`, `disponivelDe/Ate`.  
`billing.resolveBilling()` deriva `podeComunicar` e situação efetiva (`devedor` incluso).

### Cliente (contato WhatsApp)

Peer 1:1 (ou grupo/canal tipado). Chave natural: `(empresaId, telefone)`.

- `telefone`: PN canônico quando conhecido; pode ser LID temporário.
- `waLid`: dígitos do `@lid` quando houver.
- `tipoContato`: `humano | grupo | canal | …`
- `salvo`: marcado no painel como contato salvo da agenda do negócio.
- `telefone === "0"` + nome `WhatsApp` → **conta oficial do WhatsApp** (UI especial).

### Conversas

Uma por `(empresaId, telefone)`. Estado operacional da inbox:

| Campo | Significado |
|-------|-------------|
| `atendimentoHumano` | Bot pausado; humano no comando |
| `atendenteId` | Dono atual da conversa |
| `pendentePainel` | Na fila aguardando |
| `naoLidas` | Badge |
| `escondidaPainel` | Fora da lista (fantasma / encerrada fantasma / filtro) |
| `fixada` | Pin no topo |
| `ultimaPreview*` | Linha da lista (texto, hora, direção, ticks) |
| `ultimaMsgClienteAt` | Última msg **do cliente** (janela 24h / “já falou”) |
| `estado` / `contextoJson` | FSM / pedido em andamento |

### Mensagem

Histórico append-only por empresa+telefone. `waMessageId` único por empresa. `payloadJson` pode carregar meta de mídia/remetente.

### Pedido

Kanban: `novo → preparo → saiu/pronto → entregue/cancelado`. Mudança de status pode disparar texto configurável no WhatsApp.

### Automação

`Automacao.fluxoJson` = grafo do editor. Runtime em `automacao-runtime.ts` + parsing em `automacao-fluxo.ts`.  
`BlocoAutomacao` = blocos por fase (legado / atalhos de fase).

---

## Fluxos críticos

### 1) Conectar WhatsApp

1. Painel `/whatsapp` → `POST /api/whatsapp/conectar`.
2. Baileys gera QR (`qrDataUrl`).
3. Celular escaneia → status `open`.
4. Sessão persiste em `apps/api/sessions/<empresaId>/`.
5. History sync / backfill de nomes/fotos pode rodar em background.

### 2) Bot atende

1. Inbound chega (Baileys).
2. Se conversa **não** está em humano e loja/billing ok → FSM / automação ativa.
3. Respostas via `wa-ui.ts` / `whatsapp-client.ts` / `blocks.ts`.
4. Pedidos usam `order-flow.ts` + `order-context.ts` + match de cardápio (`catalog-match.ts`).

### 3) Humano assume

1. `POST /api/conversas/:id/assumir` → `atendimentoHumano=true`, `atendenteId=…`.
2. Bot para de responder aquele telefone.
3. Transferir / devolver / encerrar alteram flags e podem mandar aviso de sistema.

### 4) Campanha

1. Cria `Campanha` (rascunho).
2. `POST /api/campanhas/:id/enviar` aplica filtro + throttle (intervalo 1-a-1, faixas por idade da conversa).
3. Respeita billing e janelas.

### 5) Billing bloqueia outbound

Qualquer envio (bot, painel, campanha) deve consultar `resolveBilling`. Se `podeComunicar=false`, não manda (motivo em snap).

---

## Inbox / Conversas (regras importantes)

A lista **não** é “tudo que o WhatsApp sincronizou”.

### O que aparece em Conversas

- **Grupos** e **canais** (tipados).
- Contatos **`salvo=true`**.
- DMs com **sinal de chat real**: `ultimaMsgClienteAt`, inbound, ou fila ativa (`atendimentoHumano` / `pendentePainel` / `naoLidas`).
- Conta oficial WhatsApp (`telefone=0`).

### O que some (fantasmas / órfãos)

- Stub de sync com preview vazio, `[text]`, ou só “Atendimento encerrado…”, **sem** o cliente ter falado.
- Agenda pessoal do aparelho **só com nome**, sem interação com o negócio.
- Stub **LID** quando já existe PN do mesmo `waLid` (dedupe + `mergePeerIdentity`).
- `escondidaPainel=true` (restore só reabre **`salvo=true`**, não “qualquer nome útil”).

Implementação: `isGhostDmRow` / `isOrphanAgendaDm` / dedupe LID em `panel/routes.ts`; self-check em `inbox-ghost-check.mjs`.

### Abas do AppChat

| Aba | Conteúdo |
|-----|----------|
| Conversas | DMs + grupos (filtros acima) |
| Atualizações | Canais / packs |
| Comunidades | Comunidades Baileys da sessão |

---

## Identidade WhatsApp (PN × LID)

O WhatsApp moderno usa **LID** (Linked ID) além do número de telefone (PN).

| Conceito | Exemplo | Comportamento no AtendeZap |
|----------|---------|----------------------------|
| PN | `5562…` | Identidade canônica da conversa |
| LID | 14–15+ dígitos não-E.164 | Temporário; `isLikelyLid()` |
| Merge | LID + PN mesmo peer | `mergePeerIdentity` funde cliente/conversa/msgs no PN |
| Conta oficial | `telefone=0`, nome `WhatsApp` | UI com foto `/whatsapp-oficial.svg`, selo, subtítulo |

**Bug clássico evitado:** dois itens na lista (mesmo nome) = PN + stub LID. A lista esconde o LID se o PN existe e agenda merge em background. `findClienteByLid` prioriza `telefone===lid` para não achar o PN primeiro e falhar o merge.

---

## API — mapa de rotas

Prefixo típico: `/api/*`. Auth por cookie. Tenant via usuário ou `X-Empresa-Id`.

### Auth / público

| Método | Rota | Notas |
|--------|------|-------|
| POST | `/api/auth/login` | Rate limit; seta cookie |
| POST | `/api/auth/logout` | |
| GET | `/api/auth/me` | Conta atual + prefs |
| GET | `/api/public/info` | Login: suporte, preço, etc. |
| GET | `/health` | Monitor |

### WhatsApp

| Método | Rota | Notas |
|--------|------|-------|
| GET | `/api/whatsapp` | Status / QR |
| POST | `/api/whatsapp/conectar` | Inicia QR |
| POST | `/api/whatsapp/desconectar` | |
| GET | `/api/whatsapp/comunidades` | |
| GET | `/api/whatsapp/chats/foto` | |

### Inbox

| Método | Rota | Notas |
|--------|------|-------|
| GET | `/api/conversas` | Lista filtrada + enrich |
| GET | `/api/conversas/:id` | Thread + msgs |
| POST | `/api/conversas/recarregar` | History pull |
| POST | `/api/conversas/:id/responder` | Envio painel |
| POST | `/api/conversas/:id/assumir\|transferir\|devolver\|encerrar` | |
| POST | `/api/conversas/:id/bloquear\|desbloquear\|fixar\|limpar` | |
| POST | `/api/conversas/encerrar-lote` | |
| PUT | `/api/conversas/:id/tags` | |
| GET/POST | `/api/conversas/:id/notas` | |
| GET | `/api/conversas/:id/membros` | Grupo |
| POST | `/api/conversas/:id/sair-grupo\|apagar-grupo` | |
| GET | `/api/events` | SSE |
| GET | `/api/mensagens/:id/media` | |

### Catálogo / pedidos / loja

| Área | Rotas principais |
|------|------------------|
| Config | `GET/PUT /api/config` |
| Cardápio | `/api/cardapio`, `/api/itens`, `/api/categorias`, `/api/bairros` |
| Pedidos | `GET /api/pedidos`, `PATCH …/status`, `…/lido` |
| Dashboard | `GET /api/dashboard` |

### Automações / campanhas / atalhos

| Área | Rotas |
|------|-------|
| Automações | CRUD `/api/automacoes`, clonar, anexos |
| Blocos | `/api/blocos`, instalar padrão, anexos |
| Campanhas | CRUD + `POST …/enviar` |
| Atalhos | `/api/atalhos` |

### Admin / billing / LGPD

| Método | Rota | Quem |
|--------|------|------|
| CRUD | `/api/clientes`, `/api/empresas` | super_admin |
| GET | `/api/mensalidade` | dono |
| GET | `/api/lgpd/export` | dono/super_admin |
| | `/api/suporte/*` | chat suporte |

---

## Painel — mapa de telas

| Rota | Página | Uso |
|------|--------|-----|
| `/login` | Login | Auth + info pública |
| `/` | Conversas | Inbox AppChat |
| `/dashboard` | Dashboard | Indicadores |
| `/pedidos` | Pedidos | Kanban |
| `/whatsapp` | WhatsApp | QR / status |
| `/config` | Config | Loja, horário, Pix |
| `/cardapio` | Cardápio | Catálogo |
| `/automacao` | Automações | Lista |
| `/automacao/:id/montar` | MontarAutomacao | Editor n8n |
| `/campanhas` | Campanhas | Broadcast |
| `/mensalidade` | Mensalidade | Pix / status |
| `/preferencias` | Preferências | UI prefs |
| `/clientes` | Clientes | Onboarding (super_admin) |
| `/empresas` | Empresas | Lista fina (super_admin) |
| `/suporte-chat` | Suporte | Chat com operador |
| `/termos` `/privacidade` `/dpa` `/aviso-whatsapp` | Legal | |
| `/suporte` | Suporte público | Contato |

No primeiro login: aceite **Termos** + **aviso Baileys** → `aceiteTermosAt` / `aceiteBaileysAt`.

Cliente HTTP do painel: `apps/painel/src/api.ts` (credentials include, `X-Empresa-Id`, `openEvents` SSE).

---

## Módulos da API (arquivo → responsabilidade)

| Arquivo | Responsabilidade |
|---------|------------------|
| `app.ts` | Fastify app: plugins, CORS, CSP, rate limit, static do painel, registra rotas |
| `config.ts` | Lê env; flags `ATENDEZAP_PROD`, dry-run, URLs |
| `db.ts` | Singleton Prisma |
| `panel/auth-plugin.ts` | Login/logout/me, hash senha, cookies, `requireAuth`/`requireEmpresa` |
| `panel/routes.ts` | Quase todas as rotas do produto + enrich da inbox |
| `baileys/manager.ts` | Sessões, QR, send, presence, grupos, fotos, history, comunidades |
| `baileys/history-sync.ts` | Constantes/tipos de HistorySync |
| `peer-identity.ts` | LID/PN, merge, nomes, conta oficial WA |
| `fsm.ts` | Máquina de estados do atendimento automático |
| `automacao-fluxo.ts` | Parse/grafo do fluxoJson |
| `automacao-runtime.ts` | Execução do fluxo no atendimento |
| `order-flow.ts` / `order-context.ts` | Pedido conversacional |
| `catalog-match.ts` | Match texto → item do cardápio |
| `blocks.ts` / `default-blocos.ts` | Blocos por fase + envio |
| `billing.ts` | Situação / `podeComunicar` |
| `whatsapp-client.ts` | Abstração send (Baileys / Cloud) |
| `wa-ui.ts` | Helpers de texto/botões/listas |
| `incoming.ts` | Tipos de mensagem inbound normalizada |
| `conversa-preview.ts` | Preview da lista |
| `events.ts` | Pub/sub SSE por empresa |
| `horario.ts` / `store-status.ts` | Aberto/fechado / pausada |
| `msg-media.ts` / `cliente-foto.ts` / `item-foto.ts` / `usuario-foto.ts` | Mídia e avatares |
| `tenant-cache.ts` | Cache de tenant por phoneNumberId (Cloud) |
| `webhook-process.ts` | Caminho Cloud API (legado) |
| `rate-limit.ts` | Limites |
| `crypto-sign.ts` | Assinatura webhook Meta |

Self-checks (sem framework): `*-check.mjs` / `*.selfcheck.ts` ao lado da lógica.

---

## Modelo de dados (Prisma)

Arquivo: `apps/api/prisma/schema.prisma` (SQLite hoje).

| Model | Papel |
|-------|-------|
| `Empresa` | Tenant + billing |
| `WhatsappConta` | Credenciais Cloud API (legado) / contadores |
| `UsuarioPainel` | Login, perfil, aceite, prefs, foto |
| `Cliente` | Contato WA |
| `Conversas` | Inbox state |
| `Mensagem` | Histórico |
| `NotaInterna` | Notas só painel |
| `Auditoria` | Trail de ações |
| `Campanha` | Broadcast |
| `BlocoAutomacao` | Blocos por fase |
| `Automacao` | Fluxo visual |
| `Atalho` | Respostas rápidas |
| `Configuracao` | Loja |
| `Categoria` / `Item` / `Adicional` / `Bairro` | Catálogo |
| `Pedido` / `PedidoItem` | Pedidos |
| `SuporteMsg` | Chat suporte |

Unicidades críticas: `(empresaId, telefone)` em Cliente e Conversas; `(empresaId, waMessageId)` em Mensagem.

---

## Pré-requisitos e setup

- **Node.js 20+**, npm 10+
- Windows 10/11 (scripts `.ps1`) ou Linux/macOS (npm igual; adapte túnel/autostart)
- (Produção) Cloudflare Tunnel + domínio; PC que não suspende

### Do zero

```powershell
git clone <URL_DO_REPO> atendezap
cd atendezap
copy .env.example .env
# edite .env (JWT_SECRET, senhas, etc.)
npm install

cd apps\api
npx prisma db push
npx tsx prisma/seed.ts
cd ..\..
```

**Seed:**

- Cria empresas demo (`don-salerno`, etc.) se necessário.
- Cria `admin@atendezap.local` e donos demo **só se não existirem**.
- **Não sobrescreve** senha existente.
- Em `ATENDEZAP_PROD=1` exige senha forte e não imprime senha no console.

Logins típicos (senha = `PAINEL_SENHA_INICIAL`):

- `admin@atendezap.local` — super_admin  
- `dono@donsalerno.local` — dono demo  

Troque senhas antes de cliente real.

---

## Variáveis de ambiente

Arquivo na **raiz**: `.env` (nunca commitar). Modelo: `.env.example`.

| Variável | Uso |
|----------|-----|
| `DATABASE_URL` | Prisma (`file:./dev.db` relativo ao `prisma/`) |
| `PORT` / `HOST` | HTTP (default `3000` / `0.0.0.0`) |
| `JWT_SECRET` | ≥32 chars; obrigatório forte em prod |
| `PAINEL_SENHA_INICIAL` | Só na criação do seed |
| `ATENDEZAP_PROD` | `1` endurece seed, HSTS, JWT |
| `NODE_ENV` | `development` / `production` |
| `PUBLIC_URL` | URL HTTPS pública |
| `ALLOWED_ORIGINS` | CORS (vírgula) |
| `ALLOW_TRYCLOUDFLARE` | `0` em produção |
| `WHATSAPP_DRY_RUN` | `false` para enviar de verdade |
| `SUPPORT_*` / `PRICE_LABEL` / `COMPANY_LEGAL_NAME` | Login / info pública |
| `PIX_*` | Mensalidade |
| `API_RATE_LIMIT_PER_MIN` | Rate limit geral |
| `DON_SALERNO_*` / `DEMO_*` | Bootstrap Cloud API (opcional) |

Gerar segredo (PowerShell):

```powershell
[Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }))
```

---

## Desenvolvimento e produção local

### Dev (dois processos)

```powershell
npm run dev           # API :3000 (tsx watch)
npm run dev:painel    # Vite :5173 (proxy /api → 3000)
```

- Health: http://127.0.0.1:3000/health  

### Produção local (um processo)

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\servidor.ps1
```

Define `ATENDEZAP_PROD=1`, builda o painel, sobe API servindo `dist` em http://0.0.0.0:3000.

### Comandos npm (raiz)

```powershell
npm run dev
npm run dev:painel
npm run build:painel
npm run start:server    # build painel + start:prod API
npm test
npm run db:push
npm run db:seed
```

---

## Servidor 24h / go-live

Resumo (detalhes em `docs/GOLIVE.md` e `SERVIDOR.md`):

1. PC sem suspensão na tomada  
2. `.env` de produção  
3. `scripts\servidor.ps1`  
4. Autostart: `scripts\instalar-autostart.ps1` (Admin)  
5. Túnel **nomeado** Cloudflare (`tunel-nomeado.ps1`) — não use trycloudflare com cliente pagante  
6. Backup diário + teste de restore  
7. Monitor `/health`  
8. Onboarding em **Clientes**  

---

## Scripts operacionais

| Script | Função |
|--------|--------|
| `servidor.ps1` | Build painel + API prod |
| `instalar-autostart.ps1` | Sobe no logon Windows |
| `tunel.ps1` | Túnel temporário trycloudflare |
| `tunel-nomeado.ps1` | Túnel com domínio fixo |
| `backup-all.ps1` | DB + `sessions/` + `uploads/` |
| `backup-db.ps1` | Só banco |
| `instalar-backup.ps1` | Agenda backup diário |
| `restore-backup.ps1` | Restaura stamp |
| `health-watch.ps1` | Monitor local `/health` |

---

## Dados no disco e backup

| Caminho | Conteúdo | Cuidado |
|---------|----------|--------|
| `apps/api/prisma/dev.db` | Banco | Backup diário |
| `apps/api/sessions/` | Sessões Baileys | = posse do número |
| `apps/api/uploads/` | Fotos/anexos | Backup |
| `backups/` | Snapshots | Preferir offsite |
| `.env` | Segredos | Nunca no git |

LGPD — export JSON (dono/super_admin):

```http
GET /api/lgpd/export
Cookie: az_session=…
X-Empresa-Id: <id>
```

---

## Segurança

**Baseline atual**

- Cookie `httpOnly` + `SameSite=lax` (+ `Secure` em HTTPS)
- `JWT_SECRET` forte com `ATENDEZAP_PROD=1`
- Rate limit login + `/api`
- CORS allowlist
- CSP / XFO / nosniff / HSTS em prod
- Uploads com limite; paths com `basename`
- Dono não escala para `super_admin`
- Logs redigem senha/token/cookie
- Aceite Baileys registrado por usuário

**Pendências conscientes:** MFA, encrypt-at-rest das sessões, Postgres gerenciado, Cloud API oficial como default, pagamento automático.

**Riscos de produto:** Baileys **não** é API oficial Meta — risco de limitação/ban. Número dedicado ao negócio; textos em `/aviso-whatsapp`.

---

## Testes

```powershell
npm test
```

Rodam via `tsx --test` em `apps/api/tests/`:

| Arquivo | Foco |
|---------|------|
| `peer-identity.test.ts` | LID→PN, telefone truncado, stub duplicado |
| `conversas-panel.test.ts` | Inbox / flags painel |
| `order-flow.test.ts` | Pedido |
| `horario.test.ts` | Horário loja |
| `quiz-preco.test.ts` | Quiz de preços |
| `history-sync.test.ts` | Sync histórico |
| `signature.test.ts` | Assinatura webhook |
| `webhook-flow.test.ts` | Cloud API (pode divergir do FSM atual) |
| `comando-direto.test.ts` | Nó comando direto |
| `pending-menu.test.ts` | Menu pendente |
| `jid-send.test.ts` | Envio JID |
| `usuario-foto.test.ts` | Foto usuário |

Self-checks leves: `inbox-ghost-check.mjs`, `wa-format-check.mjs`, `*-check.mjs` no `src/`.

---

## Convenções para mudanças no código

Orientações práticas (úteis para IAs e PRs):

1. **Entenda o fluxo ponta a ponta** antes de patchar sintoma (inbox ↔ Baileys ↔ Prisma).
2. **Multi-tenant:** toda query sensível filtra `empresaId`.
3. **Não inventar dependências** se stdlib / código existente resolve.
4. **Inbox:** não reabrir fantasmas por “ter nome”; não mostrar LID se PN existe; merge via `mergePeerIdentity`.
5. **Billing:** não contornar `podeComunicar` em novos envios.
6. **Baileys:** sessões e uploads fora do git; cuidado com ban (throttle em campanhas).
7. **UI:** preferir padrões já em `Conversas.tsx` / `styles.css`; assets públicos em `painel/public`.
8. **Teste o caminho crítico:** `npm test` + self-check do módulo tocado.
9. **Não commitar** `.env`, `sessions/`, `uploads/`, `backups/`, `*.db` com dados reais.
10. Comentários `ponytail:` marcam atalho consciente + teto + upgrade path.

---

## Modelo comercial

1. Sobe **1 servidor** (ou poucos) com domínio fixo.  
2. Cria cliente em **Clientes** + usuário dono + `pagoAte`.  
3. Envia credenciais por canal seguro.  
4. Cliente escaneia QR com **número dedicado**.  
5. Cobra Pix; atraso → gate corta envio.  

Promessa honesta: Baileys não é oficial; SLA best-effort em máquina dedicada. Revise `/termos` e `docs/COMERCIAL.md` com advogado.

---

## Licença / propriedade

Repositório privado do produto AtendeZap.  
**Não publique** `.env`, `sessions/`, `uploads/` nem backups com dados de clientes.
