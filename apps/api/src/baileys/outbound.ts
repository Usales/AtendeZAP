import { prisma } from '../db.js'
import {
  isCanalTipo,
  isGrupoTipo,
  isLikelyLid,
  isWaChannelPeer,
  isWaGroupPeer,
  mergePeerIdentity,
} from '../peer-identity.js'
import { getSocket } from './session-core.js'
import { msgStore, rememberMsg } from './session-state.js'
import {
  jidToPhone,
  peerKey,
  rememberReplyJid,
  replyJidByPeer,
  resolveSendJid,
} from './peer-meta.js'


/** Resolve JID de envio (PN preferível; LID se for o único identificador). */
export async function resolveOutboundJid(empresaId: string, to: string): Promise<{ jid: string; telefone: string }> {
  const sock = getSocket(empresaId)
  let digits = to.replace(/\D/g, '')
  const remembered = replyJidByPeer.get(peerKey(empresaId, digits))
  const cliente = await prisma.cliente.findFirst({
    where: { empresaId, OR: [{ telefone: digits }, { waLid: digits }] },
    select: { telefone: true, tipoContato: true },
  })
  // canal = só leitura; grupo usa @g.us; DM segue fluxo normal
  if (
    isCanalTipo(cliente?.tipoContato) ||
    remembered?.includes('@newsletter') ||
    isWaChannelPeer(to)
  ) {
    throw new Error('Canais do WhatsApp são só leitura no painel.')
  }
  if (isGrupoTipo(cliente?.tipoContato) || (remembered && isWaGroupPeer(remembered)) || isWaGroupPeer(to)) {
    const jid = remembered && isWaGroupPeer(remembered) ? remembered : `${digits}@g.us`
    rememberReplyJid(empresaId, digits, jid)
    return { jid, telefone: digits }
  }
  // se conversa ainda é LID, tenta PN no cliente
  if (isLikelyLid(digits) && cliente && !isLikelyLid(cliente.telefone)) {
    digits = cliente.telefone
  }
  let jid = resolveSendJid(empresaId, digits)
  if (jid.endsWith('@lid') || isLikelyLid(digits)) {
    try {
      const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(
        jid.endsWith('@lid') ? jid : `${digits}@lid`,
      )
      if (pn) {
        const phone = jidToPhone(pn)
        const canon = await mergePeerIdentity(empresaId, digits, phone)
        jid = `${canon}@s.whatsapp.net`
        digits = canon
        rememberReplyJid(empresaId, digits, jid)
        rememberReplyJid(empresaId, phone, jid)
      } else if (!jid.endsWith('@lid')) {
        jid = `${digits}@lid`
      }
    } catch {
      if (!jid.endsWith('@lid')) jid = `${digits}@lid`
    }
  }
  return { jid, telefone: digits }
}

/** Presence “digitando…” (Baileys). Sem efeito se desconectado. */
export async function sendBaileysTyping(empresaId: string, to: string, ms: number) {
  const sock = getSocket(empresaId)
  if (!sock || ms <= 0) return
  try {
    const { jid } = await resolveOutboundJid(empresaId, to)
    await sock.sendPresenceUpdate('composing', jid)
    await new Promise((r) => setTimeout(r, Math.min(ms, 20_000)))
    await sock.sendPresenceUpdate('paused', jid)
  } catch {
    /* ignore */
  }
}

export async function sendBaileysText(
  empresaId: string,
  to: string,
  text: string,
  opts?: {
    panelUserId?: string | null
    quotedWaMessageId?: string | null
    replyToId?: string | null
    replyPreview?: { texto: string; direcao: string; remetente?: string } | null
    encaminhada?: boolean
  },
) {
  const { assertOutboundAllowed } = await import('../billing.js')
  await assertOutboundAllowed(empresaId)
  const sock = getSocket(empresaId)
  if (!sock) throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  const { jid, telefone } = await resolveOutboundJid(empresaId, to)
  const quoted = opts?.quotedWaMessageId
    ? msgStore.get(empresaId)?.get(opts.quotedWaMessageId)
    : undefined
  const sent = await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined)
  if (!sent?.key?.id) {
    throw new Error(`Falha ao enviar para ${jid}`)
  }
  rememberMsg(empresaId, sent)
  const id = sent.key.id
  const { withReplyPreview } = await import('../msg-extra.js')
  let payloadJson: string | null = opts?.panelUserId
    ? JSON.stringify({ panelUserId: opts.panelUserId })
    : null
  if (opts?.replyPreview) {
    payloadJson = withReplyPreview(payloadJson, opts.replyPreview)
  }
  await prisma.mensagem.create({
    data: {
      empresaId,
      telefone,
      waMessageId: id,
      direcao: 'out',
      tipo: 'text',
      texto: text,
      status: 'sent',
      payloadJson,
      replyToId: opts?.replyToId || null,
      encaminhada: Boolean(opts?.encaminhada),
    },
  })
  try {
    const { touchPreview } = await import('../conversa-preview.js')
    await touchPreview(empresaId, telefone, {
      preview: text,
      dir: 'out',
      status: 'sent',
      pendente: false,
    })
  } catch {
    /* ignore */
  }
  return { id, telefone }
}

