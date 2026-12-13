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

export function registrarRotasWhatsapp(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  app.get('/api/whatsapp', { preHandler: [requireEmpresa] }, async (req) => {
    const { getLinkStatus } = await import('../../baileys/manager.js')
    const row = await prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } })
    const link = getLinkStatus(req.empresaId!)
    return {
      modo: 'qr',
      status: link.status,
      qrDataUrl: link.qrDataUrl ?? null,
      phoneE164: link.phoneE164 ?? row?.wabaId ?? null,
      lastError: link.lastError ?? null,
      hasSavedSession: Boolean(link.hasSavedSession),
      msgsEnviadasMes: row?.msgsEnviadasMes ?? 0,
      msgsMesRef: row?.msgsMesRef ?? '',
      msgsMesLimite: env.msgsMesLimite || null,
      aviso:
        'Conexão via QR (estilo WhatsApp Web). Amplia clientes, mas não é a API oficial da Meta — use com responsabilidade.',
    }
  })

  app.post('/api/whatsapp/conectar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    try {
      const body = (req.body ?? {}) as { force?: boolean }
      const { startLink, waitForQrOrOpen } = await import('../../baileys/manager.js')
      // force=true → apaga credenciais e pede QR novo; default = retomar sessão em disco
      await startLink(req.empresaId!, { force: body.force === true })
      const link = await waitForQrOrOpen(req.empresaId!)
      invalidateTenantCache()
      return link
    } catch (e) {
      req.log.error(e, 'whatsapp conectar')
      return reply.code(500).send({
        error: e instanceof Error ? e.message : 'Falha ao iniciar conexão WhatsApp',
      })
    }
  })

  app.get('/api/whatsapp/comunidades', { preHandler: [requireEmpresa] }, async (req) => {
    const { listWaCommunities } = await import('../../baileys/manager.js')
    return listWaCommunities(req.empresaId!)
  })

  app.get('/api/whatsapp/chats/foto', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const jid = String((req.query as { jid?: string }).jid || '').trim()
    if (!jid || jid.length > 120) return reply.code(400).send({ error: 'jid inválido' })
    const { readWaChatFoto, hasWaChatFoto } = await import('../../wa-chat-foto.js')
    if (!hasWaChatFoto(req.empresaId!, jid)) {
      const { ensureWaChatFoto } = await import('../../baileys/manager.js')
      await ensureWaChatFoto(req.empresaId!, jid).catch(() => null)
    }
    const buf = readWaChatFoto(req.empresaId!, jid)
    if (!buf) return reply.code(404).send({ error: 'Sem foto' })
    return reply
      .header('Cache-Control', 'private, max-age=86400')
      .type('image/jpeg')
      .send(buf)
  })

  app.post('/api/whatsapp/desconectar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { logoutLink } = await import('../../baileys/manager.js')
    await logoutLink(req.empresaId!)
    return { ok: true, status: 'idle' }
  })

  // —— Config loja ——
}
