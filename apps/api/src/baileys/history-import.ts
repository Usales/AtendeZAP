import {
  extractMessageContent,
  type WAMessage,
  type Chat,
  type Contact,
} from '@whiskeysockets/baileys'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { prisma } from '../db.js'
import { applyPeerNome, isLikelyLid, isWaGroupPeer, recallContactName } from '../peer-identity.js'
import { isRecentInboxActivity } from '../inbox-window.js'
import { getSocket, isBaileysOpen, sessionDir } from './session-core.js'
import { sessions } from './session-state.js'
import { msgStore, rememberMsg } from './session-state.js'
import { withTimeout } from './util.js'
import { downloadInboundMedia } from './media.js'
import {
  extractPreviewImage,
  fetchOgImageFromText,
  mediaPreviewLabel,
  senderMetaFromMsg,
  senderMetaResolved,
} from './media.js'
import { jidToPhone, peerFromMessage, rememberReplyJid } from './peer-meta.js'

type HistoryPullState = {
  chats: number
  messages: number
  lastAt: number
  waiters: Array<(v: { chats: number; messages: number }) => void>
}
const historyPull = new Map<string, HistoryPullState>()

export function historyState(empresaId: string): HistoryPullState {
  let s = historyPull.get(empresaId)
  if (!s) {
    s = { chats: 0, messages: 0, lastAt: 0, waiters: [] }
    historyPull.set(empresaId, s)
  }
  return s
}

export function finishHistoryWaiters(empresaId: string) {
  const s = historyPull.get(empresaId)
  if (!s?.waiters.length) return
  const payload = { chats: s.chats, messages: s.messages }
  const waiters = s.waiters.splice(0, s.waiters.length)
  for (const w of waiters) w(payload)
}

export function isPersonalJid(jid: string | null | undefined): jid is string {
  if (!jid) return false
  if (jid === 'status@broadcast') return false
  if (isWaGroupPeer(jid) || jid.includes('@newsletter') || jid.endsWith('@broadcast')) return false
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid') || jid.endsWith('@c.us')
}

function previewFromHistoryMsg(msg: WAMessage): { texto: string; tipo: string } {
  const content = extractMessageContent(msg.message) || msg.message
  if (!content) return { texto: '', tipo: 'text' }
  if (content.conversation) return { texto: content.conversation, tipo: 'text' }
  if (content.extendedTextMessage?.text) {
    return { texto: content.extendedTextMessage.text, tipo: 'text' }
  }
  if (content.imageMessage) {
    return { texto: content.imageMessage.caption || 'Imagem', tipo: 'image' }
  }
  if (content.videoMessage) {
    return { texto: content.videoMessage.caption || 'Vídeo', tipo: 'video' }
  }
  if (content.audioMessage) return { texto: 'Áudio', tipo: 'audio' }
  if (content.stickerMessage) return { texto: 'Figurinha', tipo: 'sticker' }
  if (content.documentMessage) {
    return {
      texto: content.documentMessage.fileName || content.documentMessage.caption || 'Documento',
      tipo: 'document',
    }
  }
  if (content.locationMessage || content.liveLocationMessage) {
    return { texto: 'Localização', tipo: 'location' }
  }
  if (content.buttonsResponseMessage?.selectedDisplayText) {
    return { texto: content.buttonsResponseMessage.selectedDisplayText, tipo: 'button' }
  }
  if (content.listResponseMessage?.title) {
    return { texto: content.listResponseMessage.title, tipo: 'list' }
  }
  return { texto: '', tipo: 'media' }
}

