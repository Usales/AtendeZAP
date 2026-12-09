import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadContentFromMessage,
  downloadMediaMessage,
  extractMessageContent,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  WAMessageStubType,
  type WASocket,
  type WAMessage,
  type WAMessageKey,
  type Chat,
  type Contact,
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import qrcode from 'qrcode'
import pino from 'pino'
import { mkdirSync, rmSync, existsSync, readdirSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prisma } from '../db.js'
import { handleIncoming, type Incoming } from '../fsm.js'
import { resolvePendingChoice } from '../pending-choices.js'
import type { TenantSnap } from '../tenant-cache.js'
import { tenantByPhoneNumberId } from '../tenant-cache.js'
import {
  applyPeerNome,
  isCanalTipo,
  isGrupoTipo,
  isLikelyLid,
  isNonDmPeer,
  isUsefulWaName,
  isWaChannelPeer,
  isWaGroupPeer,
  listNamelessClientes,
  mergePeerIdentity,
  recallContactName,
  setPeerTipo,
} from '../peer-identity.js'
import { historySyncSettled } from './history-sync.js'
import { inboxCutoffDate, isRecentInboxActivity } from '../inbox-window.js'

export { inboxCutoffDate, isRecentInboxActivity, INBOX_MAX_IDLE_MS } from '../inbox-window.js'

export type WaLinkStatus = 'idle' | 'connecting' | 'qr' | 'open' | 'close'

type Session = {
  sock?: WASocket
  status: WaLinkStatus
  qrDataUrl?: string
  phoneE164?: string
  lastError?: string
}

const sessions = new Map<string, Session>()
const logger = pino({ level: 'silent' })
/** Incrementa a cada start/logout — handlers antigos ignoram eventos. */
const linkEpoch = new Map<string, number>()
/** Cache curto p/ getMessage / retry de mídia (stickers). */
const msgStore = new Map<string, Map<string, WAMessage>>()

function rememberMsg(empresaId: string, msg: WAMessage) {
  const id = msg.key?.id
  if (!id) return
  let bag = msgStore.get(empresaId)
  if (!bag) {
    bag = new Map()
    msgStore.set(empresaId, bag)
  }
  bag.set(id, msg)
  if (bag.size > 400) {
    const oldest = bag.keys().next().value
    if (oldest) bag.delete(oldest)
  }
}

function recallMsg(empresaId: string, key: WAMessageKey): WAMessage | undefined {
  const id = key.id
  if (!id) return undefined
  return msgStore.get(empresaId)?.get(id)
}

function toBuf(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) return raw
  if (raw instanceof Uint8Array) return Buffer.from(raw)
  return Buffer.from(raw as ArrayBuffer)
}

/** Normaliza mediaKey/thumbnail de qualquer formato que o protobuf/Baileys entregue. */
function asBytes(v: unknown): Buffer | null {
  if (v == null) return null
  if (Buffer.isBuffer(v)) return v.length ? v : null
  if (v instanceof Uint8Array) return v.byteLength ? Buffer.from(v) : null
  if (v instanceof ArrayBuffer) return v.byteLength ? Buffer.from(v) : null
  if (typeof v === 'string' && v.length) {
    const b64 = Buffer.from(v, 'base64')
    return b64.length ? b64 : null
  }
  if (Array.isArray(v) && v.length) return Buffer.from(v as number[])
  if (typeof v === 'object') {
    const o = v as { type?: string; data?: unknown }
    if (typeof o.data === 'string' && o.data.length) {
      const b64 = Buffer.from(o.data, 'base64')
      return b64.length ? b64 : null
    }
    if (Array.isArray(o.data) && o.data.length) return Buffer.from(o.data as number[])
    const vals = Object.values(o)
    if (vals.length && vals.every((x) => typeof x === 'number')) return Buffer.from(vals as number[])
  }
  return null
}

async function streamToBuffer(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const c of stream) chunks.push(toBuf(c))
  return Buffer.concat(chunks)
}

type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker'

function dumpMediaDebug(
  empresaId: string,
  waId: string,
  kind: string,
  node: Record<string, unknown>,
) {
  try {
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads/_debug')
    mkdirSync(dir, { recursive: true })
    const mediaKey = asBytes(node.mediaKey)
    const thumb = asBytes(node.jpegThumbnail) || asBytes(node.pngThumbnail)
    writeFileSync(
      resolve(dir, 'last-media.json'),
      JSON.stringify(
        {
          at: new Date().toISOString(),
          empresaId,
          waId,
          kind,
          meta: {
            mediaKeyLen: mediaKey?.length ?? 0,
            mediaKeyType: node.mediaKey == null ? 'null' : typeof node.mediaKey,
            thumbLen: thumb?.length ?? 0,
            hasPath: Boolean(node.directPath),
            directPath: typeof node.directPath === 'string' ? String(node.directPath).slice(0, 120) : null,
            url: typeof node.url === 'string' ? node.url.slice(0, 80) : null,
            mime: node.mimetype ?? null,
            keys: Object.keys(node),
          },
        },
        null,
        2,
      ),
    )
  } catch {
    /* ignore */
  }
}

const mediaRetrying = new Set<string>()

async function downloadNodeBytes(
  empresaId: string,
  msg: WAMessage,
  node: {
    mediaKey?: unknown
    directPath?: string | null
    url?: string | null
    mimetype?: string | null
    jpegThumbnail?: unknown
    pngThumbnail?: unknown
  },
  mediaType: MediaKind,
  nome: string,
): Promise<{ buffer: Buffer; mime: string; nome: string } | null> {
  const sock = getSocket(empresaId)
  const mediaKey = asBytes(node.mediaKey)
  const directPath = typeof node.directPath === 'string' ? node.directPath : ''
  const rawMime = (node.mimetype || '').split(';')[0]!.trim()
  const mime =
    rawMime ||
    (mediaType === 'image'
      ? 'image/jpeg'
      : mediaType === 'video'
        ? 'video/mp4'
        : mediaType === 'audio'
          ? 'audio/ogg'
          : mediaType === 'sticker'
            ? 'image/webp'
            : 'application/octet-stream')

  dumpMediaDebug(empresaId, msg.key?.id || '?', mediaType, node as Record<string, unknown>)

  if (mediaKey && directPath) {
    const url = sock?.getMediaUrl?.(directPath) || `https://mmg.whatsapp.net${directPath}`
    const dl = sock?.downloadContentFromMessage?.bind(sock) ?? downloadContentFromMessage
    const types: MediaKind[] = mediaType === 'sticker' ? ['sticker', 'image'] : [mediaType]
    for (const t of types) {
      try {
        const stream = await dl({ mediaKey, directPath, url }, t)
        const buffer = await streamToBuffer(stream)
        if (buffer.length) return { buffer, mime, nome }
      } catch (e) {
        console.error(`[baileys] CDN ${t} falhou`, e)
      }
    }
  }

  if (mediaKey) {
    try {
      if (directPath) {
        node.mediaKey = mediaKey
        node.directPath = directPath
        node.url = sock?.getMediaUrl?.(directPath) || `https://mmg.whatsapp.net${directPath}`
      }
      const dl = sock?.downloadMediaMessage?.bind(sock) ?? downloadMediaMessage
      const raw = await dl(msg, 'buffer', {}, {
        logger,
        reuploadRequest: async (m: WAMessage) => {
          if (!sock?.updateMediaMessage) return m
          return sock.updateMediaMessage(m)
        },
      })
      const buffer = toBuf(raw)
      if (buffer.length) return { buffer, mime, nome }
    } catch (e) {
      console.error(`[baileys] downloadMediaMessage (${mediaType}) falhou`, e)
    }
  }

  const thumb = asBytes(node.jpegThumbnail) || asBytes(node.pngThumbnail)
  if (thumb?.length) {
    return {
      buffer: thumb,
      mime: mediaType === 'sticker' ? 'image/png' : 'image/jpeg',
      nome: mediaType === 'sticker' ? 'sticker.png' : nome.replace(/\.\w+$/, '.jpg'),
    }
  }

  console.warn(`[baileys] ${mediaType} sem mediaKey/thumbnail`, {
    keyLen: mediaKey?.length ?? 0,
    hasPath: Boolean(directPath),
    url: typeof node.url === 'string' ? node.url.slice(0, 48) : null,
  })
  return null
}

function mediaNodeFromMsg(msg: WAMessage): {
  kind: MediaKind
  node: {
    mediaKey?: unknown
    directPath?: string | null
    url?: string | null
    mimetype?: string | null
    jpegThumbnail?: unknown
    pngThumbnail?: unknown
    caption?: string | null
    fileName?: string | null
  }
  nome: string
  caption: string
} | null {
  const content = extractMessageContent(msg.message) || msg.message
  const raw = msg.message
  const pick = <T extends { mediaKey?: unknown }>(
    a: T | null | undefined,
    b: T | null | undefined,
  ): T | undefined => {
    const aKey = asBytes(a?.mediaKey)
    const bKey = asBytes(b?.mediaKey)
    if (aKey && !bKey) return a!
    if (bKey && !aKey) return b!
    return a || b || undefined
  }
  const stk = pick(content?.stickerMessage, raw?.stickerMessage)
  const img = pick(content?.imageMessage, raw?.imageMessage)
  const vid = pick(content?.videoMessage, raw?.videoMessage)
  const aud = pick(content?.audioMessage, raw?.audioMessage)
  const doc = pick(content?.documentMessage, raw?.documentMessage)
  if (stk) return { kind: 'sticker', node: stk, nome: 'sticker.webp', caption: '' }
  if (img) return { kind: 'image', node: img, nome: 'imagem.jpg', caption: img.caption || '' }
  if (vid) return { kind: 'video', node: vid, nome: 'video.mp4', caption: vid.caption || '' }
  if (aud) return { kind: 'audio', node: aud, nome: 'audio.ogg', caption: '' }
  if (doc) return { kind: 'document', node: doc, nome: doc.fileName || 'documento', caption: doc.caption || '' }
  return null
}

