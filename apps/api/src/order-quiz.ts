import { prisma } from './db.js'
import { getConfig } from './blocks.js'
import { formatBRL, parseBRLToCentavos } from './money.js'
import { emptyOrderCtx, type CartItem, type OrderCtx, type PrecoOpProximo, type SmartQuizOpcao, type SmartQuizPergunta, type SmartQuizResposta } from './order-context.js'
import { matchCatalogFromText, tamanhoLabels } from './catalog-match.js'
import { statusLoja } from './store-status.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendButtons, sendList, sendText } from './wa-ui.js'
import { save } from './order-classic.js'

const DEFAULT_SMART_PROMPT =
  'Perfeito! Pode me dizer o *sabor* e o *tamanho*?\n' +
  'Ex.: Calabresa G · Margherita M · Pepperoni P\n' +
  'Se preferir, mande só o sabor que eu pergunto o tamanho.'

/** Callback p/ ramificar opção do quiz → nó da automação (sem import circular). */
type QuizBranchFn = (convId: string, stepId: string, ctx: OrderCtx) => Promise<void>
let quizBranchHandler: QuizBranchFn | null = null

export function setQuizBranchHandler(fn: QuizBranchFn | null) {
  quizBranchHandler = fn
}

const OPS_PROXIMO = new Set(['somar', 'subtrair', 'multiplicar', 'dividir'])

function normalizeQuizOpcoes(raw: unknown): SmartQuizOpcao[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item, i) => {
      if (typeof item === 'string') {
        const texto = item.trim()
        if (!texto) return null
        return {
          id: `o${i}`,
          texto,
          nextStepId: null as string | null,
          valorCentavos: null,
          opProximo: null,
        }
      }
      if (!item || typeof item !== 'object') return null
      const o = item as Record<string, unknown>
      const texto = String(o.texto ?? '').trim()
      if (!texto) return null
      const valorRaw = o.valorCentavos
      const valorN = valorRaw == null || valorRaw === '' ? NaN : Number(valorRaw)
      const op = String(o.opProximo || '').trim()
      return {
        id: String(o.id || `o${i}`),
        texto,
        nextStepId: o.nextStepId ? String(o.nextStepId) : null,
        valorCentavos: Number.isFinite(valorN) && valorN >= 0 ? Math.round(valorN) : null,
        opProximo: OPS_PROXIMO.has(op) ? (op as PrecoOpProximo) : null,
      }
    })
    .filter((x): x is SmartQuizOpcao => Boolean(x))
    .slice(0, 24)
}

function applyPrecoOp(op: PrecoOpProximo, a: number, b: number): number {
  if (op === 'somar') return a + b
  if (op === 'subtrair') return Math.max(0, a - b)
  // multiplicar/dividir: b em centavos vira fator em reais (200 → ×2,00)
  if (op === 'multiplicar') return Math.max(0, Math.round((a * b) / 100))
  if (b === 0) return a
  return Math.max(0, Math.round((a * 100) / b))
}
function priceFromAnswer(text: string): number | null {
  const m = text.match(/R\$\s*([\d.]+,\d{2}|\d+,\d{2}|\d+)/i)
  if (!m) return null
  return parseBRLToCentavos(m[1]!)
}
/** Respostas de controle do quiz (qtd de sabores, sim/não, tamanho) — não são produto. */
export function isMetaQuizAnswer(resposta: string): boolean {
  const n = resposta
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s*[—–-]\s*r\$.*$/i, '')
    .replace(/[!?.…,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!n) return true
  if (/^\d+\s*sabor(?:es)?$/.test(n)) return true
  if (/^(apenas|so|quero)?\s*(um|dois|tres)\s*sabor(?:es)?$/.test(n)) return true
  // variantes curtas: "quero 1 sabor", "1 sabor por favor"
  if (
    n.length <= 40 &&
    /\b\d+\s*sabor(?:es)?\b/.test(n) &&
    !/pizza|mussarela|calabresa|frango|bacon/i.test(n)
  ) {
    return true
  }
  if (/^(sim|nao|n|s)$/.test(n)) return true
  if (/^\d{2}\s*cm$/.test(n)) return true
  if (/^(pequena|media|grande|broto|familia)$/.test(n)) return true
  return false
}

