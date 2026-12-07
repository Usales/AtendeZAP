/** Schema + matching gratuito de intenções (sem LLM). */

export type StepTipo =
  | 'whatsapp'
  | 'mensagem'
  | 'enquete'
  | 'digitando'
  | 'espera'
  | 'encerrar'
  | 'intencao'
  | 'acao'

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

/** Opção de pergunta do Iniciar pedido (com ramo opcional no canvas). */
export type PedidoOpcao = {
  id: string
  texto: string
  nextStepId: string | null
}

/** Perguntas (enquetes) embutidas na ação Iniciar pedido. */
export type PedidoPergunta = {
  id: string
  texto: string
  opcoes: PedidoOpcao[]
}

export type FluxoStep = {
  id: string
  tipo: StepTipo
  texto: string
  opcoes: string[]
  delayMs: number
  digitando: boolean
  ramos: IntentRamo[]
  /** Próximo passo explícito; se null, usa o seguinte na lista. */
  nextStepId: string | null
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
  'digitando',
  'espera',
  'encerrar',
  'intencao',
  'acao',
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

function parsePedidoOpcao(raw: unknown): PedidoOpcao | null {
  if (typeof raw === 'string') {
    const texto = raw.trim().slice(0, 80)
    if (!texto) return null
    return { id: uid(), texto, nextStepId: null }
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const texto = String(o.texto ?? o.label ?? '').trim().slice(0, 80)
  if (!texto) return null
  return {
    id: String(o.id || uid()).slice(0, 40),
    texto,
    nextStepId: o.nextStepId ? String(o.nextStepId) : null,
  }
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
            opcoes: Array.isArray(s.opcoes)
              ? s.opcoes.map((x) => String(x).trim()).filter(Boolean).slice(0, 10)
              : [],
            delayMs: Math.max(0, Math.min(60_000, Number(s.delayMs) || 0)),
            digitando: Boolean(s.digitando),
            ramos: Array.isArray(s.ramos) ? s.ramos.map(parseRamo).slice(0, 20) : [],
            nextStepId: s.nextStepId ? String(s.nextStepId) : null,
            fallbackNextId: s.fallbackNextId ? String(s.fallbackNextId) : null,
            acao: ACOES.has(acaoRaw) ? (acaoRaw as AcaoBuiltIn) : null,
            anexos: parseAnexosStep(s.anexos),
            perguntas: parsePedidoPerguntas(s.perguntas),
            x: Number.isFinite(Number(s.x)) ? Number(s.x) : 80,
            y: Number.isFinite(Number(s.y)) ? Number(s.y) : 80,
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
  if (containsAsWords(user, phrase)) return phrase.length >= 4 ? 0.92 : 0.75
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

export function nextLinearStep(steps: FluxoStep[], currentId: string): FluxoStep | null {
  const i = steps.findIndex((s) => s.id === currentId)
  if (i < 0) return null
  const cur = steps[i]!
  if (cur.nextStepId) return steps.find((s) => s.id === cur.nextStepId) ?? null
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
