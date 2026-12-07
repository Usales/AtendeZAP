import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'

type StepTipo =
  | 'mensagem'
  | 'enquete'
  | 'digitando'
  | 'espera'
  | 'encerrar'
  | 'intencao'
  | 'acao'

type AcaoBuiltIn = 'cardapio' | 'horario' | 'pedido' | 'atendente' | 'menu' | 'arquivo'

type FluxoAnexo = {
  id: string
  tipo: 'image' | 'video' | 'audio' | 'document'
  nome: string
  mime: string
  file: string
}

type IntentRamo = {
  id: string
  rotulo: string
  frases: string[]
  nextStepId: string | null
}

type PortSide = 't' | 'r' | 'b' | 'l'
type OutPort = { side: PortSide; t: number }

type Step = {
  id: string
  tipo: StepTipo
  texto: string
  opcoes: string[]
  delayMs: number
  digitando: boolean
  ramos: IntentRamo[]
  nextStepId: string | null
  fallbackNextId: string | null
  acao: AcaoBuiltIn | null
  anexos: FluxoAnexo[]
  x: number
  y: number
  outPort: OutPort
}

const NODE_W = 260
const DEFAULT_PORT: OutPort = { side: 'r', t: 0.4 }

function parseOutPort(raw: unknown): OutPort {
  if (raw && typeof raw === 'object') {
    const o = raw as { side?: string; t?: number }
    if (o.side === 't' || o.side === 'r' || o.side === 'b' || o.side === 'l') {
      return { side: o.side, t: Math.min(1, Math.max(0, Number(o.t) || 0.5)) }
    }
  }
  return { ...DEFAULT_PORT }
}

const EXEMPLOS_CARDAPIO = [
  'cardapio',
  'cardápio',
  'menu',
  'quero o cardapio',
  'me manda o cardapio',
  'gostaria do cardápio',
  'ver cardapio',
  'ver o menu',
  'quais os pratos',
  'o que voces tem',
  'preços',
  'lista de produtos',
]

const TRASH_PATH =
  'M9 3h6l1 2h4v2H4V5h4l1-2Zm1 6h2v8h-2V9Zm4 0h2v8h-2V9ZM7 9h2v8H7V9Zm-1 12h12a1 1 0 0 0 1-1V8H5v12a1 1 0 0 0 1 1Z'

type Automacao = {
  id: string
  titulo: string
  ativo: boolean
  fluxoJson: string
}

const TOOLS: { tipo: StepTipo; label: string; hint: string; color: string; icon: string }[] = [
  {
    tipo: 'mensagem',
    label: 'Mensagem',
    hint: 'Texto ao cliente',
    color: '#1f7a4d',
    icon: 'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8A2.5 2.5 0 0 1 17.5 16H10l-4.2 3.15A.75.75 0 0 1 4.5 18.6V16H6.5A2.5 2.5 0 0 1 4 13.5v-8Z',
  },
  {
    tipo: 'intencao',
    label: 'Intenção',
    hint: 'Entende o que ele escreveu',
    color: '#0f766e',
    icon: 'M5 3.5a2 2 0 0 1 2 2V11h4.5A3.5 3.5 0 0 0 15 7.5V5.5a2 2 0 1 1 4 0v2A7.5 7.5 0 0 1 11.5 15H7v3.5a2 2 0 1 1-4 0v-13a2 2 0 0 1 2-2Z',
  },
  {
    tipo: 'enquete',
    label: 'Enquete',
    hint: 'Opções clicáveis',
    color: '#2563eb',
    icon: 'M5 6.5A1.5 1.5 0 0 1 6.5 5h11A1.5 1.5 0 0 1 19 6.5v1A1.5 1.5 0 0 1 17.5 9h-11A1.5 1.5 0 0 1 5 7.5v-1Zm0 5A1.5 1.5 0 0 1 6.5 10h8A1.5 1.5 0 0 1 16 11.5v1A1.5 1.5 0 0 1 14.5 14h-8A1.5 1.5 0 0 1 5 12.5v-1Zm0 5A1.5 1.5 0 0 1 6.5 15h5A1.5 1.5 0 0 1 13 16.5v1A1.5 1.5 0 0 1 11.5 19h-5A1.5 1.5 0 0 1 5 17.5v-1Z',
  },
  {
    tipo: 'acao',
    label: 'Ação',
    hint: 'Cardápio, pedido, humano…',
    color: '#b45309',
    icon: 'M13.2 3.2a.9.9 0 0 1 .86 1.2L12.6 9H18a.9.9 0 0 1 .7 1.48l-7.4 9.2a.9.9 0 0 1-1.56-.86L11.4 14H6a.9.9 0 0 1-.7-1.48l7.1-9.1a.9.9 0 0 1 .8-.22Z',
  },
  {
    tipo: 'digitando',
    label: 'Digitando…',
    hint: 'Presence no WhatsApp',
    color: '#7c3aed',
    icon: 'M7 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0zm7 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0zm7 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  },
  {
    tipo: 'espera',
    label: 'Espera',
    hint: 'Pausa humana',
    color: '#64748b',
    icon: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Zm0 2a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm.6 2.2v4.05l2.85 1.7a.9.9 0 1 1-.9 1.55l-3.35-2A.9.9 0 0 1 11 12.5V7.7a.9.9 0 0 1 1.8 0Z',
  },
  {
    tipo: 'encerrar',
    label: 'Encerrar',
    hint: 'Fim do fluxo',
    color: '#b91c1c',
    icon: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Zm0 2a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm-2.1 3.4h4.2c.66 0 1.2.54 1.2 1.2v4.2c0 .66-.54 1.2-1.2 1.2h-4.2a1.2 1.2 0 0 1-1.2-1.2v-4.2c0-.66.54-1.2 1.2-1.2Z',
  },
]

function PaletteIcon({ d }: { d: string }) {
  return (
    <span className="n8n-palette-ico" aria-hidden>
      <svg viewBox="0 0 24 24" width="18" height="18">
        <path fill="currentColor" d={d} />
      </svg>
    </span>
  )
}

const ACOES: { id: AcaoBuiltIn; label: string }[] = [
  { id: 'cardapio', label: 'Enviar cardápio' },
  { id: 'arquivo', label: 'Enviar arquivo' },
  { id: 'horario', label: 'Horário / endereço' },
  { id: 'pedido', label: 'Iniciar pedido' },
  { id: 'atendente', label: 'Passar para humano' },
  { id: 'menu', label: 'Menu clássico' },
]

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

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'))
    reader.readAsDataURL(file)
  })
}

