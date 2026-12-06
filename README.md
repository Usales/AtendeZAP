# AtendeZap — Etapa 1

Atendimento automático no WhatsApp (**Cloud API**, sem IA), multi-empresa. Esta etapa: **webhook + envio + menu**.

## O que você precisa entender

O app **WhatsApp Business no celular** não basta. É preciso a **WhatsApp Cloud API** no [Meta for Developers](https://developers.facebook.com/).

Nesta etapa o servidor:

1. Recebe mensagens da Meta em `GET/POST /webhook`
2. Valida a assinatura `X-Hub-Signature-256`
3. Responde o menu principal (lista) usando blocos de automação no banco

## Pré-requisitos

- Node.js 20+
- Conta em developers.facebook.com (pode usar o **número de teste** da Meta)

## Setup local (Windows)

```powershell
cd c:\Users\gabri\Desktop\Desenvolvimento\atendezap
copy .env.example .env
npm install
cd apps\api
npx prisma db push
npx tsx prisma/seed.ts
cd ..\..
npm run dev
```

API: `http://127.0.0.1:3000`  
Health: `GET /health`

Com `WHATSAPP_DRY_RUN=true` (padrão), **não** chama a Graph API de verdade — grava as saídas no banco. Ideal para testar sem crédito/Meta.

## Testar sem WhatsApp

Com a API rodando:

```powershell
npm run simulate:webhook
```

Testes automatizados:

```powershell
npm test
```

## Ligar na Meta (número de teste)

### 1) Criar o app

1. Abra [developers.facebook.com](https://developers.facebook.com/) → **Meus apps** → **Criar app**
2. Escolha o caso de uso de **WhatsApp** / conectar com clientes
3. Conclua a criação

### 2) Copiar credenciais

Em **WhatsApp → Configuração da API** (ou API Setup):

| Campo no Meta | Variável no `.env` |
|---------------|--------------------|
| Token de acesso (temporário) | `DON_SALERNO_ACCESS_TOKEN` |
| Identificação do número de telefone | `DON_SALERNO_PHONE_NUMBER_ID` |
| ID da conta WhatsApp Business | `DON_SALERNO_WABA_ID` |

**App Secret:** Configurações do app → **Básico** → **App Secret** → Mostrar → `DON_SALERNO_APP_SECRET`

**Verify token:** invente uma frase secreta (ex.: `atendezap-don-salerno-verify`) e coloque em `DON_SALERNO_VERIFY_TOKEN` **e** no painel da Meta.

Depois de editar o `.env`:

```powershell
cd apps\api
npx tsx prisma/seed.ts
```

### 3) Túnel HTTPS (obrigatório)

A Meta **não** aceita `localhost`. Use ngrok ou Cloudflare Tunnel:

```powershell
ngrok http 3000
```

Copie a URL HTTPS (ex.: `https://abc123.ngrok-free.app`).

### 4) Configurar o webhook

1. Meta → **WhatsApp → Configuração**
2. **Callback URL:** `https://SUA-URL-DO-TUNEL/webhook`
3. **Verify token:** o mesmo de `DON_SALERNO_VERIFY_TOKEN`
4. Clique **Verificar e salvar**
5. Inscreva o campo **`messages`**

### 5) Número de teste

1. Em API Setup, adicione **seu celular** como destinatário de teste
2. No WhatsApp do celular, envie uma mensagem para o **número de teste** da Meta
3. Com `WHATSAPP_DRY_RUN=false` e token válido, o bot responde no WhatsApp
4. Com dry-run `true`, veja as respostas na tabela `Mensagem` do banco

### 6) Só depois: número real

Publique o servidor (ex.: Railway) com HTTPS fixo, aponte o webhook, coloque token permanente (System User) e só então migre o número de produção. **Não** faça isso nesta etapa se ainda estiver aprendendo.

## Tenants (multi-empresa)

O seed cria:

- `don-salerno` — pizzaria demo
- `empresa-demo` — segundo tenant (prova isolamento)

O webhook descobre a empresa pelo `phone_number_id` do payload.

## API Graph

Envio: `POST https://graph.facebook.com/v27.0/{PHONE_NUMBER_ID}/messages` (versão dos exemplos oficiais da Meta).

## Etapa 2 — pedido completo

Fluxo no WhatsApp (ou via `handleIncoming` / simulate):

1. Menu → **Fazer pedido**
2. Entrega ou retirada
3. Se entrega: endereço + bairro (taxa/tempo/mínimo); fora da área → retirada
4. Categoria → sabor → tamanho → adicionais → quantidade
5. Adicionar mais ou finalizar → observações → pagamento (Pix/cartão/dinheiro+troco)
6. Resumo → Confirmar → `Pedido #N recebido` (+ Pix se houver chave)

Comandos em qualquer etapa: `menu`, `voltar`, `cancelar`, `atendente`.

Loja fechada/pausada/lotada bloqueia novo pedido (config no banco).

## Etapa 3 — painel admin

```powershell
# terminal 1
cd c:\Users\gabri\Desktop\Desenvolvimento\atendezap
npm run dev

# terminal 2
npm run dev:painel
```

Abra [http://127.0.0.1:5173](http://127.0.0.1:5173)

| Login | Senha |
|-------|-------|
| `dono@donsalerno.local` | `admin123` |
| `admin@atendezap.local` (super admin) | `admin123` |

Painel no estilo **AppChat (ChatLabel)**:
- Menu: Atendimentos (Em andamento / Fora de hora) · Indicadores · Configuração
- Tela principal = chat WhatsApp (bolhas + FINALIZAR + atalhos)

**WhatsApp (QR):** a empresa só escaneia o QR (Baileys). Sem app na Meta.  
Atenção: não é Cloud API oficial — risco de limitação do número.

## Etapa 4 — conversas + humano

No painel: menu **Conversas**

- Lista com filtros: Todas / Aguardando / Com humano / Janela 24h
- **Assumir** → bot para aquele cliente
- **Responder** (texto ou atalho 1 clique)
- **Devolver ao bot**
- Se a janela de 24h estiver fechada: não dá erro na Meta; registra alerta no painel (templates = Fase 2)
- Atalhos por fase (empresa ou pessoais ★)

## Próxima etapa

**Etapa 5:** relatórios + LGPD + contagem de mensagens.
