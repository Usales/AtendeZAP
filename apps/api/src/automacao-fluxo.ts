/** Schema + matching gratuito de intenções (sem LLM). */

export type StepTipo =
  | 'whatsapp'
  | 'mensagem'
  | 'enquete'
  | 'pergunta_livre'
  | 'digitando'
  | 'espera'
  | 'encerrar'
  | 'intencao'
  | 'acao'
  | 'comando_direto'
  | 'loja'

export type AcaoBuiltIn =
  | 'cardapio'
  | 'horario'
  | 'pedido'
  | 'finalizar_pedido'
  | 'atendente'
  | 'menu'
  | 'arquivo'

export type FluxoAnexo = {
  id: string
  tipo: 'image' | 'video' | 'audio' | 'document'
  nome: string
  mime: string
  file: string
}

export type IntentRamo = {
  id: string
  rotulo: string
  /** Frases/palavras que o cliente pode usar (uma ideia por linha no painel). */
  frases: string[]
  nextStepId: string | null
}

export type PrecoOpProximo = 'somar' | 'subtrair' | 'multiplicar' | 'dividir'

const OPS_PROXIMO = new Set<string>(['somar', 'subtrair', 'multiplicar', 'dividir'])

/** Opção de pergunta do Iniciar pedido (com ramo opcional no canvas). */
export type PedidoOpcao = {
  id: string
  texto: string
  nextStepId: string | null
  valorCentavos: number | null
  opProximo: PrecoOpProximo | null
}

/** Perguntas (enquetes) embutidas na ação Iniciar pedido. */
export type PedidoPergunta = {
  id: string
  texto: string
  opcoes: PedidoOpcao[]
}

/** Opção da enquete (nó tipo enquete) — ramo opcional no canvas. */
export type EnqueteOpcao = {
  id: string
  texto: string
  nextStepId: string | null
}

export type FluxoStep = {
  id: string
  tipo: StepTipo
  texto: string
  opcoes: EnqueteOpcao[]
  delayMs: number
  digitando: boolean
  ramos: IntentRamo[]
  /** Próximo passo linear (preferência; espelho do 1º “normal” em nextStepIds). */
  nextStepId: string | null
  /** Saídas múltiplas (ex.: WhatsApp → Mensagem + Comando Direto). */
  nextStepIds: string[]
  /** Fallback da intenção quando nada casa. */
  fallbackNextId: string | null
  acao: AcaoBuiltIn | null
  /** Anexos da ação "arquivo" (metadados; bytes em uploads/). */
  anexos: FluxoAnexo[]
  /** Quiz do Iniciar pedido (só relevante com acao === 'pedido'). */
  perguntas: PedidoPergunta[]
  /** Posição no canvas (estilo n8n). */
  x: number
  y: number
  /** Nó Loja: envia pin WhatsApp no gatilho de endereço. */
  enviarLocalizacao: boolean
}

export type FluxoDoc = { steps: FluxoStep[] }

export type AutoCtx = {
  automacaoId: string
  waitingStepId: string | null
  falhas: number
  /** Último texto do cliente (ex.: ao sair de uma intenção → Iniciar pedido). */
  lastUserText?: string
}

const TIPOS = new Set<string>([
  'whatsapp',
  'mensagem',
  'enquete',
  'pergunta_livre',
  'digitando',
  'espera',
  'encerrar',
  'intencao',
  'acao',
  'comando_direto',
  'loja',
])

const ACOES = new Set<string>([
  'cardapio',
  'horario',
  'pedido',
  'finalizar_pedido',
  'atendente',
  'menu',
  'arquivo',
])
const ANEXO_TIPOS = new Set(['image', 'video', 'audio', 'document'])

function parseAnexosStep(raw: unknown): FluxoAnexo[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      const a = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const tipo = String(a.tipo || '')
      if (!ANEXO_TIPOS.has(tipo)) return null
      const id = String(a.id || '').trim()
      const file = String(a.file || '').trim()
      if (!id || !file) return null
      return {
        id,
        tipo: tipo as FluxoAnexo['tipo'],
        nome: String(a.nome || file).slice(0, 120),
        mime: String(a.mime || 'application/octet-stream').slice(0, 120),
        file,
      }
    })
    .filter((x): x is FluxoAnexo => Boolean(x))
    .slice(0, 10)
}

function parseValorCentavos(raw: unknown): number | null {
  if (raw == null || raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n)
}

function parseOpProximo(raw: unknown): PrecoOpProximo | null {
  const s = String(raw || '').trim()
  return OPS_PROXIMO.has(s) ? (s as PrecoOpProximo) : null
}

