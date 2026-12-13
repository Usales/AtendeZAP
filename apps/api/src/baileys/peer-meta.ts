import type { WASocket, WAMessage } from '@whiskeysockets/baileys'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { prisma } from '../db.js'
import {
  applyPeerNome,
  isCanalTipo,
  isGrupoTipo,
  isLikelyLid,
  isUsefulWaName,
  isWaChannelPeer,
  isWaGroupPeer,
  listNamelessClientes,
  mergePeerIdentity,
  recallContactName,
  setPeerTipo,
} from '../peer-identity.js'
import { getSocket, isBaileysOpen, sessionDir } from './session-core.js'
import { sessions } from './session-state.js'
import { withTimeout } from './util.js'

export function jidToPhone(jid: string): string {
  // user.id vem como 5562...:10@s.whatsapp.net — ignora o device após ':'
  const user = jid.split('@')[0] ?? ''
  const bare = user.split(':')[0] ?? ''
  return bare.replace(/\D/g, '')
}

export const replyJidByPeer = new Map<string, string>()

export function peerKey(empresaId: string, telefone: string) {
  return `${empresaId}:${telefone.replace(/\D/g, '')}`
}

export function rememberReplyJid(empresaId: string, telefone: string, jid: string) {
  if (!telefone || !jid) return
  replyJidByPeer.set(peerKey(empresaId, telefone), jid)
}

export function resolveSendJid(empresaId: string, to: string): string {
  const digits = to.replace(/\D/g, '')
  const remembered = replyJidByPeer.get(peerKey(empresaId, digits))
  if (remembered) return remembered
  if (isLikelyLid(digits)) return `${digits}@lid`
  return `${digits}@s.whatsapp.net`
}

export type PeerKind = 'dm' | 'canal' | 'grupo'

export function peerFromMessage(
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

export async function maybeFetchFoto(empresaId: string, telefone: string, jid: string) {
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