function looksLikeProductAnswer(resposta: string, valor: number | null): boolean {
  if (isMetaQuizAnswer(resposta)) return false
  if (valor != null && valor > 0) return true
  // ponytail: sem "sabor" solto — casava "1 sabor" e gerava pedido fantasma
  return /pizza|mussarela|mu[sç]arela|calabresa|marguerita|portuguesa|frango|catupiry|pepperoni|bacon|napolitana|quatro\s*queijos/i.test(
    resposta,
  )
}

/** Resolve preços do quiz (Valor + Op. próximo) em itens do carrinho. */
export function foldQuizRespostasToItens(
  respostas: SmartQuizResposta[],
  tamanho: string,
): CartItem[] {
  type Priced = { nome: string; valor: number; op: PrecoOpProximo | null }
  const priced: Priced[] = []
  for (const r of respostas) {
    const fromField = r.valorCentavos
    const fromText = priceFromAnswer(r.resposta)
    const valor = fromField != null ? fromField : fromText
    if (!looksLikeProductAnswer(r.resposta, valor)) continue
    const nome = r.resposta.replace(/\s*[—–-]\s*R\$.*$/i, '').trim() || r.resposta
    priced.push({
      nome: nome.slice(0, 120),
      valor: valor ?? 0,
      op: r.opProximo ?? null,
    })
  }
  if (!priced.length) return []

  const out: CartItem[] = []
  let i = 0
  while (i < priced.length) {
    let total = priced[i]!.valor
    const nomes = [priced[i]!.nome]
    while (i < priced.length - 1 && priced[i]!.op) {
      const op = priced[i]!.op!
      const next = priced[i + 1]!
      total = applyPrecoOp(op, total, next.valor)
      nomes.push(next.nome)
      i++
    }
    out.push({
      itemId: 'quiz',
      nome: nomes.join(' / ').slice(0, 120),
      tamanho,
      quantidade: 1,
      precoUnitCentavos: total,
      adicionais: [],
    })
    i++
  }
  return out
}
export async function askSmartConfirm(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  const nome = ctx.draft.nome || 'item'
  const tam = ctx.draft.tamanho || '?'
  const preco =
    ctx.draft.precoUnitCentavos != null ? ` — ${formatBRL(ctx.draft.precoUnitCentavos)}` : ''
  await save(convId, 'pedido_smart_confirm', ctx)
  await sendButtons(tenant, to, `Confirma *${nome}* tamanho *${tam}*${preco}?`, [
    { id: 'smart_ok', title: 'Sim, confirmar' },
    { id: 'smart_no', title: 'Não, outro' },
  ])
}

export async function askSmartTamanho(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  const item = await prisma.item.findFirst({
    where: { id: ctx.draft.itemId, empresaId: tenant.empresaId, ativo: true },
  })
  if (!item) {
    await beginSmartPedido(tenant, to, convId, 'Me diga o que deseja pedir:')
    return
  }
  let precos: Record<string, number> = {}
  try {
    precos = JSON.parse(item.precosJson) as Record<string, number>
  } catch {
    precos = {}
  }
  const tams = tamanhoLabels(precos)
  // um único valor = produto único (pula pergunta de tamanho)
  if (tams.length <= 1) {
    const key = tams[0] || 'U'
    ctx.draft.tamanho = key
    ctx.draft.precoUnitCentavos = key in precos ? precos[key]! : 0
    await askSmartConfirm(tenant, to, convId, ctx)
    return
  }
  const buttons = tams
    .slice(0, 3)
    .map((t) => ({
      id: `smart_tam_${t}`,
      title: `${t} ${formatBRL(precos[t]!)}`.slice(0, 20),
    }))
  await save(convId, 'pedido_smart_tamanho', ctx)
  await sendButtons(tenant, to, `Qual o tamanho de *${item.nome}*?`, buttons)
}

