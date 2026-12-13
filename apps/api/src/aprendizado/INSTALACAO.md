# Aprendizado — módulo integrado

O bot decide como sempre. Esta camada:

1. **Registra** texto que não entendeu e o que o cliente fez depois.
2. **Soma frases aprendidas** às `frases` de um ramo de intenção (`IntentRamo`) na hora de casar.
   A pontuação continua sendo a do `scoreIntentPhrase` (limite 0,55).

Frases ficam em tabela própria (`MensagemNaoEntendida`, `SugestaoFrase`). O `fluxoJson` **não é
tocado**, então o editor visual não sobrescreve frases ao salvar.

## Status

Já integrado no monorepo:

- Schema Prisma + rotas `/api/aprendizado/*` via `registrarRotasAprendizado` em `panel/routes`
- Hooks em `fsm.ts` / `automacao-runtime.ts` (`aoNaoEntender`, `ramosEnriquecidos`, `aoCasarRamo`)
- Agendador noturno (`aprendizado.iniciarAgendador`)
- Correção de enquete “bot mudo” (resposta + registro)

**Ainda falta:** telas do painel para saúde / sugestões / aprovação (hoje só API).

## `.env`

```
APRENDIZADO_ATIVO=1      # 0 desliga | 1 só registra | 2 registra e aplica frases
APRENDIZADO_EMPRESAS=    # ids separados por vírgula; vazio = todas
AUTO_PROMOVER=0          # 1 só após semanas de revisão manual
APRENDIZADO_RETENCAO_DIAS=90
```

## Liberação segura

1. `APRENDIZADO_ATIVO=1` num tenant: só registra.
2. `GET /api/aprendizado/saude` e `/api/aprendizado/sugestoes`.
3. Aprovar: `POST /api/aprendizado/sugestoes/:id/aprovar` (ids em `GET /api/aprendizado/destinos`).
4. `APRENDIZADO_ATIVO=2` para aplicar frases aprovadas.
5. `AUTO_PROMOVER=1` só quando sugestões estiverem confiáveis.

Emergência: `APRENDIZADO_ATIVO=0` e reiniciar.

## Teste local

```powershell
cd apps\api
npx tsx src/aprendizado/teste-aprendizado.ts
```

## Segurança / LGPD (resumo)

- Chamadas novas são `void` + `try/catch` interno.
- Ramos sensíveis (cancel/pix/reembolso…) nunca recebem frase automática.
- Máscara de PII antes de gravar; expurgo por `APRENDIZADO_RETENCAO_DIAS`.
- Só aprende ramos de nós `intencao`.
