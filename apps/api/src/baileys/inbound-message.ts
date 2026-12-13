import { extractMessageContent, type WAMessage } from '@whiskeysockets/baileys'
import { prisma } from '../db.js'
import { handleIncoming, type Incoming } from '../fsm.js'
import { resolvePendingChoice } from '../pending-choices.js'
import { isLikelyLid, isNonDmPeer, mergePeerIdentity, setPeerTipo } from '../peer-identity.js'
import { ensureTenantSnap, getSocket } from './session-core.js'
import { rememberMsg } from './session-state.js'
import {
  attachMediaLater,
  extractPreviewImage,
  fetchOgImageFromText,
  downloadInboundMedia,
  mediaNodeFromMsg,
  mediaPreviewLabel,
  senderMetaResolved,
  type MediaKind,
} from './media.js'
import { ensureConversaFromSync } from './history-import.js'
import {
  jidToPhone,
  maybeFetchFoto,
  peerFromMessage,
  rememberReplyJid,
  type PeerKind,
} from './peer-meta.js'

async function persistChatLine(
  empresaId: string,
  telefone: string,
  texto: string,
  waId: string,
  tipo: string,
  direcao: 'in' | 'out',
  payloadJson?: string | null,
  extra?: { replyToId?: string | null },
) {
  const fromDevice = direcao === 'out'
  try {
    await prisma.mensagem.create({
      data: {
        empresaId,
        telefone,
        waMessageId: waId,
        direcao,
        tipo,
        texto,
        status: fromDevice ? 'sent' : 'received',
        ...(payloadJson ? { payloadJson } : {}),
        ...(extra?.replyToId ? { replyToId: extra.replyToId } : {}),
      },
    })
  } catch {
    // Duplicata: se agora temos mídia, atualiza o registro antigo sem payload
    if (payloadJson) {
      try {
        await prisma.mensagem.updateMany({
          where: { empresaId, waMessageId: waId },
          data: { payloadJson, tipo, texto },
        })
      } catch {
        /* ignore */
      }
    }
  }
  try {
    const { touchPreview } = await import('../conversa-preview.js')
    await touchPreview(empresaId, telefone, {
      preview: texto || `[${tipo}]`,
      dir: direcao,
      status: fromDevice ? 'sent' : undefined,
      bumpUnread: !fromDevice,
      pendente: !fromDevice,
    })
  } catch {
    /* ignore */
  }
}

async function resolvePeer(empresaId: string, msg: WAMessage) {
  const peer = peerFromMessage(msg)
  if (!peer) return null
  let { lid, telefone, replyJid, peerKind } = peer
  if (peerKind !== 'dm') {
    rememberReplyJid(empresaId, telefone, replyJid)
    await setPeerTipo(empresaId, telefone, peerKind).catch(() => {})
    return { telefone, replyJid, lid, peerKind }
  }
  if (replyJid.endsWith('@lid') || isLikelyLid(telefone)) {
    const sock = getSocket(empresaId)
    const lidJid = replyJid.endsWith('@lid') ? replyJid : `${telefone}@lid`
    lid = lid || jidToPhone(lidJid)
    try {
      const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(lidJid)
      if (pn) {
        telefone = jidToPhone(pn)
        replyJid = `${telefone}@s.whatsapp.net`
      }
    } catch {
      /* mantém LID */
    }
  }
  if (lid && telefone && lid !== telefone && !isLikelyLid(telefone)) {
    telefone = await mergePeerIdentity(empresaId, lid, telefone)
    rememberReplyJid(empresaId, lid, replyJid)
  } else if (lid && isLikelyLid(telefone)) {
    await prisma.cliente
      .updateMany({ where: { empresaId, telefone }, data: { waLid: lid } })
      .catch(() => {})
  }
  rememberReplyJid(empresaId, telefone, replyJid)
  return { telefone, replyJid, lid, peerKind: 'dm' as PeerKind }
}

