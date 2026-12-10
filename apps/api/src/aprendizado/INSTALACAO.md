# Aprendizado — instalação

O bot continua decidindo como hoje. A camada nova faz duas coisas:

1. **Registra** o texto que ele não entendeu e o que o cliente fez depois.
2. **Soma frases aprendidas** às `frases` de um ramo de intenção (`IntentRamo`), na hora de casar.
   A pontuação continua sendo a do `scoreIntentPhrase` (limite 0,55).

As frases aprendidas ficam em tabela própria. O `fluxoJson` **não é tocado**, então o editor
visual não consegue sobrescrevê-las ao salvar.

## 0. Backup

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\backup-db.ps1
```

## 1. Tabelas novas

1. Cole o conteúdo de `schema-adicional.prisma` no **final** de `apps/api/prisma/schema.prisma`.
2. Em `apps/api`:

```powershell
npx prisma db push
npx prisma generate
```

O `db push` deve dizer que vai **criar** tabelas. Se avisar que vai **apagar** algo, pare.

## 2. Arquivos novos

Copie para `apps/api/src/aprendizado/`: `index.ts`, `job.ts`, `texto.ts`, `privacidade.ts`,
`routes.ts`, `instancia.ts`, `cli.ts`, `teste-aprendizado.ts`.

Teste (usa o seu `scoreIntentPhrase` real):

```powershell
cd apps\api
npx tsx src/aprendizado/teste-aprendizado.ts
```

Ajuste o import do prisma em `instancia.ts` se o seu `db.ts` exportar outro nome.

## 3. Encaixes (5 pontos)

Em cada arquivo, adicione no topo:

```ts
import { aprendizado } from './aprendizado/instancia'
```

### 3.1 `fsm.ts` — fim de `handleIncoming` (captura global)

Logo antes do `await onUnknown(tenant, to, conv.id)` final:

```ts
  if (incoming.kind === 'text') {
    void aprendizado.aoNaoEntender({
      empresaId: tenant.empresaId,
      conversaId: conv.id,
      texto: incoming.text,
      origem: 'global',
    })
  }
  await onUnknown(tenant, to, conv.id)
```

### 3.2 `automacao-runtime.ts` — `tryMatchGlobalIntent`

Trocar o tipo de `best`, o `matchIntentRamos` e registrar o casamento:

```ts
  let best: {
    automacaoId: string
    nextStepId: string
    score: number
    stepId: string
    ramo: IntentRamo
  } | null = null
  for (const a of list) {
    const { steps } = parseFluxoDoc(a.fluxoJson)
    for (const s of steps) {
      if (s.tipo !== 'intencao') continue
      const ramos = await aprendizado.ramosEnriquecidos(tenant.empresaId, a.id, s.id, s.ramos)
      const hit = matchIntentRamos(userText, ramos)
      if (!hit?.ramo.nextStepId) continue
      if (!best || hit.score > best.score) {
        best = {
          automacaoId: a.id,
          nextStepId: hit.ramo.nextStepId,
          score: hit.score,
          stepId: s.id,
          ramo: hit.ramo,
        }
      }
    }
  }
  if (!best) return false
  void aprendizado.aoCasarRamo({
    empresaId: tenant.empresaId,
    conversaId: convId,
    automacaoId: best.automacaoId,
    stepId: best.stepId,
    ramo: best.ramo,
    texto: userText,
  })
```

(`IntentRamo` já é exportado por `automacao-fluxo.ts`; importe o tipo se ainda não estiver.)

### 3.3 `automacao-runtime.ts` — bloco `intencao` de `handleAutomacaoIncoming`

**a)** Trocar a linha do `matchIntentRamos` e registrar o casamento:

```ts
    const ramos = await aprendizado.ramosEnriquecidos(
      tenant.empresaId,
      auto.automacaoId,
      waiting.id,
      waiting.ramos,
    )
    const hit = matchIntentRamos(userText, ramos)
    if (hit?.ramo.nextStepId) {
      void aprendizado.aoCasarRamo({
        empresaId: tenant.empresaId,
        conversaId: convId,
        automacaoId: auto.automacaoId,
        stepId: waiting.id,
        ramo: hit.ramo,
        texto: userText,
      })
      await resumeAutomacaoFromStep(/* ...como já está... */)
      return true
    }
```

**b)** Logo **depois** do `tryMatchGlobalIntent(...)` falhar e **antes** de `const falhas = auto.falhas + 1`:

```ts
    void aprendizado.aoNaoEntender({
      empresaId: tenant.empresaId,
      conversaId: convId,
      texto: userText,
      origem: 'intencao',
      automacaoId: auto.automacaoId,
      stepId: waiting.id,
    })
```

### 3.4 `panel/routes.ts` — dentro de `registerPanelRoutes`, junto das outras rotas

```ts
import { registrarRotasAprendizado } from '../aprendizado/routes'

