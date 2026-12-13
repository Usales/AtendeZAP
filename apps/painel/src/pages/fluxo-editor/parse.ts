import {
  type AcaoBuiltIn,
  type EnqueteOpcao,
  type FluxoAnexo,
  type OutPort,
  type PedidoOpcao,
  type PedidoPergunta,
  type PrecoOpProximo,
  type Step,
  type StepTipo,
  ensureLojaRamos,
  ACOES,
  DEFAULT_PORT,
  OPS_PROXIMO,
  TOOLS,
  defaultStep,
  emptyEnqueteOpcao,
  emptyOpcao,
  uid,
} from './types'

export function parseEnqueteOpcao(raw: unknown): EnqueteOpcao | null {
  if (typeof raw === 'string') {
    const texto = raw.trim().slice(0, 120)
    if (!texto) return null
    return emptyEnqueteOpcao(texto)
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const texto = String(o.texto ?? o.label ?? o.title ?? '').trim().slice(0, 120)
  if (!texto && !o.id) return null
  return {
    id: String(o.id || uid()),
    texto,
    nextStepId: o.nextStepId ? String(o.nextStepId) : null,
  }
}

export function syncNextIds(ids: string[], steps: Step[]): { nextStepIds: string[]; nextStepId: string | null } {
  const uniq = [...new Set(ids.filter(Boolean))]
  const byId = new Map(steps.map((s) => [s.id, s]))
  const primary =
    uniq.find((id) => byId.get(id)?.tipo !== 'comando_direto') ?? uniq[0] ?? null
  return { nextStepIds: uniq, nextStepId: primary }
}

export function parseOutPort(raw: unknown): OutPort {
  if (raw && typeof raw === 'object') {
    const o = raw as { side?: string; t?: number }
    if (o.side === 't' || o.side === 'r' || o.side === 'b' || o.side === 'l') {
      return { side: o.side, t: Math.min(1, Math.max(0, Number(o.t) || 0.5)) }
    }
  }
  return { ...DEFAULT_PORT }
}

export function reaisFromCentavos(c: number | null | undefined): string {
  if (c == null) return ''
  return (c / 100).toFixed(2).replace('.', ',')
}

export function centavosFromReaisInput(raw: string): number | null {
  const t = raw.trim().replace(/\s/g, '')
  if (!t) return null
  const normalized = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t.replace(',', '.')
  const n = Number(normalized)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}

function parseOpcao(raw: unknown): PedidoOpcao | null {
  if (typeof raw === 'string') {
    const texto = raw.trim()
    if (!texto) return null
    return { id: uid(), texto, nextStepId: null, valorCentavos: null, opProximo: null }
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const texto = String(o.texto ?? '')
  const valorN = o.valorCentavos == null || o.valorCentavos === '' ? NaN : Number(o.valorCentavos)
  const op = String(o.opProximo || '').trim()
  const opOk = OPS_PROXIMO.some((x) => x.id && x.id === op)
  return {
    id: String(o.id || uid()),
    texto,
    nextStepId: o.nextStepId ? String(o.nextStepId) : null,
    valorCentavos: Number.isFinite(valorN) && valorN >= 0 ? Math.round(valorN) : null,
    opProximo: opOk ? (op as PrecoOpProximo) : null,
  }
}

function parsePerguntas(raw: unknown): PedidoPergunta[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      const p = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const texto = String(p.texto ?? '')
      const opcoes = Array.isArray(p.opcoes)
        ? p.opcoes.map(parseOpcao).filter((x): x is PedidoOpcao => Boolean(x)).slice(0, 24)
        : []
      if (!texto.trim() && !opcoes.some((o) => o.texto.trim())) return null
      return {
        id: String(p.id || uid()),
        texto,
        opcoes: opcoes.length >= 2 ? opcoes : [...opcoes, emptyOpcao(), emptyOpcao()].slice(0, 24),
      }
    })
    .filter((x): x is PedidoPergunta => Boolean(x))
    .slice(0, 8)
}

