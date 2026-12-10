import { prisma } from './db.js'
import { getConfig } from './blocks.js'
import { formatBRL, parseBRLToCentavos } from './money.js'
import {
  emptyOrderCtx,
  lineTotal,
  parseCtx,
  subtotal,
  totalPedido,
  type CartItem,
  type OrderCtx,
  type PrecoOpProximo,
  type SmartQuizOpcao,
  type SmartQuizPergunta,
  type SmartQuizResposta,
} from './order-context.js'
import { matchCatalogFromText, parseTamanhoFromText, tamanhoLabels } from './catalog-match.js'
import { matchEnqueteOption, readAutoCtx } from './automacao-fluxo.js'
import { statusLoja } from './store-status.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendButtons, sendList, sendText } from './wa-ui.js'
import type { Incoming } from './incoming.js'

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

/** Respostas de controle do quiz (qtd de sabores, sim/não, tamanho) — não são produto. */
export function isMetaQuizAnswer(resposta: string): boolean {
  const n = resposta
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s*[—–-]\s*r\$.*$/i, '')
    .trim()
  if (!n) return true
  if (/^\d+\s*sabor(?:es)?$/.test(n)) return true
  if (/^(um|dois|tres|três)\s*sabor(?:es)?$/.test(n)) return true
  if (/^(sim|nao|não|n|s)$/.test(n)) return true
  if (/^\d{2}\s*cm$/.test(n)) return true
  if (/^(pequena|media|média|grande|broto|familia|família)$/.test(n)) return true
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

const PAGE = 8 // deixa 2 slots p/ "Ver mais" / navegação dentro do limite 10

function norm(s: string) {
  return s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
}

async function save(convId: string, estado: string, ctx: OrderCtx, falhas = 0) {
  await prisma.conversas.update({
    where: { id: convId },
    data: { estado, contextoJson: JSON.stringify(ctx), falhasSeguidas: falhas },
  })
}

function precos(item: { precosJson: string }): Record<string, number> {
  try {
    return JSON.parse(item.precosJson) as Record<string, number>
  } catch {
    return {}
  }
}

function resumoTexto(tenant: TenantSnap, ctx: OrderCtx): string {
  const linhas = ctx.itens.map((i) => {
    const ads = i.adicionais.length ? ` + ${i.adicionais.map((a) => a.nome).join(', ')}` : ''
    return `• ${i.quantidade}x ${i.nome} ${i.tamanho}${ads} — ${formatBRL(lineTotal(i))}`
  })
  const taxa = ctx.tipo === 'entrega' ? `\nTaxa: ${formatBRL(ctx.taxaCentavos ?? 0)}` : ''
  const end =
    ctx.tipo === 'entrega'
      ? `\nEntrega: ${ctx.endereco ?? ''} (${ctx.bairroNome ?? ''}) ~${ctx.tempoMin ?? '?'} min`
      : '\nRetirada no balcão'
  const pag =
    ctx.pagamento === 'pix'
      ? 'Pix'
      : ctx.pagamento === 'cartao'
        ? 'Cartão'
        : ctx.pagamento === 'dinheiro'
          ? `Dinheiro${ctx.trocoCentavos != null ? ` (troco p/ ${formatBRL(ctx.trocoCentavos)})` : ''}`
          : '-'
  return (
    `*Resumo — ${tenant.nome}*\n` +
    linhas.join('\n') +
    taxa +
    `\n*Total: ${formatBRL(totalPedido(ctx))}*` +
    end +
    `\nPagamento: ${pag}` +
    (ctx.observacoes ? `\nObs: ${ctx.observacoes}` : '')
  )
}

export async function startOrder(tenant: TenantSnap, to: string, convId: string) {
  const cfg = await getConfig(tenant.empresaId)
  const st = statusLoja(cfg)
  if (!st.ok) {
    await sendText(tenant, to, st.msg)
    return
  }
  const entrega = cfg?.entregaAtiva !== false
  const retirada = cfg?.retiradaAtiva !== false
  if (!entrega && !retirada) {
    await sendText(tenant, to, 'Pedidos desativados no momento. Digite *menu*.')
    return
  }
  const ctx = emptyOrderCtx()
  const buttons = []
  if (entrega) buttons.push({ id: 'tipo_entrega', title: 'Entrega' })
  if (retirada) buttons.push({ id: 'tipo_retirada', title: 'Retirada' })
  await save(convId, 'pedido_tipo', ctx)
  await sendButtons(tenant, to, 'Seu pedido é para entrega ou retirada?', buttons)
}

function draftPronto(ctx: OrderCtx) {
  return Boolean(
    ctx.fromSmartPedido &&
      ctx.draft.itemId &&
      ctx.draft.nome &&
      ctx.draft.tamanho &&
      ctx.draft.precoUnitCentavos != null,
  )
}

