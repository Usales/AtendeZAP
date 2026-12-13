import {
  downloadContentFromMessage,
  downloadMediaMessage,
  extractMessageContent,
  type WAMessage,
  type WAMessageKey,
} from '@whiskeysockets/baileys'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prisma } from '../db.js'
import { isLikelyLid } from '../peer-identity.js'
import { getSocket } from './session-core.js'
import { logger, msgStore, rememberMsg, recallMsg } from './session-state.js'
import { jidToPhone } from './peer-meta.js'
import { withTimeout } from './util.js'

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

export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker'

/** Só com MEDIA_DEBUG=1 — evita lixo/paths em uploads/_debug no dia a dia. */
function dumpMediaDebug(
  empresaId: string,
  waId: string,
  kind: string,
  node: Record<string, unknown>,
) {
  if (!['1', 'true', 'yes', 'on'].includes((process.env.MEDIA_DEBUG || '').toLowerCase())) return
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
            // sem path/url completos no dump (menos vazamento operacional)
            hasDirectPath: Boolean(node.directPath),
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

export function mediaNodeFromMsg(msg: WAMessage): {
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

export function mediaPreviewLabel(kind: MediaKind, caption: string, nome: string) {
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
export async function extractPreviewImage(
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
export async function fetchOgImageFromText(texto: string): Promise<Buffer | null> {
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

export function senderMetaFromMsg(msg: WAMessage): { nome: string; telefone: string } {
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

export async function senderMetaResolved(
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

export async function attachMediaLater(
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

export async function downloadInboundMedia(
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

