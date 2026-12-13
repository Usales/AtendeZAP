import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  WAMessageStubType,
  type WAMessage,
  type Contact,
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import qrcode from 'qrcode'
import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { prisma } from '../db.js'
import {
  applyPeerNome,
  isLikelyLid,
  isWaChannelPeer,
  isWaGroupPeer,
  mergePeerIdentity,
} from '../peer-identity.js'
import { historySyncSettled } from './history-sync.js'
import { isRecentInboxActivity } from '../inbox-window.js'
import { linkEpoch, logger, recallMsg, rememberMsg, sessions, presenceMap, type Session } from './session-state.js'
import {
  bumpEpoch,
  clearAuthFiles,
  getLinkStatus,
  isBaileysOpen,
  killSocket,
  publicWaDisconnectHint,
  sessionDir,
  sessionsRoot,
  type LinkStatusDto,
} from './session-core.js'
import { onMessage } from './inbound-message.js'
import {
  accountAlreadySynced,
  ensureConversaFromSync,
  finishHistoryWaiters,
  historyState,
  importHistoryChunk,
  isPersonalJid,
} from './history-import.js'
import { attachMediaLater, mediaNodeFromMsg } from './media.js'
import {
  backfillPeerNames,
  enrichChannelMeta,
  ensureClienteFoto,
  rememberReplyJid,
  voidBackfillPeerNames,
  voidClassifyPeerKinds,
} from './peer-meta.js'

import { jidToPhone } from './peer-meta.js'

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

  const { useEncryptedAuthState } = await import('./encrypted-auth-state.js')
  const { state, saveCreds } = await useEncryptedAuthState(sessionDir(empresaId))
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
      if (stub === WAMessageStubType.REVOKE || String(stub) === 'REVOKE') {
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

        // Edição de texto
        const editedText =
          u.update.message.editedMessage?.message?.conversation ||
          u.update.message.editedMessage?.message?.extendedTextMessage?.text ||
          u.update.message.protocolMessage?.editedMessage?.conversation ||
          u.update.message.protocolMessage?.editedMessage?.extendedTextMessage?.text ||
          ''
        if (editedText) {
          void prisma.mensagem
            .updateMany({
              where: { empresaId, waMessageId: id },
              data: { texto: String(editedText).slice(0, 4000), editedAt: new Date() },
            })
            .then(async (r) => {
              if (!r.count) return
              const row = await prisma.mensagem.findFirst({
                where: { empresaId, waMessageId: id },
                select: { telefone: true },
              })
              if (!row) return
              const { publishEmpresa } = await import('../events.js')
              publishEmpresa(empresaId, 'inbox', { telefone: row.telefone, edited: true, waMessageId: id })
            })
            .catch(() => {})
        }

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
  const jobs: Promise<void>[] = []
  for (const empresaId of dirs) {
    if (!existsSync(resolve(sessionsRoot, empresaId, 'creds.json'))) continue
    const emp = await prisma.empresa.findUnique({
      where: { id: empresaId },
      select: { ativa: true },
    })
    if (!emp?.ativa) continue
    const cur = sessions.get(empresaId)
    if (cur?.status === 'open' || cur?.status === 'connecting' || cur?.status === 'qr') continue
    if (!sessions.has(empresaId)) sessions.set(empresaId, { status: 'connecting' })
    console.log(`[baileys] retomando sessão salva ${empresaId}`)
    jobs.push(
      startLink(empresaId, { force: false })
        .then(() => undefined)
        .catch((e) => {
          console.error('[baileys] resume', empresaId, e)
        }),
    )
  }
  const settled = await Promise.allSettled(jobs)
  const ok = settled.filter((r) => r.status === 'fulfilled').length
}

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

