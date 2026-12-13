import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import { buildEdges, edgeFrom, edgeMid, edgePath, edgeTo, type Edge } from './fluxo-editor/edges'
import { PaletteIcon } from './fluxo-editor/PaletteIcon'
import { parseFluxo, readFileAsBase64, syncNextIds } from './fluxo-editor/parse'
import {
  type AcaoBuiltIn,
  type Automacao,
  type FluxoAnexo,
  type PrecoOpProximo,
  type Step,
  type StepTipo,
  ACOES,
  COPY_PATH,
  EXEMPLOS_CARDAPIO,
  FINALIZAR_MSG_EXEMPLO,
  FINALIZAR_PLACEHOLDERS,
  OPS_PROXIMO,
  PEDIDO_PERGUNTA_DEFAULT,
  PEDIDO_PROMPT_EXEMPLO,
  TOOLS,
  TRASH_PATH,
  LOJA_DB_ICON,
  WA_ICON,
  WA_NODE,
  defaultStep,
  emptyEnqueteOpcao,
  emptyOpcao,
  toolOf,
  uid,
} from './fluxo-editor/types'
import { LojaNodePanel } from './fluxo-editor/LojaNodePanel'
import { ValorInput } from './fluxo-editor/ValorInput'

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
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [linking, setLinking] = useState<{
    fromId: string
    ramoId?: string
    perguntaId?: string
    opcaoId?: string
    kind: 'next' | 'ramo' | 'quiz' | 'enquete' | 'all'
  } | null>(null)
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
    setPendingDelete((cur) => (cur && cur !== id ? null : cur))
    const step = stepsRef.current.find((s) => s.id === id)
    if (step?.tipo === 'whatsapp') return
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
    if (tipo === 'whatsapp') {
      const existing = stepsRef.current.find((s) => s.tipo === 'whatsapp')
      if (existing) {
        setSel(existing.id)
        setMsg('O nó WhatsApp já está no fluxo — é a entrada da automação.')
        return
      }
    }
    const rect = boardRef.current?.getBoundingClientRect()
    const cx = rect ? rect.width / 2 : 400
    const cy = rect ? rect.height / 2 : 300
    const iconTipo = tipo === 'whatsapp' || tipo === 'loja'
    const x = (cx - pan.x) / zoom - (iconTipo ? WA_NODE / 2 : 130)
    const y = (cy - pan.y) / zoom - (iconTipo ? WA_NODE / 2 : 40)
    const step = defaultStep(tipo, Math.round(x), Math.round(y))
    setSteps((prev) => [...prev, step])
    openNode(step.id)
    setMsg('')
  }

  function removeStep(stepId: string) {
    setSteps((prev) => {
      const filtered = prev.filter((s) => s.id !== stepId)
      return filtered.map((s) => {
        const cur = (
          s.nextStepIds?.length ? s.nextStepIds : s.nextStepId ? [s.nextStepId] : []
        ).filter((id) => id !== stepId)
        return {
          ...s,
          ...syncNextIds(cur, filtered),
          fallbackNextId: s.fallbackNextId === stepId ? null : s.fallbackNextId,
          ramos: s.ramos.map((r) => ({
            ...r,
            nextStepId: r.nextStepId === stepId ? null : r.nextStepId,
          })),
          perguntas: s.perguntas.map((p) => ({
            ...p,
            opcoes: p.opcoes.map((o) => ({
              ...o,
              nextStepId: o.nextStepId === stepId ? null : o.nextStepId,
            })),
          })),
          opcoes: s.opcoes.map((o) => ({
            ...o,
            nextStepId: o.nextStepId === stepId ? null : o.nextStepId,
          })),
        }
      })
    })
    if (sel === stepId) setSel(null)
    setLinking(null)
    setPendingDelete(null)
  }

  /** Cópia fiel do nó (mesma config/ligações de saída); ids internos novos. */
  function duplicateStep(stepId: string) {
    const src = stepsRef.current.find((s) => s.id === stepId)
    if (!src || src.tipo === 'whatsapp') return
    const copy: Step = {
      ...src,
      id: uid(),
      x: src.x + 36,
      y: src.y + 36,
      ramos: src.ramos.map((r) => ({ ...r, id: uid() })),
      opcoes: src.opcoes.map((o) => ({ ...o, id: uid() })),
      perguntas: src.perguntas.map((p) => ({
        ...p,
        id: uid(),
        opcoes: p.opcoes.map((o) => ({ ...o, id: uid() })),
      })),
      anexos: src.anexos.map((a) => ({ ...a, id: uid() })),
      outPort: { ...src.outPort },
    }
    setSteps((prev) => [...prev, copy])
    setPendingDelete(null)
    openNode(copy.id)
    setMsg('Nó duplicado.')
  }

  function connectTo(toId: string) {
    if (!linking || linking.fromId === toId) return
    const target = stepsRef.current.find((s) => s.id === toId)
    if (target?.tipo === 'whatsapp') return
    setSteps((prev) =>
      prev.map((s) => {
        if (s.id !== linking.fromId) return s
        if (linking.kind === 'all') {
          // Saída principal + todas as opções/ramos → mesmo destino.
          const cur = s.nextStepIds?.length
            ? s.nextStepIds
            : s.nextStepId
              ? [s.nextStepId]
              : []
          const nextIds =
            s.tipo === 'whatsapp'
              ? cur.includes(toId)
                ? cur
                : [...cur, toId]
              : [toId]
          return {
            ...s,
            ...syncNextIds(nextIds, prev),
            ramos: s.ramos.map((r) => ({ ...r, nextStepId: toId })),
            opcoes: s.opcoes.map((o) => ({ ...o, nextStepId: toId })),
            perguntas: s.perguntas.map((p) => ({
              ...p,
              opcoes: p.opcoes.map((o) => ({ ...o, nextStepId: toId })),
            })),
          }
        }
        if (linking.kind === 'next') {
          const cur = s.nextStepIds?.length
            ? s.nextStepIds
            : s.nextStepId
              ? [s.nextStepId]
              : []
          // WhatsApp: várias saídas (regra + fluxo normal). Demais: substitui.
          const nextIds =
            s.tipo === 'whatsapp'
              ? cur.includes(toId)
                ? cur
                : [...cur, toId]
              : [toId]
          return { ...s, ...syncNextIds(nextIds, prev) }
        }
        if (linking.kind === 'quiz') {
          return {
            ...s,
            perguntas: s.perguntas.map((p) =>
              p.id !== linking.perguntaId
                ? p
                : {
                    ...p,
                    opcoes: p.opcoes.map((o) =>
                      o.id === linking.opcaoId ? { ...o, nextStepId: toId } : o,
                    ),
                  },
            ),
          }
        }
        if (linking.kind === 'enquete') {
          return {
            ...s,
            opcoes: s.opcoes.map((o) =>
              o.id === linking.opcaoId ? { ...o, nextStepId: toId } : o,
            ),
          }
        }
        return {
          ...s,
          ramos: s.ramos.map((r) => (r.id === linking.ramoId ? { ...r, nextStepId: toId } : r)),
        }
      }),
    )
    setLinking(null)
    setMsg(
      linking.kind === 'all'
        ? 'Todas as saídas deste nó foram ligadas ao destino.'
        : '',
    )
  }

  function removeEdge(edge: Edge) {
    setSteps((prev) =>
      prev.map((s) => {
        if (s.id !== edge.fromId) return s
        if (edge.kind === 'next') {
          const cur = s.nextStepIds?.length
            ? s.nextStepIds
            : s.nextStepId
              ? [s.nextStepId]
              : []
          return { ...s, ...syncNextIds(cur.filter((id) => id !== edge.toId), prev) }
        }
        if (edge.kind === 'quiz') {
          return {
            ...s,
            perguntas: s.perguntas.map((p) =>
              p.id !== edge.perguntaId
                ? p
                : {
                    ...p,
                    opcoes: p.opcoes.map((o) =>
                      o.id === edge.opcaoId ? { ...o, nextStepId: null } : o,
                    ),
                  },
            ),
          }
        }
        if (edge.kind === 'enquete') {
          return {
            ...s,
            opcoes: s.opcoes.map((o) =>
              o.id === edge.opcaoId ? { ...o, nextStepId: null } : o,
            ),
          }
        }
        return {
          ...s,
          ramos: s.ramos.map((r) => (r.id === edge.ramoId ? { ...r, nextStepId: null } : r)),
        }
      }),
    )
  }

  function onBoardPointerDown(e: ReactPointerEvent) {
    if ((e.target as HTMLElement).closest('.n8n-node')) return
    setPendingDelete(null)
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
    if (
      (e.target as HTMLElement).closest(
        '.n8n-port, .n8n-node-btn, .n8n-node-body, .n8n-edge-del, .n8n-node-del-confirm',
      )
    )
      return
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

  function beginLink(
    fromId: string,
    kind: 'next' | 'ramo' | 'quiz' | 'enquete' | 'all',
    ramoId?: string,
    perguntaId?: string,
    opcaoId?: string,
  ) {
    setLinking({ fromId, kind, ramoId, perguntaId, opcaoId })
    openNode(fromId)
    if (kind === 'all') {
      setMsg('Modo ligar tudo (amarelo): clique na entrada do nó destino.')
    }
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
      const snapshot = structuredClone(steps).map((st) => {
        if (st.tipo === 'enquete') {
          return {
            ...st,
            opcoes: st.opcoes
              .map((o) => ({ ...o, texto: o.texto.trim() }))
              .filter((o) => o.texto)
              .slice(0, 10),
          }
        }
        if (st.tipo === 'acao' && st.acao === 'pedido') {
          return {
            ...st,
            perguntas: st.perguntas
              .map((p) => ({
                ...p,
                texto: p.texto.trim(),
                opcoes: p.opcoes
                  .map((o) => ({
                    ...o,
                    texto: o.texto.trim(),
                    valorCentavos: o.valorCentavos,
                    opProximo: o.opProximo,
                  }))
                  .filter((o) => o.texto)
                  .slice(0, 24),
              }))
              .filter((p) => p.texto && p.opcoes.length >= 2)
              .slice(0, 8),
          }
        }
        return st
      })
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
            <button
              type="button"
              className="btn secondary"
              onClick={() => {
                setLinking(null)
                setMsg('')
              }}
            >
              {linking.kind === 'all' ? 'Cancelar ligar tudo' : 'Cancelar ligação'}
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
            {TOOLS.map((t) => (
              <button
                key={t.tipo}
                type="button"
                className={`n8n-palette-item${
                  t.tipo === 'whatsapp'
                    ? ' n8n-palette-wa'
                    : t.tipo === 'loja'
                      ? ' n8n-palette-loja'
                      : ''
                }`}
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
              WhatsApp é a entrada: ligue a saída dele ao primeiro passo. Ponto da esquerda recebe; o da direita liga.
            </p>
          </aside>

          <div
            ref={boardRef}
            className={`n8n-board ${linking ? 'linking' : ''} ${linking?.kind === 'all' ? 'linking-all' : ''}`}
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
                  const quizKey =
                    e.kind === 'quiz' && e.perguntaId && e.opcaoId
                      ? `${e.perguntaId}:${e.opcaoId}`
                      : undefined
                  const p1 = edgeFrom(a, e.kind, portPos, e.ramoId, quizKey, e.opcaoId)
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
                const quizKey =
                  e.kind === 'quiz' && e.perguntaId && e.opcaoId
                    ? `${e.perguntaId}:${e.opcaoId}`
                    : undefined
                const mid = edgeMid(
                  edgeFrom(a, e.kind, portPos, e.ramoId, quizKey, e.opcaoId),
                  edgeTo(b, portPos),
                )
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
                const isWa = s.tipo === 'whatsapp'
                const isLoja = s.tipo === 'loja'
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
                    {!isWa && (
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
                    )}

                    {isWa ? (
                      <header className="n8n-node-head n8n-wa-head">
                        {pendingDelete === s.id ? (
                          <div
                            className="n8n-node-del-confirm n8n-wa-del-confirm"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="n8n-del-yes"
                              onClick={() => removeStep(s.id)}
                            >
                              Excluir
                            </button>
                            <button
                              type="button"
                              className="n8n-del-no"
                              onClick={() => setPendingDelete(null)}
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="n8n-node-btn n8n-node-trash"
                            title="Excluir nó"
                            onClick={(e) => {
                              e.stopPropagation()
                              setPendingDelete(s.id)
                            }}
                          >
                            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                              <path fill="currentColor" d={TRASH_PATH} />
                            </svg>
                          </button>
                        )}
                        <span className="n8n-wa-ico" aria-label="WhatsApp">
                          <svg viewBox="0 0 24 24" width="36" height="36" aria-hidden>
                            <path fill="currentColor" d={WA_ICON} />
                          </svg>
                        </span>
                      </header>
                    ) : isLoja ? (
                      <header className="n8n-node-head n8n-wa-head n8n-loja-head">
                        {pendingDelete === s.id ? (
                          <div
                            className="n8n-node-del-confirm n8n-wa-del-confirm n8n-loja-del-confirm"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="n8n-del-yes"
                              onClick={() => removeStep(s.id)}
                            >
                              Excluir
                            </button>
                            <button
                              type="button"
                              className="n8n-del-no"
                              onClick={() => setPendingDelete(null)}
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="n8n-node-btn n8n-node-trash n8n-loja-trash"
                              title="Excluir nó"
                              onClick={(e) => {
                                e.stopPropagation()
                                setPendingDelete(s.id)
                              }}
                            >
                              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                                <path fill="currentColor" d={TRASH_PATH} />
                              </svg>
                            </button>
                            <button
                              type="button"
                              className={`n8n-node-btn n8n-node-chevron n8n-loja-chevron ${open ? 'open' : ''}`}
                              title={open ? 'Recolher' : 'Expandir'}
                              onClick={(e) => {
                                e.stopPropagation()
                                setSel(s.id)
                                toggleExpand(s.id)
                              }}
                            >
                              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                                <path
                                  fill="currentColor"
                                  d="M7.4 9.2 12 13.8l4.6-4.6 1.4 1.4L12 16.6 6 10.6z"
                                />
                              </svg>
                            </button>
                          </>
                        )}
                        <span className="n8n-loja-ico" aria-label="Dados da loja">
                          <svg viewBox="0 0 24 24" width="36" height="36" aria-hidden>
                            <path fill="currentColor" d={LOJA_DB_ICON} />
                          </svg>
                        </span>
                      </header>
                    ) : (
                      <header
                        className={`n8n-node-head${pendingDelete === s.id ? ' is-del-confirm' : ''}`}
                      >
                        <span className="n8n-node-accent" />
                        {pendingDelete === s.id ? (
                          <div
                            className="n8n-node-del-confirm"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="n8n-del-ask">Excluir este nó?</span>
                            <button
                              type="button"
                              className="n8n-del-yes"
                              onClick={() => removeStep(s.id)}
                            >
                              Excluir
                            </button>
                            <button
                              type="button"
                              className="n8n-del-no"
                              onClick={() => setPendingDelete(null)}
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="n8n-node-btn n8n-node-trash"
                              title="Excluir nó"
                              onClick={(e) => {
                                e.stopPropagation()
                                setPendingDelete(s.id)
                              }}
                            >
                              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
                                <path fill="currentColor" d={TRASH_PATH} />
                              </svg>
                            </button>
                            <button
                              type="button"
                              className="n8n-node-btn n8n-node-copy"
                              title="Duplicar nó"
                              onClick={(e) => {
                                e.stopPropagation()
                                duplicateStep(s.id)
                              }}
                            >
                              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
                                <path fill="currentColor" d={COPY_PATH} />
                              </svg>
                            </button>
                            <div className="n8n-node-title">
                              <strong>{t.label}</strong>
                              <small>
                                {s.tipo === 'acao'
                                  ? s.acao === 'finalizar_pedido' && s.texto.trim()
                                    ? s.texto.trim().slice(0, 42)
                                    : ACOES.find((a) => a.id === s.acao)?.label
                                  : s.tipo === 'intencao'
                                    ? `${s.ramos.length} ramo(s)`
                                    : s.tipo === 'comando_direto'
                                      ? s.texto.trim()
                                        ? s.texto.trim().slice(0, 42)
                                        : 'Defina o prefixo'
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
                                <path
                                  fill="currentColor"
                                  d="M7.4 9.2 12 13.8l4.6-4.6 1.4 1.4L12 16.6 6 10.6z"
                                />
                              </svg>
                            </button>
                          </>
                        )}
                      </header>
                    )}

                    {s.tipo !== 'encerrar' &&
                      s.tipo !== 'intencao' &&
                      s.tipo !== 'loja' && (
                      <button
                        type="button"
                        className={`n8n-port n8n-out-port${linking?.fromId === s.id && linking.kind === 'all' ? ' is-link-all' : ''}`}
                        data-port-id={`${s.id}:out`}
                        title="Clique: ligar · 3 cliques: ligar todas as saídas"
                        onClick={(e) => {
                          e.stopPropagation()
                          if (e.detail >= 3) {
                            beginLink(s.id, 'all')
                            return
                          }
                          beginLink(s.id, 'next')
                        }}
                      />
                    )}

                    {open && !isWa && (
                      <div className="n8n-node-body" onPointerDown={(e) => e.stopPropagation()}>
                        {isLoja && (
                          <LojaNodePanel
                            step={s}
                            onPatch={(patch) => patchStep(s.id, patch)}
                          />
                        )}
                        {(s.tipo === 'mensagem' ||
                          s.tipo === 'enquete' ||
                          s.tipo === 'encerrar' ||
                          s.tipo === 'pergunta_livre') && (
                          <label>
                            {s.tipo === 'pergunta_livre' ? 'Pergunta' : 'Texto'}
                            <textarea
                              rows={3}
                              value={s.texto}
                              placeholder={
                                s.tipo === 'pergunta_livre'
                                  ? 'Ex.: Qual o endereço de entrega?'
                                  : undefined
                              }
                              onChange={(e) => patchStep(s.id, { texto: e.target.value })}
                            />
                            {s.tipo === 'pergunta_livre' && (
                              <small className="n8n-hint">
                                O cliente responde com texto livre. A resposta segue no fluxo e
                                entra nas observações do pedido (se houver).
                              </small>
                            )}
                          </label>
                        )}

                        {s.tipo === 'comando_direto' && (
                          <label>
                            Prefixo (uma frase por linha)
                            <textarea
                              rows={3}
                              value={s.texto}
                              placeholder="Olá, Don Salerno! Segue meu pedido:"
                              onChange={(e) => patchStep(s.id, { texto: e.target.value })}
                            />
                            <small className="n8n-hint">
                              Ligue o WhatsApp também neste nó (além da Mensagem). Se a 1ª mensagem
                              começar com o prefixo, pula para a saída daqui (ex.: Finalizar pedido);
                              senão segue a saudação normal.
                            </small>
                          </label>
                        )}

                        {s.tipo === 'enquete' && (
                          <div className="n8n-opcoes">
                            <div className="n8n-opcoes-head">
                              <strong>Opções</strong>
                              <button
                                type="button"
                                className="btn secondary"
                                disabled={s.opcoes.length >= 10}
                                onClick={() =>
                                  patchStep(s.id, {
                                    opcoes: [...s.opcoes, emptyEnqueteOpcao()].slice(0, 10),
                                  })
                                }
                              >
                                + Opção
                              </button>
                            </div>
                            {s.opcoes.map((opt, oi) => (
                              <div key={opt.id} className="n8n-opcao">
                                <label>
                                  Opção {oi + 1}
                                  <textarea
                                    rows={2}
                                    value={opt.texto}
                                    onChange={(e) => {
                                      const next = s.opcoes.slice()
                                      next[oi] = { ...opt, texto: e.target.value }
                                      patchStep(s.id, { opcoes: next })
                                    }}
                                  />
                                </label>
                                <button
                                  type="button"
                                  className="n8n-node-btn n8n-node-trash"
                                  title="Remover opção"
                                  disabled={s.opcoes.length <= 1}
                                  onClick={() =>
                                    patchStep(s.id, {
                                      opcoes: s.opcoes.filter((_, i) => i !== oi),
                                    })
                                  }
                                >
                                  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                                    <path fill="currentColor" d={TRASH_PATH} />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  className={`n8n-port n8n-quiz-port${linking?.fromId === s.id && linking.kind === 'all' ? ' is-link-all' : ''}`}
                                  data-port-id={`${s.id}:enq:${opt.id}`}
                                  title="Ligar esta opção ao próximo nó"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    beginLink(s.id, 'enquete', undefined, undefined, opt.id)
                                  }}
                                />
                              </div>
                            ))}
                          </div>
                        )}

                        {s.tipo === 'acao' && (
                          <>
                            <label>
                              Ação
                              <select
                                value={s.acao || 'cardapio'}
                                onChange={(e) => {
                                  const acao = e.target.value as AcaoBuiltIn
                                  const patch: Partial<Step> = { acao }
                                  if (acao === 'pedido') {
                                    if (!s.texto.trim()) patch.texto = PEDIDO_PROMPT_EXEMPLO
                                    if (!s.perguntas.length) patch.perguntas = [PEDIDO_PERGUNTA_DEFAULT()]
                                  }
                                  if (acao === 'finalizar_pedido' && !s.texto.trim()) {
                                    patch.texto = FINALIZAR_MSG_EXEMPLO
                                  }
                                  patchStep(s.id, patch)
                                }}
                              >
                                {ACOES.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {s.acao === 'finalizar_pedido' && (
                              <div className="n8n-finalizar-msg">
                                <label>
                                  Mensagem ao cliente
                                  <textarea
                                    rows={4}
                                    value={s.texto}
                                    placeholder={FINALIZAR_MSG_EXEMPLO}
                                    onChange={(e) => patchStep(s.id, { texto: e.target.value })}
                                    onFocus={() => {
                                      if (!s.texto.trim()) {
                                        patchStep(s.id, { texto: FINALIZAR_MSG_EXEMPLO })
                                      }
                                    }}
                                  />
                                </label>
                                <div className="n8n-ph-box">
                                  <strong>Placeholders</strong>
                                  <ul className="n8n-ph-list">
                                    {FINALIZAR_PLACEHOLDERS.map((ph) => (
                                      <li key={ph.key}>
                                        <button
                                          type="button"
                                          className="n8n-ph-chip"
                                          title={`Inserir ${ph.key}`}
                                          onClick={() => {
                                            const cur = s.texto || ''
                                            patchStep(s.id, {
                                              texto: cur ? `${cur}${cur.endsWith('\n') ? '' : '\n'}${ph.key}` : ph.key,
                                            })
                                          }}
                                        >
                                          {ph.key}
                                        </button>
                                        <span>{ph.hint}</span>
                                      </li>
                                    ))}
                                  </ul>
                                  <small className="muted">
                                    Clique no placeholder para inserir. Campo vazio carrega o texto
                                    padrão ao focar.
                                  </small>
                                </div>
                              </div>
                            )}
                            {s.acao === 'pedido' && (
                              <>
                                <div className="n8n-perguntas">
                                  <div className="n8n-opcoes-head">
                                    <strong>Perguntas (enquetes)</strong>
                                    <button
                                      type="button"
                                      className="btn secondary"
                                      disabled={s.perguntas.length >= 8}
                                      onClick={() =>
                                        patchStep(s.id, {
                                          perguntas: [
                                            ...s.perguntas,
                                            { id: uid(), texto: '', opcoes: [emptyOpcao(), emptyOpcao()] },
                                          ].slice(0, 8),
                                        })
                                      }
                                    >
                                      + Pergunta
                                    </button>
                                  </div>
                                  <small className="muted">
                                    Em cada sabor: <strong>Valor</strong> + operação com o próximo
                                    (Somar nos 2 sabores). Nenhuma = item separado.
                                  </small>
                                  {s.perguntas.map((pg, pi) => (
                                    <div key={pg.id} className="n8n-pergunta">
                                      <div className="n8n-opcoes-head">
                                        <strong>Pergunta {pi + 1}</strong>
                                        <button
                                          type="button"
                                          className="n8n-node-btn n8n-node-trash"
                                          title="Remover pergunta"
                                          onClick={() =>
                                            patchStep(s.id, {
                                              perguntas: s.perguntas.filter((_, i) => i !== pi),
                                            })
                                          }
                                        >
                                          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                                            <path fill="currentColor" d={TRASH_PATH} />
                                          </svg>
                                        </button>
                                      </div>
                                      <label>
                                        Texto
                                        <textarea
                                          rows={2}
                                          value={pg.texto}
                                          placeholder="Ex.: Quantos sabores?"
                                          onChange={(e) => {
                                            const next = s.perguntas.slice()
                                            next[pi] = { ...pg, texto: e.target.value }
                                            patchStep(s.id, { perguntas: next })
                                          }}
                                        />
                                      </label>
                                      <div className="n8n-opcoes">
                                        <div className="n8n-opcoes-head">
                                          <strong>Opções</strong>
                                          <button
                                            type="button"
                                            className="btn secondary"
                                            disabled={pg.opcoes.length >= 24}
                                            onClick={() => {
                                              const next = s.perguntas.slice()
                                              next[pi] = {
                                                ...pg,
                                                opcoes: [...pg.opcoes, emptyOpcao()].slice(0, 24),
                                              }
                                              patchStep(s.id, { perguntas: next })
                                            }}
                                          >
                                            + Opção
                                          </button>
                                        </div>
                                        {pg.opcoes.map((opt, oi) => (
                                          <div key={opt.id} className="n8n-opcao">
                                            <div className="n8n-opcao-fields">
                                              <label>
                                                Opção {oi + 1}
                                                <textarea
                                                  rows={4}
                                                  value={opt.texto}
                                                  placeholder="Nome do sabor / opção"
                                                  onChange={(e) => {
                                                    const opts = pg.opcoes.slice()
                                                    opts[oi] = { ...opt, texto: e.target.value }
                                                    const next = s.perguntas.slice()
                                                    next[pi] = { ...pg, opcoes: opts }
                                                    patchStep(s.id, { perguntas: next })
                                                  }}
                                                />
                                              </label>
                                              <div className="n8n-opcao-valor-row">
                                                <label>
                                                  Valor
                                                  <ValorInput
                                                    valorCentavos={opt.valorCentavos}
                                                    onCommit={(centavos) => {
                                                      const opts = pg.opcoes.slice()
                                                      opts[oi] = { ...opt, valorCentavos: centavos }
                                                      const next = s.perguntas.slice()
                                                      next[pi] = { ...pg, opcoes: opts }
                                                      patchStep(s.id, { perguntas: next })
                                                    }}
                                                  />
                                                </label>
                                                <label>
                                                  Op. próximo
                                                  <select
                                                    value={opt.opProximo || ''}
                                                    onChange={(e) => {
                                                      const v = e.target.value
                                                      const opts = pg.opcoes.slice()
                                                      opts[oi] = {
                                                        ...opt,
                                                        opProximo: v
                                                          ? (v as PrecoOpProximo)
                                                          : null,
                                                      }
                                                      const next = s.perguntas.slice()
                                                      next[pi] = { ...pg, opcoes: opts }
                                                      patchStep(s.id, { perguntas: next })
                                                    }}
                                                  >
                                                    {OPS_PROXIMO.map((op) => (
                                                      <option key={op.id || 'none'} value={op.id}>
                                                        {op.label}
                                                      </option>
                                                    ))}
                                                  </select>
                                                </label>
                                              </div>
                                            </div>
                                            <button
                                              type="button"
                                              className="n8n-node-btn n8n-node-trash"
                                              title="Remover opção"
                                              disabled={pg.opcoes.length <= 2}
                                              onClick={() => {
                                                const next = s.perguntas.slice()
                                                next[pi] = {
                                                  ...pg,
                                                  opcoes: pg.opcoes.filter((_, i) => i !== oi),
                                                }
                                                patchStep(s.id, { perguntas: next })
                                              }}
                                            >
                                              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                                                <path fill="currentColor" d={TRASH_PATH} />
                                              </svg>
                                            </button>
                                            <button
                                              type="button"
                                              className={`n8n-port n8n-quiz-port${linking?.fromId === s.id && linking.kind === 'all' ? ' is-link-all' : ''}`}
                                              data-port-id={`${s.id}:quiz:${pg.id}:${opt.id}`}
                                              title="Ligar esta resposta ao próximo nó"
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                beginLink(s.id, 'quiz', undefined, pg.id, opt.id)
                                              }}
                                            />
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                                <label>
                                  Prompt após perguntas (opcional)
                                  <textarea
                                    rows={3}
                                    value={s.texto}
                                    placeholder={PEDIDO_PROMPT_EXEMPLO}
                                    onChange={(e) => patchStep(s.id, { texto: e.target.value })}
                                  />
                                  <small className="muted">
                                    Depois do quiz (ou se não houver perguntas), pede o item do cardápio.
                                    Vazio = usa o texto de exemplo.
                                  </small>
                                </label>
                              </>
                            )}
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

                        {(s.tipo === 'digitando' ||
                          s.tipo === 'espera' ||
                          s.tipo === 'mensagem' ||
                          s.tipo === 'pergunta_livre' ||
                          s.tipo === 'acao') && (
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

                        {(s.tipo === 'mensagem' ||
                          s.tipo === 'enquete' ||
                          s.tipo === 'pergunta_livre' ||
                          s.tipo === 'acao') && (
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
                                  className={`n8n-port n8n-ramo-port${linking?.fromId === s.id && linking.kind === 'all' ? ' is-link-all' : ''}`}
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
          {linking
            ? linking.kind === 'all'
              ? ' · ligar tudo: clique na entrada do destino'
              : ' · clique no nó de destino para ligar'
            : ' · 3 cliques na saída = ligar todas as opções'}
          {` · ${Math.round(zoom * 100)}%`}
        </div>
      )}
    </div>
  )
}