function mediaPreviewLabel(kind: MediaKind, caption: string, nome: string) {
  const c = caption.trim()
  if (c) return c
  if (kind === 'audio') return 'Áudio'
  if (kind === 'sticker') return 'Figurinha'
  if (kind === 'image') return 'Imagem'
  if (kind === 'video') return 'Vídeo'
  return nome || `[${kind}]`
}

type CtxAdReply = {
  jpegThumbnail?: unknown
  thumbnail?: unknown
  thumbnailUrl?: string | null
  mediaUrl?: string | null
  sourceUrl?: string | null
  title?: string | null
}

/** Preview de link / thumbnail embutido (promo com imagem + URL no texto). */
function linkPreviewMeta(msg: WAMessage): {
  thumb: Buffer | null
  thumbUrl: string | null
  hq?: {
    mediaKey?: unknown
    directPath?: string | null
    url?: string | null
    mimetype?: string | null
    jpegThumbnail?: unknown
  }
} {
  const content = extractMessageContent(msg.message) || msg.message
  const ext = content?.extendedTextMessage || msg.message?.extendedTextMessage
  const ad = (ext?.contextInfo?.externalAdReply ||
    content?.imageMessage?.contextInfo?.externalAdReply ||
    content?.videoMessage?.contextInfo?.externalAdReply ||
    null) as CtxAdReply | null
  const thumb =
    asBytes(ad?.jpegThumbnail) ||
    asBytes(ad?.thumbnail) ||
    asBytes(ext?.jpegThumbnail) ||
    null
  const thumbUrl =
    (typeof ad?.thumbnailUrl === 'string' && ad.thumbnailUrl) ||
    (typeof ad?.mediaUrl === 'string' && ad.mediaUrl) ||
    null
  const hq = (ext as { highQualityThumbnail?: Record<string, unknown> } | undefined)
    ?.highQualityThumbnail as
    | {
        mediaKey?: unknown
        directPath?: string | null
        url?: string | null
        mimetype?: string | null
        jpegThumbnail?: unknown
      }
    | undefined
  return { thumb: thumb && thumb.length > 200 ? thumb : null, thumbUrl, hq }
}

