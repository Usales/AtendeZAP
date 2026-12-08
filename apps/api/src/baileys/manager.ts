import makeWASocket, {
  DisconnectReason,
  downloadContentFromMessage,
  downloadMediaMessage,
  extractMessageContent,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
  type WAMessage,
  type WAMessageKey,
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import qrcode from 'qrcode'
import pino from 'pino'
import { mkdirSync, rmSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prisma } from '../db.js'
import { handleIncoming, type Incoming } from '../fsm.js'
import { resolvePendingChoice } from '../pending-choices.js'
import type { TenantSnap } from '../tenant-cache.js'
import { tenantByPhoneNumberId } from '../tenant-cache.js'
import { isLikelyLid, mergePeerIdentity } from '../peer-identity.js'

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
  const mime =
    node.mimetype ||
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
    for (const wait of [800, 2500, 6000]) {
      await new Promise((r) => setTimeout(r, wait))
      const latest = recallMsg(empresaId, msg.key) || msg
      const found = mediaNodeFromMsg(latest)
      if (!found) continue
      const got = await downloadNodeBytes(empresaId, latest, found.node!, found.kind, found.nome)
      if (!got?.buffer.length) continue
      const { saveMsgMedia, parseMsgMedia } = await import('../msg-media.js')
      const media = saveMsgMedia(empresaId, waId, got.mime, got.buffer, got.nome)
      const payloadJson = JSON.stringify({ media })
      const row = await prisma.mensagem.findFirst({
        where: { empresaId, waMessageId: waId },
        select: { id: true, payloadJson: true },
      })
      if (!row || parseMsgMedia(row.payloadJson)) return
      await prisma.mensagem.update({
        where: { id: row.id },
        data: {
          payloadJson,
          tipo: found.kind,
          texto: found.caption || got.nome,
        },
      })
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'inbox', { telefone, mediaReady: waId }),
      )
      console.log(`[baileys] ${kind} recuperado após ${wait}ms`, waId)
      return
    }
  } finally {
    mediaRetrying.delete(key)
  }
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

function peerFromMessage(msg: WAMessage): { lid?: string; telefone: string; replyJid: string } | null {
  const jid = msg.key.remoteJid
  if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast') return null
  const alt = msg.key.remoteJidAlt || undefined
  if (jid.endsWith('@lid')) {
    const lid = jidToPhone(jid)
    const pn = alt && (alt.includes('@s.whatsapp.net') || alt.includes('@c.us')) ? jidToPhone(alt) : ''
    if (pn) {
      return {
        lid,
        telefone: pn,
        replyJid: `${pn}@s.whatsapp.net`,
      }
    }
    return { lid, telefone: lid, replyJid: jid }
  }
  const telefone = jidToPhone(jid)
  if (!telefone) return null
  const lid =
    alt && alt.endsWith('@lid') ? jidToPhone(alt) : isLikelyLid(telefone) ? telefone : undefined
  return { lid, telefone, replyJid: `${telefone}@s.whatsapp.net` }
}

