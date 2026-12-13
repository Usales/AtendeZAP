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

export function registrarRotasAtalhos(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  app.get('/api/atalhos', { preHandler: [requireEmpresa] }, async (req) => {
    return prisma.atalho.findMany({
      where: {
        empresaId: req.empresaId!,
        OR: [{ usuarioId: null }, { usuarioId: req.user!.id }],
      },
      orderBy: [{ pasta: 'asc' }, { fase: 'asc' }, { titulo: 'asc' }],
    })
  })

  app.post('/api/atalhos', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const body = req.body as {
      fase?: string
      titulo: string
      corpo: string
      tecla?: string
      pasta?: string
      pessoal?: boolean
    }
    const titulo = String(body.titulo || '').trim()
    const corpo = String(body.corpo || '').trim()
    if (!titulo || !corpo) {
      return reply.code(400).send({ error: 'titulo e corpo obrigatórios' })
    }
    return prisma.atalho.create({
      data: {
        empresaId: req.empresaId!,
        usuarioId: body.pessoal ? req.user!.id : null,
        fase: String(body.fase || '').trim() || 'atalho',
        pasta: String(body.pasta || '').trim() || 'geral',
        titulo,
        corpo,
        tecla: body.tecla || null,
        tipo: 'text',
      },
    })
  })

  app.put('/api/atalhos/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as {
      fase?: string
      titulo?: string
      corpo?: string
      tecla?: string | null
      pasta?: string
    }
    const row = await prisma.atalho.findFirst({
      where: {
        id,
        empresaId: req.empresaId!,
        OR: [{ usuarioId: null }, { usuarioId: req.user!.id }],
      },
    })
    if (!row) return reply.code(404).send({ error: 'Atalho não encontrado' })
    if (row.usuarioId === null && req.user!.perfil === 'atendente') {
      return reply.code(403).send({ error: 'Sem permissão para editar atalho da empresa' })
    }
    const titulo = body.titulo !== undefined ? String(body.titulo).trim() : row.titulo
    const corpo = body.corpo !== undefined ? String(body.corpo).trim() : row.corpo
    const fase =
      body.fase !== undefined ? String(body.fase).trim() || 'atalho' : row.fase || 'atalho'
    if (!titulo || !corpo) {
      return reply.code(400).send({ error: 'titulo e corpo obrigatórios' })
    }
    const teclaRaw = body.tecla !== undefined ? body.tecla : row.tecla
    const tecla =
      teclaRaw == null || String(teclaRaw).trim() === '' ? null : String(teclaRaw).trim().slice(0, 1)
    return prisma.atalho.update({
      where: { id },
      data: {
        fase,
        titulo,
        corpo,
        pasta: body.pasta !== undefined ? String(body.pasta).trim() || 'geral' : row.pasta,
        tecla,
      },
    })
  })

  app.delete('/api/atalhos/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const row = await prisma.atalho.findFirst({
      where: {
        id,
        empresaId: req.empresaId!,
        OR: [{ usuarioId: null }, { usuarioId: req.user!.id }],
      },
    })
    if (!row) return reply.code(404).send({ error: 'Atalho não encontrado' })
    if (row.usuarioId === null && req.user!.perfil === 'atendente') {
      return reply.code(403).send({ error: 'Sem permissão para apagar atalho da empresa' })
    }
    await prisma.atalho.delete({ where: { id } })
    return { ok: true }
  })

}
