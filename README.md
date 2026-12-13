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
| [`docs/POSTGRES.md`](docs/POSTGRES.md) | Troca SQLite → PostgreSQL |
| [`SERVIDOR.md`](SERVIDOR.md) | PC 24h, túnel Cloudflare, energia |
| [`.env.example`](.env.example) | Modelo de variáveis (copiar para `.env`) |
| Manual ops (site estático) | Pasta irmã `../atendezap-ops-manual` — comandos copy-paste + checks de integridade |

---

## O que o produto faz

| Área | Capacidade |
|------|------------|
| **Inbox (AppChat)** | Conversas WhatsApp, takeover, transferência, tags, bloqueio, fixar, notas; ações estilo WA (responder/quote, editar, reagir, encaminhar, multi-select, apagar WA/painel) |
| **Pedidos** | Fluxo de pedido no WhatsApp (quiz smart + FSM clássico) + kanban no painel (status → mensagem automática); alerta sonoro configurável |
| **Catálogo / Loja** | Cardápio, bairros/taxa, horários, Pix, status (aberta/pausada/lotada) |
| **Automações** | Editor visual (estilo n8n) + runtime; blocos por fase; anexos |
| **Campanhas** | Broadcast com filtros e throttle anti-ban |
| **Dashboard** | Indicadores por fila / atendente |
| **Clientes** | Onboarding de empresas + billing (`pagoAte` / situação) — `super_admin` |
| **WhatsApp** | Conexão por **QR (Baileys)** — go-live padrão; Cloud API (Graph) **opt-in** via `CLOUD_API_ENABLED=1` |
| **Conta oficial WA** | Contato sentinela `telefone=0` / nome `WhatsApp` — foto, selo verificado, subtítulo “Conta oficial do WhatsApp” |
| **Suporte** | Chat empresa ↔ operador; páginas legais + aceite Termos/Baileys no 1º login |

---

## Stack

