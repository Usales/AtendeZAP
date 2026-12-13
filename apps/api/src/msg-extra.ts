/** Extras de mensagem no payloadJson: reply preview + reações. */

export type ReplyPreview = {
  texto: string
  direcao: string
  remetente?: string
}

export type MsgReaction = {
  emoji: string
  fromMe: boolean
  participant?: string
}

function parsePayload(raw: string | null | undefined): Record<string, unknown> {
  try {
    const p = JSON.parse(raw || '{}') as unknown
    return p && typeof p === 'object' ? (p as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function parseReplyPreview(payloadJson: string | null | undefined): ReplyPreview | null {
  const p = parsePayload(payloadJson)
  const r = p.replyPreview
  if (!r || typeof r !== 'object') return null
  const o = r as Record<string, unknown>
  const texto = String(o.texto || '').trim()
  if (!texto) return null
  return {
    texto: texto.slice(0, 240),
    direcao: String(o.direcao || 'in'),
    remetente: o.remetente ? String(o.remetente).slice(0, 80) : undefined,
  }
}

export function withReplyPreview(
  payloadJson: string | null | undefined,
  preview: ReplyPreview | null,
): string | null {
  const p = parsePayload(payloadJson)
  if (!preview) {
    delete p.replyPreview
  } else {
    p.replyPreview = preview
  }
  return Object.keys(p).length ? JSON.stringify(p) : null
}

export function parseReactions(payloadJson: string | null | undefined): MsgReaction[] {
  const p = parsePayload(payloadJson)
  if (!Array.isArray(p.reactions)) return []
  const out: MsgReaction[] = []
  for (const item of p.reactions) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const emoji = String(o.emoji || '').trim()
    if (!emoji) continue
    out.push({
      emoji: emoji.slice(0, 16),
      fromMe: Boolean(o.fromMe),
      participant: o.participant ? String(o.participant).slice(0, 80) : undefined,
    })
    if (out.length >= 40) break
  }
  return out
}

/** Toggle/merge reação: same emoji+fromMe(+participant) remove; senão adiciona. */
export function mergeReaction(
  payloadJson: string | null | undefined,
  reaction: MsgReaction,
): string {
  const p = parsePayload(payloadJson)
  const list = parseReactions(payloadJson)
  const same = (a: MsgReaction) =>
    a.emoji === reaction.emoji &&
    a.fromMe === reaction.fromMe &&
    (a.participant || '') === (reaction.participant || '')
  const next = list.some(same) ? list.filter((a) => !same(a)) : [...list, reaction]
  p.reactions = next
  return JSON.stringify(p)
}

export function setReactions(
  payloadJson: string | null | undefined,
  reactions: MsgReaction[],
): string {
  const p = parsePayload(payloadJson)
  p.reactions = reactions.slice(0, 40)
  return JSON.stringify(p)
}
