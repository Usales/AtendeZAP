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

export function registrarRotasMensagens(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  app.post('/api/conversas/:id/responder', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const { responderBodySchema, zodErrorMessage } = await import('../schemas/msg-actions.js')
    const parsed = responderBodySchema.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: zodErrorMessage(parsed.error) })
    const body = parsed.data
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })

    let texto = (body.texto ?? '').trim()
    if (body.atalhoId) {
      const atalho = await prisma.atalho.findFirst({
        where: {
          id: body.atalhoId,
          empresaId: req.empresaId!,
          OR: [{ usuarioId: null }, { usuarioId: req.user!.id }],
        },
      })
      if (!atalho) return reply.code(404).send({ error: 'Atalho não encontrado' })
      texto = atalho.corpo
    }
    if (!texto) return reply.code(400).send({ error: 'Texto vazio' })

    let quotedWaMessageId: string | null = null
    let replyToId: string | null = null
    let replyPreview: { texto: string; direcao: string; remetente?: string } | null = null
    if (body.replyToMsgId) {
      const quoted = await prisma.mensagem.findFirst({
        where: { id: body.replyToMsgId, empresaId: req.empresaId! },
        select: { id: true, waMessageId: true, texto: true, direcao: true, payloadJson: true },
      })
      if (!quoted) return reply.code(404).send({ error: 'Mensagem citada não encontrada' })
      replyToId = quoted.id
      quotedWaMessageId = quoted.waMessageId
      const { parseMsgSender } = await import('../../msg-media.js')
      const sender = parseMsgSender(quoted.payloadJson)
      replyPreview = {
        texto: (quoted.texto || '').slice(0, 240) || '[mídia]',
        direcao: quoted.direcao,
        remetente: sender?.nome,
      }
    }

    if (!conv.atendimentoHumano || !conv.atendenteId) {
      await prisma.conversas.update({
        where: { id },
        data: {
          atendimentoHumano: true,
          estado: 'humano',
          atendenteId: conv.atendenteId || req.user!.id,
        },
      })
    }

    const conta = await prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } })
    if (!conta) return reply.code(400).send({ error: 'WhatsApp não configurado' })
    const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
    if (!tenant) return reply.code(400).send({ error: 'Conta WhatsApp inválida' })

    try {
      const result = await sendFromPanel(tenant, conv.telefone, texto, {
        panelUserId: req.user!.id,
        quotedWaMessageId,
        replyToId,
        replyPreview,
      })
      if (!result.blocked24h) {
        await prisma.conversas.update({
          where: { id },
          data: { pendentePainel: false },
        })
      }
      await audit(
        req.empresaId!,
        req.user!.id,
        'responder',
        `${id}|${conv.telefone}|${texto.slice(0, 400)}`,
      )
      return {
        ok: true,
        blocked24h: Boolean(result.blocked24h),
        message:
          result.blocked24h
            ? 'Janela de 24h fechada. Mensagem registrada no painel; use template na Fase 2.'
            : 'Enviado',
      }
    } catch (e) {
      req.log.error(e, 'responder conversa')
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao enviar no WhatsApp',
      })
    }
  })

  app.delete('/api/mensagens/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const q = req.query as { scope?: string }
    const scope = q.scope === 'wa' ? 'wa' : 'painel'
    const row = await prisma.mensagem.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { id: true, waMessageId: true, direcao: true, apagadaEm: true },
    })
    if (!row) return reply.code(404).send({ error: 'Mensagem não encontrada' })
    if (scope === 'wa') {
      if (row.direcao !== 'out') {
        return reply.code(400).send({ error: 'Apagar no WhatsApp só vale para mensagens enviadas por nós.' })
      }
      try {
        const { deleteBaileysMessage } = await import('../../baileys/manager.js')
        await deleteBaileysMessage(req.empresaId!, row.waMessageId)
      } catch (e) {
        return reply.code(502).send({
          error: e instanceof Error ? e.message : 'Falha ao apagar no WhatsApp',
        })
      }
    } else if (!row.apagadaEm) {
      await prisma.mensagem.update({
        where: { id: row.id },
        data: { apagadaEm: new Date() },
      })
    }
    await audit(req.empresaId!, req.user!.id, 'msg_delete', `${id}|${scope}`)
    return { ok: true }
  })

  app.patch('/api/mensagens/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const { editarMensagemBodySchema, zodErrorMessage } = await import('../schemas/msg-actions.js')
    const parsed = editarMensagemBodySchema.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: zodErrorMessage(parsed.error) })
    const texto = parsed.data.texto
    const row = await prisma.mensagem.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { id: true, waMessageId: true, direcao: true, createdAt: true, tipo: true },
    })
    if (!row) return reply.code(404).send({ error: 'Mensagem não encontrada' })
    if (row.direcao !== 'out') {
      return reply.code(400).send({ error: 'Só é possível editar mensagens enviadas por nós.' })
    }
    const ageMs = Date.now() - new Date(row.createdAt).getTime()
    if (ageMs > 15 * 60 * 1000) {
      return reply.code(400).send({ error: 'Janela de edição esgotada (~15 min).' })
    }
    try {
      const { editBaileysText } = await import('../../baileys/manager.js')
      await editBaileysText(req.empresaId!, row.waMessageId, texto.slice(0, 4000))
    } catch (e) {
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao editar no WhatsApp',
      })
    }
    await audit(req.empresaId!, req.user!.id, 'msg_edit', id)
    return { ok: true }
  })

  app.post('/api/mensagens/:id/reagir', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const { reagirBodySchema, zodErrorMessage } = await import('../schemas/msg-actions.js')
    const parsed = reagirBodySchema.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: zodErrorMessage(parsed.error) })
    const emoji = parsed.data.emoji.slice(0, 16)
    const row = await prisma.mensagem.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { id: true, waMessageId: true, payloadJson: true },
    })
    if (!row) return reply.code(404).send({ error: 'Mensagem não encontrada' })
    const { parseReactions, mergeReaction, setReactions } = await import('../../msg-extra.js')
    const mine = parseReactions(row.payloadJson).find((r) => r.fromMe)
    const nextEmoji = mine?.emoji === emoji ? '' : emoji
    try {
      const { reactBaileysMessage } = await import('../../baileys/manager.js')
      await reactBaileysMessage(req.empresaId!, row.waMessageId, nextEmoji)
    } catch (e) {
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao reagir no WhatsApp',
      })
    }
    const nextPayload = nextEmoji
      ? mergeReaction(
          // remove previous fromMe first
          setReactions(
            row.payloadJson,
            parseReactions(row.payloadJson).filter((r) => !r.fromMe),
          ),
          { emoji: nextEmoji, fromMe: true },
        )
      : setReactions(
          row.payloadJson,
          parseReactions(row.payloadJson).filter((r) => !r.fromMe),
        )
    await prisma.mensagem.update({ where: { id: row.id }, data: { payloadJson: nextPayload } })
    return { ok: true, emoji: nextEmoji || null }
  })

  app.post('/api/mensagens/:id/encaminhar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const { encaminharBodySchema, zodErrorMessage } = await import('../schemas/msg-actions.js')
    const parsed = encaminharBodySchema.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: zodErrorMessage(parsed.error) })
    const destIds = [...new Set(parsed.data.conversaIds)].slice(0, 5)
    const row = await prisma.mensagem.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: {
        id: true,
        waMessageId: true,
        tipo: true,
        texto: true,
        payloadJson: true,
        apagadaEm: true,
      },
    })
    if (!row) return reply.code(404).send({ error: 'Mensagem não encontrada' })
    if (row.apagadaEm) return reply.code(400).send({ error: 'Não dá para encaminhar mensagem apagada' })
    const dests = await prisma.conversas.findMany({
      where: { id: { in: destIds }, empresaId: req.empresaId! },
      select: { id: true, telefone: true },
    })
    if (!dests.length) return reply.code(404).send({ error: 'Destino não encontrado' })
    const { forwardBaileysStoredMessage } = await import('../../baileys/manager.js')
    const results: { conversaId: string; ok: boolean; error?: string }[] = []
    for (const d of dests) {
      try {
        await forwardBaileysStoredMessage(
          req.empresaId!,
          {
            waMessageId: row.waMessageId,
            tipo: row.tipo,
            texto: row.texto,
            payloadJson: row.payloadJson,
          },
          d.telefone,
        )
        results.push({ conversaId: d.id, ok: true })
      } catch (e) {
        results.push({
          conversaId: d.id,
          ok: false,
          error: e instanceof Error ? e.message : 'Falha',
        })
      }
    }
    await audit(req.empresaId!, req.user!.id, 'msg_forward', `${id}|${destIds.join(',')}`)
    return { ok: results.some((r) => r.ok), results }
  })

  app.post('/api/mensagens/acoes', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { mensagensAcoesBodySchema, zodErrorMessage } = await import('../schemas/msg-actions.js')
    const parsed = mensagensAcoesBodySchema.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: zodErrorMessage(parsed.error) })
    const ids = [...new Set(parsed.data.ids)].slice(0, 50)
    const action = parsed.data.action
    if (action === 'delete_painel' || action === 'delete_wa') {
      const scope = action === 'delete_wa' ? 'wa' : 'painel'
      const rows = await prisma.mensagem.findMany({
        where: { id: { in: ids }, empresaId: req.empresaId! },
        select: { id: true, waMessageId: true, direcao: true },
      })
      let ok = 0
      for (const row of rows) {
        try {
          if (scope === 'wa') {
            if (row.direcao !== 'out') continue
            const { deleteBaileysMessage } = await import('../../baileys/manager.js')
            await deleteBaileysMessage(req.empresaId!, row.waMessageId)
          } else {
            await prisma.mensagem.update({
              where: { id: row.id },
              data: { apagadaEm: new Date() },
            })
          }
          ok += 1
        } catch {
          /* skip */
        }
      }
      return { ok, total: rows.length }
    }
    return reply.code(400).send({ error: 'Ação inválida' })
  })

  app.get('/api/mensagens/:id/media', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const row = await prisma.mensagem.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { payloadJson: true, tipo: true, texto: true },
    })
    if (!row) return reply.code(404).send({ error: 'Mensagem não encontrada' })
    const { parseMsgMedia, readMsgMedia } = await import('../../msg-media.js')
    const meta = parseMsgMedia(row.payloadJson)
    if (!meta) return reply.code(404).send({ error: 'Sem mídia nesta mensagem' })
    const buf = readMsgMedia(req.empresaId!, meta.file)
    if (!buf) return reply.code(404).send({ error: 'Arquivo não encontrado' })
    const nome = meta.nome || row.texto || meta.file
    return reply
      .type(meta.mime)
      .header('Cache-Control', 'private, max-age=3600')
      .header('Content-Disposition', `inline; filename="${nome.replace(/"/g, '')}"`)
      .send(buf)
  })

  app.post('/api/mensagens/:id/rebaixar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const row = await prisma.mensagem.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { id: true },
    })
    if (!row) return reply.code(404).send({ error: 'Mensagem não encontrada' })
    const { retryMessageMedia } = await import('../../baileys/manager.js')
    const ok = await retryMessageMedia(req.empresaId!, id)
    if (!ok) {
      return reply.code(502).send({
        ok: false,
        error: 'Não foi possível baixar. Peça para enviarem de novo se o botão continuar falhando.',
      })
    }
    return { ok: true }
  })
}