function parsePedidoOpcao(raw: unknown): PedidoOpcao | null {
  if (typeof raw === 'string') {
    const texto = raw.trim().slice(0, 120)
    if (!texto) return null
    return { id: uid(), texto, nextStepId: null, valorCentavos: null, opProximo: null }
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const texto = String(o.texto ?? o.label ?? '').trim().slice(0, 120)
  if (!texto) return null
  return {
    id: String(o.id || uid()).slice(0, 40),
    texto,
    nextStepId: o.nextStepId ? String(o.nextStepId) : null,
    valorCentavos: parseValorCentavos(o.valorCentavos),
    opProximo: parseOpProximo(o.opProximo),
  }
}

export function parseEnqueteOpcao(raw: unknown): EnqueteOpcao | null {
  if (typeof raw === 'string') {
    const texto = raw.trim().slice(0, 120)
    if (!texto) return null
    return { id: uid(), texto, nextStepId: null }
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const texto = String(o.texto ?? o.label ?? o.title ?? '').trim().slice(0, 120)
  if (!texto) return null
  return {
    id: String(o.id || uid()).slice(0, 40),
    texto,
    nextStepId: o.nextStepId ? String(o.nextStepId) : null,
  }
}

export function parseEnqueteOpcoes(raw: unknown): EnqueteOpcao[] {
  if (!Array.isArray(raw)) return []
  return raw.map(parseEnqueteOpcao).filter((x): x is EnqueteOpcao => Boolean(x)).slice(0, 10)
}

export function enqueteTitulos(opcoes: EnqueteOpcao[]): string[] {
  return opcoes.map((o) => o.texto).filter(Boolean)
}

export function parsePedidoPerguntas(raw: unknown): PedidoPergunta[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      const p = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const texto = String(p.texto ?? '').trim().slice(0, 200)
      const opcoes = Array.isArray(p.opcoes)
        ? p.opcoes
            .map(parsePedidoOpcao)
            .filter((x): x is PedidoOpcao => Boolean(x))
            .slice(0, 24)
        : []
      if (!texto || opcoes.length < 2) return null
      return {
        id: String(p.id || uid()).slice(0, 40),
        texto,
        opcoes,
      }
    })
    .filter((x): x is PedidoPergunta => Boolean(x))
    .slice(0, 8)
}

export function normalizeIntentText(s: string) {
  return s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function uid() {
  return `s_${Math.random().toString(36).slice(2, 10)}`
}

function parseRamo(raw: unknown): IntentRamo {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const frases = Array.isArray(r.frases)
    ? r.frases.map((x) => String(x).trim()).filter(Boolean).slice(0, 1000)
    : typeof r.frases === 'string'
      ? String(r.frases)
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean)
          .slice(0, 1000)
      : []
  return {
    id: String(r.id || uid()),
    rotulo: String(r.rotulo || 'Ramo').slice(0, 80),
    frases,
    nextStepId: r.nextStepId ? String(r.nextStepId) : null,
  }
}

export function parseFluxoDoc(raw: string): FluxoDoc {
  try {
    const p = JSON.parse(raw || '{}') as { steps?: unknown[] }
    const steps: FluxoStep[] = Array.isArray(p.steps)
      ? p.steps.map((item) => {
          const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
          const tipo = TIPOS.has(String(s.tipo)) ? (String(s.tipo) as StepTipo) : 'mensagem'
          const acaoRaw = s.acao != null ? String(s.acao) : ''
          return {
            id: String(s.id || uid()),
            tipo,
            texto: String(s.texto ?? ''),
            opcoes: parseEnqueteOpcoes(s.opcoes),
            delayMs: Math.max(0, Math.min(60_000, Number(s.delayMs) || 0)),
            digitando: Boolean(s.digitando),
            ramos: Array.isArray(s.ramos) ? s.ramos.map(parseRamo).slice(0, 20) : [],
            ...(() => {
              const ids = parseNextStepIds(s)
              return { nextStepIds: ids, nextStepId: ids[0] ?? null }
            })(),
            fallbackNextId: s.fallbackNextId ? String(s.fallbackNextId) : null,
            acao: ACOES.has(acaoRaw) ? (acaoRaw as AcaoBuiltIn) : null,
            anexos: parseAnexosStep(s.anexos),
            perguntas: parsePedidoPerguntas(s.perguntas),
            x: Number.isFinite(Number(s.x)) ? Number(s.x) : 80,
            y: Number.isFinite(Number(s.y)) ? Number(s.y) : 80,
            enviarLocalizacao: Boolean(s.enviarLocalizacao),
          }
        })
      : []
    // layout automático se todos caíram no default 80,80
    const overlap = steps.filter((s) => s.x === 80 && s.y === 80).length === steps.length && steps.length > 1
    if (overlap) {
      steps.forEach((s, i) => {
        s.x = 120 + (i % 3) * 280
        s.y = 100 + Math.floor(i / 3) * 180
      })
    }
    // WhatsApp: nextStepId linear ignora Comando Direto (regra paralela).
    for (const s of steps) {
      if (s.tipo !== 'whatsapp' || !s.nextStepIds.length) continue
      const primary = s.nextStepIds.find(
        (id) => steps.find((t) => t.id === id)?.tipo !== 'comando_direto',
      )
      if (primary) s.nextStepId = primary
    }
    return { steps }
  } catch {
    return { steps: [] }
  }
}

