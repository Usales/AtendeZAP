import { NODE_W, WA_NODE, type Step } from './types'

export type Edge = {
  key: string
  fromId: string
  toId: string
  label?: string
  kind: 'next' | 'ramo' | 'quiz' | 'enquete'
  ramoId?: string
  perguntaId?: string
  opcaoId?: string
}

export function buildEdges(steps: Step[]): Edge[] {
  const edges: Edge[] = []
  const ids = new Set(steps.map((s) => s.id))
  for (const s of steps) {
    if (s.tipo === 'intencao') {
      // ramos abaixo
    } else if (s.tipo === 'loja') {
      // só entrada (WhatsApp → nó); sem saída no canvas
    } else {
      const outs =
        s.nextStepIds?.length > 0
          ? s.nextStepIds
          : s.nextStepId
            ? [s.nextStepId]
            : []
      for (const toId of outs) {
        if (!ids.has(toId)) continue
        edges.push({ key: `${s.id}>${toId}`, fromId: s.id, toId, kind: 'next' })
      }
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
    if (s.tipo === 'acao' && s.acao === 'pedido') {
      for (const pg of s.perguntas) {
        for (const op of pg.opcoes) {
          if (op.nextStepId && ids.has(op.nextStepId)) {
            edges.push({
              key: `${s.id}:q:${pg.id}:${op.id}>${op.nextStepId}`,
              fromId: s.id,
              toId: op.nextStepId,
              label: op.texto.slice(0, 24),
              kind: 'quiz',
              perguntaId: pg.id,
              opcaoId: op.id,
            })
          }
        }
      }
    }
    if (s.tipo === 'enquete') {
      for (const op of s.opcoes) {
        if (op.nextStepId && ids.has(op.nextStepId)) {
          edges.push({
            key: `${s.id}:enq:${op.id}>${op.nextStepId}`,
            fromId: s.id,
            toId: op.nextStepId,
            label: op.texto.slice(0, 24),
            kind: 'enquete',
            opcaoId: op.id,
          })
        }
      }
    }
  }
  return edges
}

export function headerPortY(s: Step) {
  return s.tipo === 'whatsapp' || s.tipo === 'loja'
    ? s.y + WA_NODE / 2
    : s.y + 26
}

export function edgeFrom(
  s: Step,
  kind: Edge['kind'],
  portPos: Record<string, { x: number; y: number }>,
  ramoId?: string,
  quizKey?: string,
  enqueteOpcaoId?: string,
) {
  if (kind === 'ramo' && ramoId) {
    const hit = portPos[`${s.id}:ramo:${ramoId}`]
    if (hit) return hit
  }
  if (kind === 'quiz' && quizKey) {
    const hit = portPos[`${s.id}:quiz:${quizKey}`]
    if (hit) return hit
  }
  if (kind === 'enquete' && enqueteOpcaoId) {
    const hit = portPos[`${s.id}:enq:${enqueteOpcaoId}`]
    if (hit) return hit
  }
  const hit = portPos[`${s.id}:out`]
  if (hit) return hit
  const w =
    s.tipo === 'whatsapp' || s.tipo === 'loja' ? WA_NODE : NODE_W
  return { x: s.x + w, y: headerPortY(s) }
}

export function edgeTo(s: Step, portPos: Record<string, { x: number; y: number }>) {
  const hit = portPos[`${s.id}:in`]
  if (hit) return hit
  return { x: s.x, y: headerPortY(s) }
}

/** Curva horizontal estilo n8n (sem “corda” ondulada). */
export function edgePath(p1: { x: number; y: number }, p2: { x: number; y: number }) {
  const dx = Math.max(48, Math.abs(p2.x - p1.x) * 0.45)
  return `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`
}

export function edgeMid(p1: { x: number; y: number }, p2: { x: number; y: number }) {
  const dx = Math.max(48, Math.abs(p2.x - p1.x) * 0.45)
  // ponto médio aproximado da cúbica (t=0.5)
  const x = 0.125 * p1.x + 0.375 * (p1.x + dx) + 0.375 * (p2.x - dx) + 0.125 * p2.x
  const y = 0.125 * p1.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p2.y
  return { x, y }
}