async function afterEnderecoOrTipo(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  if (draftPronto(ctx)) {
    await askAdicionais(tenant, to, convId, ctx)
    return
  }
  await askCategorias(tenant, to, convId, ctx)
}

async function askTipoPedido(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  const cfg = await getConfig(tenant.empresaId)
  const entrega = cfg?.entregaAtiva !== false
  const retirada = cfg?.retiradaAtiva !== false
  const buttons = []
  if (entrega) buttons.push({ id: 'tipo_entrega', title: 'Entrega' })
  if (retirada) buttons.push({ id: 'tipo_retirada', title: 'Retirada' })
  if (!buttons.length) {
    await sendText(tenant, to, 'Pedidos desativados no momento. Digite *menu*.')
    return
  }
  await save(convId, 'pedido_tipo', ctx)
  await sendButtons(tenant, to, 'Seu pedido é para entrega ou retirada?', buttons)
}

async function askSmartConfirm(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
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

async function askSmartTamanho(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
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

async function applyCatalogHit(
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

async function askSmartQuiz(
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

async function advanceSmartQuiz(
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

async function askSmartTextoLivre(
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

/**
 * Pedido pela automação: quiz opcional → casa texto com o cardápio → confirma → tamanho.
 * `seedText` = última fala do cliente (ex.: veio de uma intenção).
 */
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

async function askEndereco(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_endereco', ctx)
  await sendText(
    tenant,
    to,
    'Envie a *localização* pelo WhatsApp ou digite o endereço (rua, número, bairro, complemento).',
  )
}

async function askCategorias(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx, page = 0) {
  const cats = await prisma.categoria.findMany({
    where: { empresaId: tenant.empresaId, ativa: true },
    orderBy: { ordem: 'asc' },
  })
  if (!cats.length) {
    await sendText(tenant, to, 'Cardápio vazio. Digite *atendente*.')
    return
  }
  const slice = cats.slice(page * PAGE, page * PAGE + PAGE)
  const rows = slice.map((c) => ({ id: `cat_${c.id}`, title: c.nome }))
  if ((page + 1) * PAGE < cats.length) rows.push({ id: `cats_more_${page + 1}`, title: 'Ver mais' })
  ctx.catsPage = page
  await save(convId, 'pedido_categoria', ctx)
  await sendList(tenant, to, 'Escolha a categoria:', 'Categorias', rows, tenant.nome)
}

async function askSabores(
  tenant: TenantSnap,
  to: string,
  convId: string,
  ctx: OrderCtx,
  categoriaId: string,
  page = 0,
) {
  const itens = await prisma.item.findMany({
    where: { empresaId: tenant.empresaId, categoriaId, ativo: true },
    orderBy: { nome: 'asc' },
  })
  if (!itens.length) {
    await sendText(tenant, to, 'Sem itens nesta categoria.')
    await askCategorias(tenant, to, convId, ctx)
    return
  }
  const slice = itens.slice(page * PAGE, page * PAGE + PAGE)
  const rows = slice.map((i) => {
    const p = precos(i)
    const v = p.U ?? p.G ?? p.M ?? p.P ?? 0
    return { id: `item_${i.id}`, title: i.nome, description: formatBRL(v) }
  })
  if ((page + 1) * PAGE < itens.length) {
    rows.push({ id: `items_more_${categoriaId}_${page + 1}`, title: 'Ver mais', description: 'Próxima página' })
  }
  ctx.draft = { ...ctx.draft, categoriaId, page, adicionais: [] }
  await save(convId, 'pedido_sabor', ctx)
  await sendList(tenant, to, 'Escolha o sabor:', 'Sabores', rows)
}

async function askTamanho(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx, itemId: string) {
  const item = await prisma.item.findFirst({
    where: { id: itemId, empresaId: tenant.empresaId, ativo: true },
  })
  if (!item) {
    await sendText(tenant, to, 'Item indisponível.')
    await askCategorias(tenant, to, convId, ctx)
    return
  }
  const p = precos(item)
  const tams = (['P', 'M', 'G', 'U'] as const).filter((t) => p[t] != null && p[t]! > 0)
  // um único valor = produto único do cardápio (sem perguntar tamanho)
  if (tams.length <= 1) {
    const key = tams[0] || 'U'
    ctx.draft = {
      ...ctx.draft,
      itemId: item.id,
      nome: item.nome,
      tamanho: key,
      precoUnitCentavos: p[key] ?? 0,
      adicionais: [],
    }
    await askAdicionais(tenant, to, convId, ctx)
    return
  }
  const buttons = tams
    .filter((t) => t !== 'U')
    .slice(0, 3)
    .map((t) => ({ id: `tam_${t}`, title: `${t} ${formatBRL(p[t]!)}`.slice(0, 20) }))
  ctx.draft = { ...ctx.draft, itemId: item.id, nome: item.nome, adicionais: [] }
  await save(convId, 'pedido_tamanho', ctx)
  await sendButtons(tenant, to, `Tamanho de *${item.nome}*:`, buttons)
}

async function askAdicionais(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  const ads = await prisma.adicional.findMany({
    where: { empresaId: tenant.empresaId, ativo: true },
    take: 9,
  })
  if (!ads.length) {
    await askQtd(tenant, to, convId, ctx)
    return
  }
  const rows = ads.map((a) => ({
    id: `ad_${a.id}`,
    title: a.nome,
    description: formatBRL(a.precoCentavos),
  }))
  rows.push({ id: 'ad_skip', title: 'Sem adicionais', description: 'Continuar' })
  await save(convId, 'pedido_adicionais', ctx)
  await sendList(tenant, to, 'Adicional? (opcional)', 'Adicionais', rows)
}

async function askQtd(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_qtd', ctx)
  await sendButtons(tenant, to, 'Quantidade?', [
    { id: 'qtd_1', title: '1' },
    { id: 'qtd_2', title: '2' },
    { id: 'qtd_3', title: '3' },
  ])
}

async function afterItemAdded(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_mais', ctx)
  await sendButtons(
    tenant,
    to,
    `Item adicionado. Subtotal ${formatBRL(subtotal(ctx))}.`,
    [
      { id: 'mais_sim', title: 'Adicionar mais' },
      { id: 'mais_nao', title: 'Finalizar' },
    ],
  )
}

async function askObs(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  if (ctx.tipo === 'entrega' && (ctx.minimoCentavos ?? 0) > subtotal(ctx)) {
    await sendText(
      tenant,
      to,
      `Pedido mínimo para ${ctx.bairroNome}: ${formatBRL(ctx.minimoCentavos ?? 0)}. Adicione mais itens.`,
    )
    await askCategorias(tenant, to, convId, ctx)
    return
  }
  await save(convId, 'pedido_obs', ctx)
  await sendButtons(tenant, to, 'Observações do pedido?', [
    { id: 'obs_nao', title: 'Sem observações' },
    { id: 'obs_sim', title: 'Quero escrever' },
  ])
}

async function askPagamento(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_pagto', ctx)
  await sendButtons(tenant, to, 'Forma de pagamento:', [
    { id: 'pag_pix', title: 'Pix' },
    { id: 'pag_cartao', title: 'Cartão' },
    { id: 'pag_dinheiro', title: 'Dinheiro' },
  ])
}

async function askResumo(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_resumo', ctx)
  await sendButtons(tenant, to, resumoTexto(tenant, ctx), [
    { id: 'resumo_ok', title: 'Confirmar' },
    { id: 'resumo_alt', title: 'Alterar' },
    { id: 'resumo_cancel', title: 'Cancelar' },
  ])
}

function priceFromAnswer(text: string): number | null {
  const m = text.match(/R\$\s*([\d.]+,\d{2}|\d+,\d{2}|\d+)/i)
  if (!m) return null
  return parseBRLToCentavos(m[1]!)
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
function itensFromAutoCtx(ctx: OrderCtx): CartItem[] {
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

function quizObs(ctx: OrderCtx): string | null {
  const quiz = respostasUltimoCiclo(ctx.smartQuizRespostas || [])
    .map((r) => `${r.pergunta}: ${r.resposta}`)
    .join('\n')
  // Uma linha por pergunta (última resposta livre vence)
  const obs = dedupeObsPorPergunta(ctx.observacoes)
  const parts = [quiz, obs].filter(Boolean)
  return parts.length ? parts.join('\n\n').slice(0, 2000) : null
}

/** Itens do pedido em texto (placeholder #{pedido}). */
function pedidoTexto(ctx: OrderCtx): string {
  if (!ctx.itens.length) return ''
  return ctx.itens
    .map((i) => {
      const ads = i.adicionais.length
        ? ` + ${i.adicionais.map((a) => a.nome).join(', ')}`
        : ''
      const tam = i.tamanho && i.tamanho !== '—' ? ` ${i.tamanho}` : ''
      return `• ${i.quantidade}x ${i.nome}${tam}${ads} — ${formatBRL(lineTotal(i))}`
    })
    .join('\n')
}

/** Catálogo ativo em texto (placeholder #{catalogo}). */
async function catalogoTexto(empresaId: string): Promise<string> {
  const cats = await prisma.categoria.findMany({
    where: { empresaId, ativa: true },
    orderBy: { ordem: 'asc' },
    include: {
      itens: {
        where: { ativo: true },
        orderBy: { nome: 'asc' },
        take: 40,
      },
    },
  })
  const blocks: string[] = []
  for (const c of cats) {
    if (!c.itens.length) continue
    const lines = c.itens.map((it) => {
      let precos: Record<string, number> = {}
      try {
        precos = JSON.parse(it.precosJson || '{}') as Record<string, number>
      } catch {
        precos = {}
      }
      const vals = Object.entries(precos)
        .filter(([, v]) => typeof v === 'number' && v > 0)
        .map(([t, v]) => `${t} ${formatBRL(v)}`)
      const preco = vals.length ? vals.join(' · ') : ''
      return preco ? `• ${it.nome} — ${preco}` : `• ${it.nome}`
    })
    blocks.push(`*${c.nome}*\n${lines.join('\n')}`)
  }
  return blocks.join('\n\n').slice(0, 3500)
}

function renderPedidoMsg(
  template: string,
  vars: {
    numero: number
    total: string
    pix?: string
    tempoMin?: number
    tipo?: string
    resposta?: string
    pedido?: string
    site?: string
    catalogo?: string
  },
) {
  let body = template
    .replace(/#\{numero\}/gi, String(vars.numero))
    .replace(/#\{total\}/gi, vars.total)
    .replace(/#\{tempo\}/gi, vars.tempoMin != null ? String(vars.tempoMin) : '')
    .replace(/#\{tipo\}/gi, vars.tipo || '')
    .replace(/#\{resposta\}/gi, vars.resposta || '')
    .replace(/#\{pedido\}/gi, vars.pedido || '')
    .replace(/#\{site\}/gi, vars.site || '')
    .replace(/#\{catalogo\}/gi, vars.catalogo || '')
    .replace(/#\{pix\}/gi, vars.pix || '')
  return body.trim()
}

async function commitPedido(
  tenant: TenantSnap,
  to: string,
  convId: string,
  clienteId: string,
  ctx: OrderCtx,
  confirmMsg?: string,
  respostaLivre?: string,
) {
  const cfg = await getConfig(tenant.empresaId)
  const last = await prisma.pedido.findFirst({
    where: { empresaId: tenant.empresaId },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  const numero = (last?.numero ?? 0) + 1
  const total = totalPedido(ctx)
  const pedido = await prisma.pedido.create({
    data: {
      empresaId: tenant.empresaId,
      clienteId,
      numero,
      status: 'novo',
      tipo: ctx.tipo ?? 'retirada',
      pagamento: ctx.pagamento ?? null,
      trocoCentavos: ctx.trocoCentavos ?? null,
      observacoes: ctx.observacoes ?? null,
      taxaCentavos: ctx.taxaCentavos ?? 0,
      totalCentavos: total,
      enderecoTexto: ctx.endereco ?? null,
      bairroNome: ctx.bairroNome ?? null,
      tempoMin: ctx.tempoMin ?? cfg?.tempoEsperaMin ?? null,
      lidoEm: null,
      itens: {
        create: ctx.itens.map((i) => ({
          itemId: i.itemId,
          nome: i.nome,
          tamanho: i.tamanho,
          quantidade: i.quantidade,
          precoUnitCentavos: i.precoUnitCentavos,
          adicionaisJson: JSON.stringify(i.adicionais),
        })),
      },
    },
  })

  if (ctx.endereco) {
    await prisma.cliente.update({
      where: { id: clienteId },
      data: { ultimoEndereco: ctx.endereco },
    })
  }

  await save(convId, 'idle', emptyOrderCtx())

  const custom = (confirmMsg || '').trim()
  if (custom) {
    const livre = (respostaLivre || ctx.respostaLivre || '').trim()
    const precisaCatalogo = /#\{catalogo\}/i.test(custom)
    let body = renderPedidoMsg(custom, {
      numero: pedido.numero,
      total: formatBRL(total),
      pix: (cfg?.chavePix || '').trim() || undefined,
      tempoMin: ctx.tipo === 'entrega' ? ctx.tempoMin ?? undefined : undefined,
      tipo: ctx.tipo ?? 'retirada',
      resposta: livre || undefined,
      pedido: pedidoTexto(ctx) || undefined,
      site: (cfg?.siteCardapioUrl || '').trim() || undefined,
      catalogo: precisaCatalogo ? (await catalogoTexto(tenant.empresaId)) || undefined : undefined,
    })
    if (ctx.pagamento === 'pix' && cfg?.chavePix && !body.includes(cfg.chavePix)) {
      body += `\nPix copia e cola:\n${cfg.chavePix}`
    }
    await sendText(tenant, to, body)
    return
  }

  let body = `Pedido *#${pedido.numero}* recebido! Total ${formatBRL(total)}.`
  if (ctx.pagamento === 'pix' && cfg?.chavePix) {
    body += `\nPix copia e cola:\n${cfg.chavePix}`
  }
  if (ctx.tipo === 'entrega' && ctx.tempoMin) {
    body += `\nPrevisão ~${ctx.tempoMin} min.`
  }
  body += '\nDigite *menu* se precisar de algo.'
  await sendText(tenant, to, body)
}

/**
 * Ação Finalizar pedido: grava no kanban (Novo) com escolhas do quiz / carrinho.
 * @returns true se o pedido foi gravado (fluxo pode seguir aos próximos nós).
 */
export async function finalizePedidoFromAuto(
  tenant: TenantSnap,
  to: string,
  convId: string,
  confirmMsg?: string,
): Promise<boolean> {
  const conv = await prisma.conversas.findUnique({ where: { id: convId } })
  if (!conv) {
    await sendText(tenant, to, 'Não consegui finalizar o pedido. Digite *menu*.')
    return false
  }
  const ctx = parseCtx(conv.contextoJson)
  const itens = itensFromAutoCtx(ctx)
  if (!itens.length) {
    // Quiz parou em meta ("1 sabor") ou pulou o sabor — não grava pedido fantasma
    await sendText(
      tenant,
      to,
      'Ainda falta escolher o *sabor* (ou o produto). Responda com o número ou o nome, ou digite *menu*.',
    )
    if (ctx.fromSmartPedido) {
      const quiz = ctx.smartQuiz || []
      const answered = (ctx.smartQuizRespostas || []).length
      if (quiz.length > answered) {
        await askSmartQuiz(tenant, to, convId, ctx, answered)
      } else {
        await askSmartTextoLivre(tenant, to, convId, ctx)
      }
    }
    return false
  }
  const obs = quizObs(ctx)
  const respostaLivre =
    (ctx.respostaLivre || '').trim() ||
    readAutoCtx(conv.contextoJson)?.lastUserText?.trim() ||
    ''
  const next: OrderCtx = {
    ...ctx,
    fromSmartPedido: true,
    itens,
    tipo: ctx.tipo ?? 'retirada',
    ...(obs ? { observacoes: obs } : {}),
    respostaLivre: respostaLivre || undefined,
    taxaCentavos: ctx.taxaCentavos ?? 0,
  }
  await commitPedido(tenant, to, convId, conv.clienteId, next, confirmMsg, respostaLivre)
  return true
}

async function matchBairro(empresaId: string, text: string) {
  const bairros = await prisma.bairro.findMany({ where: { empresaId, ativo: true } })
  const n = norm(text)
  return (
    bairros.find((b) => norm(b.nome) === n) ||
    bairros.find((b) => n.includes(norm(b.nome)) || norm(b.nome).includes(n)) ||
    null
  )
}

async function applyBairro(
  tenant: TenantSnap,
  to: string,
  convId: string,
  ctx: OrderCtx,
  bairro: { id: string; nome: string; taxaCentavos: number; tempoMin: number; minimoCentavos: number },
) {
  ctx.bairroId = bairro.id
  ctx.bairroNome = bairro.nome
  ctx.taxaCentavos = bairro.taxaCentavos
  ctx.tempoMin = bairro.tempoMin
  ctx.minimoCentavos = bairro.minimoCentavos
  await sendText(
    tenant,
    to,
    `${bairro.nome}: taxa ${formatBRL(bairro.taxaCentavos)}, ~${bairro.tempoMin} min, mínimo ${formatBRL(bairro.minimoCentavos)}.`,
  )
  await afterEnderecoOrTipo(tenant, to, convId, ctx)
}

export async function handleOrderStep(
  tenant: TenantSnap,
  to: string,
  convId: string,
  clienteId: string,
  estado: string,
  ctxRaw: string,
  incoming: Incoming,
): Promise<boolean> {
  if (!estado.startsWith('pedido_')) return false
  const ctx = parseCtx(ctxRaw)

  // Interactive ids
  if (incoming.kind === 'button' || incoming.kind === 'list') {
    const id = incoming.id

    if (estado === 'pedido_smart_quiz' && id.startsWith('smart_quiz_')) {
      const parts = id.split('_')
      const qi = Number(parts[2])
      const oi = Number(parts[3])
      if (Number.isNaN(qi) || Number.isNaN(oi)) {
        await sendText(tenant, to, 'Opção inválida. Escolha um dos botões.')
        return true
      }
      await advanceSmartQuiz(tenant, to, convId, ctx, qi, oi)
      return true
    }

    if (estado === 'pedido_smart_confirm') {
      if (id === 'smart_ok') {
        await askTipoPedido(tenant, to, convId, ctx)
        return true
      }
      if (id === 'smart_no') {
        ctx.draft = { adicionais: [] }
        await save(convId, 'pedido_smart_texto', ctx)
        await sendText(
          tenant,
          to,
          'Sem problema. Me diga outro item (ex.: *Margherita M* ou só o sabor).',
        )
        return true
      }
    }

    if (estado === 'pedido_smart_tamanho' && id.startsWith('smart_tam_')) {
      const tam = id.slice('smart_tam_'.length)
      const item = await prisma.item.findFirst({
        where: { id: ctx.draft.itemId, empresaId: tenant.empresaId, ativo: true },
      })
      if (!item) {
        await beginSmartPedido(tenant, to, convId)
        return true
      }
      let precos: Record<string, number> = {}
      try {
        precos = JSON.parse(item.precosJson) as Record<string, number>
      } catch {
        precos = {}
      }
      if (precos[tam] == null) {
        await sendText(tenant, to, 'Tamanho inválido. Escolha um dos botões.')
        return true
      }
      ctx.draft.tamanho = tam
      ctx.draft.precoUnitCentavos = precos[tam]
      await askSmartConfirm(tenant, to, convId, ctx)
      return true
    }

    if (estado === 'pedido_tipo') {
      if (id === 'tipo_entrega') {
        ctx.tipo = 'entrega'
        await askEndereco(tenant, to, convId, ctx)
        return true
      }
      if (id === 'tipo_retirada') {
        ctx.tipo = 'retirada'
        ctx.taxaCentavos = 0
        const cfg = await getConfig(tenant.empresaId)
        ctx.tempoMin = cfg?.tempoEsperaMin ?? 30
        await afterEnderecoOrTipo(tenant, to, convId, ctx)
        return true
      }
    }

    if (estado === 'pedido_categoria') {
      if (id.startsWith('cats_more_')) {
        await askCategorias(tenant, to, convId, ctx, Number(id.split('_').pop()))
        return true
      }
      if (id.startsWith('cat_')) {
        await askSabores(tenant, to, convId, ctx, id.slice(4), 0)
        return true
      }
    }

    if (estado === 'pedido_sabor') {
      if (id.startsWith('items_more_')) {
        const parts = id.split('_')
        // items_more_{categoriaId}_{page}
        const page = Number(parts.pop())
        const categoriaId = parts.slice(2).join('_')
        await askSabores(tenant, to, convId, ctx, categoriaId, page)
        return true
      }
      if (id.startsWith('item_')) {
        await askTamanho(tenant, to, convId, ctx, id.slice(5))
        return true
      }
    }

    if (estado === 'pedido_tamanho' && id.startsWith('tam_')) {
      const tam = id.slice(4)
      const item = await prisma.item.findFirst({
        where: { id: ctx.draft.itemId, empresaId: tenant.empresaId },
      })
      if (!item) return true
      const p = precos(item)
      ctx.draft.tamanho = tam
      ctx.draft.precoUnitCentavos = p[tam] ?? 0
      ctx.draft.nome = item.nome
      await askAdicionais(tenant, to, convId, ctx)
      return true
    }

    if (estado === 'pedido_adicionais') {
      if (id === 'ad_skip') {
        await askQtd(tenant, to, convId, ctx)
        return true
      }
      if (id.startsWith('ad_')) {
        const ad = await prisma.adicional.findFirst({
          where: { id: id.slice(3), empresaId: tenant.empresaId, ativo: true },
        })
        if (ad) {
          ctx.draft.adicionais = [
            ...ctx.draft.adicionais.filter((a) => a.id !== ad.id),
            { id: ad.id, nome: ad.nome, precoCentavos: ad.precoCentavos },
          ]
        }
        await askQtd(tenant, to, convId, ctx)
        return true
      }
    }

    if (estado === 'pedido_qtd' && id.startsWith('qtd_')) {
      const qtd = Number(id.slice(4))
      if (!ctx.draft.itemId || !ctx.draft.nome || ctx.draft.precoUnitCentavos == null) return true
      const line: CartItem = {
        itemId: ctx.draft.itemId,
        nome: ctx.draft.nome,
        tamanho: ctx.draft.tamanho ?? 'U',
        quantidade: qtd || 1,
        precoUnitCentavos: ctx.draft.precoUnitCentavos,
        adicionais: ctx.draft.adicionais,
      }
      ctx.itens.push(line)
      ctx.draft = { adicionais: [] }
      await afterItemAdded(tenant, to, convId, ctx)
      return true
    }

    if (estado === 'pedido_mais') {
      if (id === 'mais_sim') {
        await askCategorias(tenant, to, convId, ctx)
        return true
      }
      if (id === 'mais_nao') {
        await askObs(tenant, to, convId, ctx)
        return true
      }
    }

    if (estado === 'pedido_obs') {
      if (id === 'obs_nao') {
        ctx.observacoes = undefined
        await askPagamento(tenant, to, convId, ctx)
        return true
      }
      if (id === 'obs_sim') {
        await save(convId, 'pedido_obs_texto', ctx)
        await sendText(tenant, to, 'Digite as observações:')
        return true
      }
    }

    if (estado === 'pedido_pagto') {
      if (id === 'pag_pix') {
        ctx.pagamento = 'pix'
        ctx.trocoCentavos = null
        await askResumo(tenant, to, convId, ctx)
        return true
      }
      if (id === 'pag_cartao') {
        ctx.pagamento = 'cartao'
        ctx.trocoCentavos = null
        await askResumo(tenant, to, convId, ctx)
        return true
      }
      if (id === 'pag_dinheiro') {
        ctx.pagamento = 'dinheiro'
        await save(convId, 'pedido_troco', ctx)
        await sendButtons(tenant, to, 'Precisa de troco?', [
          { id: 'troco_nao', title: 'Não' },
          { id: 'troco_sim', title: 'Sim' },
        ])
        return true
      }
    }

    if (estado === 'pedido_troco') {
      if (id === 'troco_nao') {
        ctx.trocoCentavos = null
        await askResumo(tenant, to, convId, ctx)
        return true
      }
      if (id === 'troco_sim') {
        await save(convId, 'pedido_troco_valor', ctx)
        await sendText(tenant, to, 'Troco para quanto? (ex.: 50 ou 50,00)')
        return true
      }
    }

    if (estado === 'pedido_resumo') {
      if (id === 'resumo_ok') {
        await commitPedido(tenant, to, convId, clienteId, ctx)
        return true
      }
      if (id === 'resumo_alt') {
        await startOrder(tenant, to, convId)
        return true
      }
      if (id === 'resumo_cancel') {
        await save(convId, 'idle', emptyOrderCtx())
        await sendText(tenant, to, 'Pedido cancelado. Digite *menu*.')
        return true
      }
    }

    if (estado === 'pedido_bairro_lista' || estado === 'pedido_fora_area') {
      if (id === 'fora_retirada') {
        ctx.tipo = 'retirada'
        ctx.taxaCentavos = 0
        ctx.bairroId = undefined
        ctx.bairroNome = undefined
        ctx.endereco = undefined
        const cfg = await getConfig(tenant.empresaId)
        ctx.tempoMin = cfg?.tempoEsperaMin ?? 30
        await afterEnderecoOrTipo(tenant, to, convId, ctx)
        return true
      }
      if (id === 'fora_menu') {
        await save(convId, 'idle', emptyOrderCtx())
        await sendText(tenant, to, 'Ok. Digite *menu*.')
        return true
      }
      if (id.startsWith('bairro_')) {
        const b = await prisma.bairro.findFirst({
          where: { id: id.slice(7), empresaId: tenant.empresaId, ativo: true },
        })
        if (!b) {
          await sendText(tenant, to, 'Bairro inválido.')
          return true
        }
        await applyBairro(tenant, to, convId, ctx, b)
        return true
      }
    }
  }

  // Quiz do Iniciar pedido (texto em vez de botão)
  if (estado === 'pedido_smart_quiz' && incoming.kind === 'text') {
    const idx = ctx.smartQuizIdx ?? 0
    const perguntas = ctx.smartQuiz || []
    const q = perguntas[idx]
    if (!q) {
      await askSmartTextoLivre(tenant, to, convId, ctx)
      return true
    }
    const oi = matchEnqueteOption(
      incoming.text,
      q.opcoes.map((o) => o.texto),
    )
    if (oi < 0) {
      await sendText(tenant, to, 'Não entendi. Escolha uma das opções ou toque no botão.')
      return true
    }
    await advanceSmartQuiz(tenant, to, convId, ctx, idx, oi)
    return true
  }

  // Pedido inteligente (texto livre → cardápio)
  if (estado === 'pedido_smart_texto' && incoming.kind === 'text') {
    const hit = await matchCatalogFromText(tenant.empresaId, incoming.text)
    if (!hit) {
      await sendText(
        tenant,
        to,
        'Não achei esse item no cardápio. Tente o nome do sabor (ex.: *Calabresa*) ou digite *cardapio* / *menu*.',
      )
      return true
    }
    await applyCatalogHit(tenant, to, convId, ctx, hit)
    return true
  }

  if (estado === 'pedido_smart_tamanho' && incoming.kind === 'text') {
    const item = await prisma.item.findFirst({
      where: { id: ctx.draft.itemId, empresaId: tenant.empresaId, ativo: true },
    })
    if (!item) {
      await beginSmartPedido(tenant, to, convId)
      return true
    }
    let precos: Record<string, number> = {}
    try {
      precos = JSON.parse(item.precosJson) as Record<string, number>
    } catch {
      precos = {}
    }
    const tam = Object.keys(precos).length
      ? parseTamanhoFromText(incoming.text, tamanhoLabels(precos))
      : null
    if (!tam || precos[tam] == null) {
      await sendText(tenant, to, 'Não entendi o tamanho. Use um dos botões (P, M ou G).')
      return true
    }
    ctx.draft.tamanho = tam
    ctx.draft.precoUnitCentavos = precos[tam]
    await askSmartConfirm(tenant, to, convId, ctx)
    return true
  }

  // Texto / localização
  if (estado === 'pedido_endereco') {
    if (incoming.kind === 'location') {
      ctx.endereco =
        incoming.address ||
        incoming.name ||
        `Localização (${incoming.lat.toFixed(5)}, ${incoming.lng.toFixed(5)})`
      await save(convId, 'pedido_bairro_texto', ctx)
      await sendText(tenant, to, 'Qual o *bairro* da entrega?')
      return true
    }
    if (incoming.kind === 'text') {
      ctx.endereco = incoming.text.trim()
      const maybe = await matchBairro(tenant.empresaId, incoming.text)
      if (maybe) {
        await applyBairro(tenant, to, convId, ctx, maybe)
        return true
      }
      await save(convId, 'pedido_bairro_texto', ctx)
      await sendText(tenant, to, 'Qual o *bairro*? (se não atendermos, oferecemos retirada)')
      return true
    }
  }

  if (estado === 'pedido_bairro_texto' && incoming.kind === 'text') {
    const b = await matchBairro(tenant.empresaId, incoming.text)
    if (!b) {
      const bairros = await prisma.bairro.findMany({
        where: { empresaId: tenant.empresaId, ativo: true },
        take: 10,
      })
      await save(convId, 'pedido_fora_area', ctx)
      await sendText(tenant, to, 'Fora da área de entrega.')
      if (bairros.length) {
        await sendList(
          tenant,
          to,
          'Bairros atendidos (ou escolha retirada):',
          'Bairros',
          [
            ...bairros.map((x) => ({
              id: `bairro_${x.id}`,
              title: x.nome,
              description: `Taxa ${formatBRL(x.taxaCentavos)}`,
            })),
          ].slice(0, 9).concat([{ id: 'fora_retirada', title: 'Retirada no balcão', description: 'Sem taxa' }]),
        )
        await save(convId, 'pedido_bairro_lista', ctx)
      } else {
        await sendButtons(tenant, to, 'Prefere retirada?', [
          { id: 'fora_retirada', title: 'Retirada' },
          { id: 'fora_menu', title: 'Menu' },
        ])
      }
      return true
    }
    await applyBairro(tenant, to, convId, ctx, b)
    return true
  }

  if (estado === 'pedido_obs_texto' && incoming.kind === 'text') {
    ctx.observacoes = incoming.text.trim() || undefined
    await askPagamento(tenant, to, convId, ctx)
    return true
  }

  if (estado === 'pedido_troco_valor' && incoming.kind === 'text') {
    const cents = parseBRLToCentavos(incoming.text)
    if (cents == null || cents < totalPedido(ctx)) {
      await sendText(
        tenant,
        to,
        `Valor inválido. Informe um valor ≥ ${formatBRL(totalPedido(ctx))}.`,
      )
      return true
    }
    ctx.trocoCentavos = cents
    await askResumo(tenant, to, convId, ctx)
    return true
  }

  // Não entendeu neste estado
  await sendText(tenant, to, 'Não entendi. Use os botões ou digite *menu* / *cancelar*.')
  return true
}

export async function lastOrderStatus(tenant: TenantSnap, to: string, clienteId: string) {
  const p = await prisma.pedido.findFirst({
    where: { empresaId: tenant.empresaId, clienteId },
    orderBy: { createdAt: 'desc' },
  })
  if (!p) {
    await sendText(tenant, to, 'Nenhum pedido neste número. Digite *menu*.')
    return
  }
  await sendText(
    tenant,
    to,
    `Pedido *#${p.numero}* — status: *${p.status}*\nTotal ${formatBRL(p.totalCentavos)}\nDigite *menu*.`,
  )
}