export async function ensureConversaFromSync(
  empresaId: string,
  telefone: string,
  nome?: string | null,
  opts?: {
    preview?: string
    previewAt?: Date
    dir?: 'in' | 'out'
    peerTipo?: 'canal' | 'grupo'
    /** false = só atualiza se já existir (não cria stub de co-participante de grupo) */
    createIfMissing?: boolean
  },
) {
  const digits = telefone.replace(/\D/g, '')
  if (!digits || digits === '0') return null
  let cliente = await prisma.cliente.findUnique({
    where: { empresaId_telefone: { empresaId, telefone: digits } },
  })
  const nomeResolved = (nome || recallContactName(empresaId, digits) || '').trim() || null
  if (!cliente) {
    if (opts?.createIfMissing === false) return null
    cliente = await prisma.cliente.create({
      data: {
        empresaId,
        telefone: digits,
        nome: nomeResolved,
        waLid: isLikelyLid(digits) || opts?.peerTipo ? digits : null,
        ...(opts?.peerTipo ? { tipoContato: opts.peerTipo } : {}),
      },
    })
  } else {
    if (opts?.peerTipo && cliente.tipoContato !== opts.peerTipo) {
      await prisma.cliente.update({
        where: { id: cliente.id },
        data: { tipoContato: opts.peerTipo },
      })
      cliente = { ...cliente, tipoContato: opts.peerTipo }
    }
    if (nomeResolved) {
      await applyPeerNome(empresaId, {
        nome: nomeResolved,
        telefone: digits,
        waLid: cliente.waLid,
        fromAddressBook: Boolean(opts?.peerTipo),
      })
      if (!cliente.nome) {
        cliente = await prisma.cliente.findUniqueOrThrow({ where: { id: cliente.id } })
      }
    }
  }

  let conv = await prisma.conversas.findUnique({
    where: { empresaId_telefone: { empresaId, telefone: digits } },
  })
  const preview = (opts?.preview || '').trim()
  const at = opts?.previewAt
  const newerAt = Boolean(at && (!conv?.ultimaPreviewAt || at > conv.ultimaPreviewAt))
  if (!conv) {
    if (opts?.createIfMissing === false) return null
    conv = await prisma.conversas.create({
      data: {
        empresaId,
        clienteId: cliente.id,
        telefone: digits,
        estado: 'idle',
        escondidaPainel: false,
        ...(preview
          ? {
              ultimaPreview: preview.slice(0, 160),
              ultimaPreviewAt: at || new Date(),
              ultimaPreviewDir: opts?.dir || 'in',
            }
          : at
            ? { ultimaPreviewAt: at }
            : {}),
      },
    })
  } else {
    const patch: {
      escondidaPainel: boolean
      ultimaPreview?: string
      ultimaPreviewAt?: Date
      ultimaPreviewDir?: string
    } = { escondidaPainel: false }
    if (preview && newerAt) {
      patch.ultimaPreview = preview.slice(0, 160)
      patch.ultimaPreviewAt = at || new Date()
      patch.ultimaPreviewDir = opts?.dir || conv.ultimaPreviewDir || 'in'
    } else if (!preview && newerAt && at) {
      // só timestamp do chat WA — necessário p/ ordenar como o WhatsApp
      patch.ultimaPreviewAt = at
    }
    conv = await prisma.conversas.update({
      where: { id: conv.id },
      data: patch,
    })
  }
  return conv
}