function uid() {
  return `s_${Math.random().toString(36).slice(2, 10)}`
}

function toolOf(tipo: StepTipo) {
  return TOOLS.find((t) => t.tipo === tipo) || TOOLS[0]!
}

function parseFluxo(raw: string): Step[] {
  try {
    const p = JSON.parse(raw || '{}') as { steps?: Partial<Step>[] }
    const ok = new Set(TOOLS.map((t) => t.tipo))
    const steps = Array.isArray(p.steps)
      ? p.steps.map((s, i) => ({
          id: String(s.id || uid()),
          tipo: (ok.has(s.tipo as StepTipo) ? s.tipo : 'mensagem') as StepTipo,
          texto: String(s.texto ?? ''),
          opcoes: Array.isArray(s.opcoes) ? s.opcoes.map(String) : [],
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
          nextStepId: s.nextStepId ? String(s.nextStepId) : null,
          fallbackNextId: s.fallbackNextId ? String(s.fallbackNextId) : null,
          acao: (ACOES.some((a) => a.id === s.acao) ? s.acao : null) as AcaoBuiltIn | null,
          anexos: parseAnexos(s.anexos),
          x: Number.isFinite(Number(s.x)) ? Number(s.x) : 120 + (i % 3) * 280,
          y: Number.isFinite(Number(s.y)) ? Number(s.y) : 100 + Math.floor(i / 3) * 180,
          outPort: parseOutPort(s.outPort),
        }))
      : []
    return steps
  } catch {
    return []
  }
}

function defaultStep(tipo: StepTipo, x: number, y: number): Step {
  const base: Step = {
    id: uid(),
    tipo,
    texto: '',
    opcoes: [],
    delayMs: 900,
    digitando: false,
    ramos: [],
    nextStepId: null,
    fallbackNextId: null,
    acao: null,
    anexos: [],
    x,
    y,
    outPort: { ...DEFAULT_PORT },
  }
  switch (tipo) {
    case 'mensagem':
      return { ...base, texto: 'Olá! Como posso ajudar?', digitando: true }
    case 'enquete':
      return {
        ...base,
        texto: 'Escolha uma opção:',
        opcoes: ['Ver cardápio', 'Fazer pedido', 'Falar com atendente'],
        digitando: true,
        delayMs: 700,
      }
    case 'digitando':
      return { ...base, delayMs: 1600, digitando: true }
    case 'espera':
      return { ...base, delayMs: 2500 }
    case 'encerrar':
      return { ...base, texto: 'Atendimento encerrado. Obrigado!', delayMs: 400 }
    case 'intencao':
      return {
        ...base,
        delayMs: 0,
        ramos: [
          {
            id: uid(),
            rotulo: 'Cardápio',
            frases: ['cardapio', 'cardápio', 'menu', 'gostaria do cardapio'],
            nextStepId: null,
          },
          {
            id: uid(),
            rotulo: 'Pedido',
            frases: ['pedido', 'quero pedir'],
            nextStepId: null,
          },
        ],
      }
    case 'acao':
      return { ...base, acao: 'cardapio', delayMs: 500, digitando: true }
  }
}