/** Baixa/extrai imagem de preview quando a msg veio como texto (comum em grupos/canais). */
async function extractPreviewImage(
  empresaId: string,
  msg: WAMessage,
  waId: string,
): Promise<{ buffer: Buffer; mime: string; nome: string } | null> {
  const meta = linkPreviewMeta(msg)
  if (meta.hq && (asBytes(meta.hq.mediaKey) || meta.hq.directPath)) {
    const got = await downloadNodeBytes(empresaId, msg, meta.hq, 'image', 'preview.jpg')
    if (got?.buffer.length) return got
  }
  if (meta.thumb) return { buffer: meta.thumb, mime: 'image/jpeg', nome: 'preview.jpg' }
  if (meta.thumbUrl) {
    try {
      const res = await withTimeout(fetch(meta.thumbUrl), 8_000)
      if (res?.ok) {
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > 200) {
          const mime = res.headers.get('content-type')?.split(';')[0] || 'image/jpeg'
          return { buffer: buf, mime, nome: 'preview.jpg' }
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null
}

const OG_MAX_HTML = 400_000
const OG_MAX_IMG = 1_500_000

async function readResponseCapped(res: Response, maxBytes: number): Promise<Buffer | null> {
  const len = Number(res.headers.get('content-length') || 0)
  if (len > maxBytes) return null
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > maxBytes) return null
  return buf
}

const OG_FETCH_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/** Fallback: baixa og:image da 1ª URL https do texto (mensagens antigas sem thumb WA). */
async function fetchOgImageFromText(texto: string): Promise<Buffer | null> {
  const m = texto.match(/https:\/\/[^\s<>"'`]+/i)
  if (!m) return null
  const url = m[0]!.replace(/[),.;:!?\]>]+$/g, '')
  try {
    const res = await withTimeout(
      fetch(url, {
        redirect: 'follow',
        headers: { 'User-Agent': OG_FETCH_UA },
      }),
      12_000,
    )
    if (!res) return null
    const ct = (res.headers.get('content-type') || '').toLowerCase()
    if (ct.startsWith('image/')) {
      const buf = await readResponseCapped(res, OG_MAX_IMG)
      return buf && buf.length > 200 ? buf : null
    }
    const rawHtml = await readResponseCapped(res, OG_MAX_HTML)
    if (!rawHtml) return null
    const html = rawHtml.toString('utf8')
    const og =
      html.match(/property=["']og:image["'][^>]*content=["']([^"']+)/i)?.[1] ||
      html.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i)?.[1]
    if (!og) return null
    const img = await withTimeout(
      fetch(og, {
        redirect: 'follow',
        headers: { 'User-Agent': OG_FETCH_UA },
      }),
      12_000,
    )
    if (!img?.ok) return null
    const buf = await readResponseCapped(img, OG_MAX_IMG)
    return buf && buf.length > 200 ? buf : null
  } catch {
    return null
  }
}

/** Quem mandou no grupo/canal (e pushName no DM). Prefer PN; não grava LID como telefone. */
function senderMetaFromMsg(msg: WAMessage): { nome: string; telefone: string } {
  const key = msg.key as {
    participant?: string | null
    participantAlt?: string | null
    participantPn?: string | null
  }
  const pnPart = String(key.participantPn || '')
  const part = String(key.participant || key.participantAlt || '')
  let telefone = ''
  if (pnPart) {
    const d = jidToPhone(pnPart)
    if (d && !isLikelyLid(d)) telefone = d
  }
  if (!telefone && part) {
    // @s.whatsapp.net = PN; @lid = só identidade interna
    if (part.endsWith('@s.whatsapp.net') || part.endsWith('@c.us')) {
      telefone = jidToPhone(part)
    }
  }
  return {
    nome: String(msg.pushName || '').trim(),
    telefone,
  }
}

async function senderMetaResolved(
  empresaId: string,
  msg: WAMessage,
): Promise<{ nome: string; telefone: string }> {
  const base = senderMetaFromMsg(msg)
  if (base.telefone) return base
  const key = msg.key as { participant?: string | null; participantAlt?: string | null }
  const part = String(key.participant || key.participantAlt || '')
  if (!part.endsWith('@lid') && !isLikelyLid(jidToPhone(part))) return base
  const lidJid = part.endsWith('@lid') ? part : `${jidToPhone(part)}@lid`
  try {
    const sock = getSocket(empresaId)
    const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(lidJid)
    const digits = pn ? jidToPhone(pn) : ''
    if (digits && !isLikelyLid(digits)) return { ...base, telefone: digits }
  } catch {
    /* ignore */
  }
  return base
}

async function attachMediaLater(
  empresaId: string,
  telefone: string,
  waId: string,
  msg: WAMessage,
  kind: MediaKind,
) {
  const key = `${empresaId}:${waId}`
  if (mediaRetrying.has(key)) return
  mediaRetrying.add(key)
  try {
    const sock = getSocket(empresaId)
    try {
      await sock?.requestPlaceholderResend?.(msg.key)
    } catch {
      /* ignore */
    }
    // Áudio/PTT costuma chegar sem mediaKey no 1º upsert — retries mais longos
    for (const wait of [600, 1500, 3500, 7000, 12000]) {
      await new Promise((r) => setTimeout(r, wait))
      let latest = recallMsg(empresaId, msg.key) || msg
      try {
        if (sock?.updateMediaMessage) {
          latest = (await sock.updateMediaMessage(latest)) || latest
          rememberMsg(empresaId, latest)
        }
      } catch {
        /* ignore */
      }
      const found = mediaNodeFromMsg(latest)
      if (!found) continue
      const got = await downloadNodeBytes(empresaId, latest, found.node!, found.kind, found.nome)
      if (!got?.buffer.length) continue
      const { saveMsgMedia, parseMsgMedia, withMsgMedia } = await import('../msg-media.js')
      const media = saveMsgMedia(empresaId, waId, got.mime, got.buffer, got.nome)
      const row = await prisma.mensagem.findFirst({
        where: { empresaId, waMessageId: waId },
        select: { id: true, payloadJson: true },
      })
      if (!row || parseMsgMedia(row.payloadJson)) return
      const texto = mediaPreviewLabel(found.kind, found.caption, got.nome)
      await prisma.mensagem.update({
        where: { id: row.id },
        data: {
          payloadJson: withMsgMedia(row.payloadJson, media),
          tipo: found.kind,
          texto,
        },
      })
      try {
        const { touchPreview } = await import('../conversa-preview.js')
        await touchPreview(empresaId, telefone, { preview: texto, dir: 'in', bumpUnread: false })
      } catch {
        /* ignore */
      }
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'inbox', { telefone, mediaReady: waId }),
      )
      console.log(`[baileys] ${kind} recuperado após ${wait}ms`, waId)
      return
    }
    await markMediaFailed(empresaId, waId)
  } finally {
    mediaRetrying.delete(key)
  }
}

async function tryPersistMedia(
  empresaId: string,
  telefone: string,
  waId: string,
  msg: WAMessage,
): Promise<boolean> {
  const sock = getSocket(empresaId)
  let latest = recallMsg(empresaId, msg.key) || msg
  try {
    if (sock?.updateMediaMessage) {
      latest = (await sock.updateMediaMessage(latest)) || latest
      rememberMsg(empresaId, latest)
    }
  } catch {
    /* ignore */
  }
  const found = mediaNodeFromMsg(latest)
  if (!found) return false
  const got = await downloadNodeBytes(empresaId, latest, found.node!, found.kind, found.nome)
  if (!got?.buffer.length) return false
  const { saveMsgMedia, parseMsgMedia, withMsgMedia } = await import('../msg-media.js')
  const media = saveMsgMedia(empresaId, waId, got.mime, got.buffer, got.nome)
  const row = await prisma.mensagem.findFirst({
    where: { empresaId, waMessageId: waId },
    select: { id: true, payloadJson: true },
  })
  if (!row || parseMsgMedia(row.payloadJson)) return Boolean(row)
  const texto = mediaPreviewLabel(found.kind, found.caption, got.nome)
  await prisma.mensagem.update({
    where: { id: row.id },
    data: { payloadJson: withMsgMedia(row.payloadJson, media), tipo: found.kind, texto },
  })
  try {
    const { touchPreview } = await import('../conversa-preview.js')
    await touchPreview(empresaId, telefone, { preview: texto, dir: 'in', bumpUnread: false })
  } catch {
    /* ignore */
  }
  void import('../events.js').then(({ publishEmpresa }) =>
    publishEmpresa(empresaId, 'inbox', { telefone, mediaReady: waId }),
  )
  return true
}

async function markMediaFailed(empresaId: string, waId: string) {
  const { parseMsgMedia } = await import('../msg-media.js')
  const row = await prisma.mensagem.findFirst({
    where: { empresaId, waMessageId: waId },
    select: { id: true, payloadJson: true },
  })
  if (!row || parseMsgMedia(row.payloadJson)) return
  await prisma.mensagem.update({
    where: { id: row.id },
    data: { payloadJson: JSON.stringify({ mediaStatus: 'failed' }) },
  })
}

/** Botão do painel: tenta baixar de novo a mídia que chegou sem arquivo. */
export async function retryMessageMedia(empresaId: string, mensagemId: string): Promise<boolean> {
  const row = await prisma.mensagem.findFirst({
    where: { id: mensagemId, empresaId },
    select: { id: true, waMessageId: true, telefone: true, payloadJson: true },
  })
  if (!row?.waMessageId) return false
  const { parseMsgMedia } = await import('../msg-media.js')
  if (parseMsgMedia(row.payloadJson)) return true
  const msg = msgStore.get(empresaId)?.get(row.waMessageId)
  if (!msg) return false
  const ok = await tryPersistMedia(empresaId, row.telefone, row.waMessageId, msg)
  if (!ok) await markMediaFailed(empresaId, row.waMessageId)
  return ok
}

/** Presence em memória por empresa → telefone. */
const presenceMap = new Map<
  string,
  Map<string, { online: boolean; lastSeenAt: number | null; composing: boolean }>
>()

const sessionsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../sessions')

function phoneJid(telefone: string) {
  const digits = telefone.replace(/\D/g, '')
  if (isLikelyLid(digits)) return `${digits}@lid`
  return `${digits}@s.whatsapp.net`
}

function bumpEpoch(empresaId: string) {
  const next = (linkEpoch.get(empresaId) ?? 0) + 1
  linkEpoch.set(empresaId, next)
  return next
}

function clearAuthFiles(empresaId: string) {
  const dir = resolve(sessionsRoot, empresaId)
  if (!existsSync(dir)) return
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch (e) {
    console.error('[baileys] falha ao limpar sessão', empresaId, e)
  }
}

async function killSocket(empresaId: string, soft = false) {
  const current = sessions.get(empresaId)
  if (!current?.sock) return
  const sock = current.sock
  try {
    sock.ev.removeAllListeners('connection.update')
    sock.ev.removeAllListeners('creds.update')
    sock.ev.removeAllListeners('messages.upsert')
    sock.ev.removeAllListeners('messages.update')
    sock.ev.removeAllListeners('presence.update')
    sock.ev.removeAllListeners('lid-mapping.update')
    sock.ev.removeAllListeners('messaging-history.set')
    sock.ev.removeAllListeners('messaging-history.status')
    sock.ev.removeAllListeners('chats.upsert')
    sock.ev.removeAllListeners('contacts.upsert')
  } catch {
    /* ignore */
  }
  try {
    if (soft) sock.end(undefined)
    else await sock.logout()
  } catch {
    try {
      sock.end(undefined)
    } catch {
      /* ignore */
    }
  }
}

export function getPresence(empresaId: string, telefone: string) {
  return presenceMap.get(empresaId)?.get(telefone.replace(/\D/g, '')) ?? null
}

export function subscribePresence(empresaId: string, telefone: string) {
  const sock = getSocket(empresaId)
  if (!sock) return
  const digits = telefone.replace(/\D/g, '')
  if (!digits) return
  void sock.presenceSubscribe(phoneJid(digits)).catch(() => {})
}

export async function setWaBlock(empresaId: string, telefone: string, block: boolean) {
  const sock = getSocket(empresaId)
  if (!sock) throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  await sock.updateBlockStatus(phoneJid(telefone), block ? 'block' : 'unblock')
}

function sessionDir(empresaId: string) {
  const dir = resolve(sessionsRoot, empresaId)
  mkdirSync(dir, { recursive: true })
  return dir
}

export type LinkStatusDto = {
  status: WaLinkStatus
  qrDataUrl: string | null
  phoneE164: string | null
  lastError: string | null
}

/**
 * Baileys joga "Stream Errored (conflict|restart required)" no close —
 * isso é ciclo normal de reconnect, não defeito. Só devolve texto quando
 * o cliente precisa agir; o resto fica undefined (UI não mostra).
 */
function publicWaDisconnectHint(code?: number): string | undefined {
  if (code === DisconnectReason.loggedOut || code === DisconnectReason.forbidden) {
    return 'Sessão encerrada no celular. Clique em Gerar QR para parear de novo.'
  }
  if (code === DisconnectReason.connectionReplaced) {
    return 'WhatsApp abriu em outro lugar. Clique em Gerar QR para reconectar aqui.'
  }
  if (code === DisconnectReason.multideviceMismatch || code === DisconnectReason.badSession) {
    return 'Sessão inválida. Use Desconectar e depois Gerar QR.'
  }
  // restartRequired / connectionClosed / connectionLost / timedOut / etc. → silêncio
  return undefined
}

/** Sem `sock` — não pode ir no JSON (circular). */
export function getLinkStatus(empresaId: string): LinkStatusDto {
  const s = sessions.get(empresaId)
  return {
    status: s?.status ?? 'idle',
    qrDataUrl: s?.qrDataUrl ?? null,
    phoneE164: s?.phoneE164 ?? null,
    lastError: s?.lastError ?? null,
  }
}

export function getSocket(empresaId: string): WASocket | undefined {
  return sessions.get(empresaId)?.sock
}

async function ensureTenantSnap(empresaId: string): Promise<TenantSnap> {
  const empresa = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } })
  let conta = await prisma.whatsappConta.findUnique({ where: { empresaId } })
  if (!conta) {
    conta = await prisma.whatsappConta.create({
      data: {
        empresaId,
        phoneNumberId: `baileys-${empresaId}`,
        accessToken: 'baileys',
        appSecret: 'baileys',
        verifyToken: `baileys-verify-${empresaId}`,
        wabaId: '',
      },
    })
    const { invalidateTenantCache, warmTenantCache } = await import('../tenant-cache.js')
    invalidateTenantCache()
    await warmTenantCache()
  }
  const snap = await tenantByPhoneNumberId(conta.phoneNumberId)
  if (snap) return snap
  return {
    empresaId,
    nome: empresa.nome,
    slug: empresa.slug,
    phoneNumberId: conta.phoneNumberId,
    accessToken: conta.accessToken,
    appSecret: conta.appSecret,
    verifyToken: conta.verifyToken,
    wabaId: conta.wabaId,
  }
}

function jidToPhone(jid: string): string {
  // user.id vem como 5562...:10@s.whatsapp.net — ignora o device após ':'
  const user = jid.split('@')[0] ?? ''
  const bare = user.split(':')[0] ?? ''
  return bare.replace(/\D/g, '')
}

/** JID real p/ reply (LID ou PN) — chave empresaId:telefone */
const replyJidByPeer = new Map<string, string>()

function peerKey(empresaId: string, telefone: string) {
  return `${empresaId}:${telefone.replace(/\D/g, '')}`
}

function rememberReplyJid(empresaId: string, telefone: string, jid: string) {
  if (!telefone || !jid) return
  replyJidByPeer.set(peerKey(empresaId, telefone), jid)
}

function resolveSendJid(empresaId: string, to: string): string {
  const digits = to.replace(/\D/g, '')
  const remembered = replyJidByPeer.get(peerKey(empresaId, digits))
  if (remembered) return remembered
  if (isLikelyLid(digits)) return `${digits}@lid`
  return `${digits}@s.whatsapp.net`
}

type PeerKind = 'dm' | 'canal' | 'grupo'

function peerFromMessage(
  msg: WAMessage,
): { lid?: string; telefone: string; replyJid: string; peerKind: PeerKind } | null {
  const jid = msg.key.remoteJid
  if (!jid || jid === 'status@broadcast') return null
  const alt = msg.key.remoteJidAlt || undefined

  // grupo → Conversas (sem bot)
  if (isWaGroupPeer(jid)) {
    const digits = jidToPhone(jid)
    if (!digits) return null
    return { lid: digits, telefone: digits, replyJid: jid, peerKind: 'grupo' }
  }

  // canal/newsletter → Atualizações (sem bot)
  if (jid.includes('@newsletter') || (alt && String(alt).includes('@newsletter'))) {
    const src = jid.includes('@newsletter') ? jid : String(alt)
    const digits = jidToPhone(src)
    if (!digits) return null
    return {
      lid: digits,
      telefone: digits,
      replyJid: src.includes('@') ? src : `${digits}@newsletter`,
      peerKind: 'canal',
    }
  }
  if (jid.endsWith('@lid')) {
    const lid = jidToPhone(jid)
    const pn = alt && (alt.includes('@s.whatsapp.net') || alt.includes('@c.us')) ? jidToPhone(alt) : ''
    if (pn) {
      return {
        lid,
        telefone: pn,
        replyJid: `${pn}@s.whatsapp.net`,
        peerKind: 'dm',
      }
    }
    return { lid, telefone: lid, replyJid: jid, peerKind: 'dm' }
  }
  const telefone = jidToPhone(jid)
  if (!telefone) return null
  const lid =
    alt && alt.endsWith('@lid') ? jidToPhone(alt) : isLikelyLid(telefone) ? telefone : undefined
  return { lid, telefone, replyJid: `${telefone}@s.whatsapp.net`, peerKind: 'dm' }
}

