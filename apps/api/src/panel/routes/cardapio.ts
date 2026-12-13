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

export function registrarRotasCardapio(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  app.get('/api/cardapio', { preHandler: [requireEmpresa] }, async (req) => {
    const [categorias, itens, adicionais, bairros] = await Promise.all([
      prisma.categoria.findMany({ where: { empresaId: req.empresaId! }, orderBy: { ordem: 'asc' } }),
      prisma.item.findMany({ where: { empresaId: req.empresaId! }, orderBy: { nome: 'asc' } }),
      prisma.adicional.findMany({ where: { empresaId: req.empresaId! } }),
      prisma.bairro.findMany({ where: { empresaId: req.empresaId! }, orderBy: { nome: 'asc' } }),
    ])
    return { categorias, itens, adicionais, bairros }
  })

  app.post('/api/itens', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const body = req.body as {
      categoriaId: string
      nome: string
      descricao?: string
      precosJson?: string
      ativo?: boolean
    }
    return prisma.item.create({
      data: {
        empresaId: req.empresaId!,
        categoriaId: body.categoriaId,
        nome: body.nome,
        descricao: body.descricao ?? '',
        precosJson: body.precosJson ?? '{}',
        ativo: body.ativo ?? true,
      },
    })
  })

  app.patch('/api/itens/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const body = req.body as Partial<{
      nome: string
      descricao: string
      precosJson: string
      ativo: boolean
      categoriaId: string
    }>
    const item = await prisma.item.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!item) return reply.code(404).send({ error: 'Item não encontrado' })
    return prisma.item.update({ where: { id }, data: body })
  })

  app.post('/api/itens/:id/foto', {
    preHandler: [requireEmpresa],
    bodyLimit: 4 * 1024 * 1024,
  }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const body = req.body as { nome?: string; mime?: string; dataBase64?: string }
    const item = await prisma.item.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!item) return reply.code(404).send({ error: 'Item não encontrado' })
    if (!body.nome || !body.mime || !body.dataBase64) {
      return reply.code(400).send({ error: 'nome, mime e dataBase64 obrigatórios' })
    }
    try {
      const { saveItemFoto } = await import('../../item-foto.js')
      const saved = saveItemFoto(req.empresaId!, id, body.nome, body.mime, body.dataBase64)
      const updated = await prisma.item.update({
        where: { id },
        data: { fotoFile: saved.file, fotoMime: saved.mime },
      })
      return { ok: true, item: updated }
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Falha no upload' })
    }
  })

  app.delete('/api/itens/:id/foto', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const item = await prisma.item.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!item) return reply.code(404).send({ error: 'Item não encontrado' })
    const { deleteItemFoto } = await import('../../item-foto.js')
    deleteItemFoto(req.empresaId!, id, item.fotoFile)
    return prisma.item.update({ where: { id }, data: { fotoFile: null, fotoMime: null } })
  })

  app.get('/api/itens/:id/foto', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const item = await prisma.item.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!item?.fotoFile) return reply.code(404).send({ error: 'Sem foto' })
    const { readItemFoto } = await import('../../item-foto.js')
    const buf = readItemFoto(req.empresaId!, id, item.fotoFile)
    if (!buf) return reply.code(404).send({ error: 'Arquivo não encontrado' })
    return reply
      .type(item.fotoMime || 'image/jpeg')
      .header('Cache-Control', 'private, max-age=3600')
      .send(buf)
  })

  app.post('/api/categorias', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const body = req.body as { nome: string; slug: string; ordem?: number }
    const max = await prisma.categoria.aggregate({
      where: { empresaId: req.empresaId! },
      _max: { ordem: true },
    })
    return prisma.categoria.create({
      data: {
        empresaId: req.empresaId!,
        nome: body.nome,
        slug: body.slug,
        ordem: body.ordem ?? (max._max.ordem ?? -1) + 1,
      },
    })
  })

  app.patch('/api/categorias/reorder', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { ids } = (req.body as { ids?: string[] }) || {}
    if (!Array.isArray(ids) || ids.length === 0) {
      return reply.code(400).send({ error: 'ids obrigatório' })
    }
    const empresaId = req.empresaId!
    const owned = await prisma.categoria.findMany({
      where: { empresaId, id: { in: ids } },
      select: { id: true },
    })
    if (owned.length !== ids.length) {
      return reply.code(400).send({ error: 'Categoria inválida' })
    }
    await prisma.$transaction(
      ids.map((id, ordem) =>
        prisma.categoria.update({ where: { id }, data: { ordem } }),
      ),
    )
    return { ok: true }
  })

  app.patch('/api/categorias/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const body = req.body as { nome?: string; slug?: string }
    const row = await prisma.categoria.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Categoria não encontrada' })
    const nome = (body.nome ?? '').trim()
    if (!nome) return reply.code(400).send({ error: 'Informe o nome da categoria' })
    const slugRaw = (body.slug ?? nome)
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
    if (!slugRaw) return reply.code(400).send({ error: 'Nome inválido' })
    return prisma.categoria.update({
      where: { id },
      data: { nome, slug: slugRaw },
    })
  })

  app.delete('/api/categorias/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const row = await prisma.categoria.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Categoria não encontrada' })
    // cascade remove itens + fotos
    const itens = await prisma.item.findMany({ where: { categoriaId: id, empresaId: req.empresaId! } })
    const { clearItemFotos } = await import('../../item-foto.js')
    for (const it of itens) clearItemFotos(req.empresaId!, it.id)
    await prisma.categoria.delete({ where: { id } })
    return { ok: true }
  })

  app.delete('/api/itens/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const item = await prisma.item.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!item) return reply.code(404).send({ error: 'Item não encontrado' })
    const { clearItemFotos } = await import('../../item-foto.js')
    clearItemFotos(req.empresaId!, id)
    await prisma.item.delete({ where: { id } })
    return { ok: true }
  })

  app.post('/api/bairros', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const body = req.body as {
      nome: string
      taxaCentavos?: number
      tempoMin?: number
      minimoCentavos?: number
    }
    return prisma.bairro.create({
      data: {
        empresaId: req.empresaId!,
        nome: body.nome,
        taxaCentavos: body.taxaCentavos ?? 0,
        tempoMin: body.tempoMin ?? 40,
        minimoCentavos: body.minimoCentavos ?? 0,
      },
    })
  })

  app.patch('/api/bairros/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const body = req.body as Partial<{
      nome: string
      taxaCentavos: number
      tempoMin: number
      minimoCentavos: number
      ativo: boolean
    }>
    const row = await prisma.bairro.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Bairro não encontrado' })
    return prisma.bairro.update({ where: { id }, data: body })
  })

  app.delete('/api/bairros/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const row = await prisma.bairro.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Bairro não encontrado' })
    await prisma.bairro.delete({ where: { id } })
    return { ok: true }
  })

  // —— Automações (nomeadas / montador) ——
}