async function persistHistoryMessage(empresaId: string, msg: WAMessage): Promise<boolean> {
  const waId = msg.key?.id
  if (!waId) return false
  const peer = peerFromMessage(msg)
  if (!peer) return false
  const { texto, tipo } = previewFromHistoryMsg(msg)
  const direcao = msg.key?.fromMe ? 'out' : 'in'
  rememberMsg(empresaId, msg)
  const existing = await prisma.mensagem.findFirst({
    where: { empresaId, waMessageId: waId },
    select: { id: true, payloadJson: true },
  })
  if (existing) {
    // re-sync de histórico: completa sender que o 1º ingest perdeu
    if (direcao === 'in') {
      const { parseMsgSender, withMsgSender } = await import('../msg-media.js')
      if (!parseMsgSender(existing.payloadJson)) {
        const sender =
          peer.peerKind !== 'dm'
            ? await senderMetaResolved(empresaId, msg)
            : {
                nome: String(msg.pushName || '').trim(),
                telefone: isLikelyLid(peer.telefone) ? '' : peer.telefone.replace(/\D/g, ''),
              }
        if (sender.nome || sender.telefone) {
          await prisma.mensagem.update({
            where: { id: existing.id },
            data: { payloadJson: withMsgSender(existing.payloadJson, sender) },
          })
        }
      }
    }
    return false
  }

  const ts = Number(msg.messageTimestamp)
  const createdAt = Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date()
  // histórico antigo (>6 meses): não cria/atualiza conversa no painel
  if (!isRecentInboxActivity(createdAt)) return false

  const digits = peer.telefone.replace(/\D/g, '')
  await ensureConversaFromSync(empresaId, peer.telefone, msg.pushName || null, {
    preview: texto || `[${tipo}]`,
    previewAt: createdAt,
    dir: direcao,
    peerTipo: peer.peerKind === 'dm' ? undefined : peer.peerKind,
  })
  if (direcao === 'in' && digits) {
    await prisma.conversas.updateMany({
      where: {
        empresaId,
        telefone: digits,
        OR: [{ ultimaMsgClienteAt: null }, { ultimaMsgClienteAt: { lt: createdAt } }],
      },
      data: { ultimaMsgClienteAt: createdAt },
    })
  }
  rememberReplyJid(empresaId, peer.telefone, peer.replyJid)
  if (peer.lid) rememberReplyJid(empresaId, peer.lid, peer.replyJid)

  let histTipo = tipo
  let histTexto = texto || null
  let histPayload: string | null = null

  // histórico: só imagem/figurinha (vídeo/áudio estouram heap no sync em lote)
  if (tipo === 'image' || tipo === 'sticker') {
    const media = await downloadInboundMedia(empresaId, msg, waId)
    if (media?.payloadJson) {
      histPayload = media.payloadJson
      histTipo = media.tipo
      histTexto = mediaPreviewLabel(media.tipo, media.caption, media.nome)
    }
  } else if (tipo === 'text' && texto) {
    let imgBuf: Buffer | null = null
    let imgMime = 'image/jpeg'
    const preview = await extractPreviewImage(empresaId, msg, waId)
    if (preview?.buffer.length) {
      imgBuf = preview.buffer
      imgMime = preview.mime
    }
    // histórico sem thumb WA: tenta capa do link (meli.la etc.)
    if (!imgBuf || imgBuf.length < 12_000) {
      const og = await fetchOgImageFromText(texto)
      if (og && (!imgBuf || og.length > imgBuf.length)) {
        imgBuf = og
        imgMime = 'image/jpeg'
      }
    }
    if (imgBuf) {
      const { saveMsgMedia } = await import('../msg-media.js')
      const media = saveMsgMedia(empresaId, waId, imgMime, imgBuf, 'preview.jpg')
      histPayload = JSON.stringify({ media })
      histTipo = 'image'
      histTexto = texto
    }
  }

  if (direcao === 'in') {
    const { withMsgSender } = await import('../msg-media.js')
    if (peer.peerKind !== 'dm') {
      histPayload = withMsgSender(histPayload, await senderMetaResolved(empresaId, msg))
    } else {
      const tel = peer.telefone.replace(/\D/g, '')
      histPayload = withMsgSender(histPayload, {
        nome: msg.pushName || '',
        telefone: isLikelyLid(tel) ? '' : tel,
      })
    }
  }

  try {
    await prisma.mensagem.create({
      data: {
        empresaId,
        telefone: peer.telefone.replace(/\D/g, ''),
        waMessageId: waId,
        direcao,
        tipo: histTipo,
        texto: histTexto,
        status: direcao === 'out' ? 'sent' : 'received',
        createdAt,
        ...(histPayload ? { payloadJson: histPayload } : {}),
      },
    })
  } catch {
    return false
  }
  return true
}

