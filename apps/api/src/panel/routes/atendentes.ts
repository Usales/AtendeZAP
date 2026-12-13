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

export function registrarRotasAtendentes(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  // —— Atendentes / presença ——
  app.get('/api/atendentes', { preHandler: [requireEmpresa] }, async (req) => {
    const since = new Date(Date.now() - 2 * 60 * 1000)
    return prisma.usuarioPainel.findMany({
      where: {
        OR: [
          { empresaId: req.empresaId!, perfil: { in: ['dono', 'atendente'] } },
          { perfil: 'super_admin' },
        ],
      },
      select: { id: true, nome: true, perfil: true, onlineAt: true, email: true, fotoFile: true },
      orderBy: { nome: 'asc' },
    }).then((rows) =>
      rows.map((u) => ({
        id: u.id,
        nome: u.nome,
        perfil: u.perfil,
        email: u.email,
        onlineAt: u.onlineAt,
        online: Boolean(u.onlineAt && u.onlineAt >= since),
        hasFoto: Boolean(u.fotoFile),
        fotoUrl: u.fotoFile ? usuarioFotoUrl(u.id) : null,
      })),
    )
  })

  app.get('/api/usuarios/:id/foto', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const row = await prisma.usuarioPainel.findUnique({
      where: { id },
      select: { id: true, empresaId: true, perfil: true, fotoFile: true, fotoMime: true },
    })
    if (!row?.fotoFile) return reply.code(404).send({ error: 'Sem foto' })
    const me = req.user!
    const sameUser = me.id === row.id
    const sameEmpresa = Boolean(
      row.empresaId && (me.empresaId === row.empresaId || req.empresaId === row.empresaId),
    )
    const canSee = sameUser || me.perfil === 'super_admin' || sameEmpresa || row.perfil === 'super_admin'
    if (!canSee) return reply.code(403).send({ error: 'Sem permissão' })
    const buf = readUsuarioFoto(row.id, row.fotoFile)
    if (!buf) return reply.code(404).send({ error: 'Arquivo não encontrado' })
    return reply
      .type(row.fotoMime || 'image/jpeg')
      .header('Cache-Control', 'private, max-age=3600')
      .send(buf)
  })

  app.post('/api/presence/ping', { preHandler: [requireEmpresa] }, async (req) => {
    await prisma.usuarioPainel.update({
      where: { id: req.user!.id },
      data: { onlineAt: new Date() },
    })
    return { ok: true }
  })
}
