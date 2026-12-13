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

export function registrarRotasCampanhas(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  // —— Campanhas / broadcast ——
  const CAMP_MAX_DEST = env.campMaxDest

  function diasInativo(last: Date | null | undefined, now: number) {
    if (!last) return Number.POSITIVE_INFINITY
    return (now - last.getTime()) / (24 * 60 * 60 * 1000)
  }

  app.get('/api/campanhas', { preHandler: [requireEmpresa] }, async (req) => {
    return prisma.campanha.findMany({
      where: { empresaId: req.empresaId! },
      orderBy: { createdAt: 'desc' },
      take: 40,
    })
  })

  app.post(
    '/api/campanhas',
    { preHandler: [requireEmpresa], bodyLimit: 12 * 1024 * 1024 },
    async (req, reply) => {
      if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
      const body = req.body as {
        titulo?: string
        corpo?: string
        filtroJson?: string
        anexo?: { nome?: string; mime?: string; dataBase64?: string }
        localizacao?: { lat?: number; lng?: number; name?: string; address?: string }
        envio?: Partial<CampEnvio>
      }
      const titulo = (body.titulo || '').trim()
      const corpo = (body.corpo || '').trim()
      if (!titulo) return reply.code(400).send({ error: 'titulo obrigatório' })

      const filtro = parseCampFiltro(body.filtroJson)
      filtro.envio = normalizeCampEnvio(body.envio || filtro.envio)
      if (body.anexo?.nome && body.anexo.mime && body.anexo.dataBase64) {
        const raw = body.anexo.dataBase64.includes(',')
          ? body.anexo.dataBase64.split(',')[1]!
          : body.anexo.dataBase64
        const buffer = Buffer.from(raw, 'base64')
        if (!buffer.length) return reply.code(400).send({ error: 'Anexo vazio' })
        if (buffer.length > 10 * 1024 * 1024) {
          return reply.code(400).send({ error: 'Anexo máximo 10MB' })
        }
        const { saveMsgMedia } = await import('../../msg-media.js')
        const meta = saveMsgMedia(
          req.empresaId!,
          `camp${Date.now()}`,
          body.anexo.mime,
          buffer,
          body.anexo.nome,
        )
        filtro.anexo = meta
      }
      if (
        body.localizacao &&
        Number.isFinite(body.localizacao.lat) &&
        Number.isFinite(body.localizacao.lng)
      ) {
        filtro.localizacao = {
          lat: Number(body.localizacao.lat),
          lng: Number(body.localizacao.lng),
          name: (body.localizacao.name || '').trim().slice(0, 120) || undefined,
          address: (body.localizacao.address || '').trim().slice(0, 240) || undefined,
        }
      }
      if (!corpo && !filtro.anexo && !filtro.localizacao) {
        return reply.code(400).send({ error: 'Informe mensagem, anexo ou localização' })
      }

      return prisma.campanha.create({
        data: {
          empresaId: req.empresaId!,
          titulo,
          corpo,
          filtroJson: JSON.stringify(filtro),
        },
      })
    },
  )

  app.post('/api/campanhas/:id/enviar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const camp = await prisma.campanha.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada' })
    if (camp.status === 'enviando') {
      return reply.code(409).send({ error: 'Campanha já está sendo enviada' })
    }
    const conta = await prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } })
    if (!conta) return reply.code(400).send({ error: 'WhatsApp não configurado' })
    const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
    if (!tenant) return reply.code(400).send({ error: 'Conta inválida' })

    const filtro = parseCampFiltro(camp.filtroJson)
    const envio = normalizeCampEnvio(filtro.envio)
    if (filtro.anexo?.file) {
      const { readMsgMedia } = await import('../../msg-media.js')
      const anexoBuf = readMsgMedia(req.empresaId!, filtro.anexo.file)
      if (!anexoBuf) return reply.code(400).send({ error: 'Arquivo do anexo não encontrado no servidor' })
    }

    const empresaId = req.empresaId!
    const userId = req.user!.id
    const now = Date.now()

    // Público: DMs não bloqueados com conversa real. aceitaPromo só se pedido no filtro.
    const soPromo = envio.somenteAceitaPromo
    const candidatos = await prisma.cliente.findMany({
      where: {
        empresaId,
        bloqueado: false,
        ...(soPromo ? { aceitaPromo: true } : {}),
        tipoContato: { notIn: ['grupo', 'canal'] },
        conversas: { some: { empresaId } },
      },
      include: {
        conversas: {
          where: { empresaId },
          select: { ultimaMsgClienteAt: true, ultimaPreviewAt: true, updatedAt: true },
          take: 1,
          orderBy: { updatedAt: 'desc' },
        },
      },
      take: CAMP_MAX_DEST * 5,
    })

    const destinos = candidatos
      .map((c) => {
        if (isWhatsAppOficial(c.telefone, c.nome) || isLikelyLid(c.telefone)) return null
        const conv = c.conversas[0]
        if (!conv) return null
        const last =
          conv.ultimaMsgClienteAt ||
          conv.ultimaPreviewAt ||
          conv.updatedAt ||
          c.updatedAt ||
          c.createdAt
        const dias = diasInativo(last, now)
        return { telefone: c.telefone, last, dias }
      })
      .filter((d): d is { telefone: string; last: Date; dias: number } => d != null)
      .filter((d) => {
        if (envio.inatividadeMinDias > 0 && d.dias < envio.inatividadeMinDias) return false
        if (
          envio.inatividadeMaxDias != null &&
          envio.inatividadeMaxDias > 0 &&
          d.dias > envio.inatividadeMaxDias
        ) {
          return false
        }
        // sem data útil (Infinity): só entra se faixa for "qualquer" (min 0 e sem teto)
        if (!Number.isFinite(d.dias)) {
          if (envio.inatividadeMinDias > 0) return false
          if (envio.inatividadeMaxDias != null && envio.inatividadeMaxDias > 0) return false
        }
        return true
      })
      .sort((a, b) => b.dias - a.dias)
      .slice(0, CAMP_MAX_DEST)

    if (!destinos.length) {
      return reply.code(400).send({
        error: soPromo
          ? 'Nenhum destinatário com aceitaPromo nesta faixa de inatividade.'
          : 'Nenhum destinatário com conversa nesta faixa de inatividade.',
      })
    }

    // Fila durable no filtroJson — restart retoma do cursor
    const filtroComFila: CampFiltro = {
      ...filtro,
      envio,
      fila: {
        tels: destinos.map((d) => d.telefone),
        next: 0,
        userId,
      },
    }
    const started = await prisma.campanha.update({
      where: { id },
      data: {
        status: 'enviando',
        enviados: 0,
        falhas: 0,
        filtroJson: JSON.stringify(filtroComFila),
      },
    })

    void runCampanhaFila(id)

    return {
      ...started,
      fila: destinos.length,
      intervaloSec: envio.intervaloSec,
      message: `Enviando 1 a 1 para ${destinos.length} contato(s), a cada ${envio.intervaloSec}s`,
    }
  })

  app.delete('/api/campanhas/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const camp = await prisma.campanha.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada' })
    await prisma.campanha.delete({ where: { id } })
    await audit(req.empresaId!, req.user!.id, 'campanha_delete', id)
    return { ok: true }
  })

}