export async function applyCatalogHit(
  tenant: TenantSnap,
  to: string,
  convId: string,
  ctx: OrderCtx,
  hit: NonNullable<Awaited<ReturnType<typeof matchCatalogFromText>>>,
) {
  ctx.fromSmartPedido = true
  ctx.draft = {
    categoriaId: hit.categoriaId,
    itemId: hit.itemId,
    nome: hit.nome,
    tamanho: hit.tamanho || undefined,
    precoUnitCentavos: hit.precoUnitCentavos ?? undefined,
    adicionais: [],
  }
  if (hit.tamanho && hit.precoUnitCentavos != null) {
    await askSmartConfirm(tenant, to, convId, ctx)
    return
  }
  await askSmartTamanho(tenant, to, convId, ctx)
}

export async function askSmartQuiz(
  tenant: TenantSnap,
  to: string,
  convId: string,
  ctx: OrderCtx,
  idx: number,
) {
  const perguntas = ctx.smartQuiz || []
  const q = perguntas[idx]
  if (!q) {
    await askSmartTextoLivre(tenant, to, convId, ctx)
    return
  }
  ctx.smartQuizIdx = idx
  await save(convId, 'pedido_smart_quiz', ctx)
  const opts = q.opcoes.length
    ? q.opcoes
    : [
        { id: 'o0', texto: 'Opção 1', nextStepId: null, valorCentavos: null, opProximo: null },
        { id: 'o1', texto: 'Opção 2', nextStepId: null, valorCentavos: null, opProximo: null },
      ]
  const head = q.texto || 'Escolha uma opção:'
  const labelOf = (o: (typeof opts)[number]) => {
    if (o.valorCentavos == null) return o.texto
    // evita "… — R$ 19,95 — R$ 19,95" se o texto já trouxer preço
    if (/R\$\s*[\d.,]+/i.test(o.texto)) return o.texto
    return `${o.texto} — ${formatBRL(o.valorCentavos)}`
  }
  const longTitle = opts.some((o) => labelOf(o).length > 24)
  // WhatsApp: botão ≤3, lista ≤10 e título ≤24 — acima disso, menu numerado.
  if (opts.length <= 3 && !longTitle) {
    await sendButtons(
      tenant,
      to,
      head,
      opts.map((o, i) => ({ id: `smart_quiz_${idx}_${i}`, title: labelOf(o).slice(0, 20) })),
    )
  } else if (opts.length <= 10 && !longTitle) {
    await sendList(
      tenant,
      to,
      head,
      'Ver opções',
      opts.map((o, i) => ({ id: `smart_quiz_${idx}_${i}`, title: labelOf(o).slice(0, 24) })),
    )
  } else {
    const lines = opts.map((o, i) => `${i + 1}) ${labelOf(o)}`).join('\n')
    await sendText(tenant, to, `${head}\n\n${lines}\n\n_Responda com o *número* ou o nome._`)
  }
}

/** Se o quiz reiniciou sem limpar, fica só o último ciclo (1ª pergunta → fim). */
export function respostasUltimoCiclo(
  respostas: SmartQuizResposta[],
): SmartQuizResposta[] {
  if (respostas.length < 2) return respostas
  const first = respostas[0]?.pergunta
  if (!first) return respostas
  let lastStart = 0
  for (let i = 1; i < respostas.length; i++) {
    if (respostas[i]?.pergunta === first) lastStart = i
  }
  return lastStart > 0 ? respostas.slice(lastStart) : respostas
}

/** Ao re-responder a mesma pergunta, descarta o trecho antigo a partir dela. */
export function appendQuizResposta(
  prev: SmartQuizResposta[],
  next: SmartQuizResposta,
): SmartQuizResposta[] {
  const cut = prev.findIndex((r) => r.pergunta === next.pergunta)
  return [...(cut >= 0 ? prev.slice(0, cut) : prev), next]
}