registrarRotasAprendizado(app, {
  prisma,
  aprendizado,
  preHandler: [requireEmpresa],
  getEmpresaId: (req) => /* o mesmo jeito que as rotas atuais pegam a empresa */,
})
aprendizado.iniciarAgendador()
```

> **Pendente:** não sei como suas rotas leem o `empresaId` depois do `requireEmpresa`.
> Peça ao Cursor um exemplo de rota existente (ex.: `GET /api/automacoes`) e use a mesma expressão.

### 3.5 `automacao-runtime.ts` — Enquete que não casa (correção do "bot mudo")

Hoje, com a Enquete esperando e um texto que não casa com nenhuma opção, o cliente fica
sem resposta e nada é registrado. Dentro de `if (waiting.tipo === 'enquete') { ... }`,
**depois** do `if (idx >= 0) { ... return true }`:

```ts
    void aprendizado.aoNaoEntender({
      empresaId: tenant.empresaId,
      conversaId: convId,
      texto: userText,
      origem: 'enquete',
      automacaoId: auto.automacaoId,
      stepId: waiting.id,
    })
    const falhas = auto.falhas + 1
    await saveConvAuto(convId, contextoJson, { ...auto, falhas }, 'auto', falhas)
    const lista = waiting.opcoes.map((o, i) => `${i + 1}. ${o}`).join('\n')
    await sendText(
      tenant,
      to,
      falhas >= 2
        ? `Não entendi. Responda com o número da opção:\n${lista}\n\nOu digite *menu* / *atendente*.`
        : `Não entendi. Escolha uma das opções (pode responder com o número):\n${lista}`,
    )
    return true
```

> **Atenção:** a resposta "Não entendi..." é uma correção de atendimento e **não depende**
> do `APRENDIZADO_ATIVO`. Só o registro (`aoNaoEntender`) obedece ao interruptor.
> Falhas de Enquete aparecem na tela de saúde, mas não geram sugestões (a Enquete não tem
> ramos para onde aprender).

## 4. `.env`

```
APRENDIZADO_ATIVO=1      # 0 desliga | 1 só registra | 2 registra e aplica as frases aprendidas
APRENDIZADO_EMPRESAS=    # ids separados por vírgula; vazio = todas. Comece só com a Don Salerno
AUTO_PROMOVER=0          # 1 só depois de semanas de revisão manual acertando
APRENDIZADO_RETENCAO_DIAS=90   # apaga mensagens e sugestões paradas após N dias (mínimo 7)
```

## 5. Liberação segura

1. `APRENDIZADO_ATIVO=1` na Don Salerno: só registra. O bot continua idêntico.
2. Depois de alguns dias: `GET /api/aprendizado/saude` e `/api/aprendizado/sugestoes`.
3. Aprovar: `POST /api/aprendizado/sugestoes/:id/aprovar` com
   `{ "automacaoId": "...", "stepId": "...", "ramoId": "...", "texto": "quero o cardapio" }`
   (os ids vêm de `GET /api/aprendizado/destinos`; `texto` é opcional, serve para editar a frase).
4. `APRENDIZADO_ATIVO=2`: as frases aprovadas passam a valer.
5. `AUTO_PROMOVER=1` só quando as sugestões estiverem quase sempre certas.

Emergência: `APRENDIZADO_ATIVO=0` e reiniciar. `ramosEnriquecidos` devolve os ramos originais
e o bot volta ao comportamento de hoje.

## 6. Regras de segurança

- Todas as chamadas novas são `void` + `try/catch` por dentro: se falharem, o atendimento segue.
- Ramos com rótulo contendo *cancel, pagament, pix, reembols, estorn* **nunca** recebem frase
  automática, só por aprovação humana.
- A promoção automática exige: 5 ou mais casos, 2 ou mais conversas diferentes e 90% de
  consistência no mesmo ramo.
- Frases aprovadas precisam ter ao menos 4 letras.
- Frase cujo ramo foi apagado no editor é ignorada sozinha.

## 7. Privacidade (LGPD)

- **Máscara antes de gravar:** e-mail, CPF, CNPJ, CEP, telefone, endereço com tipo de
  logradouro (rua, avenida, travessa...) e qualquer sequência de 6 ou mais dígitos viram
  `xxdadoxx` **antes** de ir para o banco. O texto cru nunca é salvo.
- **Nunca viram frase:** mensagens com a marca são ignoradas pelo job, e a rota recusa
  aprovar ou importar frase que contenha dado pessoal.
- **Expurgo automático:** o job noturno apaga mensagens não entendidas e sugestões
  pendentes ou rejeitadas paradas há mais de `APRENDIZADO_RETENCAO_DIAS` (padrão 90).
- **Limite:** nome de pessoa não é detectável de forma confiável. Ao aprovar, leia a frase.
- **Texto sugerido para a política de privacidade** (peça revisão a um advogado):
  > Para melhorar o atendimento automático, mensagens que o assistente não consegue
  > interpretar são armazenadas por até 90 dias, com dados pessoais (telefone, endereço,
  > CPF e e-mail) mascarados, e usadas apenas para ampliar as frases que o assistente
  > reconhece no atendimento da própria empresa.

## 8. Limites desta versão

- Só aprende **ramos de nós `intencao`**. Botões do menu padrão (`menu_cardapio`, `menu_pedido`...)
  não recebem frases aprendidas, porque o `handleMenuChoice` não usa `IntentRamo`.
- A métrica é "falhas por dia" e "resgates" (casamentos que só ocorreram graças a frase aprendida).
  A taxa de entendimento sobre **todas** as mensagens exige uma contagem de entrada que
  podemos acrescentar depois, usando a tabela `Mensagem`.
- Telas do painel ainda não foram escritas; as rotas já permitem testar tudo.