async function persistChatLine(
  empresaId: string,
  telefone: string,
  texto: string,
  waId: string,
  tipo: string,
  direcao: 'in' | 'out',
  payloadJson?: string | null,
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

async function downloadInboundMedia(
  empresaId: string,
  msg: WAMessage,
  waId: string,
): Promise<{
  tipo: MediaKind
  mime: string
  nome: string
  caption: string
  payloadJson: string | null
} | null> {
  const found = mediaNodeFromMsg(msg)
  if (!found) return null

  const { kind: tipo, node, nome: defaultNome, caption } = found
  let mime = node?.mimetype || 'application/octet-stream'
  let nome = defaultNome
  let payloadJson: string | null = null

  try {
    const got = await downloadNodeBytes(empresaId, msg, node!, tipo, defaultNome)
    if (got?.buffer.length) {
      mime = got.mime
      nome = got.nome
      const { saveMsgMedia } = await import('../msg-media.js')
      const media = saveMsgMedia(empresaId, waId, mime, got.buffer, nome)
      payloadJson = JSON.stringify({ media })
    }
  } catch (e) {
    console.error('[baileys] falha ao baixar mídia inbound', e)
  }

  return { tipo, mime, nome, caption, payloadJson }
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let t: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      p,
      new Promise<null>((resolve) => {
        t = setTimeout(() => resolve(null), ms)
      }),
    ])
  } finally {
    if (t) clearTimeout(t)
  }
}

async function downloadProfilePic(sock: WASocket, jids: string[]) {
  for (const jid of jids) {
    if (!jid) continue
    for (const kind of ['image', 'preview'] as const) {
      try {
        const url = await withTimeout(sock.profilePictureUrl(jid, kind), 8_000)
        if (!url) continue
        const res = await withTimeout(fetch(url), 8_000)
        if (!res || !res.ok) continue
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > 200) return buf
      } catch {
        /* tenta próximo tipo/jid */
      }
    }
  }
  return null
}

/** Busca foto do WhatsApp, grava em disco e devolve URL local do painel. */
export async function ensureClienteFoto(
  empresaId: string,
  clienteId: string,
  opts?: { telefone?: string; waLid?: string | null; force?: boolean; tipoContato?: string | null },
) {
  const { isLocalClienteFoto, saveClienteFoto, clienteFotoUrl, hasClienteFoto } = await import(
    '../cliente-foto.js'
  )
  const cliente =
    (await prisma.cliente.findFirst({ where: { id: clienteId, empresaId } })) ||
    null
  if (!cliente) return null
  if (!opts?.force && isLocalClienteFoto(empresaId, cliente.id, cliente.fotoUrl)) {
    if (!cliente.fotoUrl?.startsWith('/api/clientes/')) {
      const url = clienteFotoUrl(cliente.id)
      await prisma.cliente.update({ where: { id: cliente.id }, data: { fotoUrl: url } })
      return url
    }
    return cliente.fotoUrl
  }

  const sock = getSocket(empresaId)
  if (!sock) return null

  const tel = (opts?.telefone || cliente.telefone || '').replace(/\D/g, '')
  const lid = (opts?.waLid || cliente.waLid || '').replace(/\D/g, '')
  const remembered = replyJidByPeer.get(peerKey(empresaId, tel))
  const tipo = opts?.tipoContato || cliente.tipoContato
  const canal =
    isCanalTipo(tipo) || Boolean(remembered?.includes('@newsletter')) || isWaChannelPeer(remembered)
  const grupo = isGrupoTipo(tipo) || Boolean(remembered && isWaGroupPeer(remembered))
  const jids = [
    remembered,
    canal && tel ? `${tel}@newsletter` : '',
    grupo && tel ? `${tel}@g.us` : '',
    !canal && !grupo && tel && !isLikelyLid(tel) ? `${tel}@s.whatsapp.net` : '',
    !canal && !grupo && lid ? `${lid}@lid` : '',
    !canal && !grupo && isLikelyLid(tel) ? `${tel}@lid` : '',
  ].filter(Boolean) as string[]

  const buf = await downloadProfilePic(sock, jids)
  if (!buf) return null
  const url = saveClienteFoto(empresaId, cliente.id, buf)
  await prisma.cliente.update({ where: { id: cliente.id }, data: { fotoUrl: url } })
  void import('../events.js').then(({ publishEmpresa }) =>
    publishEmpresa(empresaId, 'inbox', { clienteId: cliente.id, fotoUrl: url }),
  )
  return url
}

async function maybeFetchFoto(empresaId: string, telefone: string, jid: string) {
  const cliente = await prisma.cliente.findFirst({
    where: { empresaId, OR: [{ telefone }, { waLid: telefone }] },
  })
  if (!cliente) return
  const { hasClienteFoto } = await import('../cliente-foto.js')
  if (hasClienteFoto(empresaId, cliente.id)) return
  rememberReplyJid(empresaId, telefone, jid)
  void ensureClienteFoto(empresaId, cliente.id, {
    telefone: cliente.telefone,
    waLid: cliente.waLid,
  })
}

/** Enfileira fetch de fotos faltantes (lista do painel). Grupos primeiro. */
export function voidFetchMissingFotos(
  empresaId: string,
  rows: {
    id: string
    telefone: string
    waLid?: string | null
    fotoUrl?: string | null
    tipoContato?: string | null
  }[],
) {
  void import('../cliente-foto.js').then(({ hasClienteFoto }) => {
    const missing = rows.filter((c) => !hasClienteFoto(empresaId, c.id))
    const grupos = missing.filter((c) => isGrupoTipo(c.tipoContato) || isWaGroupPeer(c.telefone))
    const outros = missing.filter((c) => !grupos.includes(c))
    const queue = [...grupos, ...outros].slice(0, 60)
    for (const c of queue) {
      const digits = (c.telefone || '').replace(/\D/g, '')
      if (isGrupoTipo(c.tipoContato) || isWaGroupPeer(c.telefone)) {
        const gJid = digits ? `${digits}@g.us` : ''
        if (gJid) rememberReplyJid(empresaId, digits, gJid)
      }
      void ensureClienteFoto(empresaId, c.id, {
        telefone: c.telefone,
        waLid: c.waLid,
        tipoContato: c.tipoContato,
      })
    }
  })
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
    // ainda só LID — grava waLid se cliente já existir
    await prisma.cliente
      .updateMany({ where: { empresaId, telefone }, data: { waLid: lid } })
      .catch(() => {})
  }
  rememberReplyJid(empresaId, telefone, replyJid)
  return { telefone, replyJid, lid, peerKind: 'dm' as PeerKind }
}