/** Observações: uma linha por pergunta — re-responder substitui a anterior. */
export function appendObservacaoLinha(
  prev: string | undefined,
  pergunta: string,
  resposta: string,
): string {
  const p = pergunta.trim().slice(0, 80) || 'Resposta'
  const prefix = `${p}:`
  const linha = `${prefix} ${resposta.trim()}`.slice(0, 300)
  const kept = (prev || '')
    .split(/\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith(prefix))
  return [...kept, linha].join('\n').slice(0, 2000)
}

/** Remove duplicatas "Pergunta: …" mantendo a última de cada prefixo. */
export function dedupeObsPorPergunta(obs: string | undefined): string {
  const lines = (obs || '')
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const last = new Map<string, string>()
  const order: string[] = []
  for (const line of lines) {
    const idx = line.indexOf(':')
    const prefix = idx >= 0 ? line.slice(0, idx + 1) : line
    if (!last.has(prefix)) order.push(prefix)
    last.set(prefix, line)
  }
  return order.map((p) => last.get(p)!).join('\n')
}

export async function advanceSmartQuiz(
  tenant: TenantSnap,
  to: string,
  convId: string,
  ctx: OrderCtx,
  qi: number,
  oi: number,
) {
  const perguntas = ctx.smartQuiz || []
  const q = perguntas[qi]
  const opt = q?.opcoes[oi]
  if (!q || !opt) {
    await sendText(tenant, to, 'Opção inválida. Escolha um dos botões.')
    return
  }
  // Mesma pergunta de novo = recomeçou esse passo (corta o ciclo antigo daí pra frente).
  // Não zerar no qi===0: a automação encadeia vários "Iniciar pedido" com 1 pergunta cada.
  const prevResp = ctx.smartQuizRespostas || []
  const cut = prevResp.findIndex((r) => r.pergunta === q.texto)
  // Recomeçou o pedido do início → zera observação livre antiga
  if (cut === 0) {
    ctx.respostaLivre = undefined
    ctx.observacoes = undefined
  }
  ctx.smartQuizRespostas = appendQuizResposta(prevResp, {
    pergunta: q.texto,
    resposta: opt.texto,
    valorCentavos: opt.valorCentavos ?? null,
    opProximo: opt.opProximo ?? null,
  })
  // Porto da opção só desvia DEPOIS da última pergunta — senão o 2º sabor nunca aparece.
  if (opt.nextStepId) ctx.smartQuizPendingBranch = opt.nextStepId

  const next = qi + 1
  if (next < perguntas.length) {
    await askSmartQuiz(tenant, to, convId, ctx, next)
    return
  }

  const branchId = opt.nextStepId || ctx.smartQuizPendingBranch || null
  ctx.smartQuizPendingBranch = null
  if (branchId && quizBranchHandler) {
    await save(convId, 'pedido_smart_quiz', ctx)
    await quizBranchHandler(convId, branchId, ctx)
    return
  }
  await askSmartTextoLivre(tenant, to, convId, ctx)
}