/** Frase contígua como palavras inteiras — evita "oi" dentro de "noite". */
function containsAsWords(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false
  return ` ${haystack} `.includes(` ${needle} `)
}

/** Score 0–1: o quanto o texto do cliente casa com a frase-exemplo. */
export function scoreIntentPhrase(userRaw: string, phraseRaw: string): number {
  const user = normalizeIntentText(userRaw)
  const phrase = normalizeIntentText(phraseRaw)
  if (!user || !phrase) return 0
  if (user === phrase) return 1
  // substring só com limites de palavra (senão "oi" ∈ "boa noite")
  // ponytail: frase curta enterrada em texto longo (ex. resposta "Endereço da…") ≠ pergunta
  if (containsAsWords(user, phrase)) {
    if (user.length - phrase.length > 40) return 0
    const uTok = user.split(' ').filter(Boolean).length
    const pTok = phrase.split(' ').filter(Boolean).length
    if (pTok <= 2 && uTok > pTok + 6) return 0
    return phrase.length >= 4 ? 0.92 : 0.75
  }
  if (containsAsWords(phrase, user) && user.length >= 4) return 0.8

  const ut = new Set(user.split(' ').filter((t) => t.length > 1))
  const pt = phrase.split(' ').filter((t) => t.length > 1)
  if (!pt.length || !ut.size) return 0
  let hit = 0
  for (const t of pt) if (ut.has(t)) hit++
  const overlap = hit / pt.length
  // exige pelo menos um token “forte” (≥4) ou overlap alto
  const strong = pt.some((t) => t.length >= 4 && ut.has(t))
  if (!strong && overlap < 0.67) return 0
  return overlap * 0.7
}

export function matchIntentRamos(
  userText: string,
  ramos: IntentRamo[],
  minScore = 0.55,
): { ramo: IntentRamo; score: number } | null {
  let best: { ramo: IntentRamo; score: number } | null = null
  for (const ramo of ramos) {
    for (const frase of ramo.frases) {
      const score = scoreIntentPhrase(userText, frase)
      if (score < minScore) continue
      if (!best || score > best.score) best = { ramo, score }
    }
  }
  return best
}

/** Prefixo configurável no nó Comando Direto (uma frase por linha). */
function normalizeComandoPrefix(s: string) {
  return s
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
}

export function matchComandoDiretoPrefix(userText: string, prefixRaw: string): boolean {
  const user = normalizeComandoPrefix(userText)
  if (!user) return false
  const prefixes = prefixRaw
    .split('\n')
    .map((p) => normalizeComandoPrefix(p))
    .filter(Boolean)
  return prefixes.some((p) => user.startsWith(p))
}

/** Extrai itens de pedido pronto (linhas "- Sabor | … | Qtd: N | Total: R$ …"). */
export function parseReadyPedidoText(text: string): {
  itens: {
    itemId: string
    nome: string
    tamanho: string
    quantidade: number
    precoUnitCentavos: number
    adicionais: []
  }[]
  observacoes: string
} {
  const observacoes = text.trim().slice(0, 2000)
  const itens: {
    itemId: string
    nome: string
    tamanho: string
    quantidade: number
    precoUnitCentavos: number
    adicionais: []
  }[] = []

  // Linhas com bullet; também pega "- item | …" no meio da mensagem (sem quebra).
  const chunks: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^[-•*–—]\s*/.test(line)) chunks.push(line.replace(/^[-•*–—]\s*/, ''))
    else {
      for (const m of line.matchAll(/[-•*–—]\s*([^|\n]+(?:\s*\|\s*[^|\n]+)*)/g)) {
        if (m[1]) chunks.push(m[1].trim())
      }
    }
  }
  for (const body of chunks) {
    if (!body) continue
    const parts = body.split('|').map((p) => p.trim()).filter(Boolean)
    const nome = (parts[0] || body).slice(0, 120)
    let tamanho = ''
    let qtd = 1
    let lineTotal = 0
    for (const part of parts) {
      const tam = part.match(/^Tam\.?\s*(.+)$/i)
      if (tam) {
        tamanho = tam[1]!.trim().slice(0, 40)
        continue
      }
      if (/^(inteira|meia(\s*a\s*meia)?)$/i.test(part) && !tamanho) {
        tamanho = part.slice(0, 40)
        continue
      }
      const q = part.match(/^Qtd\.?\s*:?\s*(\d+)/i)
      if (q) {
        qtd = Math.max(1, Number(q[1]) || 1)
        continue
      }
      const money = part.match(/R\$\s*([\d.]+,\d{2}|\d+)/i)
      if (money) {
        const cents = parseBRLLoose(money[1]!)
        if (cents != null) lineTotal = cents
      }
    }
    const unit = qtd > 0 ? Math.round(lineTotal / qtd) : lineTotal
    itens.push({
      itemId: 'cmd',
      nome,
      tamanho: tamanho || '—',
      quantidade: qtd,
      precoUnitCentavos: unit,
      adicionais: [],
    })
  }

  if (!itens.length) {
    const totalM = text.match(/Total:\s*R\$\s*([\d.]+,\d{2}|\d+)/i)
    const total = totalM ? parseBRLLoose(totalM[1]!) ?? 0 : 0
    itens.push({
      itemId: 'cmd',
      nome: 'Pedido pronto',
      tamanho: '—',
      quantidade: 1,
      precoUnitCentavos: total,
      adicionais: [],
    })
  }

  return { itens, observacoes }
}

