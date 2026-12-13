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

export function registrarRotasBlocos(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  app.get('/api/blocos', { preHandler: [requireEmpresa] }, async (req) => {
    // Garante blocos padrão faltantes (ex.: resposta_midia) sem sobrescrever os editados
    const { ensureDefaultBlocos } = await import('../../default-blocos.js')
    await ensureDefaultBlocos(req.empresaId!)
    return prisma.blocoAutomacao.findMany({
      where: { empresaId: req.empresaId! },
      orderBy: [{ fase: 'asc' }, { ordem: 'asc' }],
    })
  })

  app.post('/api/blocos/instalar-padrao', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { ensureDefaultBlocos } = await import('../../default-blocos.js')
    const result = await ensureDefaultBlocos(req.empresaId!)
    const blocos = await prisma.blocoAutomacao.findMany({
      where: { empresaId: req.empresaId! },
      orderBy: [{ fase: 'asc' }, { ordem: 'asc' }],
    })
    return { ok: true, ...result, blocos }
  })

  app.post('/api/blocos', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const body = req.body as {
      fase?: string
      chave?: string
      titulo?: string
      tipo?: string
      body?: string
      ativo?: boolean
    }
    const fasesOk = new Set(['inicio', 'intermediacao', 'opcoes', 'finalizacao'])
    if (!body.fase || !fasesOk.has(body.fase)) {
      return reply.code(400).send({ error: 'fase inválida' })
    }
    const { slugifyChave } = await import('../../default-blocos.js')
    const rawKey = (body.chave || body.titulo || '').trim()
    let chave = slugifyChave(rawKey)
    if (!chave) return reply.code(400).send({ error: 'Informe título ou chave do bloco' })
    const texto = (body.body ?? '').trim() || '…'
    const tipo = body.tipo === 'list' || body.tipo === 'button' ? body.tipo : 'text'

    const taken = await prisma.blocoAutomacao.findUnique({
      where: {
        empresaId_fase_chave: { empresaId: req.empresaId!, fase: body.fase, chave },
      },
    })
    if (taken) {
      chave = `${chave}_${Date.now().toString(36).slice(-4)}`
    }

    const max = await prisma.blocoAutomacao.aggregate({
      where: { empresaId: req.empresaId!, fase: body.fase },
      _max: { ordem: true },
    })

    const payloadJson =
      tipo === 'text'
        ? JSON.stringify({ type: 'text', text: { body: texto }, anexos: [] })
        : JSON.stringify({
            type: 'interactive',
            interactive: {
              type: tipo === 'button' ? 'button' : 'list',
              body: { text: texto },
              action:
                tipo === 'button'
                  ? { buttons: [{ type: 'reply', reply: { id: 'opt_1', title: 'Opção 1' } }] }
                  : {
                      button: 'Ver opções',
                      sections: [{ title: 'Opções', rows: [{ id: 'opt_1', title: 'Opção 1' }] }],
                    },
            },
            anexos: [],
          })

    const created = await prisma.blocoAutomacao.create({
      data: {
        empresaId: req.empresaId!,
        fase: body.fase,
        chave,
        tipo,
        payloadJson,
        ordem: (max._max.ordem ?? -1) + 1,
        ativo: body.ativo !== false,
      },
    })
    invalidateBlockCache(req.empresaId!)
    return created
  })

  app.put('/api/blocos/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const body = req.body as Partial<{ payloadJson: string; ativo: boolean; ordem: number }>
    const row = await prisma.blocoAutomacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Bloco não encontrado' })
    const updated = await prisma.blocoAutomacao.update({ where: { id }, data: body })
    invalidateBlockCache(req.empresaId!)
    return updated
  })

  app.delete('/api/blocos/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const row = await prisma.blocoAutomacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Bloco não encontrado' })
    const { clearBlocoAnexosDir } = await import('../../bloco-anexos.js')
    clearBlocoAnexosDir(req.empresaId!, id)
    await prisma.blocoAutomacao.delete({ where: { id } })
    invalidateBlockCache(req.empresaId!)
    return { ok: true }
  })

  app.post('/api/blocos/:id/anexos', {
    preHandler: [requireEmpresa],
    bodyLimit: 16 * 1024 * 1024,
  }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const body = req.body as { nome?: string; mime?: string; dataBase64?: string }
    if (!body.nome || !body.mime || !body.dataBase64) {
      return reply.code(400).send({ error: 'nome, mime e dataBase64 obrigatórios' })
    }
    const row = await prisma.blocoAutomacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Bloco não encontrado' })
    const { parseAnexos, withAnexos, saveAnexoFile } = await import('../../bloco-anexos.js')
    try {
      const anexo = saveAnexoFile(req.empresaId!, id, body.nome, body.mime, body.dataBase64)
      const anexos = [...parseAnexos(row.payloadJson), anexo]
      const updated = await prisma.blocoAutomacao.update({
        where: { id },
        data: { payloadJson: withAnexos(row.payloadJson, anexos) },
      })
      invalidateBlockCache(req.empresaId!)
      return { ok: true, anexo, bloco: updated }
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Falha no anexo' })
    }
  })

  app.delete('/api/blocos/:id/anexos/:anexoId', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id, anexoId } = req.params as { id: string; anexoId: string }
    const row = await prisma.blocoAutomacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Bloco não encontrado' })
    const { parseAnexos, withAnexos, deleteAnexoFile } = await import('../../bloco-anexos.js')
    const anexos = parseAnexos(row.payloadJson)
    const alvo = anexos.find((a) => a.id === anexoId)
    if (!alvo) return reply.code(404).send({ error: 'Anexo não encontrado' })
    deleteAnexoFile(req.empresaId!, id, alvo.file)
    const next = anexos.filter((a) => a.id !== anexoId)
    const updated = await prisma.blocoAutomacao.update({
      where: { id },
      data: { payloadJson: withAnexos(row.payloadJson, next) },
    })
    invalidateBlockCache(req.empresaId!)
    return { ok: true, bloco: updated }
  })

  app.get('/api/blocos/:id/anexos/:anexoId/file', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id, anexoId } = req.params as { id: string; anexoId: string }
    const row = await prisma.blocoAutomacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Bloco não encontrado' })
    const { parseAnexos, readAnexoFile } = await import('../../bloco-anexos.js')
    const anexo = parseAnexos(row.payloadJson).find((a) => a.id === anexoId)
    if (!anexo) return reply.code(404).send({ error: 'Anexo não encontrado' })
    const buf = readAnexoFile(req.empresaId!, id, anexo.file)
    if (!buf) return reply.code(404).send({ error: 'Arquivo ausente' })
    return reply.type(anexo.mime).header('Content-Disposition', `inline; filename="${anexo.nome}"`).send(buf)
  })

  // —— SSE tempo real ——
}