async function onMessage(empresaId: string, msg: WAMessage) {
  // fromMe = digitada no celular pareado. Grava na conversa, sem disparar o bot.
  const fromDevice = Boolean(msg.key.fromMe)
  rememberMsg(empresaId, msg)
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

  await persistChatLine(
    empresaId,
    telefone,
    previewTxt,
    waId,
    persistTipo,
    fromDevice ? 'out' : 'in',
    payloadJson,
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

/** Contadores do sync de histórico WA → painel (Recarregar). */
type HistoryPullState = {
  chats: number
  messages: number
  lastAt: number
  waiters: Array<(v: { chats: number; messages: number }) => void>
}
const historyPull = new Map<string, HistoryPullState>()

function historyState(empresaId: string): HistoryPullState {
  let s = historyPull.get(empresaId)
  if (!s) {
    s = { chats: 0, messages: 0, lastAt: 0, waiters: [] }
    historyPull.set(empresaId, s)
  }
  return s
}

function finishHistoryWaiters(empresaId: string) {
  const s = historyPull.get(empresaId)
  if (!s?.waiters.length) return
  const payload = { chats: s.chats, messages: s.messages }
  const waiters = s.waiters.splice(0, s.waiters.length)
  for (const w of waiters) w(payload)
}

function isPersonalJid(jid: string | null | undefined): jid is string {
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

async function ensureConversaFromSync(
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

/** Completa `{ sender }` em msgs de grupo sem remetente (histórico antigo / sync incompleto). */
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

/** Lê sender do cache Baileys (síncrono) — 1ª pintura sem esperar backfill. */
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

/** Preenche/substitui preview ausente/minúsculo por og:image — 1 por vez, teto baixo. */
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

async function importHistoryChunk(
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

/** Sessão que já completou um sync: o servidor não reenvia o histórico no reconnect. */
function accountAlreadySynced(empresaId: string): boolean {
  try {
    const raw = readFileSync(resolve(sessionDir(empresaId), 'creds.json'), 'utf8')
    const n = JSON.parse(raw).accountSyncCounter
    return typeof n === 'number' && n > 0
  } catch {
    return false
  }
}

/** Puxa conversas/mensagens do WhatsApp Web (histórico) para o painel. */
export async function pullWhatsAppHistory(empresaId: string): Promise<{
  chats: number
  messages: number
  restored: number
  needsRescan: boolean
}> {
  if (!isBaileysOpen(empresaId) && sessions.get(empresaId)?.status !== 'open') {
    // tenta retomar
    await startLink(empresaId)
  }
  if (!isBaileysOpen(empresaId)) {
    throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  }

  const restored = await prisma.conversas.updateMany({
    where: { empresaId, escondidaPainel: true },
    data: { escondidaPainel: false },
  })

  const st = historyState(empresaId)
  // counter > 0 = o celular já mandou o histórico nesta conta e não reenvia no reconnect
  const alreadySynced = accountAlreadySynced(empresaId)

  // Sessão já syncada: NÃO derruba o socket (reconnect inútil e assusta o painel).
  // Recarregar só reabre ocultas + backfill de nomes (feito no route).
  if (alreadySynced) {
    return {
      chats: 0,
      messages: 0,
      restored: restored.count,
      needsRescan: true,
    }
  }

  st.chats = 0
  st.messages = 0
  st.lastAt = Date.now()

  await startLink(empresaId, { reconnect: true })

  // espera conexão abrir de novo
  const openAt = Date.now()
  while (!isBaileysOpen(empresaId) && Date.now() - openAt < 30000) {
    await new Promise((r) => setTimeout(r, 400))
  }
  if (!isBaileysOpen(empresaId)) {
    throw new Error('WhatsApp não reconectou a tempo. Tente de novo.')
  }

  st.lastAt = Date.now()
  const started = Date.now()
  await new Promise<void>((resolve) => {
    let settled = false
    let tick: ReturnType<typeof setInterval>
    const done = () => {
      if (settled) return
      settled = true
      clearInterval(tick)
      resolve()
    }
    st.waiters.push(() => done())
    tick = setInterval(() => {
      const idleMs = Date.now() - st.lastAt
      const gotData = st.chats > 0 || st.messages > 0
      if ((gotData && idleMs > 20_000) || Date.now() - started > 180_000) {
        finishHistoryWaiters(empresaId)
      }
    }, 1000)
  })

  return {
    chats: st.chats,
    messages: st.messages,
    restored: restored.count,
    needsRescan: st.chats === 0 && st.messages === 0,
  }
}

export async function startLink(
  empresaId: string,
  opts: { force?: boolean; reconnect?: boolean } = {},
): Promise<Session> {
  const current = sessions.get(empresaId)
  if (!opts.force && !opts.reconnect && current?.status === 'open' && current.sock) return current

  const epoch = bumpEpoch(empresaId)
  // force: encerra sem logout remoto (mais rápido) e apaga credenciais → QR obrigatório
  // reconnect: soft end, mantém credenciais, pede histórico de novo
  await killSocket(empresaId, opts.force === true || opts.reconnect === true)
  if (opts.force) clearAuthFiles(empresaId)

  const session: Session = { status: 'connecting' }
  sessions.set(empresaId, session)

  const { state, saveCreds } = await useMultiFileAuthState(sessionDir(empresaId))
  const { version } = await fetchLatestBaileysVersion()

  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    printQRInTerminal: false,
    // Chrome/Ubuntu: estável no pareamento. Desktop/Darwin derrubava sessão com Connection Terminated.
    browser: Browsers.ubuntu('Chrome'),
    // FULL no pareamento deixa o celular lento/falhando; RECENT/bootstrap ainda entram.
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => true,
    markOnlineOnConnect: false,
    getMessage: async (key) => recallMsg(empresaId, key)?.message ?? undefined,
  })
  session.sock = sock

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', async (update) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    const { connection, lastDisconnect, qr } = update
    if (qr) {
      session.status = 'qr'
      session.qrDataUrl = await qrcode.toDataURL(qr)
      session.lastError = undefined
      sessions.set(empresaId, { ...session })
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'wa', { status: 'qr', qrDataUrl: session.qrDataUrl ?? null }),
      )
    }
    if (connection === 'open') {
      session.status = 'open'
      session.qrDataUrl = undefined
      session.lastError = undefined
      const me = sock.user?.id ? jidToPhone(sock.user.id) : undefined
      session.phoneE164 = me
      sessions.set(empresaId, { ...session })
      if (me) {
        await prisma.whatsappConta.updateMany({
          where: { empresaId },
          data: { phoneNumberId: `baileys-${empresaId}`, wabaId: me },
        })
      }
      console.log(`[baileys] empresa ${empresaId} conectada (${me ?? '?'})`)
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'wa', { status: 'open', phoneE164: me ?? null }),
      )
      // classifica canal vs grupo (120363 ambíguo) + agenda/notify até 5000
      setTimeout(() => {
        voidClassifyPeerKinds(empresaId)
        void backfillPeerNames(empresaId, 5000).catch((e) =>
          console.error('[baileys] backfill nomes', e),
        )
      }, 4_000)
    }
    if (connection === 'close') {
      const code = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode
      const loggedOut = code === DisconnectReason.loggedOut
      // QR morre junto com o socket — manter na tela faz o celular falhar com "verifique a internet".
      session.status = 'close'
      session.qrDataUrl = undefined
      // nunca expor Boom cru ("Stream Errored…") — cliente acha que a plataforma quebrou
      session.lastError = publicWaDisconnectHint(code)
      sessions.set(empresaId, { ...session })
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'wa', {
          status: 'close',
          qrDataUrl: null,
          lastError: session.lastError ?? null,
          loggedOut,
        }),
      )
      if (loggedOut) clearAuthFiles(empresaId)
      else if (linkEpoch.get(empresaId) === epoch) {
        setTimeout(() => {
          if (linkEpoch.get(empresaId) !== epoch) return
          if (sessions.get(empresaId)?.status === 'open') return
          startLink(empresaId).catch((e) => console.error('[baileys] reconnect', e))
        }, 2000)
      }
    }
  })

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    // notify = tempo real; append = sync recente — ambos precisam no painel
    if (type !== 'notify' && type !== 'append') return
    for (const m of messages) {
      try {
        await onMessage(empresaId, m)
      } catch (e) {
        console.error('[baileys] message handler', e)
      }
    }
  })

  // Histórico completo do WhatsApp Web → painel (sem disparar o bot)
  sock.ev.on('messaging-history.set', async (data) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    try {
      await importHistoryChunk(empresaId, data)
    } catch (e) {
      console.error('[baileys] messaging-history.set', e)
    }
  })

  sock.ev.on('messaging-history.status', (data) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    console.log(`[baileys] history sync ${data.status} (${String(data.syncType)})`, empresaId)
    if (historySyncSettled(data.syncType, data.status)) finishHistoryWaiters(empresaId)
  })

  sock.ev.on('chats.upsert', (chats) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    void (async () => {
      for (const chat of chats) {
        const jid = chat.id || ''
        const isCanal = jid.includes('@newsletter')
        const isGrupo = isWaGroupPeer(jid)
        if (!isPersonalJid(jid) && !isCanal && !isGrupo) continue
        const phone = jidToPhone(jid)
        if (!phone) continue
        try {
          if (isCanal || isGrupo) rememberReplyJid(empresaId, phone, jid)
          const chatName =
            (
              (typeof (chat as { name?: string }).name === 'string'
                ? (chat as { name?: string }).name
                : '') ||
              (typeof (chat as { subject?: string }).subject === 'string'
                ? (chat as { subject?: string }).subject
                : '') ||
              ''
            ).trim()
          if (chatName) {
            await applyPeerNome(empresaId, {
              nome: chatName,
              telefone: phone,
              waLid: isCanal || isGrupo || isLikelyLid(phone) ? phone : null,
              fromAddressBook: isCanal || isGrupo,
            })
          }
          const chatTs = Number(
            (chat as { conversationTimestamp?: number }).conversationTimestamp ||
              (chat as { lastMessageRecvTimestamp?: number }).lastMessageRecvTimestamp ||
              0,
          )
          // upsert ao vivo: se tiver ts antigo (>6m), ignora; sem ts = atividade corrente
          if (chatTs > 0 && !isRecentInboxActivity(chatTs)) continue
          const previewAt =
            chatTs > 0 ? new Date(chatTs < 1e12 ? chatTs * 1000 : chatTs) : new Date()
          // DM: não cria stub — só canal/grupo; 1:1 entra via mensagem real
          await ensureConversaFromSync(empresaId, phone, chatName || null, {
            peerTipo: isCanal ? 'canal' : isGrupo ? 'grupo' : undefined,
            previewAt,
            dir: 'in',
            createIfMissing: isCanal || isGrupo,
          })
          if (isCanal) void enrichChannelMeta(empresaId, phone).catch(() => null)
          if (isGrupo) {
            const cli = await prisma.cliente.findFirst({
              where: { empresaId, telefone: phone },
              select: { id: true },
            })
            if (cli) {
              void ensureClienteFoto(empresaId, cli.id, {
                telefone: phone,
                tipoContato: 'grupo',
              }).catch(() => null)
            }
          }
          historyState(empresaId).chats += 1
          historyState(empresaId).lastAt = Date.now()
        } catch {
          /* ignore */
        }
      }
    })()
  })

  async function ingestContactName(c: Contact) {
    const nome = (c.name || c.verifiedName || c.notify || '').trim()
    if (!nome) return
    const pn = c.phoneNumber
      ? jidToPhone(c.phoneNumber)
      : c.id?.includes('@s.whatsapp.net') || c.id?.includes('@c.us')
        ? jidToPhone(c.id)
        : ''
    const lid = c.lid
      ? jidToPhone(c.lid)
      : c.id?.endsWith('@lid')
        ? jidToPhone(c.id)
        : ''
    if (!pn && !lid) return
    if (isWaChannelPeer(pn || lid) || isWaGroupPeer(pn || lid)) return
    if (pn && lid && pn !== lid) {
      await mergePeerIdentity(empresaId, lid, pn).catch(() => {})
    }
    // só nome da agenda — NÃO cria conversa (senão a inbox enche com contatos sem chat recente)
    const changed = await applyPeerNome(empresaId, {
      nome,
      telefone: pn || null,
      waLid: lid || null,
      fromAddressBook: Boolean(c.name),
    })
    if (changed > 0) {
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'inbox', { nomeAtualizado: true }),
      )
    }
  }

  sock.ev.on('contacts.upsert', (contacts) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    void (async () => {
      for (const c of contacts) {
        try {
          await ingestContactName(c)
        } catch {
          /* ignore */
        }
      }
    })()
  })

  sock.ev.on('contacts.update', (contacts) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    void (async () => {
      for (const c of contacts) {
        try {
          await ingestContactName(c as Contact)
        } catch {
          /* ignore */
        }
      }
    })()
  })

  sock.ev.on('messages.update', (updates) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    for (const u of updates) {
      const id = u.key?.id
      if (!id) continue

      // Apagar para todos — marca no painel, NÃO limpa texto/mídia
      const stub = u.update?.messageStubType
      if (stub === WAMessageStubType.REVOKE || stub === 'REVOKE') {
        void prisma.mensagem
          .updateMany({
            where: { empresaId, waMessageId: id, apagadaEm: null },
            data: { apagadaEm: new Date() },
          })
          .then(async (r) => {
            if (!r.count) return
            const msg = await prisma.mensagem.findFirst({
              where: { empresaId, waMessageId: id },
              select: { telefone: true, texto: true },
            })
            if (!msg) return
            const { publishEmpresa } = await import('../events.js')
            publishEmpresa(empresaId, 'receipt', {
              waMessageId: id,
              status: 'revoked',
              telefone: msg.telefone,
            })
            publishEmpresa(empresaId, 'inbox', {
              telefone: msg.telefone,
              revoked: true,
              waMessageId: id,
            })
          })
          .catch(() => {})
        continue
      }

      // Conteúdo/mídia chegou depois (comum em áudio/PTT e stickers)
      // (REVOKE manda message:null — não entra aqui, conteúdo no DB permanece)
      if (u.update?.message) {
        const prev = recallMsg(empresaId, u.key!)
        const merged: WAMessage = {
          ...(prev || {}),
          key: u.key!,
          message: {
            ...(prev?.message || {}),
            ...u.update.message,
          },
        }
        rememberMsg(empresaId, merged)
        const found = mediaNodeFromMsg(merged)
        if (found) {
          void (async () => {
            const row = await prisma.mensagem.findFirst({
              where: { empresaId, waMessageId: id },
              select: { id: true, payloadJson: true, telefone: true },
            })
            if (!row) return
            const { parseMsgMedia } = await import('../msg-media.js')
            if (parseMsgMedia(row.payloadJson)) return
            void attachMediaLater(empresaId, row.telefone, id, merged, found.kind)
          })().catch(() => {})
        }
      }

      if (u.update?.status == null) continue
      // Baileys: PENDING=0 SERVER_ACK=1 DELIVERY_ACK=2 READ=3 PLAYED=4
      // UI: pending(relógio) → sent(1✓) → delivered(2✓ cinza) → read(2✓ azul)
      const st = Number(u.update.status)
      const status =
        st >= 3 ? 'read' : st === 2 ? 'delivered' : st === 1 ? 'sent' : st === 0 ? 'pending' : null
      if (!status) continue
      void prisma.mensagem
        .updateMany({ where: { empresaId, waMessageId: id }, data: { status } })
        .then(async () => {
          const msg = await prisma.mensagem.findFirst({ where: { empresaId, waMessageId: id } })
          if (!msg) return
          await prisma.conversas.updateMany({
            where: { empresaId, telefone: msg.telefone, ultimaPreviewDir: 'out' },
            data: { ultimaPreviewStatus: status },
          })
          const { publishEmpresa } = await import('../events.js')
          publishEmpresa(empresaId, 'receipt', { waMessageId: id, status, telefone: msg.telefone })
        })
        .catch(() => {})
    }
  })

  sock.ev.on('lid-mapping.update', (update) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    void (async () => {
      try {
        const lid = update?.lid ? jidToPhone(update.lid) : ''
        const pn = update?.pn ? jidToPhone(update.pn) : ''
        if (!lid || !pn) return
        const canon = await mergePeerIdentity(empresaId, lid, pn)
        const jid = `${canon}@s.whatsapp.net`
        rememberReplyJid(empresaId, lid, jid)
        rememberReplyJid(empresaId, canon, jid)
      } catch (e) {
        console.error('[baileys] lid-mapping', e)
      }
    })()
  })

  sock.ev.on('presence.update', (update) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    const jid = update.id
    if (!jid || jid.endsWith('@g.us')) return
    const phone = jidToPhone(jid)
    if (!phone) return
    const byPhone = presenceMap.get(empresaId) ?? new Map()
    const prev = byPhone.get(phone) ?? {
      online: false,
      lastSeenAt: null as number | null,
      composing: false,
    }
    const presences = update.presences ?? {}
    const first = Object.values(presences)[0] as { lastKnownPresence?: string; lastSeen?: number } | undefined
    const last = first?.lastKnownPresence
    const composing = last === 'composing' || last === 'recording'
    const online = last === 'available' || composing
    byPhone.set(phone, {
      online,
      composing,
      lastSeenAt: online ? Date.now() : first?.lastSeen ? first.lastSeen * 1000 : prev.lastSeenAt,
    })
    presenceMap.set(empresaId, byPhone)
    void import('../events.js').then(({ publishEmpresa }) =>
      publishEmpresa(empresaId, 'presence', { telefone: phone, online, composing }),
    )
  })

  return session
}