export async function askSmartTextoLivre(
  tenant: TenantSnap,
  to: string,
  convId: string,
  ctx: OrderCtx,
) {
  const respostas = ctx.smartQuizRespostas || []
  const quizHint =
    respostas.length > 0
      ? '\n\n_Já anotado:_\n' + respostas.map((r) => `• ${r.pergunta}: *${r.resposta}*`).join('\n')
      : ''
  const body = ((ctx.smartPrompt || '').trim() || DEFAULT_SMART_PROMPT) + quizHint
  await save(convId, 'pedido_smart_texto', ctx)
  await sendText(tenant, to, body)
}
export async function beginSmartPedido(
  tenant: TenantSnap,
  to: string,
  convId: string,
  prompt?: string,
  seedText?: string,
  perguntas?: SmartQuizPergunta[],
  _carry?: OrderCtx,
  automacaoId?: string,
) {
  const cfg = await getConfig(tenant.empresaId)
  const st = statusLoja(cfg)
  if (!st.ok) {
    await sendText(tenant, to, st.msg)
    return
  }
  // Cadeia de vários "Iniciar pedido": preserva respostas. Itens velhos nunca.
  // Pedido novo (sem respostas) começa limpo.
  const base = emptyOrderCtx()
  base.fromSmartPedido = true
  base.smartPrompt = (prompt || '').trim() || DEFAULT_SMART_PROMPT
  if (automacaoId) base.smartAutomacaoId = automacaoId
  if (
    _carry?.fromSmartPedido &&
    (_carry.smartQuizRespostas?.length || _carry.observacoes || _carry.respostaLivre)
  ) {
    base.smartQuizRespostas = _carry.smartQuizRespostas || []
    if (_carry.observacoes) base.observacoes = _carry.observacoes
    if (_carry.respostaLivre) base.respostaLivre = _carry.respostaLivre
    if (_carry.tipo) base.tipo = _carry.tipo
    if (_carry.endereco) base.endereco = _carry.endereco
    if (_carry.pagamento) base.pagamento = _carry.pagamento
  }

  const seed = (seedText || '').trim()
  // Seed de catálogo só no 1º nó (ainda sem respostas do quiz encadeado)
  if (seed && !(base.smartQuizRespostas?.length)) {
    const hit = await matchCatalogFromText(tenant.empresaId, seed)
    if (hit) {
      await applyCatalogHit(tenant, to, convId, base, hit)
      return
    }
  }

  const quiz = (perguntas || [])
    .map((p) => ({
      id: String(p.id || ''),
      texto: String(p.texto || '').trim(),
      opcoes: normalizeQuizOpcoes(p.opcoes),
    }))
    .filter((p) => p.texto && p.opcoes.length >= 2)
    .slice(0, 8)

  if (quiz.length) {
    base.smartQuiz = quiz
    base.smartQuizIdx = 0
    base.smartQuizPendingBranch = null
    await askSmartQuiz(tenant, to, convId, base, 0)
    return
  }

  await askSmartTextoLivre(tenant, to, convId, base)
}
function tamanhoFromAnswers(ctx: OrderCtx): string {
  for (const r of ctx.smartQuizRespostas || []) {
    const m = r.resposta.match(/(\d+)\s*cm/i)
    if (m) return `${m[1]}CM`
    if (/^(35|25|30|40)(cm)?$/i.test(r.resposta.trim())) {
      return r.resposta.trim().toUpperCase().replace(/CM$/i, '') + 'CM'
    }
  }
  return ctx.draft.tamanho || 'U'
}

/** Monta itens a partir do carrinho / draft / respostas do quiz da automação. */
export function itensFromAutoCtx(ctx: OrderCtx): CartItem[] {
  // Só o último ciclo do quiz — ciclos antigos na mesma conversa não somam.
  const ciclo = respostasUltimoCiclo(ctx.smartQuizRespostas || [])
  const tam = tamanhoFromAnswers({ ...ctx, smartQuizRespostas: ciclo })
  const doQuiz = foldQuizRespostasToItens(ciclo, tam)
  if (doQuiz.length) return doQuiz
  if (ctx.itens.length) return ctx.itens
  if (ctx.draft.nome && (ctx.draft.itemId || ctx.draft.precoUnitCentavos != null)) {
    return [
      {
        itemId: ctx.draft.itemId || 'draft',
        nome: ctx.draft.nome,
        tamanho: ctx.draft.tamanho || tam,
        quantidade: 1,
        precoUnitCentavos: ctx.draft.precoUnitCentavos ?? 0,
        adicionais: ctx.draft.adicionais || [],
      },
    ]
  }
  return []
}

export function quizObs(ctx: OrderCtx): string | null {
  const quiz = respostasUltimoCiclo(ctx.smartQuizRespostas || [])
    .map((r) => `${r.pergunta}: ${r.resposta}`)
    .join('\n')
  // Uma linha por pergunta (última resposta livre vence)
  const obs = dedupeObsPorPergunta(ctx.observacoes)
  const parts = [quiz, obs].filter(Boolean)
  return parts.length ? parts.join('\n\n').slice(0, 2000) : null
}