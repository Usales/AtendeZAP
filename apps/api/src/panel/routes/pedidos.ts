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
import { STATUS_MSG_DEFAULT, resolveStatusMsg } from '../pedido-textos.js'
import type { DepsRotas } from './deps.js'

export function registrarRotasPedidos(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  app.get('/api/pedidos', { preHandler: [requireEmpresa] }, async (req) => {
    return prisma.pedido.findMany({
      where: { empresaId: req.empresaId! },
      include: { cliente: true, itens: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })
  })

  app.patch('/api/pedidos/:id/lido', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const pedido = await prisma.pedido.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { id: true, lidoEm: true },
    })
    if (!pedido) return reply.code(404).send({ error: 'Pedido não encontrado' })
    if (pedido.lidoEm) return pedido
    return prisma.pedido.update({
      where: { id },
      data: { lidoEm: new Date() },
      select: { id: true, lidoEm: true },
    })
  })

  app.patch('/api/pedidos/:id/status', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const { status } = req.body as { status?: string }
    if (!status || !STATUS_MSG_DEFAULT[status]) return reply.code(400).send({ error: 'Status inválido' })
    const pedido = await prisma.pedido.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!pedido) return reply.code(404).send({ error: 'Pedido não encontrado' })
    const updated = await prisma.pedido.update({
      where: { id },
      data: { status, ...(pedido.lidoEm ? {} : { lidoEm: new Date() }) },
    })

    const [conta, cfg] = await Promise.all([
      prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } }),
      prisma.configuracao.findUnique({
        where: { empresaId: req.empresaId! },
        select: { textosJson: true },
      }),
    ])
    const bodyMsg = resolveStatusMsg(cfg?.textosJson, status)
    if (conta && bodyMsg) {
      const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
      if (tenant) {
        const msg = `Pedido *#${pedido.numero}*: ${bodyMsg}`
        try {
          await sendText(tenant, pedido.cliente.telefone, msg)
        } catch (e) {
          req.log.error(e, 'falha ao notificar cliente')
        }
      }
    }
    return updated
  })

  app.delete('/api/pedidos/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const pedido = await prisma.pedido.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { id: true, numero: true, status: true },
    })
    if (!pedido) return reply.code(404).send({ error: 'Pedido não encontrado' })
    if (pedido.status !== 'entregue' && pedido.status !== 'cancelado') {
      return reply.code(400).send({ error: 'Só exclui pedidos entregues ou cancelados' })
    }
    await prisma.pedido.delete({ where: { id } })
    await audit(req.empresaId!, req.user!.id, 'pedido_delete', `#${pedido.numero}`)
    return { ok: true }
  })

  // —— Cardápio ——
}
