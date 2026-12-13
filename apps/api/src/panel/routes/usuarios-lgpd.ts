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

export function registrarRotasUsuariosLgpd(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  // Criar usuário do painel (dono → só atendente; super_admin → dono|atendente|super_admin)
  app.post('/api/usuarios', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin' && req.user!.perfil !== 'dono') {
      return reply.code(403).send({ error: 'Sem permissão' })
    }
    const body = req.body as {
      email: string
      senha: string
      nome: string
      perfil: string
      empresaId?: string
    }
    if (!body.senha || body.senha.length < 8) {
      return reply.code(400).send({ error: 'Senha deve ter pelo menos 8 caracteres' })
    }
    const perfil = String(body.perfil || '').trim()
    const allowed =
      req.user!.perfil === 'super_admin'
        ? (['super_admin', 'dono', 'atendente'] as const)
        : (['atendente'] as const)
    if (!(allowed as readonly string[]).includes(perfil)) {
      return reply.code(403).send({
        error:
          req.user!.perfil === 'dono'
            ? 'Dono só pode criar atendente'
            : 'Perfil inválido',
      })
    }
    const empresaId =
      req.user!.perfil === 'super_admin' ? body.empresaId ?? req.empresaId : req.user!.empresaId
    if (!empresaId && perfil !== 'super_admin') {
      return reply.code(400).send({ error: 'empresaId obrigatório' })
    }
    if (empresaId && (perfil === 'atendente' || perfil === 'dono')) {
      const n = await prisma.usuarioPainel.count({
        where: { empresaId, perfil: { in: ['dono', 'atendente'] } },
      })
      if (n >= env.maxAtendentes) {
        return reply.code(403).send({
          error: `Limite de ${env.maxAtendentes} atendentes atingido (MAX_ATENDENTES_PADRAO)`,
        })
      }
    }
    return prisma.usuarioPainel.create({
      data: {
        email: body.email.toLowerCase(),
        senhaHash: hashPassword(body.senha),
        nome: body.nome,
        perfil,
        empresaId: perfil === 'super_admin' ? null : empresaId!,
      },
      select: { id: true, email: true, nome: true, perfil: true, empresaId: true },
    })
  })

  /** Reset de senha operacional (sem e-mail/MFA). Dono → atendentes da empresa; super_admin → qualquer. */
  app.post('/api/usuarios/:id/reset-senha', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin' && req.user!.perfil !== 'dono') {
      return reply.code(403).send({ error: 'Sem permissão' })
    }
    const { id } = req.params as { id: string }
    const body = req.body as { senhaNova?: string }
    const senhaNova = (body.senhaNova || '').trim()
    if (senhaNova.length < 8) {
      return reply.code(400).send({ error: 'Senha deve ter pelo menos 8 caracteres' })
    }
    const alvo = await prisma.usuarioPainel.findUnique({ where: { id } })
    if (!alvo) return reply.code(404).send({ error: 'Usuário não encontrado' })
    if (req.user!.perfil === 'dono') {
      if (alvo.empresaId !== req.user!.empresaId || alvo.perfil !== 'atendente') {
        return reply.code(403).send({ error: 'Dono só pode resetar senha de atendente da própria empresa' })
      }
    }
    await prisma.usuarioPainel.update({
      where: { id },
      data: { senhaHash: hashPassword(senhaNova) },
    })
    await audit(alvo.empresaId || req.empresaId || 'ops', req.user!.id, 'reset_senha', id)
    return { ok: true, id }
  })

  // LGPD: export JSON da empresa (super_admin ou dono da própria empresa)
  app.get('/api/lgpd/export', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const empresaId = req.empresaId!
    if (req.user!.perfil === 'atendente') {
      return reply.code(403).send({ error: 'Sem permissão' })
    }
    if (req.user!.perfil === 'dono' && req.user!.empresaId !== empresaId) {
      return reply.code(403).send({ error: 'Sem permissão' })
    }
    const [empresa, clientes, conversas, pedidos, usuarios] = await Promise.all([
      prisma.empresa.findUnique({
        where: { id: empresaId },
        select: {
          id: true,
          nome: true,
          slug: true,
          telefone: true,
          createdAt: true,
          situacao: true,
        },
      }),
      prisma.cliente.findMany({
        where: { empresaId },
        select: {
          id: true,
          telefone: true,
          nome: true,
          empresaNome: true,
          tipoContato: true,
          bloqueado: true,
          aceitaPromo: true,
          createdAt: true,
        },
      }),
      prisma.conversas.findMany({
        where: { empresaId },
        select: {
          id: true,
          telefone: true,
          estado: true,
          createdAt: true,
          updatedAt: true,
        },
        take: 5000,
      }),
      prisma.pedido.findMany({
        where: { empresaId },
        select: {
          id: true,
          status: true,
          totalCentavos: true,
          createdAt: true,
          clienteId: true,
        },
        take: 5000,
      }),
      prisma.usuarioPainel.findMany({
        where: { empresaId },
        select: { id: true, email: true, nome: true, perfil: true, createdAt: true },
      }),
    ])
    return {
      exportadoEm: new Date().toISOString(),
      aviso: 'Export operacional para atendimento a pedidos LGPD. Guarde com acesso restrito.',
      empresa,
      clientes,
      conversas,
      pedidos,
      usuarios,
    }
  })
}