function parseBRLLoose(raw: string): number | null {
  const cleaned = raw.replace(/\s/g, '').replace(/\./g, '').replace(',', '.')
  const n = Number(cleaned)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}

export function matchEnqueteOption(userText: string, opcoes: string[]): number {
  const n = normalizeIntentText(userText)
  if (!n) return -1
  // número 1..N
  if (/^\d+$/.test(n)) {
    const i = Number(n) - 1
    if (i >= 0 && i < opcoes.length) return i
  }
  let best = -1
  let bestScore = 0
  opcoes.forEach((opt, i) => {
    const score = scoreIntentPhrase(n, opt)
    if (score > bestScore) {
      bestScore = score
      best = i
    }
  })
  return bestScore >= 0.55 ? best : -1
}

function parseNextStepIds(s: Record<string, unknown>): string[] {
  const fromArr = Array.isArray(s.nextStepIds)
    ? s.nextStepIds.map((x) => String(x || '').trim()).filter(Boolean)
    : []
  if (fromArr.length) return [...new Set(fromArr)].slice(0, 20)
  if (s.nextStepId) return [String(s.nextStepId)]
  return []
}

/** Escolhe o próximo linear; no WhatsApp ignora Comando Direto (regra paralela). */
export function nextLinearStep(steps: FluxoStep[], currentId: string): FluxoStep | null {
  const i = steps.findIndex((s) => s.id === currentId)
  if (i < 0) return null
  const cur = steps[i]!
  const ids =
    cur.nextStepIds?.length > 0
      ? cur.nextStepIds
      : cur.nextStepId
        ? [cur.nextStepId]
        : []
  if (ids.length) {
    if (cur.tipo === 'whatsapp') {
      for (const id of ids) {
        const t = steps.find((s) => s.id === id)
        if (t && t.tipo !== 'comando_direto') return t
      }
      return null
    }
    const hit = steps.find((s) => s.id === ids[0])
    if (hit) return hit
  }
  return steps[i + 1] ?? null
}

/** Entrada do fluxo: nó WhatsApp (se existir) ou o primeiro passo. */
export function entryStepId(steps: FluxoStep[]): string | null {
  if (!steps.length) return null
  const wa = steps.find((s) => s.tipo === 'whatsapp')
  if (!wa) return steps[0]!.id
  const next = nextLinearStep(steps, wa.id)
  return next?.id ?? wa.id
}

export function readAutoCtx(contextoJson: string): AutoCtx | null {
  try {
    const p = JSON.parse(contextoJson || '{}') as { auto?: Partial<AutoCtx> }
    if (!p.auto?.automacaoId) return null
    const last = p.auto.lastUserText != null ? String(p.auto.lastUserText).trim() : ''
    return {
      automacaoId: String(p.auto.automacaoId),
      waitingStepId: p.auto.waitingStepId ? String(p.auto.waitingStepId) : null,
      falhas: Math.max(0, Number(p.auto.falhas) || 0),
      ...(last ? { lastUserText: last.slice(0, 500) } : {}),
    }
  } catch {
    return null
  }
}

export function writeAutoCtx(
  contextoJson: string,
  auto: AutoCtx | null,
): string {
  let base: Record<string, unknown> = {}
  try {
    base = JSON.parse(contextoJson || '{}') as Record<string, unknown>
  } catch {
    base = {}
  }
  if (!auto) {
    delete base.auto
  } else {
    base.auto = auto
  }
  return JSON.stringify(base)
}