| Camada | Tecnologia |
|--------|------------|
| Monorepo | npm workspaces (`apps/*`) |
| API | Node.js 20+, **Fastify**, TypeScript (`tsx` só em **dev**; prod = `node dist/index.js`) |
| ORM / DB | **Prisma** + **SQLite** (`apps/api/prisma/dev.db`) — WAL; guia Postgres em `docs/POSTGRES.md` |
| WhatsApp | **Baileys** por empresa; sessões **encrypt-at-rest** em `apps/api/sessions/` |
| Validação | **zod** nas bordas quentes (ações de mensagem, prefsJson, …) |
| Painel | **React** + **Vite** + React Router; CSS particionado (`styles/*.css` via `@import`) |
| Auth | Cookie `httpOnly` `az_session`; Bearer **só em DEV**; sem JWT no `localStorage` |
| Tempo real | **SSE** `GET /api/events?empresaId=…` (rate-limited; reconecta com backoff) |
| Segredos | Tokens WA + auth state Baileys cifrados (chave deriva de `JWT_SECRET`) |
| Deploy típico | `npm run build` → `start:prod`; Cloudflare Tunnel na frente |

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
│   │   │   │   ├── routes.ts     # Orquestrador fino
│   │   │   │   ├── routes/       # Rotas por domínio (conversas, mensagens, …)
│   │   │   │   ├── schemas/      # zod (msg-actions, ui-prefs, …)
│   │   │   │   ├── conversa-dto.ts / conversa-actions.ts / pedido-textos.ts
│   │   │   ├── baileys/
│   │   │   │   ├── manager.ts    # Barrel (reexporta API pública)
│   │   │   │   ├── session-*.ts / outbound.ts / inbound-message.ts / …
│   │   │   │   └── encrypted-auth-state.ts
│   │   │   ├── peer-identity.ts  # LID↔PN, nomes, conta oficial WA
│   │   │   ├── fsm.ts            # Máquina de estados do bot
│   │   │   ├── automacao-*.ts    # Fluxos JSON + runtime
│   │   │   ├── order-flow.ts     # Router pedido
│   │   │   ├── order-quiz.ts / order-classic.ts
│   │   │   ├── campanha-envio.ts # Fila durable + resume no boot
│   │   │   ├── secret-box.ts     # AES-GCM (tokens WA)
│   │   │   ├── billing.ts        # Gate de cobrança (fuso SP)
│   │   │   ├── events.ts         # SSE / publishEmpresa
│   │   │   └── …                 # ver seção Módulos
│   │   ├── sessions/             # Auth Baileys cifrado (NÃO versionar)
│   │   ├── uploads/              # Mídia/fotos (NÃO versionar)
│   │   └── tests/                # node:test via tsx
│   └── painel/                   # Frontend
│       ├── public/
│       ├── src/
│       │   ├── App.tsx
│       │   ├── api.ts            # fetch + cookie + X-Empresa-Id + SSE
│       │   ├── pages/            # Conversas, MontarAutomacao, …
│       │   │   ├── conversas/    # types, inbox, format, ticks, icons
│       │   │   └── flujo-editor/ # types/parse/edges do editor
│       │   ├── components/       # MsgActions, conversas/media-bubbles, …
│       │   ├── hooks/            # useAuthBlobUrl, …
│       │   ├── styles.css        # Agregador @import → styles/*.css
│       │   └── ui-prefs.ts
│       └── dist/                 # Build servido pela API em produção
├── scripts/                      # servidor, túnel, backup (VACUUM), restore, health
├── docs/                         # GOLIVE, COMERCIAL, POSTGRES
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
| GET | `/health` | Monitor (`ok`, `db`, `whatsapp.open`) |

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
| `app.ts` | Fastify: CORS, CSP, rate limit, `/health`, webhook Graph (se Cloud on), static painel, boot (resume WA + campanhas) |
| `config.ts` | Env tipado (`CLOUD_API_ENABLED`, dry-run, limites, …) |
| `db.ts` | Prisma + WAL / busy_timeout SQLite |
| `panel/auth-plugin.ts` | Login/logout/me, cookies; Bearer só DEV |
| `panel/routes.ts` | Orquestra `registrarRotas*` + aprendizado + auth |
| `panel/routes/*.ts` | Rotas por domínio (conversas, mensagens, campanhas, …) |
| `panel/schemas/*` | zod nas bordas |
| `baileys/manager.ts` | **Barrel** — API pública estável |
| `baileys/session-*.ts` / `outbound.ts` / `inbound-message.ts` / `media.ts` / `peer-meta.ts` | Sessão, envio, ingest, mídia, peers |
| `baileys/encrypted-auth-state.ts` | Auth state encrypt-at-rest |
| `secret-box.ts` | AES-GCM tokens Cloud no SQLite |
| `campanha-envio.ts` | Fila durable + resume |
| `peer-identity.ts` | LID/PN, merge, nomes, conta oficial WA |
| `fsm.ts` | Máquina de estados do atendimento automático |
| `automacao-fluxo.ts` / `automacao-runtime.ts` | Parse + execução do fluxo |
| `order-flow.ts` | Router pedido |
| `order-quiz.ts` / `order-classic.ts` | Quiz smart + FSM clássico |
| `order-context.ts` | Tipos/contexto do carrinho |
| `billing.ts` | Situação / `podeComunicar` (fuso America/Sao_Paulo) |
| `whatsapp-client.ts` | Send Baileys-first; Graph só com `CLOUD_API_ENABLED` |
| `events.ts` | Pub/sub SSE por empresa |
| `webhook-process.ts` | Caminho Cloud API (legado/opt-in) |
| `rate-limit.ts` | Limites in-memory (API + SSE) |
| `msg-extra.ts` | Reply preview / reações no `payloadJson` |

Self-checks: `*-check.mjs` / `*.selfcheck.ts` / `*.check.ts` ao lado da lógica.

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
| `JWT_SECRET` | Também deriva cifra de tokens WA + sessões Baileys — **não troque sem backup** |
| `WHATSAPP_DRY_RUN` | Default código = `false`; `true` = lab sem envio real |
| `CLOUD_API_ENABLED` | `0` (padrão go-live) / `1` liga webhook Graph + fallback |
| `MEDIA_DEBUG` | `1` libera dump de mídia em `_debug` |
| `SSE_CONNECT_PER_MIN` | Aberturas EventSource / IP / min |
| `MSGS_MES_LIMITE_PADRAO` | Teto de msgs/mês (`0` = sem teto) |
| `CAMP_MAX_DEST` | Máx. destinatários por campanha |
| `SUPPORT_*` / `PRICE_LABEL` / `COMPANY_LEGAL_NAME` | Login / info pública |
| `PIX_*` | Mensalidade (**só no `.env` local**, placeholders no example) |
| `API_RATE_LIMIT_PER_MIN` | Rate limit geral |
| `APRENDIZADO_*` / `AUTO_PROMOVER` | Módulo de aprendizado |
| `DON_SALERNO_*` / `DEMO_*` | Bootstrap Cloud (opcional) |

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

