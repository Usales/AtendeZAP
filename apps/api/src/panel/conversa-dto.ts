import {
  getPresence,
  subscribePresence,
} from '../baileys/manager.js'
import {
  applyPeerNome,
  isLikelyLid,
  isUsefulWaName,
  isWhatsAppOficial,
  isCanalTipo,
  isGrupoTipo,
  recallContactName,
  WHATSAPP_OFICIAL_FOTO,
  WHATSAPP_OFICIAL_SUBTITULO,
} from '../peer-identity.js'
import { parseTags } from '../conversa-preview.js'
import { clienteFotoUrl, hasClienteFoto } from '../cliente-foto.js'

export function formatPhoneBr(raw: string) {
  const d = raw.replace(/\D/g, '')
  if (isLikelyLid(d)) return 'Aguardando número…'
  if (d.length === 13 && d.startsWith('55')) {
    return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`
  }
  if (d.length === 12 && d.startsWith('55')) {
    return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`
  }
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  return raw
}

export function enrichConversa<T extends {
  empresaId: string
  telefone: string
  ultimaMsgClienteAt: Date | null
  tagsJson?: string
  naoLidas?: number
  ultimaPreview?: string | null
  ultimaPreviewAt?: Date | null
  ultimaPreviewDir?: string | null
  ultimaPreviewStatus?: string | null
  atendenteId?: string | null
  atendente?: { id: string; nome: string } | null
  cliente: {
    id: string
    nome: string | null
    telefone: string
    bloqueado: boolean
    waLid?: string | null
    empresaNome?: string | null
    tipoContato?: string
    salvo?: boolean
    fotoUrl?: string | null
  }
}>(c: T) {
  const lastCliente = c.ultimaMsgClienteAt?.getTime() ?? 0
  const janela24hAberta = lastCliente > 0 && Date.now() - lastCliente < 24 * 60 * 60 * 1000
  const presence = getPresence(c.empresaId, c.telefone)
  const recentMs = 2 * 60 * 1000
  const composing = Boolean(presence?.composing)
  const online =
    presence?.online === true ||
    (presence == null && lastCliente > 0 && Date.now() - lastCliente < recentMs)
  const lastSeenAt = presence?.lastSeenAt ?? (lastCliente || null)
  let statusTexto = 'offline'
  if (c.cliente.bloqueado) statusTexto = 'bloqueado'
  else if (composing) statusTexto = 'digitando…'
  else if (online) statusTexto = 'online'
  else if (lastSeenAt) {
    const ago = Date.now() - lastSeenAt
    if (ago < 60_000) statusTexto = 'visto agora'
    else if (ago < 3_600_000) statusTexto = `visto há ${Math.floor(ago / 60_000)} min`
    else statusTexto = `visto ${new Date(lastSeenAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
  }
  const lidOnly = isLikelyLid(c.telefone)
  const isWaOficial = isWhatsAppOficial(c.telefone, c.cliente.nome)
  const isCanal = isCanalTipo(c.cliente.tipoContato)
  const isGrupo = isGrupoTipo(c.cliente.tipoContato)
  if (!isCanal && !isGrupo && !isWaOficial) subscribePresence(c.empresaId, c.telefone)
  const nomeDb = isUsefulWaName(c.cliente.nome) ? c.cliente.nome!.trim() : ''
  const nomeCache =
    nomeDb ||
    recallContactName(c.empresaId, c.telefone) ||
    recallContactName(c.empresaId, c.cliente.waLid || '') ||
    ''
  if (!nomeDb && isUsefulWaName(nomeCache)) {
    void applyPeerNome(c.empresaId, {
      nome: nomeCache,
      telefone: c.telefone,
      waLid: c.cliente.waLid,
    })
  }
  const fotoCliente = hasClienteFoto(c.empresaId, c.cliente.id)
    ? clienteFotoUrl(c.cliente.id)
    : c.cliente.fotoUrl ?? null
  return {
    ...c,
    tags: parseTags(c.tagsJson),
    janela24hAberta,
    online: isCanal || isGrupo || isWaOficial ? false : online,
    composing: isCanal || isGrupo || isWaOficial ? false : composing,
    lastSeenAt: isCanal || isGrupo || isWaOficial ? null : lastSeenAt,
    statusTexto: isWaOficial
      ? WHATSAPP_OFICIAL_SUBTITULO
      : isCanal
        ? 'canal'
        : isGrupo
          ? 'grupo'
          : statusTexto,
    nomeExibicao: isWaOficial
      ? 'WhatsApp'
      : (isUsefulWaName(nomeCache) ? nomeCache : '') ||
        (isCanal ? 'Canal' : isGrupo ? 'Grupo' : lidOnly ? 'Contato WhatsApp' : formatPhoneBr(c.telefone)),
    telefoneFmt: isWaOficial ? WHATSAPP_OFICIAL_SUBTITULO : formatPhoneBr(c.telefone),
    isLid: isWaOficial ? false : lidOnly,
    isCanal,
    isGrupo,
    isWhatsAppOficial: isWaOficial,
    waLid: c.cliente.waLid ?? (lidOnly ? c.telefone : null),
    empresaNome: c.cliente.empresaNome ?? null,
    tipoContato: c.cliente.tipoContato ?? 'humano',
    salvo: Boolean(c.cliente.salvo),
    bloqueado: c.cliente.bloqueado,
    fotoUrl: isWaOficial ? WHATSAPP_OFICIAL_FOTO : fotoCliente,
    atendenteNome: c.atendente?.nome ?? null,
    fixada: Boolean((c as { fixada?: boolean }).fixada),
    prioridade: false as boolean,
  }
}

export function isEncerrarSystemPreview(preview: string | null | undefined) {
  return /^Atendimento encerrado\./i.test((preview || '').trim())
}

/** Preview de sync incompleto / sem conteúdo real de chat. */
export function isPlaceholderPreview(preview: string | null | undefined) {
  const p = (preview || '').trim()
  if (!p) return true
  if (isEncerrarSystemPreview(p)) return true
  // baileys history sem corpo: "[text]", "[image]", etc.
  if (/^\[[a-z]+\]$/i.test(p)) return true
  return false
}

/** DM fantasmas: stub de sync / co-participante de grupo sem chat 1:1 real. */
export function isGhostDmRow(c: {
  telefone: string
  ultimaMsgClienteAt: Date | null
  atendimentoHumano: boolean
  pendentePainel: boolean
  naoLidas: number
  fixada?: boolean
  ultimaPreview?: string | null
  cliente: { tipoContato?: string | null; salvo?: boolean; nome?: string | null }
}) {
  if (isCanalTipo(c.cliente.tipoContato) || isGrupoTipo(c.cliente.tipoContato)) return false
  if (isWhatsAppOficial(c.telefone, c.cliente.nome)) return false
  if (c.cliente.salvo || c.fixada) return false
  if (c.atendimentoHumano || c.pendentePainel || c.naoLidas > 0) return false
  if (c.ultimaMsgClienteAt) return false
  if (isLikelyLid(c.telefone)) return true
  return isPlaceholderPreview(c.ultimaPreview)
}

/**
 * Aba Conversas — DM sem chat real some (agenda/pessoal do aparelho não entra).
 * Fica: salvo, fila ativa, ou cliente já mandou msg. Grupos/canais passam.
 */
export function isOrphanAgendaDm(c: {
  telefone: string
  ultimaMsgClienteAt: Date | null
  atendimentoHumano: boolean
  pendentePainel: boolean
  naoLidas: number
  fixada?: boolean
  cliente: { tipoContato?: string | null; salvo?: boolean; nome?: string | null }
}) {
  if (isCanalTipo(c.cliente.tipoContato) || isGrupoTipo(c.cliente.tipoContato)) return false
  if (isWhatsAppOficial(c.telefone, c.cliente.nome)) return false
  if (c.cliente.salvo || c.fixada) return false
  if (c.atendimentoHumano || c.pendentePainel || c.naoLidas > 0) return false
  if (c.ultimaMsgClienteAt) return false
  return true
}
