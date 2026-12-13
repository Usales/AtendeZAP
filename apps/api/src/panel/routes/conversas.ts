import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { invalidateTenantCache } from '../../tenant-cache.js'
import { invalidateBlockCache } from '../../blocks.js'
import { sendText } from '../../wa-ui.js'
import { tenantByPhoneNumberId } from '../../tenant-cache.js'
import { sendFromPanel } from '../../whatsapp-client.js'
import { emptyOrderCtx } from '../../order-context.js'
import { hashPassword, requireAuth, requireEmpresa, registerAuthRoutes, verifyPassword } from '../auth-plugin.js'
import { clearEmpresaUploads } from '../../empresa-uploads.js'
import {
  normalizeCampEnvio,
  parseCampFiltro,
  runCampanhaFila,
  type CampEnvio,
  type CampFiltro,
} from '../../campanha-envio.js'
import {
  getPresence,
  inboxCutoffDate,
  setWaBlock,
  subscribePresence,
  voidFetchMissingFotos,
} from '../../baileys/manager.js'
import {
  applyPeerNome,
  isLikelyLid,
  isUsefulWaName,
  isWhatsAppOficial,
  isCanalTipo,
  isGrupoTipo,
  mergePeerIdentity,
  messageTelefoneFilter,
  recallContactName,
  WHATSAPP_OFICIAL_FOTO,
  WHATSAPP_OFICIAL_SUBTITULO,
} from '../../peer-identity.js'
import { parseTags } from '../../conversa-preview.js'
import { audit, publishEmpresa, publishSuporteOps, subscribeSse } from '../../events.js'
import {
  ensureOpenTicket,
  findOpenTicket,
  isOpenStatus,
  migrateOrphanSuporteMsgs,
  SUPORTE_PRIORIDADES,
  SUPORTE_STATUS,
  type SuportePrioridade,
  type SuporteStatus,
} from '../../suporte-tickets.js'
import { addDays, normalizeBase, resolveBilling, type SituacaoBase } from '../../billing.js'
import { env } from '../../config.js'
import { clienteFotoUrl, hasClienteFoto, readClienteFoto } from '../../cliente-foto.js'
import { readUsuarioFoto, usuarioFotoUrl } from '../../usuario-foto.js'
import { enrichConversa, isGhostDmRow, isOrphanAgendaDm, isPlaceholderPreview } from '../conversa-dto.js'
import { encerrarConversa, resolveMsgEncerrar } from '../conversa-actions.js'
import type { DepsRotas } from './deps.js'