function parseAnexos(raw: unknown): FluxoAnexo[] {
  if (!Array.isArray(raw)) return []
  const ok = new Set(['image', 'video', 'audio', 'document'])
  return raw
    .map((item) => {
      const a = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const tipo = String(a.tipo || '')
      if (!ok.has(tipo) || !a.id || !a.file) return null
      return {
        id: String(a.id),
        tipo: tipo as FluxoAnexo['tipo'],
        nome: String(a.nome || a.file).slice(0, 120),
        mime: String(a.mime || 'application/octet-stream'),
        file: String(a.file),
      }
    })
    .filter((x): x is FluxoAnexo => Boolean(x))
    .slice(0, 10)
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'))
    reader.readAsDataURL(file)
  })
}

/** Gatilho único: se faltar, injeta e liga ao primeiro passo. */
export function ensureWhatsapp(steps: Step[]): Step[] {
  if (steps.some((s) => s.tipo === 'whatsapp')) return steps
  const wa = defaultStep('whatsapp', 40, 140)
  if (steps[0]) {
    wa.nextStepId = steps[0].id
    wa.nextStepIds = [steps[0].id]
  }
  return [wa, ...steps]
}

export function parseFluxo(raw: string): Step[] {
  try {
    const p = JSON.parse(raw || '{}') as { steps?: Partial<Step>[] }
    const ok = new Set(TOOLS.map((t) => t.tipo))
    const steps = Array.isArray(p.steps)
      ? p.steps
          .filter((s) => String(s?.tipo) !== 'catalogo')
          .map((s, i) => ({
          id: String(s.id || uid()),
          tipo: (ok.has(s.tipo as StepTipo) ? s.tipo : 'mensagem') as StepTipo,
          texto: String(s.texto ?? ''),
          opcoes: Array.isArray(s.opcoes)
            ? s.opcoes.map(parseEnqueteOpcao).filter((x): x is EnqueteOpcao => Boolean(x))
            : [],
          delayMs: Math.max(0, Number(s.delayMs) || 0),
          digitando: Boolean(s.digitando),
          ramos: Array.isArray(s.ramos)
            ? s.ramos.map((r) => ({
                id: String(r?.id || uid()),
                rotulo: String(r?.rotulo || 'Ramo'),
                frases: Array.isArray(r?.frases) ? r.frases.map(String) : [],
                nextStepId: r?.nextStepId ? String(r.nextStepId) : null,
              }))
            : [],
          ...(() => {
            const rawIds = Array.isArray(s.nextStepIds)
              ? s.nextStepIds.map(String).filter(Boolean)
              : s.nextStepId
                ? [String(s.nextStepId)]
                : []
            const uniq = [...new Set(rawIds)]
            return {
              nextStepIds: uniq,
              nextStepId: uniq[0] ?? null,
            }
          })(),
          fallbackNextId: s.fallbackNextId ? String(s.fallbackNextId) : null,
          acao: (ACOES.some((a) => a.id === s.acao) ? s.acao : null) as AcaoBuiltIn | null,
          anexos: parseAnexos(s.anexos),
          perguntas: parsePerguntas(s.perguntas),
          x: Number.isFinite(Number(s.x)) ? Number(s.x) : 120 + (i % 3) * 280,
          y: Number.isFinite(Number(s.y)) ? Number(s.y) : 100 + Math.floor(i / 3) * 180,
          outPort: parseOutPort(s.outPort),
          enviarLocalizacao: Boolean(s.enviarLocalizacao),
        }))
      : []
    const withWa = ensureWhatsapp(steps).map((s) =>
      s.tipo === 'loja' ? { ...s, ramos: ensureLojaRamos(s.ramos) } : s,
    )
    return withWa.map((s) => {
      const cur = s.nextStepIds?.length ? s.nextStepIds : s.nextStepId ? [s.nextStepId] : []
      return { ...s, ...syncNextIds(cur, withWa) }
    })
  } catch {
    return []
  }
}