type Edge = {
  key: string
  fromId: string
  toId: string
  label?: string
  kind: 'next' | 'ramo'
  ramoId?: string
}

function buildEdges(steps: Step[]): Edge[] {
  const edges: Edge[] = []
  const ids = new Set(steps.map((s) => s.id))
  for (const s of steps) {
    if (s.nextStepId && ids.has(s.nextStepId) && s.tipo !== 'intencao') {
      edges.push({ key: `${s.id}>${s.nextStepId}`, fromId: s.id, toId: s.nextStepId, kind: 'next' })
    }
    for (const r of s.ramos) {
      if (r.nextStepId && ids.has(r.nextStepId)) {
        edges.push({
          key: `${s.id}:${r.id}>${r.nextStepId}`,
          fromId: s.id,
          toId: r.nextStepId,
          label: r.rotulo,
          kind: 'ramo',
          ramoId: r.id,
        })
      }
    }
  }
  return edges
}

function headerPortY(s: Step) {
  return s.y + 26
}

function edgeFrom(
  s: Step,
  kind: Edge['kind'],
  portPos: Record<string, { x: number; y: number }>,
  ramoId?: string,
) {
  if (kind === 'ramo' && ramoId) {
    const hit = portPos[`${s.id}:ramo:${ramoId}`]
    if (hit) return hit
  }
  const hit = portPos[`${s.id}:out`]
  if (hit) return hit
  return { x: s.x + NODE_W, y: headerPortY(s) }
}

function edgeTo(s: Step, portPos: Record<string, { x: number; y: number }>) {
  const hit = portPos[`${s.id}:in`]
  if (hit) return hit
  return { x: s.x, y: headerPortY(s) }
}

/** Curva horizontal estilo n8n (sem “corda” ondulada). */
function edgePath(p1: { x: number; y: number }, p2: { x: number; y: number }) {
  const dx = Math.max(48, Math.abs(p2.x - p1.x) * 0.45)
  return `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`
}

function edgeMid(p1: { x: number; y: number }, p2: { x: number; y: number }) {
  const dx = Math.max(48, Math.abs(p2.x - p1.x) * 0.45)
  // ponto médio aproximado da cúbica (t=0.5)
  const x = 0.125 * p1.x + 0.375 * (p1.x + dx) + 0.375 * (p2.x - dx) + 0.125 * p2.x
  const y = 0.125 * p1.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p2.y
  return { x, y }
}