let senderBackfillBusy = false
export function voidBackfillMissingSenders(
  empresaId: string,
  groupDigitsOrJid: string,
  rows: { id: string; waMessageId?: string | null; payloadJson?: string | null; direcao?: string }[],
) {
  if (senderBackfillBusy) return
  void (async () => {
    senderBackfillBusy = true
    try {
      const { parseMsgSender, withMsgSender } = await import('../msg-media.js')
      const missing = rows.filter(
        (r) => r.direcao !== 'out' && !parseMsgSender(r.payloadJson),
      )
      if (!missing.length) return

      const raw = groupDigitsOrJid.trim()
      const groupJid = raw.includes('@') ? raw : `${raw.replace(/\D/g, '')}@g.us`
      const sock = getSocket(empresaId)
      let touched = 0

      for (const r of missing.slice(0, 40)) {
        let meta: { nome: string; telefone: string } | null = null
        const waId = r.waMessageId || ''
        if (waId) {
          const cached = msgStore.get(empresaId)?.get(waId)
          if (cached) meta = senderMetaFromMsg(cached)
          if ((!meta?.nome && !meta?.telefone) && sock && groupJid.endsWith('@g.us')) {
            try {
              const loaded = await withTimeout(
                (sock as unknown as { loadMessage?: (jid: string, id: string) => Promise<WAMessage | undefined> })
                  .loadMessage?.(groupJid, waId) ?? Promise.resolve(undefined),
                4_000,
              )
              if (loaded) {
                rememberMsg(empresaId, loaded)
                meta = senderMetaFromMsg(loaded)
              }
            } catch {
              /* best-effort */
            }
          }
        }
        if (!meta?.nome && !meta?.telefone) continue
        await prisma.mensagem.update({
          where: { id: r.id },
          data: { payloadJson: withMsgSender(r.payloadJson, meta) },
        })
        touched++
      }

      // soft-fill: se neste grupo só há 1 autor conhecido (≥3 amostras), completa o resto
      if (touched < missing.length) {
        const sample = await prisma.mensagem.findMany({
          where: {
            empresaId,
            telefone: groupJid.replace(/@g\.us$/, '').replace(/\D/g, ''),
            direcao: 'in',
            payloadJson: { contains: '"sender"' },
          },
          orderBy: { createdAt: 'desc' },
          take: 40,
          select: { payloadJson: true },
        })
        const keys = new Map<string, { nome: string; telefone: string }>()
        let parsedCount = 0
        for (const s of sample) {
          const parsed = parseMsgSender(s.payloadJson)
          if (!parsed?.nome && !parsed?.telefone) continue
          parsedCount++
          keys.set(`${parsed.nome}|${parsed.telefone}`, parsed)
        }
        if (keys.size === 1 && parsedCount >= 3) {
          const only = [...keys.values()][0]!
          if (only.telefone && isLikelyLid(only.telefone)) only.telefone = ''
          for (const r of missing) {
            if (parseMsgSender(r.payloadJson)) continue
            // re-read: pode ter sido preenchido no loop acima
            const cur = await prisma.mensagem.findFirst({
              where: { id: r.id },
              select: { payloadJson: true },
            })
            if (!cur || parseMsgSender(cur.payloadJson)) continue
            await prisma.mensagem.update({
              where: { id: r.id },
              data: { payloadJson: withMsgSender(cur.payloadJson, only) },
            })
            touched++
          }
        }
      }

      if (touched > 0) {
        void import('../events.js').then(({ publishEmpresa }) =>
          publishEmpresa(empresaId, 'inbox', { senderBackfill: touched }),
        )
      }
    } finally {
      senderBackfillBusy = false
    }
  })()
}

export function peekSenderFromStore(
  empresaId: string,
  waMessageId: string | null | undefined,
): { nome: string; telefone: string } | null {
  if (!waMessageId) return null
  const msg = msgStore.get(empresaId)?.get(waMessageId)
  if (!msg) return null
  const s = senderMetaFromMsg(msg)
  return s.nome || s.telefone ? s : null
}