async function persistInbound(
  empresaId: string,
  telefone: string,
  texto: string,
  waId: string,
  tipo: string,
  payloadJson?: string | null,
) {
  try {
    await prisma.mensagem.create({
      data: {
        empresaId,
        telefone,
        waMessageId: waId,
        direcao: 'in',
        tipo,
        texto,
        status: 'received',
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
      dir: 'in',
      bumpUnread: true,
      pendente: true,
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

async function downloadProfilePic(sock: WASocket, jids: string[]) {
  for (const jid of jids) {
    if (!jid) continue
    try {
      const url = await sock.profilePictureUrl(jid, 'image')
      if (!url) continue
      const res = await fetch(url)
      if (!res.ok) continue
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > 200) return buf
    } catch {
      /* tenta próximo jid */
    }
  }
  return null
}

/** Busca foto do WhatsApp, grava em disco e devolve URL local do painel. */
export async function ensureClienteFoto(
  empresaId: string,
  clienteId: string,
  opts?: { telefone?: string; waLid?: string | null; force?: boolean },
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
  const jids = [
    remembered,
    tel && !isLikelyLid(tel) ? `${tel}@s.whatsapp.net` : '',
    lid ? `${lid}@lid` : '',
    isLikelyLid(tel) ? `${tel}@lid` : '',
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

/** Enfileira fetch de fotos faltantes (lista do painel). */
export function voidFetchMissingFotos(
  empresaId: string,
  rows: { id: string; telefone: string; waLid?: string | null; fotoUrl?: string | null }[],
) {
  void import('../cliente-foto.js').then(({ hasClienteFoto }) => {
    const missing = rows.filter((c) => !hasClienteFoto(empresaId, c.id)).slice(0, 12)
    for (const c of missing) {
      void ensureClienteFoto(empresaId, c.id, { telefone: c.telefone, waLid: c.waLid })
    }
  })
}

async function resolvePeer(empresaId: string, msg: WAMessage) {
  const peer = peerFromMessage(msg)
  if (!peer) return null
  let { lid, telefone, replyJid } = peer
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
  return { telefone, replyJid, lid }
}

async function onMessage(empresaId: string, msg: WAMessage) {
  if (msg.key.fromMe) return
  rememberMsg(empresaId, msg)
  const peer = await resolvePeer(empresaId, msg)
  if (!peer) return
  const { telefone } = peer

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
    const mapped = resolvePendingChoice(empresaId, telefone, text)
    if (mapped) incoming = { kind: 'button', id: mapped, title: text }
    else incoming = { kind: 'text', text }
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
      previewTxt = media.caption || media.nome || `[${media.tipo}]`
      payloadJson = media.payloadJson
    }
  }

  // Reentrega (resend): já existe msg sem mídia → só atualiza payload e sai
  const existing = await prisma.mensagem.findFirst({
    where: { empresaId, waMessageId: waId },
    select: { id: true, payloadJson: true },
  })
  if (existing) {
    if (payloadJson) {
      const { parseMsgMedia } = await import('../msg-media.js')
      if (!parseMsgMedia(existing.payloadJson)) {
        await prisma.mensagem.update({
          where: { id: existing.id },
          data: { payloadJson, tipo: persistTipo, texto: previewTxt },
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

  await persistInbound(empresaId, telefone, previewTxt, waId, persistTipo, payloadJson)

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

  void maybeFetchFoto(empresaId, telefone, peer.replyJid)
  await handleIncoming(tenant, telefone, incoming, pushName)
}

export async function startLink(
  empresaId: string,
  opts: { force?: boolean } = {},
): Promise<Session> {
  const current = sessions.get(empresaId)
  if (!opts.force && current?.status === 'open' && current.sock) return current

  const epoch = bumpEpoch(empresaId)
  // force: encerra sem logout remoto (mais rápido) e apaga credenciais → QR obrigatório
  await killSocket(empresaId, opts.force === true)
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
    syncFullHistory: false,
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
    }
    if (connection === 'close') {
      const code = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode
      const loggedOut = code === DisconnectReason.loggedOut
      session.status = 'close'
      session.qrDataUrl = undefined
      session.lastError = lastDisconnect?.error?.message
      sessions.set(empresaId, { ...session })
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'wa', {
          status: 'close',
          lastError: session.lastError ?? null,
          loggedOut,
        }),
      )
      if (loggedOut) clearAuthFiles(empresaId)
      else if (linkEpoch.get(empresaId) === epoch) {
        setTimeout(() => {
          if (linkEpoch.get(empresaId) !== epoch) return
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

  sock.ev.on('messages.update', (updates) => {
    if (linkEpoch.get(empresaId) !== epoch) return
    for (const u of updates) {
      const id = u.key?.id
      if (!id || !u.update?.status) continue
      // Baileys: PENDING=0 SERVER_ACK=1 DELIVERY_ACK=2 READ=3 PLAYED=4
      const st = Number(u.update.status)
      const status = st >= 3 ? 'read' : st === 2 ? 'delivered' : st === 1 ? 'sent' : null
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

/** Aguarda QR ou open (máx ~10s). */
export async function waitForQrOrOpen(empresaId: string, ms = 10000): Promise<LinkStatusDto> {
  const started = Date.now()
  while (Date.now() - started < ms) {
    const s = getLinkStatus(empresaId)
    if (s.status === 'qr' && s.qrDataUrl) return s
    if (s.status === 'open') return s
    if (s.lastError && s.status === 'close') return s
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
  // se conversa ainda é LID, tenta PN no cliente
  if (isLikelyLid(digits)) {
    const c = await prisma.cliente.findFirst({
      where: { empresaId, OR: [{ telefone: digits }, { waLid: digits }] },
    })
    if (c && !isLikelyLid(c.telefone)) digits = c.telefone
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

export async function sendBaileysText(empresaId: string, to: string, text: string) {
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
