import type { Conversa, InboxBucket } from './types'

export const INBOX_SECOES: { id: InboxBucket; label: string }[] = [
  { id: 'em_espera', label: 'Em espera' },
  { id: 'em_atendimento', label: 'Em atendimento' },
  { id: 'fora_hora', label: 'Fora de hora' },
]

export const TAG_PRESETS = ['vip', 'atraso', 'reclamacao', 'fora_hora', 'pedido']

export function bucketInbox(c: Conversa): InboxBucket {
  const tags = c.tags || []
  const fora = c.estado === 'fora_hora' || tags.includes('fora_hora')
  if (fora && !c.atendenteId) return 'fora_hora'
  if (c.atendimentoHumano && c.atendenteId) return 'em_atendimento'
  // Robô ativo (fluxo / pedido) fica visível em Em espera — senão some no Histórico
  // (e some de vez com “esconder conversas antigas”).
  if (c.estado === 'auto' || c.estado.startsWith('pedido_')) return 'em_espera'
  if (c.pendentePainel || (c.atendimentoHumano && !c.atendenteId)) return 'em_espera'
  return 'historico'
}

/** Compose liberado só depois de assumir (1:1 sem dono). */
export function precisaAssumir(c: Conversa) {
  if (c.isCanal || c.isGrupo || c.isWhatsAppOficial) return false
  return !c.atendimentoHumano || !c.atendenteId
}

export function sortInboxRows(rows: Conversa[]) {
  return [...rows].sort((a, b) => {
    const fa = a.fixada ? 1 : 0
    const fb = b.fixada ? 1 : 0
    if (fb !== fa) return fb - fa
    const ta = a.ultimaPreviewAt ? new Date(a.ultimaPreviewAt).getTime() : 0
    const tb = b.ultimaPreviewAt ? new Date(b.ultimaPreviewAt).getTime() : 0
    if (tb !== ta) return tb - ta
    return (b.naoLidas ?? 0) - (a.naoLidas ?? 0)
  })
}