let ogBackfillBusy = false
export function voidBackfillTextImages(
  empresaId: string,
  rows: { id: string; texto?: string | null; payloadJson?: string | null; tipo?: string }[],
) {
  if (ogBackfillBusy) return
  void (async () => {
    ogBackfillBusy = true
    try {
      const { parseMsgMedia, withMsgMedia, saveMsgMedia, readMsgMedia } = await import('../msg-media.js')
      const candidates = rows
        .filter((r) => /https:\/\//i.test(r.texto || ''))
        .filter((r) => {
          const media = parseMsgMedia(r.payloadJson)
          if (!media) return true
          const buf = readMsgMedia(empresaId, media.file)
          // thumb WA costuma ser <12KB; tenta capa do anúncio
          return !buf || buf.length < 12_000
        })
        .slice(0, 8)
      for (const r of candidates) {
        const buf = await fetchOgImageFromText(r.texto || '')
        if (!buf || buf.length < 200) continue
        const existing = parseMsgMedia(r.payloadJson)
        if (existing) {
          const old = readMsgMedia(empresaId, existing.file)
          // não troca por imagem menor (downgrade)
          if (old && old.length >= buf.length) continue
        }
        const media = saveMsgMedia(empresaId, r.id, 'image/jpeg', buf, 'preview.jpg')
        await prisma.mensagem.update({
          where: { id: r.id },
          data: {
            payloadJson: withMsgMedia(r.payloadJson, media),
            tipo: r.tipo === 'text' || !r.tipo ? 'image' : r.tipo,
          },
        })
        void import('../events.js').then(({ publishEmpresa }) =>
          publishEmpresa(empresaId, 'inbox', { mediaReady: r.id }),
        )
      }
    } finally {
      ogBackfillBusy = false
    }
  })()
}

export async function importHistoryChunk(
  empresaId: string,
  data: {
    chats: Chat[]
    contacts: Contact[]
    messages: WAMessage[]
  },
) {
  const names = new Map<string, string>()
  for (const c of data.contacts || []) {
    const nome = (c.name || c.verifiedName || c.notify || '').trim()
    if (!nome) continue
    const rawIds = [c.id, c.lid, c.phoneNumber].filter(Boolean) as string[]
    for (const raw of rawIds) {
      const jid = raw.includes('@') ? raw : `${raw.replace(/\D/g, '')}@s.whatsapp.net`
      if (!isPersonalJid(jid) && !raw.includes('@lid')) continue
      const phone = jidToPhone(jid)
      if (!phone) continue
      names.set(phone, nome)
      void applyPeerNome(empresaId, {
        nome,
        telefone: phone,
        waLid: c.lid ? jidToPhone(c.lid) : isLikelyLid(phone) ? phone : null,
        fromAddressBook: Boolean(c.name),
      })
    }
  }

  let chatN = 0
  for (const chat of data.chats || []) {
    const jid = chat.id || ''
    const isCanal = jid.includes('@newsletter')
    const isGrupo = isWaGroupPeer(jid)
    if (!isPersonalJid(jid) && !isCanal && !isGrupo) continue
    const phone = jidToPhone(jid)
    if (!phone) continue
    if (isCanal || isGrupo) rememberReplyJid(empresaId, phone, jid)
    const ts = Number(chat.conversationTimestamp || chat.lastMessageRecvTimestamp || 0)
    // sem atividade recente: não puxa (agenda/WA manda chats velhos demais)
    if (!isRecentInboxActivity(ts)) continue
    const previewAt = new Date(ts < 1e12 ? ts * 1000 : ts)
    const chatName =
      typeof (chat as { name?: string }).name === 'string' ? (chat as { name?: string }).name : null
    const subject =
      typeof (chat as { subject?: string }).subject === 'string'
        ? (chat as { subject?: string }).subject
        : null
    const nome = names.get(phone) || chatName || subject || null
    // DM: não cria conversa só porque o WA listou o chat (co-participantes de grupo vazam aqui)
    await ensureConversaFromSync(empresaId, phone, nome, {
      preview: undefined,
      previewAt,
      dir: 'in',
      peerTipo: isCanal ? 'canal' : isGrupo ? 'grupo' : undefined,
      createIfMissing: isCanal || isGrupo,
    })
    if ((isCanal || isGrupo) && nome) {
      await applyPeerNome(empresaId, {
        nome,
        telefone: phone,
        waLid: phone,
        fromAddressBook: true,
      })
    }
    chatN += 1
  }

  let msgN = 0
  for (const msg of data.messages || []) {
    try {
      if (await persistHistoryMessage(empresaId, msg)) msgN += 1
    } catch (e) {
      console.error('[baileys] history msg', e)
    }
  }

  const st = historyState(empresaId)
  st.chats += chatN
  st.messages += msgN
  st.lastAt = Date.now()
  if (chatN || msgN) {
    console.log(`[baileys] histórico +${chatN} chats / +${msgN} msgs (${empresaId})`)
    void import('../events.js').then(({ publishEmpresa }) =>
      publishEmpresa(empresaId, 'inbox', { historySync: true, chats: st.chats, messages: st.messages }),
    )
  }
}

export function accountAlreadySynced(empresaId: string): boolean {
  try {
    const raw = readFileSync(resolve(sessionDir(empresaId), 'creds.json'), 'utf8')
    const n = JSON.parse(raw).accountSyncCounter
    return typeof n === 'number' && n > 0
  } catch {
    return false
  }
}


