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

export function registrarRotasAutomacoes(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  app.get('/api/automacoes', { preHandler: [requireEmpresa] }, async (req) => {
    return prisma.automacao.findMany({
      where: { empresaId: req.empresaId! },
      orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }],
    })
  })

  app.post('/api/automacoes', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const body = req.body as { titulo?: string; ativo?: boolean }
    const titulo = (body.titulo ?? '').trim()
    if (!titulo) return reply.code(400).send({ error: 'Informe o título da automação' })
    const max = await prisma.automacao.aggregate({
      where: { empresaId: req.empresaId! },
      _max: { ordem: true },
    })
    return prisma.automacao.create({
      data: {
        empresaId: req.empresaId!,
        titulo,
        ativo: body.ativo !== false,
        ordem: (max._max.ordem ?? -1) + 1,
      },
    })
  })

  app.put('/api/automacoes/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as Partial<{ titulo: string; ativo: boolean; ordem: number; fluxoJson: string }>
    const row = await prisma.automacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Automação não encontrada' })
    const data: { titulo?: string; ativo?: boolean; ordem?: number; fluxoJson?: string } = {}
    if (typeof body.titulo === 'string') {
      const t = body.titulo.trim()
      if (!t) return reply.code(400).send({ error: 'Título inválido' })
      data.titulo = t
    }
    if (typeof body.ativo === 'boolean') data.ativo = body.ativo
    if (typeof body.ordem === 'number') data.ordem = body.ordem
    if (typeof body.fluxoJson === 'string') data.fluxoJson = body.fluxoJson
    return prisma.automacao.update({ where: { id }, data })
  })

  app.delete('/api/automacoes/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const row = await prisma.automacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Automação não encontrada' })
    await prisma.automacao.delete({ where: { id } })
    const { clearBlocoAnexosDir } = await import('../../bloco-anexos.js')
    clearBlocoAnexosDir(req.empresaId!, id)
    return { ok: true }
  })

  app.post('/api/automacoes/:id/clonar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    // Mesma empresa: super_admin ou dono. Atendente não. Cross-cliente = /clonar-de (só super_admin).
    const perfil = req.user!.perfil
    if (perfil !== 'super_admin' && perfil !== 'dono') {
      return reply.code(403).send({ error: 'Sem permissão' })
    }
    const { id } = req.params as { id: string }
    const row = await prisma.automacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Automação não encontrada' })
    const max = await prisma.automacao.aggregate({
      where: { empresaId: req.empresaId! },
      _max: { ordem: true },
    })
    const tituloBase = `Cópia de ${row.titulo}`.trim().slice(0, 120)
    const created = await prisma.automacao.create({
      data: {
        empresaId: req.empresaId!,
        titulo: tituloBase,
        ativo: false,
        ordem: (max._max.ordem ?? -1) + 1,
        fluxoJson: row.fluxoJson,
      },
    })
    const { copyAnexosDir } = await import('../../bloco-anexos.js')
    copyAnexosDir(req.empresaId!, row.id, created.id)
    await audit(req.empresaId!, req.user!.id, 'automacao_clone', `${row.id}→${created.id}`)
    return created
  })

  /** Lista automações de outra empresa — só super_admin (usuário comum não vê fluxo de outro cliente). */
  app.get('/api/empresas/:empresaId/automacoes', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') {
      return reply.code(403).send({ error: 'Usuário comum não pode listar automações de outro cliente' })
    }
    const { empresaId } = req.params as { empresaId: string }
    const emp = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { id: true } })
    if (!emp) return reply.code(404).send({ error: 'Empresa não encontrada' })
    return prisma.automacao.findMany({
      where: { empresaId },
      orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, titulo: true, ativo: true, ordem: true, updatedAt: true },
    })
  })

  /** Clona automação de outra empresa → empresa atual. Só super_admin. */
  app.post('/api/automacoes/clonar-de', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') {
      return reply.code(403).send({ error: 'Usuário comum não pode clonar automação de outro cliente' })
    }
    const body = req.body as {
      fonteEmpresaId?: string
      fonteAutomacaoId?: string
      titulo?: string
      ativo?: boolean
    }
    const fonteEmpresaId = (body.fonteEmpresaId || '').trim()
    const fonteAutomacaoId = (body.fonteAutomacaoId || '').trim()
    if (!fonteEmpresaId || !fonteAutomacaoId) {
      return reply.code(400).send({ error: 'fonteEmpresaId e fonteAutomacaoId obrigatórios' })
    }
    const destEmpresaId = req.empresaId!
    if (fonteEmpresaId === destEmpresaId) {
      return reply.code(400).send({ error: 'Use Clonar na própria lista para a mesma empresa' })
    }
    const row = await prisma.automacao.findFirst({
      where: { id: fonteAutomacaoId, empresaId: fonteEmpresaId },
    })
    if (!row) return reply.code(404).send({ error: 'Automação fonte não encontrada' })
    const max = await prisma.automacao.aggregate({
      where: { empresaId: destEmpresaId },
      _max: { ordem: true },
    })
    const titulo =
      (typeof body.titulo === 'string' && body.titulo.trim()
        ? body.titulo.trim()
        : row.titulo
      ).slice(0, 120)
    const created = await prisma.automacao.create({
      data: {
        empresaId: destEmpresaId,
        titulo,
        ativo: body.ativo === true,
        ordem: (max._max.ordem ?? -1) + 1,
        fluxoJson: row.fluxoJson,
      },
    })
    const { copyAnexosDir } = await import('../../bloco-anexos.js')
    copyAnexosDir(fonteEmpresaId, row.id, created.id, destEmpresaId)
    await audit(
      destEmpresaId,
      req.user!.id,
      'automacao_clone_de',
      `${fonteEmpresaId}/${row.id}→${created.id}`,
    )
    return created
  })

  app.post('/api/automacoes/:id/anexos', {
    preHandler: [requireEmpresa],
    bodyLimit: 16 * 1024 * 1024,
  }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const body = req.body as { nome?: string; mime?: string; dataBase64?: string }
    if (!body.nome || !body.mime || !body.dataBase64) {
      return reply.code(400).send({ error: 'nome, mime e dataBase64 obrigatórios' })
    }
    const row = await prisma.automacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Automação não encontrada' })
    const { saveAnexoFile } = await import('../../bloco-anexos.js')
    try {
      const anexo = saveAnexoFile(req.empresaId!, id, body.nome, body.mime, body.dataBase64)
      return { ok: true, anexo }
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Falha no anexo' })
    }
  })

  app.delete('/api/automacoes/:id/anexos/:anexoId', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id, anexoId } = req.params as { id: string; anexoId: string }
    const body = (req.body || {}) as { file?: string }
    const row = await prisma.automacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Automação não encontrada' })
    const { deleteAnexoFile } = await import('../../bloco-anexos.js')
    if (body.file) deleteAnexoFile(req.empresaId!, id, body.file)
    return { ok: true, anexoId }
  })

  app.get('/api/automacoes/:id/anexos/:anexoId/file', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id, anexoId } = req.params as { id: string; anexoId: string }
    const q = req.query as { file?: string; mime?: string; nome?: string }
    if (!q.file) return reply.code(400).send({ error: 'file obrigatório' })
    const row = await prisma.automacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Automação não encontrada' })
    const { readAnexoFile } = await import('../../bloco-anexos.js')
    const buf = readAnexoFile(req.empresaId!, id, q.file)
    if (!buf) return reply.code(404).send({ error: 'Arquivo ausente' })
    const mime = q.mime || 'application/octet-stream'
    const nome = q.nome || anexoId
    return reply.type(mime).header('Content-Disposition', `inline; filename="${nome}"`).send(buf)
  })

  // —— Blocos automação ——
}