export async function deleteBaileysMessage(empresaId: string, waMessageId: string) {
  const sock = getSocket(empresaId)
  if (!sock) throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  const msg = msgStore.get(empresaId)?.get(waMessageId)
  if (!msg?.key) throw new Error('Mensagem não está em cache — reabra o chat e tente de novo.')
  if (!msg.key.fromMe) throw new Error('Só é possível apagar no WhatsApp mensagens enviadas por nós.')
  await sock.sendMessage(msg.key.remoteJid!, { delete: msg.key })
  await prisma.mensagem.updateMany({
    where: { empresaId, waMessageId, apagadaEm: null },
    data: { apagadaEm: new Date() },
  })
}

export async function editBaileysText(empresaId: string, waMessageId: string, text: string) {
  const sock = getSocket(empresaId)
  if (!sock) throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  const msg = msgStore.get(empresaId)?.get(waMessageId)
  if (!msg?.key) throw new Error('Mensagem não está em cache — reabra o chat e tente de novo.')
  if (!msg.key.fromMe) throw new Error('Só é possível editar mensagens enviadas por nós.')
  const sent = await sock.sendMessage(msg.key.remoteJid!, { text, edit: msg.key })
  if (sent) rememberMsg(empresaId, sent)
  await prisma.mensagem.updateMany({
    where: { empresaId, waMessageId },
    data: { texto: text, editedAt: new Date(), tipo: 'text' },
  })
}

export async function reactBaileysMessage(
  empresaId: string,
  waMessageId: string,
  emoji: string,
) {
  const sock = getSocket(empresaId)
  if (!sock) throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  const msg = msgStore.get(empresaId)?.get(waMessageId)
  if (!msg?.key) throw new Error('Mensagem não está em cache — reabra o chat e tente de novo.')
  await sock.sendMessage(msg.key.remoteJid!, {
    react: { text: emoji, key: msg.key },
  })
}

/** Reenvia texto/mídia já salva para outro número (encaminhar). */
export async function forwardBaileysStoredMessage(
  empresaId: string,
  source: {
    waMessageId: string
    tipo: string
    texto: string | null
    payloadJson: string | null
  },
  to: string,
) {
  const { parseMsgMedia, readMsgMedia } = await import('../msg-media.js')
  const media = parseMsgMedia(source.payloadJson)
  if (
    media &&
    (source.tipo === 'image' ||
      source.tipo === 'video' ||
      source.tipo === 'audio' ||
      source.tipo === 'document' ||
      source.tipo === 'sticker')
  ) {
    const buf = readMsgMedia(empresaId, media.file)
    if (!buf) throw new Error('Arquivo de mídia não encontrado para encaminhar.')
    const tipo =
      source.tipo === 'sticker' ? 'image' : (source.tipo as 'image' | 'video' | 'audio' | 'document')
    const r = await sendBaileysMedia(empresaId, to, {
      tipo,
      buffer: buf,
      mime: media.mime,
      nome: media.nome,
      caption: source.texto || undefined,
    })
    await prisma.mensagem.updateMany({
      where: { empresaId, waMessageId: r.id },
      data: { encaminhada: true },
    })
    return r
  }
  const text = (source.texto || '').trim()
  if (!text) throw new Error('Nada para encaminhar nesta mensagem.')
  return sendBaileysText(empresaId, to, text, { encaminhada: true })
}

export async function sendBaileysMedia(
  empresaId: string,
  to: string,
  opts: {
    tipo: 'image' | 'video' | 'audio' | 'document'
    buffer: Buffer
    mime: string
    nome: string
    caption?: string
  },
) {
  const { assertOutboundAllowed } = await import('../billing.js')
  await assertOutboundAllowed(empresaId)
  const sock = getSocket(empresaId)
  if (!sock) throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  const { jid, telefone } = await resolveOutboundJid(empresaId, to)
  const content =
    opts.tipo === 'image'
      ? { image: opts.buffer, mimetype: opts.mime, caption: opts.caption }
      : opts.tipo === 'video'
        ? { video: opts.buffer, mimetype: opts.mime, caption: opts.caption }
        : opts.tipo === 'audio'
          ? { audio: opts.buffer, mimetype: opts.mime }
          : { document: opts.buffer, mimetype: opts.mime, fileName: opts.nome, caption: opts.caption }
  const sent = await sock.sendMessage(jid, content)
  if (!sent?.key?.id) throw new Error(`Falha ao enviar mídia para ${jid}`)
  const id = sent.key.id
  const { saveMsgMedia } = await import('../msg-media.js')
  let payloadJson: string | null = null
  try {
    const media = saveMsgMedia(empresaId, id, opts.mime, opts.buffer, opts.nome)
    payloadJson = JSON.stringify({ media })
  } catch (e) {
    console.error('[baileys] falha ao guardar mídia no painel', e)
  }
  await prisma.mensagem.create({
    data: {
      empresaId,
      telefone,
      waMessageId: id,
      direcao: 'out',
      tipo: opts.tipo,
      texto: opts.caption || opts.nome,
      status: 'sent',
      payloadJson,
    },
  })
  try {
    const { touchPreview } = await import('../conversa-preview.js')
    await touchPreview(empresaId, telefone, {
      preview: opts.caption || `[${opts.tipo}] ${opts.nome}`,
      dir: 'out',
      status: 'sent',
      pendente: false,
    })
  } catch {
    /* ignore */
  }
  return { id, telefone }
}

