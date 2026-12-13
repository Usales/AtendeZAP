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
import type { DepsRotas } from './deps.js'

export function registrarRotasSuporte(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  // —— Suporte tickets (Zendesk-like) ——
  void migrateOrphanSuporteMsgs(prisma).catch((e) =>
    console.error('[suporte] migrate orphan msgs', e),
  )

  function mapSuporteMsg(m: {
    id: string
    ticketId: string | null
    texto: string
    file: string | null
    mime: string | null
    nomeFile: string | null
    interna: boolean
    createdAt: Date
    autor: { id: string; nome: string; perfil: string; fotoFile: string | null }
  }) {
    return {
      id: m.id,
      ticketId: m.ticketId,
      texto: m.texto,
      file: m.file,
      mime: m.mime,
      nomeFile: m.nomeFile,
      interna: m.interna,
      createdAt: m.createdAt.toISOString(),
      autor: {
        id: m.autor.id,
        nome: m.autor.nome,
        perfil: m.autor.perfil,
        hasFoto: Boolean(m.autor.fotoFile),
        fotoUrl: m.autor.fotoFile ? usuarioFotoUrl(m.autor.id) : null,
      },
    }
  }

  function mapSuporteTicket(t: {
    id: string
    numero: number
    empresaId: string
    status: string
    prioridade: string
    assunto: string
    tagsJson: string
    assigneeId: string | null
    ultimaMsgAt: Date
    encerradoAt: Date | null
    createdAt: Date
    updatedAt: Date
    empresa?: { id: string; nome: string; slug: string } | null
    assignee?: { id: string; nome: string; perfil: string } | null
    mensagens?: { texto: string; interna: boolean; createdAt: Date }[]
  }) {
    let tags: string[] = []
    try {
      const p = JSON.parse(t.tagsJson || '[]')
      tags = Array.isArray(p) ? p.filter((x) => typeof x === 'string') : []
    } catch {
      tags = []
    }
    const previewMsg = t.mensagens?.[0]
    return {
      id: t.id,
      numero: t.numero,
      empresaId: t.empresaId,
      status: t.status,
      prioridade: t.prioridade,
      assunto: t.assunto,
      tags,
      assigneeId: t.assigneeId,
      ultimaMsgAt: t.ultimaMsgAt.toISOString(),
      encerradoAt: t.encerradoAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      empresa: t.empresa
        ? { id: t.empresa.id, nome: t.empresa.nome, slug: t.empresa.slug }
        : null,
      assignee: t.assignee
        ? { id: t.assignee.id, nome: t.assignee.nome, perfil: t.assignee.perfil }
        : null,
      preview: previewMsg && !previewMsg.interna ? previewMsg.texto.slice(0, 120) : '',
    }
  }

  function publishTicketUpdate(ticket: ReturnType<typeof mapSuporteTicket>) {
    publishEmpresa(ticket.empresaId, 'suporte_ticket', ticket)
    publishSuporteOps('suporte_ticket', ticket)
  }

  app.get('/api/suporte/tickets', { preHandler: [requireAuth] }, async (req, reply) => {
    const isSuper = req.user!.perfil === 'super_admin'
    if (!isSuper && !req.empresaId) {
      return reply.code(400).send({ error: 'Selecione uma empresa' })
    }
    const q = req.query as { status?: string; q?: string }
    const status = (q.status || '').trim()
    const search = (q.q || '').trim().slice(0, 80)
    const where: {
      empresaId?: string
      status?: string
      OR?: Array<Record<string, unknown>>
    } = {}
    if (!isSuper) where.empresaId = req.empresaId!
    if (status && SUPORTE_STATUS.includes(status as SuporteStatus)) where.status = status
    if (search) {
      const n = Number(search.replace(/^#/, ''))
      where.OR = [
        { assunto: { contains: search } },
        ...(Number.isFinite(n) && n > 0 ? [{ numero: n }] : []),
        { empresa: { nome: { contains: search } } },
      ]
    }
    const rows = await prisma.suporteTicket.findMany({
      where,
      orderBy: { ultimaMsgAt: 'desc' },
      take: 200,
      include: {
        empresa: { select: { id: true, nome: true, slug: true } },
        assignee: { select: { id: true, nome: true, perfil: true } },
        mensagens: {
          where: { interna: false },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { texto: true, interna: true, createdAt: true },
        },
      },
    })
    return rows.map(mapSuporteTicket)
  })

  app.get('/api/suporte/tickets/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const t = await prisma.suporteTicket.findUnique({
      where: { id },
      include: {
        empresa: { select: { id: true, nome: true, slug: true } },
        assignee: { select: { id: true, nome: true, perfil: true } },
      },
    })
    if (!t) return reply.code(404).send({ error: 'Ticket não encontrado' })
    if (req.user!.perfil !== 'super_admin' && t.empresaId !== req.empresaId) {
      return reply.code(403).send({ error: 'Sem acesso' })
    }
    return mapSuporteTicket(t)
  })

  app.patch('/api/suporte/tickets/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') {
      return reply.code(403).send({ error: 'Só super_admin' })
    }
    const { id } = req.params as { id: string }
    const body = (req.body || {}) as {
      status?: string
      prioridade?: string
      assunto?: string
      tags?: string[]
      assigneeId?: string | null
    }
    const existing = await prisma.suporteTicket.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ error: 'Ticket não encontrado' })

    const data: {
      status?: string
      prioridade?: string
      assunto?: string
      tagsJson?: string
      assigneeId?: string | null
      encerradoAt?: Date | null
    } = {}
    if (body.status && SUPORTE_STATUS.includes(body.status as SuporteStatus)) {
      data.status = body.status
      if (body.status === 'encerrado') data.encerradoAt = new Date()
      else if (existing.status === 'encerrado') data.encerradoAt = null
    }
    if (body.prioridade && SUPORTE_PRIORIDADES.includes(body.prioridade as SuportePrioridade)) {
      data.prioridade = body.prioridade
    }
    if (typeof body.assunto === 'string') data.assunto = body.assunto.trim().slice(0, 160)
    if (Array.isArray(body.tags)) {
      data.tagsJson = JSON.stringify(
        body.tags.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, 32)).filter(Boolean).slice(0, 12),
      )
    }
    if (body.assigneeId === null) data.assigneeId = null
    else if (typeof body.assigneeId === 'string') data.assigneeId = body.assigneeId

    const updated = await prisma.suporteTicket.update({
      where: { id },
      data,
      include: {
        empresa: { select: { id: true, nome: true, slug: true } },
        assignee: { select: { id: true, nome: true, perfil: true } },
      },
    })
    const mapped = mapSuporteTicket(updated)
    publishTicketUpdate(mapped)
    return mapped
  })

  app.post('/api/suporte/tickets/:id/assumir', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') {
      return reply.code(403).send({ error: 'Só super_admin' })
    }
    const { id } = req.params as { id: string }
    const existing = await prisma.suporteTicket.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ error: 'Ticket não encontrado' })
    if (existing.status === 'encerrado') {
      return reply.code(400).send({ error: 'Ticket encerrado' })
    }
    const updated = await prisma.suporteTicket.update({
      where: { id },
      data: {
        status: 'em_atendimento',
        assigneeId: req.user!.id,
        encerradoAt: null,
      },
      include: {
        empresa: { select: { id: true, nome: true, slug: true } },
        assignee: { select: { id: true, nome: true, perfil: true } },
      },
    })
    const mapped = mapSuporteTicket(updated)
    publishTicketUpdate(mapped)
    return mapped
  })

  app.post('/api/suporte/tickets/:id/encerrar', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') {
      return reply.code(403).send({ error: 'Só super_admin' })
    }
    const { id } = req.params as { id: string }
    const existing = await prisma.suporteTicket.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ error: 'Ticket não encontrado' })
    const updated = await prisma.suporteTicket.update({
      where: { id },
      data: { status: 'encerrado', encerradoAt: new Date() },
      include: {
        empresa: { select: { id: true, nome: true, slug: true } },
        assignee: { select: { id: true, nome: true, perfil: true } },
      },
    })
    const mapped = mapSuporteTicket(updated)
    publishTicketUpdate(mapped)
    return mapped
  })

  app.get('/api/suporte/mensagens', { preHandler: [requireAuth] }, async (req, reply) => {
    const q = req.query as { ticketId?: string }
    const isSuper = req.user!.perfil === 'super_admin'
    let ticketId = (q.ticketId || '').trim()

    if (ticketId) {
      const t = await prisma.suporteTicket.findUnique({ where: { id: ticketId } })
      if (!t) return reply.code(404).send({ error: 'Ticket não encontrado' })
      if (!isSuper && t.empresaId !== req.empresaId) {
        return reply.code(403).send({ error: 'Sem acesso' })
      }
      const rows = await prisma.suporteMsg.findMany({
        where: {
          ticketId,
          ...(isSuper ? {} : { interna: false }),
        },
        orderBy: { createdAt: 'asc' },
        take: 300,
        include: {
          autor: { select: { id: true, nome: true, perfil: true, fotoFile: true } },
        },
      })
      return rows.map(mapSuporteMsg)
    }

    // Portal do cliente: fio contínuo (todas as msgs públicas da empresa)
    if (!req.empresaId) return reply.code(400).send({ error: 'Selecione uma empresa' })
    const rows = await prisma.suporteMsg.findMany({
      where: { empresaId: req.empresaId, interna: false },
      orderBy: { createdAt: 'asc' },
      take: 300,
      include: {
        autor: { select: { id: true, nome: true, perfil: true, fotoFile: true } },
      },
    })
    return rows.map(mapSuporteMsg)
  })

  app.post('/api/suporte/mensagens', {
    preHandler: [requireAuth],
    bodyLimit: 10 * 1024 * 1024,
  }, async (req, reply) => {
    const isSuper = req.user!.perfil === 'super_admin'
    const body = req.body as {
      texto?: string
      nome?: string
      mime?: string
      dataBase64?: string
      ticketId?: string
      interna?: boolean
    }
    const texto = (body.texto || '').trim().slice(0, 4000)
    const interna = isSuper && body.interna === true
    let ticketId = (body.ticketId || '').trim()
    let empresaId = req.empresaId || null

    if (ticketId) {
      const t = await prisma.suporteTicket.findUnique({ where: { id: ticketId } })
      if (!t) return reply.code(404).send({ error: 'Ticket não encontrado' })
      if (!isSuper && t.empresaId !== req.empresaId) {
        return reply.code(403).send({ error: 'Sem acesso' })
      }
      if (!isSuper && t.status === 'encerrado') {
        // cliente reabre → novo ticket
        ticketId = ''
        empresaId = t.empresaId
      } else {
        empresaId = t.empresaId
        if (t.status === 'encerrado' && isSuper && !interna) {
          return reply.code(400).send({ error: 'Ticket encerrado — reabra ou aguarde nova msg do cliente' })
        }
      }
    }

    if (!empresaId) return reply.code(400).send({ error: 'Selecione uma empresa' })

    let ticket = ticketId
      ? await prisma.suporteTicket.findUnique({ where: { id: ticketId } })
      : null
    if (!ticket) {
      if (isSuper && !texto && !body.dataBase64) {
        return reply.code(400).send({ error: 'Informe o ticket' })
      }
      ticket = await ensureOpenTicket(prisma, empresaId, { textoAssunto: texto })
      ticketId = ticket.id
    }

    let file: string | null = null
    let mime: string | null = null
    let nomeFile: string | null = null
    if (body.dataBase64 && body.nome && body.mime) {
      if (interna) return reply.code(400).send({ error: 'Nota interna não aceita anexo nesta versão' })
      try {
        const { saveSuporteAnexo } = await import('../../suporte-anexos.js')
        const saved = saveSuporteAnexo(empresaId, body.nome, body.mime, body.dataBase64)
        file = saved.file
        mime = saved.mime
        nomeFile = saved.nomeFile
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : 'Falha no anexo' })
      }
    }
    if (!texto && !file) return reply.code(400).send({ error: 'Envie texto ou arquivo' })

    const created = await prisma.suporteMsg.create({
      data: {
        empresaId,
        ticketId: ticket.id,
        autorId: req.user!.id,
        texto,
        file,
        mime,
        nomeFile,
        interna,
      },
      include: {
        autor: { select: { id: true, nome: true, perfil: true, fotoFile: true } },
      },
    })

    const ticketPatch: {
      ultimaMsgAt: Date
      assunto?: string
      status?: string
      assigneeId?: string
      encerradoAt?: null
    } = { ultimaMsgAt: new Date() }
    if (!ticket.assunto.trim() && texto) ticketPatch.assunto = texto.slice(0, 80)
    if (!interna && isSuper && isOpenStatus(ticket.status) && ticket.status !== 'em_atendimento') {
      ticketPatch.status = 'em_atendimento'
      ticketPatch.assigneeId = req.user!.id
    }
    if (!interna && !isSuper && ticket.status === 'encerrado') {
      /* ensureOpenTicket already created new — no-op */
    }

    const updatedTicket = await prisma.suporteTicket.update({
      where: { id: ticket.id },
      data: ticketPatch,
      include: {
        empresa: { select: { id: true, nome: true, slug: true } },
        assignee: { select: { id: true, nome: true, perfil: true } },
      },
    })

    const mapped = mapSuporteMsg(created)
    // Nota interna: só operadores. Pública: empresa + operadores.
    if (interna) {
      publishSuporteOps('suporte', mapped)
    } else {
      publishEmpresa(empresaId, 'suporte', mapped)
      publishSuporteOps('suporte', mapped)
    }
    publishTicketUpdate(mapSuporteTicket(updatedTicket))
    return mapped
  })

  app.get('/api/suporte/mensagens/:id/arquivo', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const row = await prisma.suporteMsg.findFirst({
      where: { id },
      select: { file: true, mime: true, nomeFile: true, empresaId: true, interna: true },
    })
    if (!row?.file) return reply.code(404).send({ error: 'Arquivo não encontrado' })
    if (req.user!.perfil !== 'super_admin' && row.empresaId !== req.empresaId) {
      return reply.code(403).send({ error: 'Sem acesso' })
    }
    if (row.interna && req.user!.perfil !== 'super_admin') {
      return reply.code(403).send({ error: 'Sem acesso' })
    }
    const { readSuporteAnexo } = await import('../../suporte-anexos.js')
    const buf = readSuporteAnexo(row.empresaId, row.file)
    if (!buf) return reply.code(404).send({ error: 'Arquivo ausente' })
    const mime = row.mime || 'application/octet-stream'
    const nome = row.nomeFile || row.file
    return reply
      .type(mime)
      .header('Content-Disposition', `inline; filename="${nome.replace(/"/g, '')}"`)
      .send(buf)
  })

  app.post('/api/suporte/typing', { preHandler: [requireAuth] }, async (req) => {
    const body = (req.body || {}) as { typing?: boolean; ticketId?: string; empresaId?: string }
    let empresaId = req.empresaId || body.empresaId || null
    if (body.ticketId) {
      const t = await prisma.suporteTicket.findUnique({
        where: { id: body.ticketId },
        select: { empresaId: true },
      })
      if (t) empresaId = t.empresaId
    }
    if (!empresaId) return { ok: true }
    const payload = {
      userId: req.user!.id,
      nome: req.user!.nome,
      perfil: req.user!.perfil,
      typing: body.typing !== false,
      ticketId: body.ticketId || null,
    }
    publishEmpresa(empresaId, 'suporte_typing', payload)
    publishSuporteOps('suporte_typing', payload)
    return { ok: true }
  })
}