Define `ATENDEZAP_PROD=1`, roda `npm run build` (API **tsc** → `dist/` + painel Vite), sobe `node dist/index.js` servindo o painel em http://0.0.0.0:3000.

### Comandos npm (raiz)

```powershell
npm run dev             # API :3000 (tsx watch)
npm run dev:painel      # Vite :5173
npm run build           # API dist + painel dist
npm run start:server    # build completo + start:prod (node dist)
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
| `servidor.ps1` | `npm run build` + `start:prod` |
| `instalar-autostart.ps1` | Sobe no logon Windows |
| `tunel.ps1` | Túnel temporário trycloudflare |
| `tunel-nomeado.ps1` | Túnel com domínio fixo |
| `backup-all.ps1` | DB (`VACUUM INTO`) + `sessions/` + `uploads/` |
| `backup-sqlite.mjs` | Snapshot consistente do SQLite |
| `backup-db.ps1` | Só banco |
| `instalar-backup.ps1` | Agenda backup diário |
| `restore-backup.ps1` | Restaura stamp (**API parada**; `-StopApi`) |
| `health-watch.ps1` | Monitor local `/health` (`ok`/`db`/`whatsapp`) |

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

- Cookie `httpOnly` + `SameSite=lax` (+ `Secure` em HTTPS); Bearer **desligado em produção**
- `JWT_SECRET` forte com `ATENDEZAP_PROD=1` (também cifra tokens WA + sessões Baileys)
- Rate limit login + `/api` + conexões SSE
- CORS allowlist; CSP / XFO / nosniff / HSTS em prod
- Pix da mensalidade só para `dono`/`super_admin`
- `prefsJson` validado com zod; uploads com limite; delete empresa limpa `uploads/{id}/`
- `/health` checa SQLite + resumo WA (`503` se DB cair)
- Aceite Baileys registrado por usuário

**Pendências conscientes:** MFA/2FA, reset self-serve por e-mail, Postgres gerenciado em prod, Cloud API oficial como default, pagamento automático, rate-limit/SSE multi-instância (Redis).

**Reset de senha (ops):** `POST /api/usuarios/:id/reset-senha` (dono → atendente; super_admin → qualquer). Sem e-mail.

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
7. **UI:** preferir padrões em `Conversas` / `MsgActions` / `styles/*`; assets em `painel/public`.
8. **Teste o caminho crítico:** `npm test` + self-check do módulo tocado.
9. **Não commitar** `.env`, `sessions/`, `uploads/`, `backups/`, `*.db` com dados reais.
10. Comentários `ponytail:` marcam atalho consciente + teto + upgrade path.
11. **Baileys:** importar sempre de `baileys/manager.js` (barrel), não dos módulos internos.
12. **Rotas:** novos endpoints em `panel/routes/<dominio>.ts`, não inchando o orquestrador.

---

## Changelog arquitetural (ondas recentes)

### Arquitetura (#1–10)

- Rotas do painel fatiadas por domínio; helpers `conversa-dto` / `conversa-actions` / `pedido-textos`
- Baileys em módulos + barrel `manager.ts`
- Conversas / MontarAutomacao / order-flow / styles.css particionados
- `CLOUD_API_ENABLED` (default off); `start:prod` = `node dist/index.js`; zod nas ações de mensagem
- `INSTALACAO.md` do aprendizado = módulo já integrado

### Segurança / runtime (#11–30)

- SSE documentado + reconnect; dry-run default false; PIX fora do código/example
- Encrypt-at-rest sessões Baileys; tokens WA cifrados; Bearer só DEV
- Rate limit SSE; `MEDIA_DEBUG` opt-in; reset-senha ops; prefs zod; Pix restrito
- `/health` com DB+WA; campanha com fila durable; backup `VACUUM INTO`; restore exige API parada
- Delete empresa limpa uploads

### Produto / UX (#31–49)

- hideIds awaited; SQLite WAL; resume WA no boot; teto msgs/mês
- Billing SP; max atendentes; meta-quiz; aprendizado no `npm test`; `CAMP_MAX_DEST` env
- Location campanha Baileys-only; encerrar-lote com aviso WA
- Poll condicionado a SSE; cursor inbox; blob LRU; idle 12h; `az_user` só memória
- Inbox: quote / react / edit / forward / multi-select

Manual operacional com comandos copy-paste: pasta irmã **`atendezap-ops-manual`**.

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