/** Aguarda QR ou open (máx ~25s). */
export async function waitForQrOrOpen(empresaId: string, ms = 25000): Promise<LinkStatusDto> {
  const started = Date.now()
  while (Date.now() - started < ms) {
    const s = getLinkStatus(empresaId)
    if (s.status === 'qr' && s.qrDataUrl) return s
    if (s.status === 'open') return s
    // "Connection Terminated" costuma ser transitório; o retry ainda pode emitir QR.
    await new Promise((r) => setTimeout(r, 400))
  }
  return getLinkStatus(empresaId)
}

export async function logoutLink(empresaId: string) {
  bumpEpoch(empresaId)
  await killSocket(empresaId, false)
  clearAuthFiles(empresaId)
  presenceMap.delete(empresaId)
  sessions.set(empresaId, { status: 'idle' })
}

/**
 * Após restart da API o socket some da memória, mas credenciais ficam em disco.
 * Retoma sessões existentes (sem forçar QR) para empresas ativas.
 */
export async function resumeSavedLinks() {
  if (!existsSync(sessionsRoot)) return
  let dirs: string[] = []
  try {
    dirs = readdirSync(sessionsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
  } catch (e) {
    console.error('[baileys] falha ao listar sessions', e)
    return
  }
  for (const empresaId of dirs) {
    if (!existsSync(resolve(sessionsRoot, empresaId, 'creds.json'))) continue
    const emp = await prisma.empresa.findUnique({
      where: { id: empresaId },
      select: { ativa: true },
    })
    if (!emp?.ativa) continue
    const cur = sessions.get(empresaId)
    if (cur?.status === 'open' || cur?.status === 'connecting' || cur?.status === 'qr') continue
    console.log(`[baileys] retomando sessão salva ${empresaId}`)
    startLink(empresaId, { force: false }).catch((e) =>
      console.error('[baileys] resume', empresaId, e),
    )
  }
}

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
  opts?: { panelUserId?: string | null },
) {
  const { assertOutboundAllowed } = await import('../billing.js')
  await assertOutboundAllowed(empresaId)
  const sock = getSocket(empresaId)
  if (!sock) throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  const { jid, telefone } = await resolveOutboundJid(empresaId, to)
  const sent = await sock.sendMessage(jid, { text })
  if (!sent?.key?.id) {
    throw new Error(`Falha ao enviar para ${jid}`)
  }
  const id = sent.key.id
  await prisma.mensagem.create({
    data: {
      empresaId,
      telefone,
      waMessageId: id,
      direcao: 'out',
      tipo: 'text',
      texto: text,
      status: 'sent',
      ...(opts?.panelUserId
        ? { payloadJson: JSON.stringify({ panelUserId: opts.panelUserId }) }
        : {}),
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

export function isBaileysOpen(empresaId: string) {
  return sessions.get(empresaId)?.status === 'open'
}

const backfillBusy = new Set<string>()
const backfillLastAt = new Map<string, number>()

/**
 * Preenche nomes faltantes (até `limit`, max 5000):
 * 1) cache da agenda WA
 * 2) LID → PN (merge) e nome do PN
 * 3) publica inbox se algo mudou
 */
export async function backfillPeerNames(
  empresaId: string,
  limit = 5000,
  opts?: { force?: boolean },
) {
  if (backfillBusy.has(empresaId)) return { updated: 0, scanned: 0, busy: true }
  const now = Date.now()
  if (!opts?.force && (backfillLastAt.get(empresaId) || 0) > now - 15_000) {
    return { updated: 0, scanned: 0, throttled: true }
  }
  backfillBusy.add(empresaId)
  backfillLastAt.set(empresaId, now)
  let updated = 0
  let scanned = 0
  try {
    if (!isBaileysOpen(empresaId)) return { updated: 0, scanned: 0, offline: true }
    // limpa máscaras +55∙∙∙∙ gravadas como "nome"
    await prisma.cliente.updateMany({
      where: {
        empresaId,
        OR: [{ nome: { startsWith: '+55' } }, { nome: { equals: 'Contato WhatsApp' } }],
      },
      data: { nome: null },
    })
    const sock = getSocket(empresaId)
    const rows = await listNamelessClientes(empresaId, limit)
    scanned = rows.length
    for (const c of rows) {
      const digits = c.telefone.replace(/\D/g, '')
      const lid = (c.waLid || (isLikelyLid(digits) ? digits : '')).replace(/\D/g, '')

      const cached =
        recallContactName(empresaId, digits) ||
        (lid ? recallContactName(empresaId, lid) : null)
      if (cached && isUsefulWaName(cached)) {
        updated += await applyPeerNome(empresaId, {
          nome: cached,
          telefone: digits,
          waLid: lid || null,
          fromAddressBook: true,
        })
        continue
      }

      if (lid && sock?.signalRepository?.lidMapping?.getPNForLID) {
        try {
          const pnJid = await sock.signalRepository.lidMapping.getPNForLID(`${lid}@lid`)
          const pn = pnJid ? jidToPhone(pnJid) : ''
          if (pn && !isLikelyLid(pn) && pn !== digits) {
            await mergePeerIdentity(empresaId, lid, pn)
            const pnCliente = await prisma.cliente.findUnique({
              where: { empresaId_telefone: { empresaId, telefone: pn } },
            })
            if (isUsefulWaName(pnCliente?.nome)) {
              updated += 1
              continue
            }
            const pnCached = recallContactName(empresaId, pn)
            if (pnCached) {
              updated += await applyPeerNome(empresaId, {
                nome: pnCached,
                telefone: pn,
                waLid: lid,
                fromAddressBook: true,
              })
            }
          }
        } catch {
          /* próximo */
        }
      }
    }
    if (updated > 0) {
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'inbox', { nomesBackfill: updated }),
      )
      console.log(`[baileys] nomes backfill +${updated}/${scanned} (${empresaId})`)
    }
    return { updated, scanned }
  } finally {
    backfillBusy.delete(empresaId)
  }
}

/** Dispara backfill em background (lista / recarregar). */
export function voidBackfillPeerNames(empresaId: string, limit = 5000) {
  void backfillPeerNames(empresaId, limit).catch(() => null)
}

export type WaCommunityItem = {
  id: string
  nome: string
  participantes: number
  anuncios: boolean
  fotoUrl: string | null
}

function comunidadesCachePath(empresaId: string) {
  return resolve(sessionDir(empresaId), 'comunidades-cache.json')
}

function saveComunidadesCache(empresaId: string, items: WaCommunityItem[]) {
  try {
    mkdirSync(sessionDir(empresaId), { recursive: true })
    writeFileSync(
      comunidadesCachePath(empresaId),
      JSON.stringify({ savedAt: Date.now(), items }),
      'utf8',
    )
  } catch (e) {
    console.error('[baileys] cache comunidades', e)
  }
}

function loadComunidadesCache(empresaId: string): WaCommunityItem[] {
  try {
    const raw = readFileSync(comunidadesCachePath(empresaId), 'utf8')
    const data = JSON.parse(raw) as { items?: WaCommunityItem[] }
    return Array.isArray(data.items) ? data.items : []
  } catch {
    return []
  }
}

export async function ensureWaChatFoto(empresaId: string, jid: string): Promise<string | null> {
  const { hasWaChatFoto, saveWaChatFoto, waChatFotoUrl } = await import('../wa-chat-foto.js')
  if (hasWaChatFoto(empresaId, jid)) return waChatFotoUrl(jid)
  const sock = getSocket(empresaId)
  if (!sock) return null
  const buf = await downloadProfilePic(sock, [jid])
  if (!buf) return null
  return saveWaChatFoto(empresaId, jid, buf)
}

/** Nome + capa do canal (newsletter) → Cliente. */
export async function enrichChannelMeta(empresaId: string, digits: string): Promise<boolean> {
  const id = digits.replace(/\D/g, '')
  if (!id) return false
  const sock = getSocket(empresaId)
  if (!sock || sessions.get(empresaId)?.status !== 'open') return false
  const jid = `${id}@newsletter`
  rememberReplyJid(empresaId, id, jid)
  await setPeerTipo(empresaId, id, 'canal').catch(() => {})
  let meta: { name?: string; picture?: { url?: string } | null; thread_metadata?: { name?: string } } | null =
    null
  try {
    meta = await withTimeout(sock.newsletterMetadata('jid', jid), 10_000)
  } catch {
    meta = null
  }
  if (!meta) return false

  const nome = (meta.name || meta.thread_metadata?.name || '').trim()
  if (nome) {
    await applyPeerNome(empresaId, {
      nome,
      telefone: id,
      waLid: id,
      fromAddressBook: true,
    })
  }

  const cliente = await prisma.cliente.findFirst({
    where: { empresaId, OR: [{ telefone: id }, { waLid: id }] },
  })
  if (!cliente) return Boolean(nome)

  const { hasClienteFoto, saveClienteFoto } = await import('../cliente-foto.js')
  if (!hasClienteFoto(empresaId, cliente.id)) {
    let buf: Buffer | null = null
    const picUrl = meta.picture?.url
    if (picUrl) {
      try {
        const res = await withTimeout(fetch(picUrl), 8_000)
        if (res?.ok) {
          const raw = Buffer.from(await res.arrayBuffer())
          if (raw.length > 200) buf = raw
        }
      } catch {
        /* fallback abaixo */
      }
    }
    if (!buf) buf = await downloadProfilePic(sock, [jid])
    if (buf) {
      const url = saveClienteFoto(empresaId, cliente.id, buf)
      await prisma.cliente.update({ where: { id: cliente.id }, data: { fotoUrl: url } })
    }
  }

  if (nome) {
    void import('../events.js').then(({ publishEmpresa }) =>
      publishEmpresa(empresaId, 'inbox', { canalMeta: id }),
    )
  }
  return true
}

/** Enfileira meta de canais sem nome/foto (lista Atualizações). */
export function voidEnrichChannels(
  empresaId: string,
  rows: { telefone: string; waLid?: string | null; nome?: string | null; fotoUrl?: string | null }[],
) {
  void (async () => {
    const missing = rows
      .map((r) => (r.telefone || r.waLid || '').replace(/\D/g, ''))
      .filter(Boolean)
      .filter((d, i, arr) => arr.indexOf(d) === i)
      .slice(0, 15)
    for (const d of missing) {
      const c = rows.find((r) => r.telefone === d || r.waLid === d)
      const needsName = !isUsefulWaName(c?.nome)
      const needsFoto = !c?.fotoUrl
      if (!needsName && !needsFoto) continue
      await enrichChannelMeta(empresaId, d).catch(() => null)
    }
  })()
}

/**
 * IDs 120363… ambíguos (antes marcavam canal e grupo igual).
 * Classifica via JID lembrado / newsletterMetadata / groupMetadata.
 */
export function voidClassifyPeerKinds(empresaId: string) {
  void (async () => {
    const sock = getSocket(empresaId)
    if (!sock || sessions.get(empresaId)?.status !== 'open') return
    const rows = await prisma.cliente.findMany({
      where: {
        empresaId,
        telefone: { startsWith: '120363' },
        tipoContato: { notIn: ['canal', 'grupo'] },
      },
      select: { id: true, telefone: true },
      take: 40,
    })
    for (const r of rows) {
      const remembered = replyJidByPeer.get(peerKey(empresaId, r.telefone))
      if (remembered?.includes('@newsletter')) {
        await prisma.cliente.update({ where: { id: r.id }, data: { tipoContato: 'canal' } })
        continue
      }
      if (remembered && isWaGroupPeer(remembered)) {
        await prisma.cliente.update({ where: { id: r.id }, data: { tipoContato: 'grupo' } })
        continue
      }
      try {
        const meta = await withTimeout(
          sock.newsletterMetadata('jid', `${r.telefone}@newsletter`),
          5_000,
        )
        if (meta) {
          await prisma.cliente.update({ where: { id: r.id }, data: { tipoContato: 'canal' } })
          rememberReplyJid(empresaId, r.telefone, `${r.telefone}@newsletter`)
          const nome = (meta.name || meta.thread_metadata?.name || '').trim()
          if (nome) {
            await applyPeerNome(empresaId, {
              nome,
              telefone: r.telefone,
              waLid: r.telefone,
              fromAddressBook: true,
            })
          }
          continue
        }
      } catch {
        /* tenta grupo */
      }
      try {
        const g = await withTimeout(sock.groupMetadata(`${r.telefone}@g.us`), 5_000)
        if (g) {
          await prisma.cliente.update({ where: { id: r.id }, data: { tipoContato: 'grupo' } })
          rememberReplyJid(empresaId, r.telefone, `${r.telefone}@g.us`)
          if (g.subject) {
            await applyPeerNome(empresaId, {
              nome: g.subject,
              telefone: r.telefone,
              waLid: r.telefone,
              fromAddressBook: true,
            })
          }
          void ensureClienteFoto(empresaId, r.id, {
            telefone: r.telefone,
            tipoContato: 'grupo',
          }).catch(() => null)
        }
      } catch {
        /* deixa humano até o próximo sync */
      }
    }
  })()
}

export type GroupMemberItem = {
  jid: string
  telefone: string
  nome: string
  frase: string | null
  admin: boolean
  fotoUrl: string | null
}

/** Resolve PN real de um participante (LID → phone via mapping / Contact.phoneNumber). */
async function resolveParticipantPn(
  sock: NonNullable<ReturnType<typeof getSocket>>,
  p: {
    id?: string
    jid?: string
    lid?: string
    phoneNumber?: string
    name?: string
    notify?: string
    verifiedName?: string
  },
): Promise<{ jid: string; lid: string; telefone: string; nomeHint: string }> {
  const pjid = String(p.id || p.jid || '')
  const pnFromField = p.phoneNumber ? jidToPhone(p.phoneNumber) : ''
  const lidFromField = p.lid
    ? jidToPhone(p.lid)
    : pjid.endsWith('@lid')
      ? jidToPhone(pjid)
      : ''
  let telefone = ''
  if (pnFromField && !isLikelyLid(pnFromField)) {
    telefone = pnFromField
  } else if (pjid.endsWith('@s.whatsapp.net') || pjid.endsWith('@c.us')) {
    const d = jidToPhone(pjid)
    if (d && !isLikelyLid(d)) telefone = d
  }
  const lid = lidFromField || (isLikelyLid(jidToPhone(pjid)) ? jidToPhone(pjid) : '')
  if (!telefone && lid) {
    try {
      const mapped = await sock.signalRepository?.lidMapping?.getPNForLID?.(`${lid}@lid`)
      const pn = mapped ? jidToPhone(mapped) : ''
      if (pn && !isLikelyLid(pn)) telefone = pn
    } catch {
      /* mantém vazio */
    }
  }
  const nomeHint = String(p.name || p.verifiedName || p.notify || '').trim()
  return { jid: pjid, lid, telefone, nomeHint }
}

/** Participantes de um grupo (@g.us) com nome, nº, status (frase) e foto. */
export async function listGroupMembers(
  empresaId: string,
  groupDigitsOrJid: string,
): Promise<{
  subject: string
  desc: string | null
  membros: GroupMemberItem[]
}> {
  const sock = getSocket(empresaId)
  if (!sock || sessions.get(empresaId)?.status !== 'open') {
    throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  }
  const raw = groupDigitsOrJid.trim()
  const jid = raw.includes('@') ? raw : `${raw.replace(/\D/g, '')}@g.us`
  if (!jid.endsWith('@g.us')) throw new Error('Não é um grupo')

  const meta = await withTimeout(sock.groupMetadata(jid), 15_000)
  if (!meta) throw new Error('Grupo não encontrado no WhatsApp')

  const parts = (meta.participants || []).slice(0, 150)
  const resolved = []
  for (const p of parts) {
    resolved.push(await resolveParticipantPn(sock, p as Parameters<typeof resolveParticipantPn>[1]))
  }

  const statusKeys = [
    ...new Set(
      resolved.flatMap((r) => {
        const keys = [r.jid]
        if (r.telefone) keys.push(`${r.telefone}@s.whatsapp.net`)
        if (r.lid) keys.push(`${r.lid}@lid`)
        return keys.filter(Boolean)
      }),
    ),
  ]
  const statusByJid = new Map<string, string>()
  for (let i = 0; i < statusKeys.length; i += 20) {
    const chunk = statusKeys.slice(i, i + 20)
    try {
      const rows = await withTimeout(sock.fetchStatus(...chunk), 10_000)
      for (const row of rows || []) {
        const st = row.status as { status?: string | null } | string | null | undefined
        const text = typeof st === 'string' ? st : st?.status
        if (text && String(text).trim()) {
          statusByJid.set(row.id, String(text).trim().slice(0, 180))
        }
      }
    } catch {
      /* status é best-effort */
    }
  }

  const lookupKeys = [
    ...new Set(
      resolved.flatMap((r) => [r.telefone, r.lid].filter((d) => d && d.length >= 6)),
    ),
  ]
  const clientes =
    lookupKeys.length > 0
      ? await prisma.cliente.findMany({
          where: {
            empresaId,
            OR: [{ telefone: { in: lookupKeys } }, { waLid: { in: lookupKeys } }],
          },
          select: { id: true, telefone: true, waLid: true, nome: true, fotoUrl: true },
        })
      : []
  const clienteByKey = new Map<string, (typeof clientes)[number]>()
  for (const c of clientes) {
    clienteByKey.set(c.telefone, c)
    if (c.waLid) clienteByKey.set(c.waLid, c)
  }

  const { hasWaChatFoto, waChatFotoUrl } = await import('../wa-chat-foto.js')
  const { clienteFotoUrl, hasClienteFoto } = await import('../cliente-foto.js')

  const membros: GroupMemberItem[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!
    const r = resolved[i]!
    if (!r.jid) continue
    const admin =
      (p as { admin?: string | null }).admin === 'admin' ||
      (p as { admin?: string | null }).admin === 'superadmin'
    const cli = (r.telefone && clienteByKey.get(r.telefone)) || (r.lid && clienteByKey.get(r.lid)) || null

    // PN do cliente salva ganha se mapping ainda não resolveu
    let telefone = r.telefone
    if ((!telefone || isLikelyLid(telefone)) && cli?.telefone && !isLikelyLid(cli.telefone)) {
      telefone = cli.telefone
    }
    // nunca devolve LID como se fosse celular
    if (isLikelyLid(telefone)) telefone = ''

    let nome = (cli?.nome || '').trim() || r.nomeHint
    if (!nome) {
      try {
        const store = (
          sock as unknown as {
            store?: { contacts?: Record<string, { name?: string; notify?: string; verifiedName?: string }> }
          }
        ).store
        const c = store?.contacts?.[r.jid] || (r.telefone ? store?.contacts?.[`${r.telefone}@s.whatsapp.net`] : undefined)
        nome = (c?.name || c?.verifiedName || c?.notify || '').trim()
      } catch {
        /* ignore */
      }
    }
    if (!nome) nome = telefone || 'Participante'

    let fotoUrl: string | null = null
    if (cli && hasClienteFoto(empresaId, cli.id)) {
      fotoUrl = cli.fotoUrl?.startsWith('/api/') ? cli.fotoUrl : clienteFotoUrl(cli.id)
    } else if (hasWaChatFoto(empresaId, r.jid)) {
      fotoUrl = waChatFotoUrl(r.jid)
    } else if (r.telefone && hasWaChatFoto(empresaId, `${r.telefone}@s.whatsapp.net`)) {
      fotoUrl = waChatFotoUrl(`${r.telefone}@s.whatsapp.net`)
    }

    const frase =
      statusByJid.get(r.jid) ||
      (r.telefone ? statusByJid.get(`${r.telefone}@s.whatsapp.net`) : null) ||
      (r.lid ? statusByJid.get(`${r.lid}@lid`) : null) ||
      null

    membros.push({
      jid: r.jid,
      telefone,
      nome,
      frase,
      admin,
      fotoUrl,
    })
  }

  // baixa foto de quem ainda não tem (pool pequeno — lista completa com avatar)
  const precisaFoto = membros.filter((m) => !m.fotoUrl)
  const pool = 4
  for (let i = 0; i < precisaFoto.length; i += pool) {
    const chunk = precisaFoto.slice(i, i + pool)
    await Promise.all(
      chunk.map(async (m) => {
        const tryJids = [
          m.telefone ? `${m.telefone}@s.whatsapp.net` : '',
          m.jid,
        ].filter(Boolean)
        for (const j of tryJids) {
          const url = await ensureWaChatFoto(empresaId, j).catch(() => null)
          if (url) {
            m.fotoUrl = url
            return
          }
        }
      }),
    )
  }

  membros.sort((a, b) => {
    if (a.admin !== b.admin) return a.admin ? -1 : 1
    return a.nome.localeCompare(b.nome, 'pt-BR')
  })

  const desc =
    typeof meta.desc === 'string' && meta.desc.trim() ? meta.desc.trim().slice(0, 500) : null

  return {
    subject: (meta.subject || '').trim() || 'Grupo',
    desc,
    membros,
  }
}

function groupJidFromKey(groupDigitsOrJid: string) {
  const raw = groupDigitsOrJid.trim()
  const jid = raw.includes('@') ? raw : `${raw.replace(/\D/g, '')}@g.us`
  if (!jid.endsWith('@g.us')) throw new Error('Não é um grupo')
  return jid
}

/** Sai do grupo no WhatsApp. */
export async function leaveWaGroup(empresaId: string, groupDigitsOrJid: string) {
  const sock = getSocket(empresaId)
  if (!sock || sessions.get(empresaId)?.status !== 'open') {
    throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  }
  const jid = groupJidFromKey(groupDigitsOrJid)
  await withTimeout(sock.groupLeave(jid), 15_000)
}

/** Comunidades do WhatsApp em que a sessão participa (Baileys). */
export async function listWaCommunities(empresaId: string): Promise<{
  connected: boolean
  items: WaCommunityItem[]
  cached?: boolean
}> {
  const sock = getSocket(empresaId)
  if (!sock || sessions.get(empresaId)?.status !== 'open') {
    const cached = loadComunidadesCache(empresaId)
    return { connected: false, items: cached, cached: cached.length > 0 }
  }
  try {
    const all = await sock.groupFetchAllParticipating()
    const { hasWaChatFoto, waChatFotoUrl } = await import('../wa-chat-foto.js')
    const items = Object.values(all)
      .filter((g) => Boolean((g as { isCommunity?: boolean }).isCommunity))
      .map((g) => {
        // URL sempre; o GET da foto baixa sob demanda se ainda não cacheou
        if (!hasWaChatFoto(empresaId, g.id)) {
          void ensureWaChatFoto(empresaId, g.id).catch(() => null)
        }
        return {
          id: g.id,
          nome: (g.subject || '').trim() || 'Comunidade',
          participantes: Array.isArray(g.participants) ? g.participants.length : 0,
          anuncios: Boolean((g as { isCommunityAnnounce?: boolean }).isCommunityAnnounce),
          fotoUrl: waChatFotoUrl(g.id),
        }
      })
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
    saveComunidadesCache(empresaId, items)
    return { connected: true, items }
  } catch (e) {
    console.error('[baileys] comunidades', e)
    const cached = loadComunidadesCache(empresaId)
    return { connected: true, items: cached, cached: cached.length > 0 }
  }
}