export function MontarAutomacaoPage() {
  const { id } = useParams<{ id: string }>()
  const nav = useNavigate()
  const boardRef = useRef<HTMLDivElement>(null)
  const leaveOkRef = useRef(false)
  const [auto, setAuto] = useState<Automacao | null>(null)
  const [steps, setSteps] = useState<Step[]>([])
  const [savedSteps, setSavedSteps] = useState<Step[]>([])
  const [sel, setSel] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [ready, setReady] = useState(false)
  const [pan, setPan] = useState({ x: 40, y: 40 })
  const [zoom, setZoom] = useState(1)
  const zoomRef = useRef(1)
  const panRef = useRef(pan)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [sizes, setSizes] = useState<Record<string, number>>({})
  const [portPos, setPortPos] = useState<Record<string, { x: number; y: number }>>({})
  const [exOpen, setExOpen] = useState<Record<string, boolean>>({})
  const [uploading, setUploading] = useState(false)
  const [linking, setLinking] = useState<{ fromId: string; ramoId?: string; kind: 'next' | 'ramo' } | null>(null)
  const dragRef = useRef<{
    mode: 'node' | 'pan'
    id?: string
    startX: number
    startY: number
    origX: number
    origY: number
    panX: number
    panY: number
  } | null>(null)
  const stepsRef = useRef(steps)
  useEffect(() => {
    stepsRef.current = steps
  }, [steps])

  function toggleExpand(id: string) {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  function openNode(id: string) {
    setSel(id)
    setExpanded((prev) => ({ ...prev, [id]: true }))
  }

  useEffect(() => {
    zoomRef.current = zoom
  }, [zoom])
  useEffect(() => {
    panRef.current = pan
  }, [pan])

  // wheel zoom precisa de passive:false p/ bloquear scroll da página
  useEffect(() => {
    const el = boardRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const z0 = zoomRef.current
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
      const z1 = Math.min(2.5, Math.max(0.35, z0 * factor))
      if (z1 === z0) return
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const p = panRef.current
      const wx = (mx - p.x) / z0
      const wy = (my - p.y) / z0
      setZoom(z1)
      setPan({ x: mx - wx * z1, y: my - wy * z1 })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [loading])

  useEffect(() => {
    const t = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(t)
  }, [])

  // Trava saída: só sai pelo botão Voltar (evita sair do /automacao com o fluxo no meio).
  useEffect(() => {
    leaveOkRef.current = false
    const path = window.location.pathname
    window.history.pushState({ montarLock: true }, '', path)

    function onPopState() {
      if (leaveOkRef.current) return
      window.history.pushState({ montarLock: true }, '', path)
    }

    function onDocClick(e: MouseEvent) {
      if (leaveOkRef.current) return
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a) return
      if (a.hasAttribute('data-allow-leave')) return
      const href = a.getAttribute('href') || ''
      if (!href || href.startsWith('#') || href.startsWith('http')) return
      if (href.includes('/montar')) return
      e.preventDefault()
      e.stopPropagation()
      setMsg('Use Voltar para sair do editor.')
    }

    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (leaveOkRef.current) return
      e.preventDefault()
      e.returnValue = ''
    }

    window.addEventListener('popstate', onPopState)
    document.addEventListener('click', onDocClick, true)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('popstate', onPopState)
      document.removeEventListener('click', onDocClick, true)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  function sairCancelando() {
    leaveOkRef.current = true
    nav('/automacao')
  }

  useEffect(() => {
    if (!id) return
    setLoading(true)
    api<Automacao[]>('/api/automacoes')
      .then((list) => {
        const found = list.find((a) => a.id === id)
        if (!found) throw new Error('Automação não encontrada')
        setAuto(found)
        const parsed = parseFluxo(found.fluxoJson)
        setSteps(parsed)
        setSavedSteps(structuredClone(parsed))
        setSel(parsed[0]?.id ?? null)
      })
      .catch((e) => setErro(e instanceof Error ? e.message : 'Erro'))
      .finally(() => setLoading(false))
  }, [id])

  const selected = useMemo(() => steps.find((s) => s.id === sel) ?? null, [steps, sel])
  const edges = useMemo(() => buildEdges(steps), [steps])
  const byId = useMemo(() => Object.fromEntries(steps.map((s) => [s.id, s])), [steps])
  const dirty = useMemo(
    () => JSON.stringify(steps) !== JSON.stringify(savedSteps),
    [steps, savedSteps],
  )

  function cancelarAlteracoes() {
    if (!dirty) {
      setMsg('Nada para desfazer.')
      return
    }
    const restored = structuredClone(savedSteps)
    setSteps(restored)
    setLinking(null)
    setErro('')
    setMsg('Alterações desfeitas. Última versão salva restaurada.')
    setSel((cur) => (cur && restored.some((s) => s.id === cur) ? cur : restored[0]?.id ?? null))
  }

  function patchStep(stepId: string, patch: Partial<Step>) {
    setSteps((prev) => prev.map((s) => (s.id === stepId ? { ...s, ...patch } : s)))
  }

  function addNode(tipo: StepTipo) {
    const rect = boardRef.current?.getBoundingClientRect()
    const cx = rect ? rect.width / 2 : 400
    const cy = rect ? rect.height / 2 : 300
    const x = (cx - pan.x) / zoom - 130
    const y = (cy - pan.y) / zoom - 40
    const step = defaultStep(tipo, Math.round(x), Math.round(y))
    setSteps((prev) => [...prev, step])
    openNode(step.id)
    setMsg('')
  }

  function removeStep(stepId: string) {
    setSteps((prev) =>
      prev
        .filter((s) => s.id !== stepId)
        .map((s) => ({
          ...s,
          nextStepId: s.nextStepId === stepId ? null : s.nextStepId,
          fallbackNextId: s.fallbackNextId === stepId ? null : s.fallbackNextId,
          ramos: s.ramos.map((r) => ({
            ...r,
            nextStepId: r.nextStepId === stepId ? null : r.nextStepId,
          })),
        })),
    )
    if (sel === stepId) setSel(null)
    setLinking(null)
  }

  function connectTo(toId: string) {
    if (!linking || linking.fromId === toId) return
    setSteps((prev) =>
      prev.map((s) => {
        if (s.id !== linking.fromId) return s
        if (linking.kind === 'next') return { ...s, nextStepId: toId }
        return {
          ...s,
          ramos: s.ramos.map((r) => (r.id === linking.ramoId ? { ...r, nextStepId: toId } : r)),
        }
      }),
    )
    setLinking(null)
  }

  function removeEdge(edge: Edge) {
    setSteps((prev) =>
      prev.map((s) => {
        if (s.id !== edge.fromId) return s
        if (edge.kind === 'next') return { ...s, nextStepId: null }
        return {
          ...s,
          ramos: s.ramos.map((r) => (r.id === edge.ramoId ? { ...r, nextStepId: null } : r)),
        }
      }),
    )
  }

  function onBoardPointerDown(e: ReactPointerEvent) {
    if ((e.target as HTMLElement).closest('.n8n-node')) return
    dragRef.current = {
      mode: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origX: 0,
      origY: 0,
      panX: pan.x,
      panY: pan.y,
    }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  function measurePorts() {
    const board = boardRef.current
    if (!board) return
    const z = zoomRef.current || 1
    const next: Record<string, { x: number; y: number }> = {}
    board.querySelectorAll<HTMLElement>('[data-port-id]').forEach((el) => {
      const id = el.getAttribute('data-port-id')
      const article = el.closest('.n8n-node') as HTMLElement | null
      if (!id || !article) return
      const stepId = article.getAttribute('data-step-id')
      const step = stepsRef.current.find((s) => s.id === stepId)
      if (!step) return
      const ar = article.getBoundingClientRect()
      const pr = el.getBoundingClientRect()
      next[id] = {
        x: step.x + (pr.left + pr.width / 2 - ar.left) / z,
        y: step.y + (pr.top + pr.height / 2 - ar.top) / z,
      }
    })
    setPortPos((prev) => {
      const keys = Object.keys(next)
      if (keys.length === Object.keys(prev).length && keys.every((k) => prev[k]?.x === next[k]?.x && prev[k]?.y === next[k]?.y)) {
        return prev
      }
      return next
    })
  }

  useEffect(() => {
    const t = requestAnimationFrame(() => measurePorts())
    return () => cancelAnimationFrame(t)
  }, [steps, sizes, expanded, zoom, loading])

  function onBoardPointerMove(e: ReactPointerEvent) {
    const d = dragRef.current
    if (!d) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    if (d.mode === 'pan') {
      setPan({ x: d.panX + dx, y: d.panY + dy })
      return
    }
    if (d.mode === 'node' && d.id) {
      const z = zoomRef.current
      patchStep(d.id, {
        x: Math.round(d.origX + dx / z),
        y: Math.round(d.origY + dy / z),
      })
    }
  }

  function onBoardPointerUp() {
    dragRef.current = null
    requestAnimationFrame(() => measurePorts())
  }

  function startNodeDrag(e: ReactPointerEvent, step: Step) {
    if ((e.target as HTMLElement).closest('.n8n-port, .n8n-node-btn, .n8n-node-body, .n8n-edge-del')) return
    e.stopPropagation()
    openNode(step.id)
    dragRef.current = {
      mode: 'node',
      id: step.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: step.x,
      origY: step.y,
      panX: pan.x,
      panY: pan.y,
    }
    boardRef.current?.setPointerCapture(e.pointerId)
  }

  function beginLink(fromId: string, kind: 'next' | 'ramo', ramoId?: string) {
    setLinking({ fromId, kind, ramoId })
    openNode(fromId)
  }

  async function addArquivos(stepId: string, files: FileList | null) {
    if (!auto || !files?.length) return
    setUploading(true)
    setErro('')
    try {
      const added: FluxoAnexo[] = []
      for (const file of Array.from(files).slice(0, 10)) {
        const dataBase64 = await readFileAsBase64(file)
        const res = await api<{ anexo: FluxoAnexo }>(`/api/automacoes/${auto.id}/anexos`, {
          method: 'POST',
          body: JSON.stringify({
            nome: file.name,
            mime: file.type || 'application/octet-stream',
            dataBase64,
          }),
        })
        added.push(res.anexo)
      }
      setSteps((prev) =>
        prev.map((s) =>
          s.id === stepId
            ? { ...s, acao: 'arquivo', anexos: [...s.anexos, ...added].slice(0, 10) }
            : s,
        ),
      )
      setMsg('Arquivo(s) anexado(s). Salve o fluxo.')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha no upload')
    } finally {
      setUploading(false)
    }
  }

  async function removeArquivo(stepId: string, anexo: FluxoAnexo) {
    if (!auto) return
    try {
      await api(`/api/automacoes/${auto.id}/anexos/${anexo.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ file: anexo.file }),
      })
    } catch {
      // arquivo pode já ter sido removido; segue limpando o passo
    }
    setSteps((prev) =>
      prev.map((s) =>
        s.id === stepId ? { ...s, anexos: s.anexos.filter((a) => a.id !== anexo.id) } : s,
      ),
    )
  }

  async function salvar() {
    if (!auto) return
    setSaving(true)
    setErro('')
    setMsg('')
    try {
      const snapshot = structuredClone(steps)
      const updated = await api<Automacao>(`/api/automacoes/${auto.id}`, {
        method: 'PUT',
        body: JSON.stringify({ fluxoJson: JSON.stringify({ steps: snapshot }) }),
      })
      setAuto(updated)
      setSavedSteps(snapshot)
      setMsg('Fluxo salvo.')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setSaving(false)
    }
  }

  if (!id) return <Navigate to="/automacao" replace />

  return (
    <div className={`montar-wrap n8n-wrap ${ready ? 'is-ready' : ''}`}>
      <div className="montar-canvas-bg" aria-hidden>
        <div className="login-wa-pattern" />
        <div className="login-orb login-orb-a" />
        <div className="login-orb login-orb-b" />
      </div>

      <header className="montar-top">
        <button type="button" className="btn-ghost montar-back" onClick={() => sairCancelando()} title="Sair do editor">
          ← Voltar
        </button>
        <div className="montar-top-title">
          <strong>{auto?.titulo || 'Automação'}</strong>
          <span className="muted">Editor de fluxo · arraste nós · conecte as saídas</span>
        </div>
        <div className="montar-top-actions">
          {linking && (
            <button type="button" className="btn secondary" onClick={() => setLinking(null)}>
              Cancelar ligação
            </button>
          )}
          {(msg || erro) && (
            <span className={erro ? 'error' : 'ok'} style={{ fontSize: '0.85rem' }}>
              {erro || msg}
            </span>
          )}
          <button
            type="button"
            className="btn secondary"
            disabled={loading || !dirty}
            onClick={() => cancelarAlteracoes()}
          >
            Cancelar
          </button>
          <button type="button" className="btn" disabled={saving || loading} onClick={() => void salvar()}>
            {saving ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </header>

      {loading ? (
        <div className="montar-loading muted">Carregando…</div>
      ) : (
        <div className="n8n-body">
          <aside className="n8n-palette" aria-label="Nós">
            <p className="montar-rail-label">Nós</p>
            {TOOLS.map((t) => (
              <button
                key={t.tipo}
                type="button"
                className="n8n-palette-item"
                style={{ ['--node-accent' as string]: t.color }}
                title={t.hint}
                onClick={() => addNode(t.tipo)}
              >
                <PaletteIcon d={t.icon} />
                <span>
                  <strong>{t.label}</strong>
                  <small>{t.hint}</small>
                </span>
              </button>
            ))}
            <p className="n8n-hint muted">
              Ponto da esquerda recebe; o da direita liga a resposta/ação. Em Intenção, cada ramo tem o seu.
            </p>
          </aside>

          <div
            ref={boardRef}
            className={`n8n-board ${linking ? 'linking' : ''}`}
            onPointerDown={onBoardPointerDown}
            onPointerMove={onBoardPointerMove}
            onPointerUp={onBoardPointerUp}
            onPointerCancel={onBoardPointerUp}
          >
            <div
              className="n8n-world"
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            >
              <svg className="n8n-edges" aria-hidden>
                {edges.map((e) => {
                  const a = byId[e.fromId]
                  const b = byId[e.toId]
                  if (!a || !b) return null
                  const p1 = edgeFrom(a, e.kind, portPos, e.ramoId)
                  const p2 = edgeTo(b, portPos)
                  const mid = edgeMid(p1, p2)
                  return (
                    <g key={e.key} className={`n8n-edge n8n-edge-${e.kind}`}>
                      <path d={edgePath(p1, p2)} />
                      {e.label && (
                        <text x={mid.x} y={mid.y - 14} textAnchor="middle">
                          {e.label}
                        </text>
                      )}
                    </g>
                  )
                })}
              </svg>

              {edges.map((e) => {
                const a = byId[e.fromId]
                const b = byId[e.toId]
                if (!a || !b) return null
                const mid = edgeMid(edgeFrom(a, e.kind, portPos, e.ramoId), edgeTo(b, portPos))
                return (
                  <button
                    key={`del-${e.key}`}
                    type="button"
                    className="n8n-edge-del"
                    title="Remover ligação"
                    style={{ left: mid.x, top: mid.y }}
                    onPointerDown={(ev) => ev.stopPropagation()}
                    onClick={(ev) => {
                      ev.stopPropagation()
                      removeEdge(e)
                    }}
                  >
                    <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden>
                      <path fill="currentColor" d={TRASH_PATH} />
                    </svg>
                  </button>
                )
              })}

              {steps.map((s) => {
                const t = toolOf(s.tipo)
                const isSel = sel === s.id
                const open = Boolean(expanded[s.id])
                return (
                  <article
                    key={s.id}
                    data-step-id={s.id}
                    ref={(el) => {
                      if (!el) return
                      const h = el.offsetHeight
                      if (sizes[s.id] !== h) {
                        setSizes((prev) => (prev[s.id] === h ? prev : { ...prev, [s.id]: h }))
                      }
                    }}
                    className={`n8n-node ${isSel ? 'on' : ''} ${open ? 'is-open' : ''} n8n-tipo-${s.tipo}`}
                    style={{
                      left: s.x,
                      top: s.y,
                      ['--node-accent' as string]: t.color,
                    }}
                    onPointerDown={(e) => startNodeDrag(e, s)}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (linking) connectTo(s.id)
                      else openNode(s.id)
                    }}
                  >
                    <button
                      type="button"
                      className="n8n-port n8n-in-port"
                      data-port-id={`${s.id}:in`}
                      title="Entrada"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (linking) connectTo(s.id)
                        else openNode(s.id)
                      }}
                    />

                    <header className="n8n-node-head">
                      <span className="n8n-node-accent" />
                      <button
                        type="button"
                        className="n8n-node-btn n8n-node-trash"
                        title="Excluir nó"
                        onClick={(e) => {
                          e.stopPropagation()
                          removeStep(s.id)
                        }}
                      >
                        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
                          <path fill="currentColor" d={TRASH_PATH} />
                        </svg>
                      </button>
                      <div className="n8n-node-title">
                        <strong>{t.label}</strong>
                        <small>
                          {s.tipo === 'acao'
                            ? ACOES.find((a) => a.id === s.acao)?.label
                            : s.tipo === 'intencao'
                              ? `${s.ramos.length} ramo(s)`
                              : s.texto
                                ? s.texto.slice(0, 42)
                                : t.hint}
                        </small>
                      </div>
                      <button
                        type="button"
                        className={`n8n-node-btn n8n-node-chevron ${open ? 'open' : ''}`}
                        title={open ? 'Recolher' : 'Expandir'}
                        onClick={(e) => {
                          e.stopPropagation()
                          setSel(s.id)
                          toggleExpand(s.id)
                        }}
                      >
                        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                          <path fill="currentColor" d="M7.4 9.2 12 13.8l4.6-4.6 1.4 1.4L12 16.6 6 10.6z" />
                        </svg>
                      </button>
                    </header>

                    {s.tipo !== 'encerrar' && s.tipo !== 'intencao' && (
                      <button
                        type="button"
                        className="n8n-port n8n-out-port"
                        data-port-id={`${s.id}:out`}
                        title="Clique para ligar ao próximo nó"
                        onClick={(e) => {
                          e.stopPropagation()
                          beginLink(s.id, 'next')
                        }}
                      />
                    )}

                    {open && (
                      <div className="n8n-node-body" onPointerDown={(e) => e.stopPropagation()}>
                        {(s.tipo === 'mensagem' || s.tipo === 'enquete' || s.tipo === 'encerrar') && (
                          <label>
                            Texto
                            <textarea
                              rows={3}
                              value={s.texto}
                              onChange={(e) => patchStep(s.id, { texto: e.target.value })}
                            />
                          </label>
                        )}

                        {s.tipo === 'enquete' && (
                          <label>
                            Opções (uma por linha)
                            <textarea
                              rows={3}
                              value={s.opcoes.join('\n')}
                              onChange={(e) =>
                                patchStep(s.id, {
                                  opcoes: e.target.value
                                    .split('\n')
                                    .map((x) => x.trim())
                                    .filter(Boolean)
                                    .slice(0, 10),
                                })
                              }
                            />
                          </label>
                        )}

                        {s.tipo === 'acao' && (
                          <>
                            <label>
                              Ação
                              <select
                                value={s.acao || 'cardapio'}
                                onChange={(e) => patchStep(s.id, { acao: e.target.value as AcaoBuiltIn })}
                              >
                                {ACOES.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {s.acao === 'arquivo' && (
                              <>
                                <label>
                                  Legenda (opcional)
                                  <textarea
                                    rows={2}
                                    value={s.texto}
                                    placeholder="Texto junto com o arquivo"
                                    onChange={(e) => patchStep(s.id, { texto: e.target.value })}
                                  />
                                </label>
                                <div className="anexo-drop n8n-anexo-drop">
                                  <div className="anexo-head">
                                    <span>Arquivos ({s.anexos.length})</span>
                                    <label className={`anexo-add ${uploading ? 'busy' : ''}`}>
                                      {uploading ? 'Enviando…' : '+ Adicionar'}
                                      <input
                                        type="file"
                                        multiple
                                        hidden
                                        disabled={uploading}
                                        onChange={(e) => {
                                          void addArquivos(s.id, e.target.files)
                                          e.target.value = ''
                                        }}
                                      />
                                    </label>
                                  </div>
                                  {s.anexos.length > 0 && (
                                    <ul className="anexo-list">
                                      {s.anexos.map((a) => (
                                        <li key={a.id}>
                                          <span className="badge">{a.tipo}</span>
                                          <span className="anexo-name" title={a.nome}>
                                            {a.nome}
                                          </span>
                                          <button
                                            type="button"
                                            className="n8n-node-btn n8n-node-trash"
                                            title="Remover"
                                            onClick={() => void removeArquivo(s.id, a)}
                                          >
                                            ×
                                          </button>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>
                              </>
                            )}
                          </>
                        )}

                        {(s.tipo === 'digitando' || s.tipo === 'espera' || s.tipo === 'mensagem' || s.tipo === 'acao') && (
                          <label>
                            Tempo (ms)
                            <input
                              type="number"
                              min={0}
                              max={60000}
                              step={100}
                              value={s.delayMs}
                              onChange={(e) => patchStep(s.id, { delayMs: Number(e.target.value) || 0 })}
                            />
                          </label>
                        )}

                        {(s.tipo === 'mensagem' || s.tipo === 'enquete' || s.tipo === 'acao') && (
                          <label className="n8n-check">
                            <input
                              type="checkbox"
                              checked={s.digitando}
                              onChange={(e) => patchStep(s.id, { digitando: e.target.checked })}
                            />
                            <span>Digitando… antes</span>
                          </label>
                        )}

                        {s.tipo === 'intencao' && (
                          <div className="n8n-ramos">
                            {s.ramos.map((r, ri) => (
                              <div key={r.id} className="n8n-ramo">
                                <div className="n8n-ramo-top">
                                  <input
                                    value={r.rotulo}
                                    placeholder="Nome do ramo"
                                    onChange={(e) => {
                                      const ramos = s.ramos.map((x, i) =>
                                        i === ri ? { ...x, rotulo: e.target.value } : x,
                                      )
                                      patchStep(s.id, { ramos })
                                    }}
                                  />
                                  <button
                                    type="button"
                                    className="n8n-node-btn n8n-node-trash"
                                    title="Remover ramo"
                                    onClick={() =>
                                      patchStep(s.id, { ramos: s.ramos.filter((_, i) => i !== ri) })
                                    }
                                  >
                                    ×
                                  </button>
                                </div>
                                <textarea
                                  rows={3}
                                  placeholder="Frases que o cliente pode usar (uma por linha)"
                                  value={r.frases.join('\n')}
                                  onChange={(e) => {
                                    const frases = e.target.value
                                      .split('\n')
                                      .map((x) => x.trim())
                                      .filter(Boolean)
                                    const ramos = s.ramos.map((x, i) => (i === ri ? { ...x, frases } : x))
                                    patchStep(s.id, { ramos })
                                  }}
                                />
                                <button
                                  type="button"
                                  className="n8n-port n8n-ramo-port"
                                  data-port-id={`${s.id}:ramo:${r.id}`}
                                  title="Ligar este ramo à resposta/ação"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    beginLink(s.id, 'ramo', r.id)
                                  }}
                                />
                              </div>
                            ))}
                            <button
                              type="button"
                              className="btn secondary"
                              onClick={() =>
                                patchStep(s.id, {
                                  ramos: [
                                    ...s.ramos,
                                    { id: uid(), rotulo: 'Novo ramo', frases: [], nextStepId: null },
                                  ],
                                })
                              }
                            >
                              + Ramo
                            </button>
                            <div className={`n8n-examples ${exOpen[s.id] !== false ? 'is-open' : ''}`}>
                              <div className="n8n-examples-head">
                                <strong>Exemplo — Cardápio</strong>
                                <button
                                  type="button"
                                  className={`n8n-node-btn n8n-node-chevron ${exOpen[s.id] !== false ? 'open' : ''}`}
                                  title={exOpen[s.id] !== false ? 'Recolher exemplo' : 'Expandir exemplo'}
                                  onClick={() =>
                                    setExOpen((prev) => ({
                                      ...prev,
                                      [s.id]: prev[s.id] === false,
                                    }))
                                  }
                                >
                                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                                    <path
                                      fill="currentColor"
                                      d="M7.4 9.2 12 13.8l4.6-4.6 1.4 1.4L12 16.6 6 10.6z"
                                    />
                                  </svg>
                                </button>
                              </div>
                              {exOpen[s.id] !== false && (
                                <>
                                  <pre>{EXEMPLOS_CARDAPIO.join('\n')}</pre>
                                  <button
                                    type="button"
                                    className="btn secondary"
                                    onClick={() => {
                                      const idx = s.ramos.findIndex((r) => /card[aá]pio/i.test(r.rotulo))
                                      if (idx >= 0) {
                                        const ramos = s.ramos.map((r, i) =>
                                          i === idx ? { ...r, frases: [...EXEMPLOS_CARDAPIO] } : r,
                                        )
                                        patchStep(s.id, { ramos })
                                        return
                                      }
                                      patchStep(s.id, {
                                        ramos: [
                                          ...s.ramos,
                                          {
                                            id: uid(),
                                            rotulo: 'Cardápio',
                                            frases: [...EXEMPLOS_CARDAPIO],
                                            nextStepId: null,
                                          },
                                        ],
                                      })
                                    }}
                                  >
                                    Aplicar no ramo Cardápio
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                )
              })}

              {steps.length === 0 && (
                <div className="n8n-empty">
                  Adicione nós na barra à esquerda e conecte como no n8n.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {!loading && (
        <div className="n8n-status muted">
          Scroll: zoom · arraste o fundo para mover
          {selected ? ` · ${toolOf(selected.tipo).label}` : ''}
          {linking ? ' · clique no nó de destino para ligar' : ''}
          {` · ${Math.round(zoom * 100)}%`}
        </div>
      )}
    </div>
  )
}