export async function onMessage(empresaId: string, msg: WAMessage) {
  // fromMe = digitada no celular pareado. Grava na conversa, sem disparar o bot.
  const fromDevice = Boolean(msg.key.fromMe)
  rememberMsg(empresaId, msg)

  // Reação: atualiza payload da msg alvo, sem bolha própria
  const react = msg.message?.reactionMessage
  if (react?.key?.id) {
    const targetId = String(react.key.id)
    const emoji = String(react.text || '').trim()
    const participant = react.key.participant ? String(react.key.participant) : undefined
    const row = await prisma.mensagem.findFirst({
      where: { empresaId, waMessageId: targetId },
      select: { id: true, payloadJson: true, telefone: true },
    })
    if (row) {
      const { mergeReaction, setReactions, parseReactions } = await import('../msg-extra.js')
      const nextPayload = emoji
        ? mergeReaction(row.payloadJson, { emoji, fromMe: fromDevice, participant })
        : setReactions(
            row.payloadJson,
            parseReactions(row.payloadJson).filter((r) => {
              if (fromDevice) return !r.fromMe
              if (participant) return r.participant !== participant
              return true
            }),
          )
      await prisma.mensagem.update({ where: { id: row.id }, data: { payloadJson: nextPayload } })
      const { publishEmpresa } = await import('../events.js')
      publishEmpresa(empresaId, 'inbox', {
        telefone: row.telefone,
        reaction: true,
        waMessageId: targetId,
      })
    }
    return
  }

  const peer = await resolvePeer(empresaId, msg)
  if (!peer) return
  const { telefone, peerKind } = peer

  const tenant = await ensureTenantSnap(empresaId)
  const pushName = msg.pushName || undefined
  let incoming: Incoming | null = null

  const content = extractMessageContent(msg.message) || msg.message
  const text =
    content?.conversation ||
    content?.extendedTextMessage?.text ||
    content?.buttonsResponseMessage?.selectedDisplayText ||
    content?.listResponseMessage?.title ||
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    ''

  const buttonId =
    content?.buttonsResponseMessage?.selectedButtonId ||
    content?.templateButtonReplyMessage?.selectedId ||
    content?.listResponseMessage?.singleSelectReply?.selectedRowId ||
    msg.message?.buttonsResponseMessage?.selectedButtonId ||
    msg.message?.templateButtonReplyMessage?.selectedId ||
    msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId

  if (buttonId) {
    incoming = { kind: 'button', id: buttonId, title: text || buttonId }
  } else if (content?.locationMessage || msg.message?.locationMessage) {
    const loc = content?.locationMessage || msg.message?.locationMessage
    incoming = {
      kind: 'location',
      lat: loc?.degreesLatitude ?? 0,
      lng: loc?.degreesLongitude ?? 0,
      name: loc?.name || undefined,
      address: loc?.address || undefined,
    }
  } else if (
    content?.imageMessage ||
    content?.videoMessage ||
    content?.audioMessage ||
    content?.documentMessage ||
    content?.stickerMessage ||
    msg.message?.imageMessage ||
    msg.message?.videoMessage ||
    msg.message?.audioMessage ||
    msg.message?.documentMessage ||
    msg.message?.stickerMessage
  ) {
    incoming = { kind: 'media' }
  } else if (text) {
    // Mensagem do celular não consome o menu numerado do cliente.
    if (!fromDevice) {
      const mapped = await resolvePendingChoice(empresaId, telefone, text)
      if (mapped) {
        incoming = { kind: 'button', id: mapped, title: text }
      }
    }
    if (!incoming) incoming = { kind: 'text', text }
  }

  if (!incoming) return

  const waId = msg.key.id || `baileys.in.${Date.now()}`
  let persistTipo: string = incoming.kind
  let previewTxt =
    incoming.kind === 'text'
      ? incoming.text
      : incoming.kind === 'button'
        ? incoming.title
        : incoming.kind === 'location'
          ? 'Localização'
          : incoming.kind
  let payloadJson: string | null = null

  if (incoming.kind === 'media') {
    const media = await downloadInboundMedia(empresaId, msg, waId)
    if (media) {
      persistTipo = media.tipo
      previewTxt = mediaPreviewLabel(media.tipo, media.caption, media.nome)
      payloadJson = media.payloadJson
    } else {
      const found = mediaNodeFromMsg(msg)
      if (found) {
        persistTipo = found.kind
        previewTxt = mediaPreviewLabel(found.kind, found.caption, found.nome)
      }
    }
  } else if (incoming.kind === 'text') {
    // promo/grupo: texto + imagem (thumb WA ou og:image do link — thumb sozinho fica minúsculo)
    let imgBuf: Buffer | null = null
    let imgMime = 'image/jpeg'
    const preview = await extractPreviewImage(empresaId, msg, waId)
    if (preview?.buffer.length) {
      imgBuf = preview.buffer
      imgMime = preview.mime
    }
    if (!imgBuf || imgBuf.length < 12_000) {
      const og = await fetchOgImageFromText(incoming.text)
      if (og && (!imgBuf || og.length > imgBuf.length)) {
        imgBuf = og
        imgMime = 'image/jpeg'
      }
    }
    if (imgBuf) {
      const { saveMsgMedia } = await import('../msg-media.js')
      const media = saveMsgMedia(empresaId, waId, imgMime, imgBuf, 'preview.jpg')
      payloadJson = JSON.stringify({ media })
      persistTipo = 'image'
      previewTxt = incoming.text
    }
  }

  // bolha estilo WA: nome + número em grupo/canal/DM
  if (!fromDevice) {
    const { withMsgSender } = await import('../msg-media.js')
    if (peerKind !== 'dm') {
      payloadJson = withMsgSender(payloadJson, await senderMetaResolved(empresaId, msg))
    } else {
      const tel = telefone.replace(/\D/g, '')
      payloadJson = withMsgSender(payloadJson, {
        nome: pushName || '',
        telefone: isLikelyLid(tel) ? '' : tel,
      })
    }
  }

  // Reentrega (resend): já existe msg sem mídia → só atualiza payload e sai
  const existing = await prisma.mensagem.findFirst({
    where: { empresaId, waMessageId: waId },
    select: { id: true, payloadJson: true },
  })
  if (existing) {
    if (payloadJson) {
      const { parseMsgMedia, withMsgMedia, parseMsgSender, withMsgSender } = await import(
        '../msg-media.js',
      )
      let next = existing.payloadJson
      let changed = false
      if (!parseMsgMedia(existing.payloadJson)) {
        const media = parseMsgMedia(payloadJson)
        if (media) {
          next = withMsgMedia(next, media)
          changed = true
        }
      }
      if (!parseMsgSender(existing.payloadJson)) {
        const sender = parseMsgSender(payloadJson)
        if (sender) {
          next = withMsgSender(next, sender)
          changed = true
        }
      }
      if (changed) {
        await prisma.mensagem.update({
          where: { id: existing.id },
          data: { payloadJson: next, tipo: persistTipo, texto: previewTxt },
        })
        void import('../events.js').then(({ publishEmpresa }) =>
          publishEmpresa(empresaId, 'inbox', { telefone, mediaReady: waId }),
        )
      }
    } else if (
      persistTipo === 'sticker' ||
      persistTipo === 'image' ||
      persistTipo === 'video' ||
      persistTipo === 'audio' ||
      persistTipo === 'document'
    ) {
      void attachMediaLater(empresaId, telefone, waId, msg, persistTipo)
    }
    return
  }

  if (fromDevice) {
    await ensureConversaFromSync(empresaId, telefone, null, {
      preview: previewTxt,
      dir: 'out',
      peerTipo: peerKind === 'dm' ? undefined : peerKind,
    })
  } else if (peerKind !== 'dm') {
    await ensureConversaFromSync(empresaId, telefone, pushName || null, {
      peerTipo: peerKind,
    })
  }

  // Quote / reply
  let replyToId: string | null = null
  const ctx =
    content?.extendedTextMessage?.contextInfo ||
    msg.message?.extendedTextMessage?.contextInfo ||
    content?.imageMessage?.contextInfo ||
    content?.videoMessage?.contextInfo ||
    content?.documentMessage?.contextInfo ||
    content?.audioMessage?.contextInfo
  const quotedId = ctx?.stanzaId ? String(ctx.stanzaId) : ''
  if (quotedId) {
    const quoted = await prisma.mensagem.findFirst({
      where: { empresaId, waMessageId: quotedId },
      select: { id: true, texto: true, direcao: true, payloadJson: true },
    })
    if (quoted) {
      replyToId = quoted.id
      const { withReplyPreview, parseReplyPreview } = await import('../msg-extra.js')
      if (!parseReplyPreview(payloadJson)) {
        const { parseMsgSender } = await import('../msg-media.js')
        const sender = parseMsgSender(quoted.payloadJson)
        payloadJson = withReplyPreview(payloadJson, {
          texto: (quoted.texto || '').slice(0, 240) || '[mídia]',
          direcao: quoted.direcao,
          remetente: sender?.nome,
        })
      }
    }
  }

  await persistChatLine(
    empresaId,
    telefone,
    previewTxt,
    waId,
    persistTipo,
    fromDevice ? 'out' : 'in',
    payloadJson,
    { replyToId },
  )

  // Mídia sem arquivo: tenta de novo em background (resend + retries)
  if (
    !payloadJson &&
    (persistTipo === 'sticker' ||
      persistTipo === 'image' ||
      persistTipo === 'video' ||
      persistTipo === 'audio' ||
      persistTipo === 'document')
  ) {
    void attachMediaLater(empresaId, telefone, waId, msg, persistTipo as MediaKind)
  }

  if (fromDevice) return

  void maybeFetchFoto(empresaId, telefone, peer.replyJid)
  // canal / grupo: sem bot, fora de hora ou atendimento auto
  if (peerKind !== 'dm' || isNonDmPeer(peer.replyJid)) return
  await handleIncoming(tenant, telefone, incoming, pushName)
}