export function registrarRotasConversas(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  app.post('/api/conversas/recarregar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const empresaId = req.empresaId!
    try {
      const { pullWhatsAppHistory, backfillPeerNames } = await import('../../baileys/manager.js')
      const r = await pullWhatsAppHistory(empresaId)
      const nomes = await backfillPeerNames(empresaId, 5000, { force: true })
      return {
        ok: true,
        restored: r.restored,
        chats: r.chats,
        messages: r.messages,
        needsRescan: r.needsRescan,
        nomesAtualizados: nomes.updated ?? 0,
      }
    } catch (e) {
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao sincronizar WhatsApp',
      })
    }
  })

  app.get('/api/conversas/resumo', { preHandler: [requireEmpresa] }, async (req) => {
    const unread = await prisma.conversas.aggregate({
      where: { empresaId: req.empresaId!, escondidaPainel: false, naoLidas: { gt: 0 } },
      _sum: { naoLidas: true },
    })
    return { unread: unread._sum.naoLidas ?? 0 }
  })

  app.get('/api/conversas', { preHandler: [requireEmpresa] }, async (req) => {
    const q = req.query as {
      filtro?: string
      q?: string
      tag?: string
      naoLidas?: string
      modo?: string
      tipo?: string
      todas?: string
      escopo?: string
      limit?: string
      cursor?: string
    }
    const pageLimit = Math.min(500, Math.max(1, Number(q.limit) || 200))
    const soCanais = q.escopo === 'canais'
    const where: Record<string, unknown> = { empresaId: req.empresaId! }
    if (!soCanais) {
      if (q.filtro === 'humano') where.atendimentoHumano = true
      if (q.filtro === 'aguardando') where.pendentePainel = true
      if (q.filtro === 'janela24h' || q.filtro === 'fora') where.alertaJanela24h = true
      if (q.filtro === 'bot') where.atendimentoHumano = false
      if (q.naoLidas === '1') where.naoLidas = { gt: 0 }
      if (q.tag) where.tagsJson = { contains: `"${q.tag}"` }
      if (q.tipo) where.cliente = { tipoContato: q.tipo }
    }

    const and: Record<string, unknown>[] = []
    // só atividade dos últimos ~6 meses (ou fila ativa: humano / pendente / não lidas)
    const cutoff = inboxCutoffDate()
    and.push({
      OR: [
        { ultimaPreviewAt: { gte: cutoff } },
        { ultimaMsgClienteAt: { gte: cutoff } },
        { atendimentoHumano: true },
        { pendentePainel: true },
        { naoLidas: { gt: 0 } },
      ],
    })
    // atendente só vê as próprias + fila sem dono (inbox); canais liberados pra todos da empresa
    if (!soCanais && req.user!.perfil === 'atendente') {
      and.push({
        OR: [{ atendenteId: req.user!.id }, { atendenteId: null }, { pendentePainel: true }],
      })
    }
    const search = (q.q || '').trim()
    if (search) {
      and.push({
        OR: [
          { telefone: { contains: search } },
          { ultimaPreview: { contains: search } },
          { tagsJson: { contains: search } },
          { cliente: { nome: { contains: search } } },
          { cliente: { waLid: { contains: search } } },
          { cliente: { empresaNome: { contains: search } } },
        ],
      })
    }
    if (and.length) where.AND = and

    // restaura só cliente salvo no painel (nome de agenda pessoal NÃO reabre)
    if (!soCanais) {
      const hiddenSalvos = await prisma.conversas.findMany({
        where: {
          empresaId: req.empresaId!,
          escondidaPainel: true,
          cliente: { salvo: true, tipoContato: { notIn: ['grupo', 'canal'] } },
        },
        select: { id: true, telefone: true, cliente: { select: { waLid: true } } },
        take: 1500,
      })
      const pnLids = new Set(
        (
          await prisma.cliente.findMany({
            where: {
              empresaId: req.empresaId!,
              waLid: { not: null },
              tipoContato: { notIn: ['grupo', 'canal'] },
            },
            select: { telefone: true, waLid: true },
            take: 8000,
          })
        )
          .filter((c) => c.waLid && !isLikelyLid(c.telefone))
          .map((c) => c.waLid!),
      )
      const restoreIds = hiddenSalvos
        .filter((h) => {
          if (!isLikelyLid(h.telefone)) return true
          const lid = h.cliente.waLid || h.telefone
          return !pnLids.has(lid)
        })
        .map((h) => h.id)
      if (restoreIds.length) {
        await prisma.conversas.updateMany({
          where: { id: { in: restoreIds } },
          data: { escondidaPainel: false },
        })
      }
    }

    // cursor = ISO de ultimaPreviewAt|id (página seguinte)
    let cursorAt: Date | null = null
    let cursorId: string | null = null
    if (q.cursor) {
      const [iso, id] = String(q.cursor).split('|')
      if (iso && id) {
        const d = new Date(iso)
        if (!Number.isNaN(d.getTime())) {
          cursorAt = d
          cursorId = id
        }
      }
    }
    const raw = await prisma.conversas.findMany({
      where: {
        ...where,
        escondidaPainel: false,
        ...(cursorAt && cursorId
          ? {
              OR: [
                { ultimaPreviewAt: { lt: cursorAt } },
                { ultimaPreviewAt: cursorAt, id: { lt: cursorId } },
                { ultimaPreviewAt: null, updatedAt: { lt: cursorAt } },
              ],
            }
          : {}),
      },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
      orderBy: [{ fixada: 'desc' }, { ultimaPreviewAt: 'desc' }, { updatedAt: 'desc' }],
      // +buffer p/ hides em memória; UI pagina via cursor
      take: pageLimit + 80,
    })
    // DMs sem msg do cliente: confirma se há inbound no histórico (backfill incompleto)
    const ghostCandidates = raw.filter((c) => isGhostDmRow(c) || isOrphanAgendaDm(c))
    const inboundSet = new Set<string>()
    if (ghostCandidates.length) {
      const phones = [...new Set(ghostCandidates.map((c) => c.telefone))]
      const inbound = await prisma.mensagem.findMany({
        where: { empresaId: req.empresaId!, direcao: 'in', telefone: { in: phones } },
        select: { telefone: true },
        distinct: ['telefone'],
      })
      for (const m of inbound) inboundSet.add(m.telefone)
    }
    // zero msgs no DB com ultimaMsgClienteAt “fantasma” (seed / sync torto)
    const maybeEmpty = raw.filter(
      (c) =>
        !isCanalTipo(c.cliente.tipoContato) &&
        !isGrupoTipo(c.cliente.tipoContato) &&
        !c.cliente.salvo &&
        c.ultimaMsgClienteAt &&
        isPlaceholderPreview(c.ultimaPreview),
    )
    const emptyMsgPhones = new Set<string>()
    if (maybeEmpty.length) {
      const phones = [...new Set(maybeEmpty.map((c) => c.telefone))]
      const withMsg = await prisma.mensagem.findMany({
        where: { empresaId: req.empresaId!, telefone: { in: phones } },
        select: { telefone: true },
        distinct: ['telefone'],
      })
      const hasMsg = new Set(withMsg.map((m) => m.telefone))
      for (const t of phones) if (!hasMsg.has(t)) emptyMsgPhones.add(t)
    }
    // LID + PN do mesmo contato = 2 linhas; fica só o PN e agenda merge
    const pnByLid = new Map<string, string>()
    for (const c of raw) {
      if (isCanalTipo(c.cliente.tipoContato) || isGrupoTipo(c.cliente.tipoContato)) continue
      if (!isLikelyLid(c.telefone) && c.cliente.waLid) pnByLid.set(c.cliente.waLid, c.telefone)
    }
    const lidDupIds: string[] = []
    const lidMergePairs: Array<{ lid: string; pn: string }> = []
    const list = raw.filter((c) => {
      const canal = isCanalTipo(c.cliente.tipoContato)
      if (soCanais) return canal
      if (canal) return false
      if (isLikelyLid(c.telefone)) {
        const lid = c.cliente.waLid || c.telefone
        const pn = pnByLid.get(lid)
        if (pn) {
          lidDupIds.push(c.id)
          lidMergePairs.push({ lid, pn })
          return false
        }
      }
      if (emptyMsgPhones.has(c.telefone)) return false
      // Conversas = grupos + salvo/fila + quem já falou; some agenda pessoal sem chat
      if (isOrphanAgendaDm(c) && !inboundSet.has(c.telefone)) return false
      if (isGhostDmRow(c) && !inboundSet.has(c.telefone)) return false
      return true
    })

    // esconde fantasmas + agenda órfã + LID duplicado do PN
    const hideIds = [
      ...ghostCandidates
        .filter((c) => !inboundSet.has(c.telefone) && !soCanais)
        .map((c) => c.id),
      ...raw.filter((c) => emptyMsgPhones.has(c.telefone)).map((c) => c.id),
      ...lidDupIds,
    ]
    if (hideIds.length) {
      await prisma.conversas.updateMany({
        where: { empresaId: req.empresaId!, id: { in: [...new Set(hideIds)] } },
        data: { escondidaPainel: true },
      })
    }
    // funde LID→PN em background (mensagens + delete da conversa LID)
    if (lidMergePairs.length) {
      const seen = new Set<string>()
      for (const { lid, pn } of lidMergePairs) {
        const k = `${lid}:${pn}`
        if (seen.has(k)) continue
        seen.add(k)
        void mergePeerIdentity(req.empresaId!, lid, pn).catch(() => null)
      }
    }

    void import('../../baileys/manager.js').then(({ voidClassifyPeerKinds }) =>
      voidClassifyPeerKinds(req.empresaId!),
    )

    voidFetchMissingFotos(
      req.empresaId!,
      list.map((c) => ({
        id: c.cliente.id,
        telefone: c.cliente.telefone,
        waLid: c.cliente.waLid,
        fotoUrl: c.cliente.fotoUrl,
        tipoContato: c.cliente.tipoContato,
      })),
    )
    if (soCanais) {
      void import('../../baileys/manager.js').then(({ voidEnrichChannels }) =>
        voidEnrichChannels(
          req.empresaId!,
          list.map((c) => ({
            telefone: c.telefone,
            waLid: c.cliente.waLid,
            nome: c.cliente.nome,
            fotoUrl: c.cliente.fotoUrl,
          })),
        ),
      )
    } else {
      // preenche Contato WhatsApp / máscaras — até 5000 por ciclo (throttle interno)
      void import('../../baileys/manager.js').then(({ voidBackfillPeerNames }) =>
        voidBackfillPeerNames(req.empresaId!, 5000),
      )
    }

    const items = list.slice(0, pageLimit).map((c) => {
      const row = enrichConversa(c)
      row.prioridade = c.atendimentoHumano || c.pendentePainel || c.alertaJanela24h || c.naoLidas > 0
      return row
    })
    const last = items[items.length - 1] as { id?: string; ultimaPreviewAt?: string | null } | undefined
    const hasMore = list.length > pageLimit
    const nextCursor =
      hasMore && last?.id
        ? `${last.ultimaPreviewAt || new Date(0).toISOString()}|${last.id}`
        : null
    return { items, hasMore, nextCursor, limit: pageLimit }
  })

  app.get('/api/clientes/:id/foto', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const cliente = await prisma.cliente.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { id: true },
    })
    if (!cliente) return reply.code(404).send({ error: 'Cliente não encontrado' })
    const buf = readClienteFoto(req.empresaId!, id)
    if (!buf) return reply.code(404).send({ error: 'Sem foto' })
    return reply
      .header('Cache-Control', 'private, max-age=86400')
      .type('image/jpeg')
      .send(buf)
  })

  /** Membros de um grupo WhatsApp (perfil do grupo). */
  app.get('/api/conversas/:id/membros', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: { select: { tipoContato: true, telefone: true, waLid: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    if (conv.cliente.tipoContato !== 'grupo') {
      return reply.code(400).send({ error: 'Conversa não é um grupo' })
    }
    try {
      const { listGroupMembers } = await import('../../baileys/manager.js')
      const groupKey = conv.telefone.includes('@')
        ? conv.telefone
        : conv.cliente.waLid || conv.telefone
      return await listGroupMembers(req.empresaId!, groupKey)
    } catch (e) {
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao listar membros do grupo',
      })
    }
  })

  function grupoKeyFromConv(conv: {
    telefone: string
    cliente: { waLid: string | null }
  }) {
    return conv.telefone.includes('@') ? conv.telefone : conv.cliente.waLid || conv.telefone
  }

  /** Sai do grupo no WhatsApp e esconde no painel. */
  app.post('/api/conversas/:id/sair-grupo', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: { select: { tipoContato: true, waLid: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    if (conv.cliente.tipoContato !== 'grupo') {
      return reply.code(400).send({ error: 'Conversa não é um grupo' })
    }
    try {
      const { leaveWaGroup } = await import('../../baileys/manager.js')
      await leaveWaGroup(req.empresaId!, grupoKeyFromConv(conv))
    } catch (e) {
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao sair do grupo',
      })
    }
    await prisma.conversas.update({
      where: { id },
      data: {
        escondidaPainel: true,
        atendimentoHumano: false,
        pendentePainel: false,
        naoLidas: 0,
        atendenteId: null,
      },
    })
    await audit(req.empresaId!, req.user!.id, 'grupo_sair', id)
    return { ok: true }
  })

  /** Sai do grupo (best-effort) e apaga a conversa/mensagens do painel. */
  app.post('/api/conversas/:id/apagar-grupo', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: { select: { tipoContato: true, waLid: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    if (conv.cliente.tipoContato !== 'grupo') {
      return reply.code(400).send({ error: 'Conversa não é um grupo' })
    }
    try {
      const { leaveWaGroup } = await import('../../baileys/manager.js')
      await leaveWaGroup(req.empresaId!, grupoKeyFromConv(conv))
    } catch {
      /* já saiu / WA offline — ainda apaga local */
    }
    const tels = messageTelefoneFilter(conv.telefone, conv.cliente.waLid)
    await prisma.mensagem.deleteMany({
      where: { empresaId: req.empresaId!, telefone: { in: tels } },
    })
    await prisma.notaInterna.deleteMany({ where: { conversaId: id } }).catch(() => null)
    await prisma.conversas.delete({ where: { id } })
    await audit(req.empresaId!, req.user!.id, 'grupo_apagar', id)
    return { ok: true }
  })

  app.get('/api/conversas/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    if (
      req.user!.perfil === 'atendente' &&
      conv.atendenteId &&
      conv.atendenteId !== req.user!.id
    ) {
      return reply.code(403).send({ error: 'Conversa de outro atendente' })
    }
    const tels = messageTelefoneFilter(conv.telefone, conv.cliente.waLid)
    const q = req.query as { before?: string }
    let beforeAt: Date | undefined
    if (q.before) {
      const cursor = await prisma.mensagem.findFirst({
        where: { id: q.before, empresaId: req.empresaId! },
        select: { createdAt: true },
      })
      beforeAt = cursor?.createdAt
    }
    const page = await prisma.mensagem.findMany({
      where: {
        empresaId: req.empresaId!,
        telefone: { in: tels },
        ...(beforeAt ? { createdAt: { lt: beforeAt } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 300,
    })
    const mensagens = page.reverse()
    const { parseMsgMedia, parseMsgSender, msgMediaUrl } = await import('../../msg-media.js')
    const { parseReplyPreview, parseReactions } = await import('../../msg-extra.js')
    const isGrupoMsg = isGrupoTipo(conv.cliente.tipoContato)
    const isCanalMsg = isCanalTipo(conv.cliente.tipoContato)
    // promo/texto com link sem foto: tenta og:image em background
    void import('../../baileys/manager.js').then(({ voidBackfillTextImages, voidBackfillMissingSenders }) => {
      voidBackfillTextImages(
        req.empresaId!,
        mensagens.map((m) => ({
          id: m.id,
          texto: m.texto,
          payloadJson: m.payloadJson,
          tipo: m.tipo,
        })),
      )
      if (isGrupoMsg || isCanalMsg) {
        voidBackfillMissingSenders(
          req.empresaId!,
          conv.cliente.waLid || conv.telefone,
          mensagens.map((m) => ({
            id: m.id,
            waMessageId: m.waMessageId,
            payloadJson: m.payloadJson,
            direcao: m.direcao,
          })),
        )
      }
    })
    const dmFallbackNome =
      !isGrupoMsg && !isCanalMsg ? (conv.cliente.nome || '').trim() || null : null
    const dmFallbackTel =
      !isGrupoMsg && !isCanalMsg ? String(conv.telefone || '').replace(/\D/g, '') || null : null
    const { peekSenderFromStore } = await import('../../baileys/manager.js')
    const mensagensDto = mensagens.map((m) => {
      const media = parseMsgMedia(m.payloadJson)
      const sender =
        parseMsgSender(m.payloadJson) ||
        (m.direcao === 'in' ? peekSenderFromStore(req.empresaId!, m.waMessageId) : null)
      const inbound = m.direcao === 'in'
      return {
        ...m,
        mediaUrl: media ? msgMediaUrl(m.id) : null,
        mediaMime: media?.mime ?? null,
        mediaNome: media?.nome ?? null,
        replyPreview: parseReplyPreview(m.payloadJson),
        reactions: parseReactions(m.payloadJson),
        // padrão WA: nome+nº; nunca devolve LID como se fosse celular
        remetenteNome: sender?.nome || (inbound ? dmFallbackNome : null),
        remetenteTelefone: (() => {
          const t = sender?.telefone || (inbound ? dmFallbackTel : null) || ''
          const d = String(t).replace(/\D/g, '')
          if (!d || isLikelyLid(d)) return null
          return d
        })(),
      }
    })
    const notas = await prisma.notaInterna.findMany({
      where: { conversaId: id },
      include: { autor: { select: { id: true, nome: true } } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    })
    // marcar lidas ao abrir
    if (conv.naoLidas > 0) {
      await prisma.conversas.update({ where: { id }, data: { naoLidas: 0 } })
    }
    return {
      conversa: enrichConversa({ ...conv, naoLidas: 0 }),
      mensagens: mensagensDto,
      hasMore: page.length === 300,
      notas: notas.map((n) => ({
        id: n.id,
        texto: n.texto,
        createdAt: n.createdAt,
        autorNome: n.autor.nome,
        autorId: n.autorId,
      })),
    }
  })

  app.post('/api/contatos', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const body = req.body as {
      nome?: string
      empresaNome?: string
      tipoContato?: string
      telefone?: string
    }
    const telefone = (body.telefone ?? '').replace(/\D/g, '')
    const nome = (body.nome ?? '').trim()
    if (!telefone || telefone.length < 10) {
      return reply.code(400).send({ error: 'Informe um número de celular válido' })
    }
    if (!nome) return reply.code(400).send({ error: 'Nome obrigatório' })
    if (isLikelyLid(telefone)) {
      return reply.code(400).send({ error: 'Use o número do celular com DDI (ex.: 5562…)' })
    }
    const tipos = new Set(['humano', 'robo', 'lead', 'outro'])
    const tipoContato = body.tipoContato && tipos.has(body.tipoContato) ? body.tipoContato : 'humano'
    const empresaNome = (body.empresaNome ?? '').trim() || null

    let cliente = await prisma.cliente.findUnique({
      where: { empresaId_telefone: { empresaId: req.empresaId!, telefone } },
    })
    if (cliente) {
      cliente = await prisma.cliente.update({
        where: { id: cliente.id },
        data: { nome, empresaNome, tipoContato, salvo: true },
      })
    } else {
      cliente = await prisma.cliente.create({
        data: {
          empresaId: req.empresaId!,
          telefone,
          nome,
          empresaNome,
          tipoContato,
          salvo: true,
        },
      })
    }

    let conv = await prisma.conversas.findUnique({
      where: { empresaId_telefone: { empresaId: req.empresaId!, telefone } },
    })
    if (!conv) {
      conv = await prisma.conversas.create({
        data: {
          empresaId: req.empresaId!,
          clienteId: cliente.id,
          telefone,
          estado: 'humano',
          atendimentoHumano: true,
          pendentePainel: false,
          escondidaPainel: false,
        },
      })
    } else {
      conv = await prisma.conversas.update({
        where: { id: conv.id },
        data: { escondidaPainel: false, atendimentoHumano: true, estado: 'humano' },
      })
    }

    const full = await prisma.conversas.findFirst({
      where: { id: conv.id },
      include: { cliente: true },
    })
    return { ok: true, cliente, conversa: full ? enrichConversa(full) : null }
  })

  app.post('/api/conversas/:id/contato', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as {
      nome?: string
      empresaNome?: string
      tipoContato?: string
      telefone?: string
    }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })

    const tipos = new Set(['humano', 'robo', 'lead', 'outro'])
    const tipoContato = body.tipoContato && tipos.has(body.tipoContato) ? body.tipoContato : conv.cliente.tipoContato
    const nome = (body.nome ?? conv.cliente.nome ?? '').trim() || null
    const empresaNome = (body.empresaNome ?? conv.cliente.empresaNome ?? '').trim() || null
    let telefoneCanon = conv.telefone

    const telInformado = (body.telefone ?? '').replace(/\D/g, '')
    if (telInformado && telInformado !== conv.telefone) {
      if (isLikelyLid(conv.telefone) && !isLikelyLid(telInformado)) {
        telefoneCanon = await mergePeerIdentity(req.empresaId!, conv.telefone, telInformado)
      } else if (!isLikelyLid(telInformado)) {
        // só permite trocar telefone se for PN válido e conversa ainda LID
        return reply.code(400).send({ error: 'Número só pode ser informado enquanto o contato for LID' })
      }
    }

    const cliente = await prisma.cliente.findFirst({
      where: { empresaId: req.empresaId!, telefone: telefoneCanon },
    })
    if (!cliente) return reply.code(404).send({ error: 'Cliente não encontrado após merge' })

    const updated = await prisma.cliente.update({
      where: { id: cliente.id },
      data: {
        nome,
        empresaNome,
        tipoContato,
        salvo: true,
        waLid: cliente.waLid ?? (isLikelyLid(conv.telefone) ? conv.telefone : cliente.waLid),
      },
    })

    const convAtual = await prisma.conversas.findFirst({
      where: { empresaId: req.empresaId!, telefone: telefoneCanon },
      include: { cliente: true },
    })
    return { ok: true, cliente: updated, conversa: convAtual ? enrichConversa(convAtual) : null }
  })

  app.post('/api/conversas/:id/encerrar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const updated = await encerrarConversa(req.empresaId!, id)
    if (!updated) return reply.code(404).send({ error: 'Conversa não encontrada' })
    await audit(req.empresaId!, req.user!.id, 'encerrar', id)
    return { ok: true, conversa: updated }
  })

  /** Fixar / desafixar conversa no topo da inbox. */
  app.post('/api/conversas/:id/fixar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { fixada?: boolean }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const next = body.fixada !== undefined ? Boolean(body.fixada) : !conv.fixada
    const updated = await prisma.conversas.update({
      where: { id },
      data: { fixada: next },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
    })
    return { ok: true, conversa: enrichConversa(updated) }
  })

  /** Apaga mensagens da conversa no painel (não desfaz no WhatsApp do celular). */
  app.post('/api/conversas/:id/limpar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const tels = messageTelefoneFilter(conv.telefone, conv.cliente.waLid)
    const deleted = await prisma.mensagem.deleteMany({
      where: { empresaId: req.empresaId!, telefone: { in: tels } },
    })
    await prisma.conversas.update({
      where: { id },
      data: {
        ultimaPreview: null,
        ultimaPreviewAt: null,
        ultimaPreviewDir: null,
        ultimaPreviewStatus: null,
        naoLidas: 0,
      },
    })
    return { ok: true, apagadas: deleted.count }
  })

  app.post('/api/conversas/encerrar-lote', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const body = req.body as { ids?: string[]; aviso?: boolean }
    const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : []
    if (!ids.length) return reply.code(400).send({ error: 'ids obrigatório' })
    // default: espelha aviso WA (mesmo texto Encerrar); aviso:false = só painel
    const aviso = body.aviso !== false
    let ok = 0
    for (const id of ids.slice(0, 50)) {
      const r = await encerrarConversa(req.empresaId!, id, aviso)
      if (r) ok += 1
    }
    return { ok: true, encerradas: ok, aviso }
  })

  app.post('/api/conversas/:id/bloquear', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    try {
      await setWaBlock(req.empresaId!, conv.telefone, true)
    } catch (e) {
      req.log.warn(e, 'bloqueio WA (seguindo no banco)')
    }
    const cliente = await prisma.cliente.update({
      where: { id: conv.clienteId },
      data: { bloqueado: true },
    })
    return { ok: true, bloqueado: true, cliente }
  })

  app.post('/api/conversas/:id/desbloquear', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    try {
      await setWaBlock(req.empresaId!, conv.telefone, false)
    } catch (e) {
      req.log.warn(e, 'desbloqueio WA (seguindo no banco)')
    }
    const cliente = await prisma.cliente.update({
      where: { id: conv.clienteId },
      data: { bloqueado: false },
    })
    return { ok: true, bloqueado: false, cliente }
  })

  app.post('/api/conversas/:id/assumir', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const updated = await prisma.conversas.update({
      where: { id },
      data: {
        atendimentoHumano: true,
        estado: 'humano',
        pendentePainel: true,
        atendenteId: req.user!.id,
      },
    })
    await audit(req.empresaId!, req.user!.id, 'assumir', id)
    publishEmpresa(req.empresaId!, 'inbox', { conversaId: id, atendenteId: req.user!.id })
    const conta = await prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } })
    if (conta) {
      const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
      if (tenant) {
        try {
          await sendFromPanel(tenant, conv.telefone, 'Um atendente assumiu sua conversa.')
        } catch (e) {
          req.log.error(e, 'aviso assumir')
        }
      }
    }
    return updated
  })

  app.post('/api/conversas/:id/transferir', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { atendenteId?: string | null }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    let atendenteId = body.atendenteId ?? null
    if (atendenteId) {
      const u = await prisma.usuarioPainel.findFirst({
        where: { id: atendenteId, empresaId: req.empresaId! },
      })
      if (!u) return reply.code(404).send({ error: 'Atendente não encontrado' })
    }
    const updated = await prisma.conversas.update({
      where: { id },
      data: {
        atendenteId,
        atendimentoHumano: true,
        estado: 'humano',
        pendentePainel: true,
      },
      include: { atendente: { select: { id: true, nome: true } }, cliente: true },
    })
    await audit(req.empresaId!, req.user!.id, 'transferir', `${id}→${atendenteId || 'fila'}`)
    publishEmpresa(req.empresaId!, 'inbox', { conversaId: id, atendenteId })
    return enrichConversa(updated)
  })

  app.post('/api/conversas/:id/devolver', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const updated = await prisma.conversas.update({
      where: { id },
      data: {
        atendimentoHumano: false,
        estado: 'menu',
        pendentePainel: false,
        atendenteId: null,
        contextoJson: JSON.stringify(emptyOrderCtx()),
      },
    })
    await audit(req.empresaId!, req.user!.id, 'devolver', id)
    const [conta, cfg] = await Promise.all([
      prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } }),
      prisma.configuracao.findUnique({
        where: { empresaId: req.empresaId! },
        select: { textosJson: true },
      }),
    ])
    if (conta) {
      const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
      if (tenant) {
        try {
          await sendFromPanel(tenant, conv.telefone, resolveMsgEncerrar(cfg?.textosJson))
        } catch (e) {
          req.log.error(e, 'aviso devolver')
        }
      }
    }
    return updated
  })

  app.put('/api/conversas/:id/tags', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { tags?: string[] }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const tags = (body.tags || [])
      .map((t) => String(t).trim().toLowerCase().replace(/\s+/g, '_'))
      .filter(Boolean)
      .slice(0, 12)
    const updated = await prisma.conversas.update({
      where: { id },
      data: { tagsJson: JSON.stringify(tags) },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
    })
    return enrichConversa(updated)
  })

  app.get('/api/conversas/:id/notas', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    return prisma.notaInterna.findMany({
      where: { conversaId: id },
      include: { autor: { select: { id: true, nome: true } } },
      orderBy: { createdAt: 'asc' },
    })
  })

  app.post('/api/conversas/:id/notas', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { texto?: string }
    const texto = (body.texto || '').trim()
    if (!texto) return reply.code(400).send({ error: 'texto obrigatório' })
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const nota = await prisma.notaInterna.create({
      data: {
        empresaId: req.empresaId!,
        conversaId: id,
        autorId: req.user!.id,
        texto: texto.slice(0, 2000),
      },
      include: { autor: { select: { id: true, nome: true } } },
    })
    await audit(req.empresaId!, req.user!.id, 'nota', id)
    return nota
  })

  app.post(
    '/api/conversas/:id/midia',
    { preHandler: [requireEmpresa], bodyLimit: 12 * 1024 * 1024 },
    async (req, reply) => {
      const { id } = req.params as { id: string }
      const body = req.body as {
        nome?: string
        mime?: string
        dataBase64?: string
        caption?: string
      }
      if (!body.nome || !body.mime || !body.dataBase64) {
        return reply.code(400).send({ error: 'nome, mime e dataBase64 obrigatórios' })
      }
      const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
      if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
      const raw = body.dataBase64.includes(',') ? body.dataBase64.split(',')[1]! : body.dataBase64
      const buffer = Buffer.from(raw, 'base64')
      if (buffer.length > 10 * 1024 * 1024) {
        return reply.code(400).send({ error: 'Arquivo máximo 10MB' })
      }
      const mime = body.mime
      const tipo = mime.startsWith('image/')
        ? 'image'
        : mime.startsWith('audio/')
          ? 'audio'
          : mime.startsWith('video/')
            ? 'video'
            : 'document'
      try {
        const { sendBaileysMedia } = await import('../../baileys/manager.js')
        await sendBaileysMedia(req.empresaId!, conv.telefone, {
          tipo,
          buffer,
          mime,
          nome: body.nome,
          caption: body.caption,
        })
        await prisma.conversas.update({
          where: { id },
          data: {
            atendimentoHumano: true,
            atendenteId: conv.atendenteId || req.user!.id,
            pendentePainel: false,
          },
        })
        return { ok: true, tipo }
      } catch (e) {
        return reply.code(502).send({
          error: e instanceof Error ? e.message : 'Falha ao enviar mídia',
        })
      }
    },
  )
}
