import type { FastifyInstance } from 'fastify'
import { prisma } from '../db.js'
import { invalidateTenantCache } from '../tenant-cache.js'
import { invalidateBlockCache } from '../blocks.js'
import { sendText } from '../wa-ui.js'
import { tenantByPhoneNumberId } from '../tenant-cache.js'
import { sendFromPanel } from '../whatsapp-client.js'
import { emptyOrderCtx } from '../order-context.js'
import { hashPassword, requireAuth, requireEmpresa, registerAuthRoutes, verifyPassword } from './auth-plugin.js'
import {
  getPresence,
  inboxCutoffDate,
  setWaBlock,
  subscribePresence,
  voidFetchMissingFotos,
} from '../baileys/manager.js'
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
} from '../peer-identity.js'
import { parseTags } from '../conversa-preview.js'
import { audit, publishEmpresa, subscribeSse } from '../events.js'
import { addDays, normalizeBase, resolveBilling, type SituacaoBase } from '../billing.js'
import { env } from '../config.js'
import { clienteFotoUrl, hasClienteFoto, readClienteFoto } from '../cliente-foto.js'
import { readUsuarioFoto, usuarioFotoUrl } from '../usuario-foto.js'
import { aprendizado } from '../aprendizado/instancia.js'
import { registrarRotasAprendizado } from '../aprendizado/routes.js'

const STATUS_MSG_DEFAULT: Record<string, string> = {
  novo: 'Recebemos seu pedido e já vamos preparar!',
  preparo: 'Seu pedido entrou em preparo.',
  saiu: 'Seu pedido saiu para entrega!',
  pronto: 'Seu pedido está pronto para retirada!',
  entregue: 'Pedido entregue. Bom apetite!',
  cancelado: 'Seu pedido foi cancelado. Qualquer dúvida, digite *atendente*.',
}

/** Lê textos custom em textosJson.pedidoStatusMsgs; senão o default. */
function resolveStatusMsg(textosJson: string | null | undefined, status: string): string | null {
  if (!STATUS_MSG_DEFAULT[status]) return null
  try {
    const t = JSON.parse(textosJson || '{}') as { pedidoStatusMsgs?: Record<string, unknown> }
    const custom = t.pedidoStatusMsgs?.[status]
    if (typeof custom === 'string' && custom.trim()) return custom.trim().slice(0, 500)
  } catch {
    /* ignore */
  }
  return STATUS_MSG_DEFAULT[status]!
}

const MSG_ENCERRAR_DEFAULT =
  'Atendimento encerrado. O assistente automático voltou. Digite *menu*.'

function resolveMsgEncerrar(textosJson: string | null | undefined): string {
  try {
    const t = JSON.parse(textosJson || '{}') as { msgEncerrarAtendimento?: unknown }
    const v =
      typeof t.msgEncerrarAtendimento === 'string' ? t.msgEncerrarAtendimento.trim() : ''
    return (v || MSG_ENCERRAR_DEFAULT).slice(0, 500)
  } catch {
    return MSG_ENCERRAR_DEFAULT
  }
}

function formatPhoneBr(raw: string) {
  const d = raw.replace(/\D/g, '')
  if (isLikelyLid(d)) return 'Aguardando número…'
  if (d.length === 13 && d.startsWith('55')) {
    return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`
  }
  if (d.length === 12 && d.startsWith('55')) {
    return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`
  }
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  return raw
}

function enrichConversa<T extends {
  empresaId: string
  telefone: string
  ultimaMsgClienteAt: Date | null
  tagsJson?: string
  naoLidas?: number
  ultimaPreview?: string | null
  ultimaPreviewAt?: Date | null
  ultimaPreviewDir?: string | null
  ultimaPreviewStatus?: string | null
  atendenteId?: string | null
  atendente?: { id: string; nome: string } | null
  cliente: {
    id: string
    nome: string | null
    telefone: string
    bloqueado: boolean
    waLid?: string | null
    empresaNome?: string | null
    tipoContato?: string
    salvo?: boolean
    fotoUrl?: string | null
  }
}>(c: T) {
  const lastCliente = c.ultimaMsgClienteAt?.getTime() ?? 0
  const janela24hAberta = lastCliente > 0 && Date.now() - lastCliente < 24 * 60 * 60 * 1000
  const presence = getPresence(c.empresaId, c.telefone)
  const recentMs = 2 * 60 * 1000
  const composing = Boolean(presence?.composing)
  const online =
    presence?.online === true ||
    (presence == null && lastCliente > 0 && Date.now() - lastCliente < recentMs)
  const lastSeenAt = presence?.lastSeenAt ?? (lastCliente || null)
  let statusTexto = 'offline'
  if (c.cliente.bloqueado) statusTexto = 'bloqueado'
  else if (composing) statusTexto = 'digitando…'
  else if (online) statusTexto = 'online'
  else if (lastSeenAt) {
    const ago = Date.now() - lastSeenAt
    if (ago < 60_000) statusTexto = 'visto agora'
    else if (ago < 3_600_000) statusTexto = `visto há ${Math.floor(ago / 60_000)} min`
    else statusTexto = `visto ${new Date(lastSeenAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
  }
  const lidOnly = isLikelyLid(c.telefone)
  const isWaOficial = isWhatsAppOficial(c.telefone, c.cliente.nome)
  const isCanal = isCanalTipo(c.cliente.tipoContato)
  const isGrupo = isGrupoTipo(c.cliente.tipoContato)
  if (!isCanal && !isGrupo && !isWaOficial) subscribePresence(c.empresaId, c.telefone)
  const nomeDb = isUsefulWaName(c.cliente.nome) ? c.cliente.nome!.trim() : ''
  const nomeCache =
    nomeDb ||
    recallContactName(c.empresaId, c.telefone) ||
    recallContactName(c.empresaId, c.cliente.waLid || '') ||
    ''
  if (!nomeDb && isUsefulWaName(nomeCache)) {
    void applyPeerNome(c.empresaId, {
      nome: nomeCache,
      telefone: c.telefone,
      waLid: c.cliente.waLid,
    })
  }
  const fotoCliente = hasClienteFoto(c.empresaId, c.cliente.id)
    ? clienteFotoUrl(c.cliente.id)
    : c.cliente.fotoUrl ?? null
  return {
    ...c,
    tags: parseTags(c.tagsJson),
    janela24hAberta,
    online: isCanal || isGrupo || isWaOficial ? false : online,
    composing: isCanal || isGrupo || isWaOficial ? false : composing,
    lastSeenAt: isCanal || isGrupo || isWaOficial ? null : lastSeenAt,
    statusTexto: isWaOficial
      ? WHATSAPP_OFICIAL_SUBTITULO
      : isCanal
        ? 'canal'
        : isGrupo
          ? 'grupo'
          : statusTexto,
    nomeExibicao: isWaOficial
      ? 'WhatsApp'
      : (isUsefulWaName(nomeCache) ? nomeCache : '') ||
        (isCanal ? 'Canal' : isGrupo ? 'Grupo' : lidOnly ? 'Contato WhatsApp' : formatPhoneBr(c.telefone)),
    telefoneFmt: isWaOficial ? WHATSAPP_OFICIAL_SUBTITULO : formatPhoneBr(c.telefone),
    isLid: isWaOficial ? false : lidOnly,
    isCanal,
    isGrupo,
    isWhatsAppOficial: isWaOficial,
    waLid: c.cliente.waLid ?? (lidOnly ? c.telefone : null),
    empresaNome: c.cliente.empresaNome ?? null,
    tipoContato: c.cliente.tipoContato ?? 'humano',
    salvo: Boolean(c.cliente.salvo),
    bloqueado: c.cliente.bloqueado,
    fotoUrl: isWaOficial ? WHATSAPP_OFICIAL_FOTO : fotoCliente,
    atendenteNome: c.atendente?.nome ?? null,
    fixada: Boolean((c as { fixada?: boolean }).fixada),
    prioridade: false as boolean,
  }
}

function isEncerrarSystemPreview(preview: string | null | undefined) {
  return /^Atendimento encerrado\./i.test((preview || '').trim())
}

/** Preview de sync incompleto / sem conteúdo real de chat. */
function isPlaceholderPreview(preview: string | null | undefined) {
  const p = (preview || '').trim()
  if (!p) return true
  if (isEncerrarSystemPreview(p)) return true
  // baileys history sem corpo: "[text]", "[image]", etc.
  if (/^\[[a-z]+\]$/i.test(p)) return true
  return false
}

/** DM fantasmas: stub de sync / co-participante de grupo sem chat 1:1 real. */
function isGhostDmRow(c: {
  telefone: string
  ultimaMsgClienteAt: Date | null
  atendimentoHumano: boolean
  pendentePainel: boolean
  naoLidas: number
  fixada?: boolean
  ultimaPreview?: string | null
  cliente: { tipoContato?: string | null; salvo?: boolean; nome?: string | null }
}) {
  if (isCanalTipo(c.cliente.tipoContato) || isGrupoTipo(c.cliente.tipoContato)) return false
  if (isWhatsAppOficial(c.telefone, c.cliente.nome)) return false
  if (c.cliente.salvo || c.fixada) return false
  if (c.atendimentoHumano || c.pendentePainel || c.naoLidas > 0) return false
  if (c.ultimaMsgClienteAt) return false
  if (isLikelyLid(c.telefone)) return true
  return isPlaceholderPreview(c.ultimaPreview)
}

/**
 * Aba Conversas — DM sem chat real some (agenda/pessoal do aparelho não entra).
 * Fica: salvo, fila ativa, ou cliente já mandou msg. Grupos/canais passam.
 */
function isOrphanAgendaDm(c: {
  telefone: string
  ultimaMsgClienteAt: Date | null
  atendimentoHumano: boolean
  pendentePainel: boolean
  naoLidas: number
  fixada?: boolean
  cliente: { tipoContato?: string | null; salvo?: boolean; nome?: string | null }
}) {
  if (isCanalTipo(c.cliente.tipoContato) || isGrupoTipo(c.cliente.tipoContato)) return false
  if (isWhatsAppOficial(c.telefone, c.cliente.nome)) return false
  if (c.cliente.salvo || c.fixada) return false
  if (c.atendimentoHumano || c.pendentePainel || c.naoLidas > 0) return false
  if (c.ultimaMsgClienteAt) return false
  return true
}

async function encerrarConversa(empresaId: string, id: string, aviso = true) {
  const conv = await prisma.conversas.findFirst({
    where: { id, empresaId },
    include: { cliente: { select: { tipoContato: true, salvo: true } } },
  })
  if (!conv) return null
  const ghost = isGhostDmRow(conv)
  const updated = await prisma.conversas.update({
    where: { id },
    data: {
      atendimentoHumano: false,
      estado: 'idle',
      pendentePainel: false,
      // fantasma: esconde; conversa real: mantém na inbox
      escondidaPainel: ghost,
      atendenteId: null,
      naoLidas: 0,
      contextoJson: JSON.stringify(emptyOrderCtx()),
    },
  })
  // não manda aviso pra stub de grupo / quem nunca falou 1:1
  if (aviso && !ghost && conv.ultimaMsgClienteAt) {
    const [conta, cfg] = await Promise.all([
      prisma.whatsappConta.findUnique({ where: { empresaId } }),
      prisma.configuracao.findUnique({
        where: { empresaId },
        select: { textosJson: true },
      }),
    ])
    if (conta) {
      const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
      if (tenant) {
        try {
          await sendFromPanel(tenant, conv.telefone, resolveMsgEncerrar(cfg?.textosJson))
        } catch {
          /* ignore */
        }
      }
    }
  }
  return updated
}

export async function registerPanelRoutes(app: FastifyInstance) {
  registrarRotasAprendizado(app, {
    prisma,
    aprendizado,
    preHandler: [requireEmpresa],
    getEmpresaId: (req) => req.empresaId,
  })
  aprendizado.iniciarAgendador()

  await registerAuthRoutes(app)

  app.get('/api/empresas', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') {
      if (!req.user!.empresaId) return []
      const e = await prisma.empresa.findUnique({ where: { id: req.user!.empresaId } })
      return e ? [e] : []
    }
    const list = await prisma.empresa.findMany({ orderBy: { nome: 'asc' } })
    const enriched = await Promise.all(
      list.map(async (e) => {
        const [usuarios, conversas, wa, users] = await Promise.all([
          prisma.usuarioPainel.count({ where: { empresaId: e.id } }),
          prisma.conversas.count({
            where: {
              empresaId: e.id,
              OR: [{ atendimentoHumano: true }, { pendentePainel: true }, { naoLidas: { gt: 0 } }],
            },
          }),
          prisma.whatsappConta.findUnique({ where: { empresaId: e.id } }),
          prisma.usuarioPainel.findMany({
            where: { empresaId: e.id, perfil: { in: ['dono', 'atendente'] } },
            orderBy: { createdAt: 'asc' },
            take: 5,
            select: { id: true, nome: true, perfil: true, fotoFile: true },
          }),
        ])
        const dono = users.find((u) => u.perfil === 'dono') ?? users[0] ?? null
        const { getLinkStatus } = await import('../baileys/manager.js')
        const link = getLinkStatus(e.id)
        return {
          ...e,
          usuarios,
          conversasAbertas: conversas,
          waStatus: link.status,
          waPhone: link.phoneE164 || wa?.wabaId || null,
          usuario: dono
            ? {
                id: dono.id,
                nome: dono.nome,
                hasFoto: Boolean(dono.fotoFile),
                fotoUrl: dono.fotoFile ? usuarioFotoUrl(dono.id) : null,
              }
            : null,
        }
      }),
    )
    return enriched
  })

  // Soft-toggle: nunca apaga automações, clientes, pedidos, catálogo etc.
  app.patch('/api/empresas/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') return reply.code(403).send({ error: 'Só super_admin' })
    const { id } = req.params as { id: string }
    const body = req.body as { ativa?: boolean; plano?: string; nome?: string }
    const row = await prisma.empresa.findUnique({ where: { id } })
    if (!row) return reply.code(404).send({ error: 'Empresa não encontrada' })
    const updated = await prisma.empresa.update({
      where: { id },
      data: {
        ...(typeof body.ativa === 'boolean' ? { ativa: body.ativa } : {}),
        ...(body.plano ? { plano: body.plano } : {}),
        ...(body.nome ? { nome: body.nome } : {}),
      },
    })
    if (typeof body.ativa === 'boolean') invalidateTenantCache()
    return updated
  })

  app.get('/api/clientes', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') return reply.code(403).send({ error: 'Só super_admin' })
    const list = await prisma.empresa.findMany({
      orderBy: { nome: 'asc' },
      include: {
        usuarios: {
          where: { perfil: { in: ['dono', 'atendente'] } },
          orderBy: { createdAt: 'asc' },
          take: 5,
          select: { id: true, nome: true, email: true, perfil: true, fotoFile: true },
        },
      },
    })
    return list.map((e) => {
      const billing = resolveBilling(e)
      const dono = e.usuarios.find((u) => u.perfil === 'dono') ?? e.usuarios[0] ?? null
      return {
        id: e.id,
        nome: e.nome,
        slug: e.slug,
        ativa: e.ativa,
        fotoUrl: e.fotoUrl,
        telefone: e.telefone,
        idade: e.idade,
        meioPagamento: e.meioPagamento,
        adesaoEm: e.adesaoEm ?? e.createdAt,
        situacaoBase: billing.situacaoBase,
        situacao: billing.situacao,
        podeComunicar: billing.podeComunicar,
        motivoBloqueio: billing.motivoBloqueio,
        cicloDiaIni: e.cicloDiaIni,
        cicloDiaFim: e.cicloDiaFim,
        pagoAte: e.pagoAte,
        trialFim: billing.trialFim,
        disponivelDe: e.disponivelDe,
        disponivelAte: e.disponivelAte,
        usuario: dono
          ? {
              id: dono.id,
              nome: dono.nome,
              email: dono.email,
              perfil: dono.perfil,
              hasFoto: Boolean(dono.fotoFile),
              fotoUrl: dono.fotoFile ? usuarioFotoUrl(dono.id) : null,
            }
          : null,
      }
    })
  })

  app.post('/api/clientes', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') return reply.code(403).send({ error: 'Só super_admin' })
    const body = req.body as {
      empresaNome?: string
      slug?: string
      telefone?: string
      idade?: number | null
      fotoUrl?: string | null
      meioPagamento?: string | null
      adesaoEm?: string | null
      situacao?: string
      cicloDiaIni?: number
      cicloDiaFim?: number
      pagoAte?: string | null
      trialFim?: string | null
      disponivelDe?: string | null
      disponivelAte?: string | null
      acesso?: { nome?: string; email?: string; senha?: string }
    }

    const empresaNome = (body.empresaNome ?? '').trim()
    if (!empresaNome) return reply.code(400).send({ error: 'Informe o nome da empresa' })

    const acessoNome = (body.acesso?.nome ?? '').trim()
    const acessoEmail = (body.acesso?.email ?? '').trim().toLowerCase()
    const acessoSenha = body.acesso?.senha ?? ''
    if (!acessoNome) return reply.code(400).send({ error: 'Informe o nome do usuário' })
    if (!acessoEmail || !acessoEmail.includes('@')) {
      return reply.code(400).send({ error: 'E-mail de acesso inválido' })
    }
    if (!acessoSenha || acessoSenha.length < 8) {
      return reply.code(400).send({ error: 'Senha deve ter pelo menos 8 caracteres' })
    }
    const taken = await prisma.usuarioPainel.findUnique({ where: { email: acessoEmail } })
    if (taken) return reply.code(400).send({ error: 'Este e-mail já está em uso' })

    const slugBase = (body.slug || empresaNome)
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
    if (!slugBase) return reply.code(400).send({ error: 'Slug inválido' })

    let slug = slugBase
    for (let i = 0; i < 8; i++) {
      const exists = await prisma.empresa.findUnique({ where: { slug } })
      if (!exists) break
      slug = `${slugBase}-${i + 2}`
    }

    const parseDate = (v: string | null | undefined) => {
      if (v === undefined || v === null || v === '') return null
      const d = new Date(v)
      if (Number.isNaN(d.getTime())) throw new Error('Data inválida')
      return d
    }

    let situacao: SituacaoBase = 'teste'
    if (body.situacao !== undefined) situacao = normalizeBase(body.situacao)

    let cicloDiaIni = body.cicloDiaIni ?? 1
    let cicloDiaFim = body.cicloDiaFim ?? 5
    cicloDiaIni = Math.min(28, Math.max(1, Math.floor(cicloDiaIni)))
    cicloDiaFim = Math.min(28, Math.max(1, Math.floor(cicloDiaFim)))
    if (cicloDiaFim < cicloDiaIni) {
      return reply.code(400).send({ error: 'cicloDiaFim deve ser >= cicloDiaIni' })
    }

    let idade: number | null = null
    if (body.idade !== undefined && body.idade !== null) {
      const n = Math.floor(Number(body.idade))
      if (!Number.isFinite(n) || n < 1 || n > 120) {
        return reply.code(400).send({ error: 'Idade inválida' })
      }
      idade = n
    }

    const meio = (body.meioPagamento || '').trim().toLowerCase() || null
    const meiosOk = new Set(['pix', 'boleto', 'cartao', 'transferencia', 'outro'])
    if (meio && !meiosOk.has(meio)) {
      return reply.code(400).send({ error: 'Meio de pagamento inválido' })
    }

    try {
      const trialDefault = addDays(new Date(), 30)
      const adesaoEm = parseDate(body.adesaoEm) ?? new Date()
      const trialFim = parseDate(body.trialFim) ?? trialDefault
      const pagoAte = parseDate(body.pagoAte) ?? (situacao === 'teste' ? trialFim : null)

      const empresa = await prisma.empresa.create({
        data: {
          nome: empresaNome,
          slug,
          situacao,
          fotoUrl: body.fotoUrl?.trim() || null,
          telefone: (body.telefone || '').trim() || null,
          idade,
          meioPagamento: meio,
          adesaoEm,
          cicloDiaIni,
          cicloDiaFim,
          pagoAte,
          trialFim,
          disponivelDe: parseDate(body.disponivelDe),
          disponivelAte: parseDate(body.disponivelAte),
          config: {
            create: {
              enderecoTexto: '',
              siteCardapioUrl: '',
              chavePix: '',
              horariosJson: JSON.stringify({
                seg: [['18:00', '23:00']],
                ter: [],
                qua: [['18:00', '23:00']],
                qui: [['18:00', '23:00']],
                sex: [['18:00', '23:00']],
                sab: [['18:00', '23:00']],
                dom: [['18:00', '23:00']],
              }),
            },
          },
          whatsapp: {
            create: {
              phoneNumberId: `pending-${Date.now()}`,
              accessToken: '',
              appSecret: '',
              verifyToken: `verify-${slug}-${Date.now()}`,
              wabaId: '',
            },
          },
          usuarios: {
            create: {
              nome: acessoNome,
              email: acessoEmail,
              senhaHash: hashPassword(acessoSenha),
              perfil: 'dono',
            },
          },
        },
        include: {
          usuarios: {
            where: { perfil: 'dono' },
            select: { id: true, nome: true, email: true, perfil: true },
            take: 1,
          },
        },
      })
      invalidateTenantCache()
      const { ensureDefaultBlocos } = await import('../default-blocos.js')
      await ensureDefaultBlocos(empresa.id)
      const billing = resolveBilling(empresa)
      const dono = empresa.usuarios[0] ?? null
      return {
        id: empresa.id,
        nome: empresa.nome,
        slug: empresa.slug,
        ativa: empresa.ativa,
        fotoUrl: empresa.fotoUrl,
        telefone: empresa.telefone,
        idade: empresa.idade,
        meioPagamento: empresa.meioPagamento,
        adesaoEm: empresa.adesaoEm,
        situacaoBase: billing.situacaoBase,
        situacao: billing.situacao,
        podeComunicar: billing.podeComunicar,
        motivoBloqueio: billing.motivoBloqueio,
        cicloDiaIni: empresa.cicloDiaIni,
        cicloDiaFim: empresa.cicloDiaFim,
        pagoAte: empresa.pagoAte,
        trialFim: billing.trialFim,
        disponivelDe: empresa.disponivelDe,
        disponivelAte: empresa.disponivelAte,
        usuario: dono,
      }
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Dados inválidos' })
    }
  })

  app.patch('/api/clientes/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') return reply.code(403).send({ error: 'Só super_admin' })
    const { id } = req.params as { id: string }
    const body = req.body as {
      situacao?: string
      nome?: string
      fotoUrl?: string | null
      telefone?: string | null
      idade?: number | null
      meioPagamento?: string | null
      adesaoEm?: string | null
      cicloDiaIni?: number
      cicloDiaFim?: number
      pagoAte?: string | null
      trialFim?: string | null
      disponivelDe?: string | null
      disponivelAte?: string | null
      acesso?: {
        nome?: string
        email?: string
        senha?: string
      }
    }
    const row = await prisma.empresa.findUnique({ where: { id } })
    if (!row) return reply.code(404).send({ error: 'Cliente não encontrado' })

    const parseDate = (v: string | null | undefined) => {
      if (v === undefined) return undefined
      if (v === null || v === '') return null
      const d = new Date(v)
      if (Number.isNaN(d.getTime())) throw new Error('Data inválida')
      return d
    }

    let situacao: SituacaoBase | undefined
    if (body.situacao !== undefined) {
      situacao = normalizeBase(body.situacao)
    }

    let cicloDiaIni = body.cicloDiaIni
    let cicloDiaFim = body.cicloDiaFim
    if (cicloDiaIni !== undefined) cicloDiaIni = Math.min(28, Math.max(1, Math.floor(cicloDiaIni)))
    if (cicloDiaFim !== undefined) cicloDiaFim = Math.min(28, Math.max(1, Math.floor(cicloDiaFim)))
    if (cicloDiaIni !== undefined && cicloDiaFim !== undefined && cicloDiaFim < cicloDiaIni) {
      return reply.code(400).send({ error: 'cicloDiaFim deve ser >= cicloDiaIni' })
    }

    let idadePatch: number | null | undefined
    if (body.idade !== undefined) {
      if (body.idade === null) idadePatch = null
      else {
        const n = Math.floor(Number(body.idade))
        if (!Number.isFinite(n) || n < 1 || n > 120) {
          return reply.code(400).send({ error: 'Idade inválida' })
        }
        idadePatch = n
      }
    }
    const meioPatch =
      body.meioPagamento === undefined
        ? undefined
        : (body.meioPagamento || '').trim().toLowerCase() || null
    if (meioPatch) {
      const meiosOk = new Set(['pix', 'boleto', 'cartao', 'transferencia', 'outro'])
      if (!meiosOk.has(meioPatch)) {
        return reply.code(400).send({ error: 'Meio de pagamento inválido' })
      }
    }

    try {
      const updated = await prisma.empresa.update({
        where: { id },
        data: {
          ...(body.nome !== undefined ? { nome: body.nome.trim() || row.nome } : {}),
          ...(situacao ? { situacao } : {}),
          ...(body.fotoUrl !== undefined ? { fotoUrl: body.fotoUrl || null } : {}),
          ...(body.telefone !== undefined ? { telefone: (body.telefone || '').trim() || null } : {}),
          ...(idadePatch !== undefined ? { idade: idadePatch } : {}),
          ...(meioPatch !== undefined ? { meioPagamento: meioPatch } : {}),
          ...(body.adesaoEm !== undefined ? { adesaoEm: parseDate(body.adesaoEm) } : {}),
          ...(cicloDiaIni !== undefined ? { cicloDiaIni } : {}),
          ...(cicloDiaFim !== undefined ? { cicloDiaFim } : {}),
          ...(body.pagoAte !== undefined ? { pagoAte: parseDate(body.pagoAte) } : {}),
          ...(body.trialFim !== undefined ? { trialFim: parseDate(body.trialFim) } : {}),
          ...(body.disponivelDe !== undefined ? { disponivelDe: parseDate(body.disponivelDe) } : {}),
          ...(body.disponivelAte !== undefined ? { disponivelAte: parseDate(body.disponivelAte) } : {}),
        },
      })

      let usuario: { id: string; nome: string; email: string; perfil: string } | null = null
      if (body.acesso) {
        const nome = (body.acesso.nome ?? '').trim()
        const email = (body.acesso.email ?? '').trim().toLowerCase()
        const senha = body.acesso.senha ?? ''
        if (!nome) return reply.code(400).send({ error: 'Informe o nome de perfil de acesso' })
        if (!email || !email.includes('@')) return reply.code(400).send({ error: 'E-mail de acesso inválido' })

        const dono = await prisma.usuarioPainel.findFirst({
          where: { empresaId: id, perfil: 'dono' },
          orderBy: { createdAt: 'asc' },
        })

        if (dono) {
          if (email !== dono.email) {
            const taken = await prisma.usuarioPainel.findUnique({ where: { email } })
            if (taken && taken.id !== dono.id) {
              return reply.code(400).send({ error: 'Este e-mail já está em uso' })
            }
          }
          if (senha && senha.length < 8) {
            return reply.code(400).send({ error: 'Senha deve ter pelo menos 8 caracteres' })
          }
          usuario = await prisma.usuarioPainel.update({
            where: { id: dono.id },
            data: {
              nome,
              email,
              ...(senha ? { senhaHash: hashPassword(senha) } : {}),
              perfil: 'dono',
              empresaId: id,
            },
            select: { id: true, nome: true, email: true, perfil: true },
          })
        } else {
          if (!senha || senha.length < 8) {
            return reply.code(400).send({ error: 'Defina uma senha com pelo menos 8 caracteres' })
          }
          const taken = await prisma.usuarioPainel.findUnique({ where: { email } })
          if (taken) return reply.code(400).send({ error: 'Este e-mail já está em uso' })
          usuario = await prisma.usuarioPainel.create({
            data: {
              nome,
              email,
              senhaHash: hashPassword(senha),
              perfil: 'dono',
              empresaId: id,
            },
            select: { id: true, nome: true, email: true, perfil: true },
          })
        }
      } else {
        const dono = await prisma.usuarioPainel.findFirst({
          where: { empresaId: id, perfil: 'dono' },
          select: { id: true, nome: true, email: true, perfil: true },
        })
        usuario = dono
      }

      const billing = resolveBilling(updated)
      return {
        ...updated,
        situacaoEfetiva: billing.situacao,
        podeComunicar: billing.podeComunicar,
        usuario,
      }
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Dados inválidos' })
    }
  })

  app.delete('/api/clientes/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') return reply.code(403).send({ error: 'Só super_admin' })
    const { id } = req.params as { id: string }
    const { senha } = (req.body as { senha?: string }) || {}
    if (!senha || senha.length < 8) {
      return reply.code(400).send({ error: 'Informe a senha do super_admin' })
    }
    const admin = await prisma.usuarioPainel.findUnique({ where: { id: req.user!.id } })
    if (!admin || admin.perfil !== 'super_admin' || !verifyPassword(senha, admin.senhaHash)) {
      // 403 (não 401): senha errada não deve derrubar a sessão do painel
      return reply.code(403).send({ error: 'Senha do super_admin incorreta' })
    }
    const row = await prisma.empresa.findUnique({ where: { id } })
    if (!row) return reply.code(404).send({ error: 'Cliente não encontrado' })

    // limpa fotos de itens antes do cascade
    const itens = await prisma.item.findMany({ where: { empresaId: id }, select: { id: true } })
    if (itens.length) {
      const { clearItemFotos } = await import('../item-foto.js')
      for (const it of itens) clearItemFotos(id, it.id)
    }
    try {
      const { logoutLink } = await import('../baileys/manager.js')
      await logoutLink(id).catch(() => {})
    } catch {
      /* sem sessão WA */
    }
    await prisma.empresa.delete({ where: { id } })
    invalidateTenantCache()
    return { ok: true, id }
  })

  app.post('/api/empresas', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.user!.perfil !== 'super_admin') return reply.code(403).send({ error: 'Só super_admin' })
    const body = req.body as { nome?: string; slug?: string }
    if (!body.nome || !body.slug) return reply.code(400).send({ error: 'nome e slug obrigatórios' })
    const trialFim = addDays(new Date(), 30)
    const empresa = await prisma.empresa.create({
      data: {
        nome: body.nome,
        slug: body.slug.toLowerCase().replace(/\s+/g, '-'),
        situacao: 'teste',
        trialFim,
        pagoAte: trialFim,
        config: {
          create: {
            enderecoTexto: '',
            siteCardapioUrl: '',
            chavePix: '',
            horariosJson: JSON.stringify({
              seg: [['18:00', '23:00']],
              ter: [],
              qua: [['18:00', '23:00']],
              qui: [['18:00', '23:00']],
              sex: [['18:00', '23:00']],
              sab: [['18:00', '23:00']],
              dom: [['18:00', '23:00']],
            }),
          },
        },
        whatsapp: {
          create: {
            phoneNumberId: `pending-${Date.now()}`,
            accessToken: '',
            appSecret: '',
            verifyToken: `verify-${body.slug}-${Date.now()}`,
            wabaId: '',
          },
        },
      },
    })
    invalidateTenantCache()
    const { ensureDefaultBlocos } = await import('../default-blocos.js')
    await ensureDefaultBlocos(empresa.id)
    return empresa
  })

  // —— WhatsApp por QR (Baileys) ——
  app.get('/api/whatsapp', { preHandler: [requireEmpresa] }, async (req) => {
    const { getLinkStatus } = await import('../baileys/manager.js')
    const row = await prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } })
    const link = getLinkStatus(req.empresaId!)
    return {
      modo: 'qr',
      status: link.status,
      qrDataUrl: link.qrDataUrl ?? null,
      phoneE164: link.phoneE164 ?? row?.wabaId ?? null,
      lastError: link.lastError ?? null,
      msgsEnviadasMes: row?.msgsEnviadasMes ?? 0,
      msgsMesRef: row?.msgsMesRef ?? '',
      aviso:
        'Conexão via QR (estilo WhatsApp Web). Amplia clientes, mas não é a API oficial da Meta — use com responsabilidade.',
    }
  })

  app.post('/api/whatsapp/conectar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    try {
      const body = (req.body ?? {}) as { force?: boolean }
      const { startLink, waitForQrOrOpen } = await import('../baileys/manager.js')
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
    const { listWaCommunities } = await import('../baileys/manager.js')
    return listWaCommunities(req.empresaId!)
  })

  app.get('/api/whatsapp/chats/foto', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const jid = String((req.query as { jid?: string }).jid || '').trim()
    if (!jid || jid.length > 120) return reply.code(400).send({ error: 'jid inválido' })
    const { readWaChatFoto, hasWaChatFoto } = await import('../wa-chat-foto.js')
    if (!hasWaChatFoto(req.empresaId!, jid)) {
      const { ensureWaChatFoto } = await import('../baileys/manager.js')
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
    const { logoutLink } = await import('../baileys/manager.js')
    await logoutLink(req.empresaId!)
    return { ok: true, status: 'idle' }
  })

  // —— Config loja ——
  app.get('/api/config', { preHandler: [requireEmpresa] }, async (req) => {
    return prisma.configuracao.findUnique({ where: { empresaId: req.empresaId! } })
  })

  app.put('/api/config', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const body = req.body as Record<string, unknown>
    const allowed = [
      'lojaAberta',
      'lojaPausada',
      'lojaLotada',
      'entregaAtiva',
      'retiradaAtiva',
      'tempoEsperaMin',
      'chavePix',
      'enderecoTexto',
      'siteCardapioUrl',
      'lat',
      'lng',
      'horariosJson',
      'textosJson',
      'msgForaHora',
    ] as const
    const data: Record<string, unknown> = {}
    for (const k of allowed) {
      if (k in body) data[k] = body[k]
    }
    return prisma.configuracao.upsert({
      where: { empresaId: req.empresaId! },
      create: { empresaId: req.empresaId!, ...(data as object) },
      update: data,
    })
  })

  // —— Pedidos kanban ——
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
      const { saveItemFoto } = await import('../item-foto.js')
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
    const { deleteItemFoto } = await import('../item-foto.js')
    deleteItemFoto(req.empresaId!, id, item.fotoFile)
    return prisma.item.update({ where: { id }, data: { fotoFile: null, fotoMime: null } })
  })

  app.get('/api/itens/:id/foto', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const item = await prisma.item.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!item?.fotoFile) return reply.code(404).send({ error: 'Sem foto' })
    const { readItemFoto } = await import('../item-foto.js')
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
    const { clearItemFotos } = await import('../item-foto.js')
    for (const it of itens) clearItemFotos(req.empresaId!, it.id)
    await prisma.categoria.delete({ where: { id } })
    return { ok: true }
  })

  app.delete('/api/itens/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { id } = req.params as { id: string }
    const item = await prisma.item.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!item) return reply.code(404).send({ error: 'Item não encontrado' })
    const { clearItemFotos } = await import('../item-foto.js')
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
    const { clearBlocoAnexosDir } = await import('../bloco-anexos.js')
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
    const { copyAnexosDir } = await import('../bloco-anexos.js')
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
    const { copyAnexosDir } = await import('../bloco-anexos.js')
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
    const { saveAnexoFile } = await import('../bloco-anexos.js')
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
    const { deleteAnexoFile } = await import('../bloco-anexos.js')
    if (body.file) deleteAnexoFile(req.empresaId!, id, body.file)
    return { ok: true, anexoId }
  })

  app.get('/api/automacoes/:id/anexos/:anexoId/file', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id, anexoId } = req.params as { id: string; anexoId: string }
    const q = req.query as { file?: string; mime?: string; nome?: string }
    if (!q.file) return reply.code(400).send({ error: 'file obrigatório' })
    const row = await prisma.automacao.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!row) return reply.code(404).send({ error: 'Automação não encontrada' })
    const { readAnexoFile } = await import('../bloco-anexos.js')
    const buf = readAnexoFile(req.empresaId!, id, q.file)
    if (!buf) return reply.code(404).send({ error: 'Arquivo ausente' })
    const mime = q.mime || 'application/octet-stream'
    const nome = q.nome || anexoId
    return reply.type(mime).header('Content-Disposition', `inline; filename="${nome}"`).send(buf)
  })

  // —— Blocos automação ——
  app.get('/api/blocos', { preHandler: [requireEmpresa] }, async (req) => {
    // Garante blocos padrão faltantes (ex.: resposta_midia) sem sobrescrever os editados
    const { ensureDefaultBlocos } = await import('../default-blocos.js')
    await ensureDefaultBlocos(req.empresaId!)
    return prisma.blocoAutomacao.findMany({
      where: { empresaId: req.empresaId! },
      orderBy: [{ fase: 'asc' }, { ordem: 'asc' }],
    })
  })

  app.post('/api/blocos/instalar-padrao', { preHandler: [requireEmpresa] }, async (req, reply) => {
    if (req.user!.perfil === 'atendente') return reply.code(403).send({ error: 'Sem permissão' })
    const { ensureDefaultBlocos } = await import('../default-blocos.js')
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
    const { slugifyChave } = await import('../default-blocos.js')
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
    const { clearBlocoAnexosDir } = await import('../bloco-anexos.js')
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
    const { parseAnexos, withAnexos, saveAnexoFile } = await import('../bloco-anexos.js')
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
    const { parseAnexos, withAnexos, deleteAnexoFile } = await import('../bloco-anexos.js')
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
    const { parseAnexos, readAnexoFile } = await import('../bloco-anexos.js')
    const anexo = parseAnexos(row.payloadJson).find((a) => a.id === anexoId)
    if (!anexo) return reply.code(404).send({ error: 'Anexo não encontrado' })
    const buf = readAnexoFile(req.empresaId!, id, anexo.file)
    if (!buf) return reply.code(404).send({ error: 'Arquivo ausente' })
    return reply.type(anexo.mime).header('Content-Disposition', `inline; filename="${anexo.nome}"`).send(buf)
  })

  // —— SSE tempo real ——
  app.get('/api/events', { preHandler: [requireEmpresa] }, async (req, reply) => {
    reply.hijack()
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    reply.raw.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`)
    const unsub = subscribeSse(req.empresaId!, reply, req.user?.id)
    const ping = setInterval(() => {
      try {
        reply.raw.write(`event: ping\ndata: {}\n\n`)
      } catch {
        clearInterval(ping)
        unsub()
      }
    }, 25000)
    req.raw.on('close', () => {
      clearInterval(ping)
      unsub()
    })
  })

  // —— Conversas / atendimento humano ——
  /** Recarregar: puxa histórico do WhatsApp Web + reabre conversas ocultas. */
  app.post('/api/conversas/recarregar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const empresaId = req.empresaId!
    try {
      const { pullWhatsAppHistory, backfillPeerNames } = await import('../baileys/manager.js')
      const r = await pullWhatsAppHistory(empresaId)
      const nomes = await backfillPeerNames(empresaId, 5000, { force: true })
      return {
        ok: true,
        restored: r.restored,
        chats: r.chats,
        messages: r.messages,
        needsRescan: r.needsRescan,
        nomesAtualizados: nomes.updated ?? 0,
      }
    } catch (e) {
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao sincronizar WhatsApp',
      })
    }
  })

  app.get('/api/conversas', { preHandler: [requireEmpresa] }, async (req) => {
    const q = req.query as {
      filtro?: string
      q?: string
      tag?: string
      naoLidas?: string
      modo?: string
      tipo?: string
      todas?: string
      escopo?: string
    }
    const soCanais = q.escopo === 'canais'
    const where: Record<string, unknown> = { empresaId: req.empresaId! }
    if (!soCanais) {
      if (q.filtro === 'humano') where.atendimentoHumano = true
      if (q.filtro === 'aguardando') where.pendentePainel = true
      if (q.filtro === 'janela24h' || q.filtro === 'fora') where.alertaJanela24h = true
      if (q.filtro === 'bot') where.atendimentoHumano = false
      if (q.naoLidas === '1') where.naoLidas = { gt: 0 }
      if (q.tag) where.tagsJson = { contains: `"${q.tag}"` }
      if (q.tipo) where.cliente = { tipoContato: q.tipo }
    }

    const and: Record<string, unknown>[] = []
    // só atividade dos últimos ~6 meses (ou fila ativa: humano / pendente / não lidas)
    const cutoff = inboxCutoffDate()
    and.push({
      OR: [
        { ultimaPreviewAt: { gte: cutoff } },
        { ultimaMsgClienteAt: { gte: cutoff } },
        { atendimentoHumano: true },
        { pendentePainel: true },
        { naoLidas: { gt: 0 } },
      ],
    })
    // atendente só vê as próprias + fila sem dono (inbox); canais liberados pra todos da empresa
    if (!soCanais && req.user!.perfil === 'atendente') {
      and.push({
        OR: [{ atendenteId: req.user!.id }, { atendenteId: null }, { pendentePainel: true }],
      })
    }
    const search = (q.q || '').trim()
    if (search) {
      and.push({
        OR: [
          { telefone: { contains: search } },
          { ultimaPreview: { contains: search } },
          { tagsJson: { contains: search } },
          { cliente: { nome: { contains: search } } },
          { cliente: { waLid: { contains: search } } },
          { cliente: { empresaNome: { contains: search } } },
        ],
      })
    }
    if (and.length) where.AND = and

    // restaura só cliente salvo no painel (nome de agenda pessoal NÃO reabre)
    if (!soCanais) {
      const hiddenSalvos = await prisma.conversas.findMany({
        where: {
          empresaId: req.empresaId!,
          escondidaPainel: true,
          cliente: { salvo: true, tipoContato: { notIn: ['grupo', 'canal'] } },
        },
        select: { id: true, telefone: true, cliente: { select: { waLid: true } } },
        take: 1500,
      })
      const pnLids = new Set(
        (
          await prisma.cliente.findMany({
            where: {
              empresaId: req.empresaId!,
              waLid: { not: null },
              tipoContato: { notIn: ['grupo', 'canal'] },
            },
            select: { telefone: true, waLid: true },
            take: 8000,
          })
        )
          .filter((c) => c.waLid && !isLikelyLid(c.telefone))
          .map((c) => c.waLid!),
      )
      const restoreIds = hiddenSalvos
        .filter((h) => {
          if (!isLikelyLid(h.telefone)) return true
          const lid = h.cliente.waLid || h.telefone
          return !pnLids.has(lid)
        })
        .map((h) => h.id)
      if (restoreIds.length) {
        await prisma.conversas.updateMany({
          where: { id: { in: restoreIds } },
          data: { escondidaPainel: false },
        })
      }
    }

    const raw = await prisma.conversas.findMany({
      where: { ...where, escondidaPainel: false },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
      orderBy: [{ fixada: 'desc' }, { ultimaPreviewAt: 'desc' }, { updatedAt: 'desc' }],
      // ponytail: teto p/ o poll de 12s; acima disso, paginar por cursor
      take: 5000,
    })
    // DMs sem msg do cliente: confirma se há inbound no histórico (backfill incompleto)
    const ghostCandidates = raw.filter((c) => isGhostDmRow(c) || isOrphanAgendaDm(c))
    const inboundSet = new Set<string>()
    if (ghostCandidates.length) {
      const phones = [...new Set(ghostCandidates.map((c) => c.telefone))]
      const inbound = await prisma.mensagem.findMany({
        where: { empresaId: req.empresaId!, direcao: 'in', telefone: { in: phones } },
        select: { telefone: true },
        distinct: ['telefone'],
      })
      for (const m of inbound) inboundSet.add(m.telefone)
    }
    // zero msgs no DB com ultimaMsgClienteAt “fantasma” (seed / sync torto)
    const maybeEmpty = raw.filter(
      (c) =>
        !isCanalTipo(c.cliente.tipoContato) &&
        !isGrupoTipo(c.cliente.tipoContato) &&
        !c.cliente.salvo &&
        c.ultimaMsgClienteAt &&
        isPlaceholderPreview(c.ultimaPreview),
    )
    const emptyMsgPhones = new Set<string>()
    if (maybeEmpty.length) {
      const phones = [...new Set(maybeEmpty.map((c) => c.telefone))]
      const withMsg = await prisma.mensagem.findMany({
        where: { empresaId: req.empresaId!, telefone: { in: phones } },
        select: { telefone: true },
        distinct: ['telefone'],
      })
      const hasMsg = new Set(withMsg.map((m) => m.telefone))
      for (const t of phones) if (!hasMsg.has(t)) emptyMsgPhones.add(t)
    }
    // LID + PN do mesmo contato = 2 linhas; fica só o PN e agenda merge
    const pnByLid = new Map<string, string>()
    for (const c of raw) {
      if (isCanalTipo(c.cliente.tipoContato) || isGrupoTipo(c.cliente.tipoContato)) continue
      if (!isLikelyLid(c.telefone) && c.cliente.waLid) pnByLid.set(c.cliente.waLid, c.telefone)
    }
    const lidDupIds: string[] = []
    const lidMergePairs: Array<{ lid: string; pn: string }> = []
    const list = raw.filter((c) => {
      const canal = isCanalTipo(c.cliente.tipoContato)
      if (soCanais) return canal
      if (canal) return false
      if (isLikelyLid(c.telefone)) {
        const lid = c.cliente.waLid || c.telefone
        const pn = pnByLid.get(lid)
        if (pn) {
          lidDupIds.push(c.id)
          lidMergePairs.push({ lid, pn })
          return false
        }
      }
      if (emptyMsgPhones.has(c.telefone)) return false
      // Conversas = grupos + salvo/fila + quem já falou; some agenda pessoal sem chat
      if (isOrphanAgendaDm(c) && !inboundSet.has(c.telefone)) return false
      if (isGhostDmRow(c) && !inboundSet.has(c.telefone)) return false
      return true
    })

    // esconde fantasmas + agenda órfã + LID duplicado do PN
    const hideIds = [
      ...ghostCandidates
        .filter((c) => !inboundSet.has(c.telefone) && !soCanais)
        .map((c) => c.id),
      ...raw.filter((c) => emptyMsgPhones.has(c.telefone)).map((c) => c.id),
      ...lidDupIds,
    ]
    if (hideIds.length) {
      void prisma.conversas
        .updateMany({ where: { id: { in: [...new Set(hideIds)] } }, data: { escondidaPainel: true } })
        .catch(() => null)
    }
    // funde LID→PN em background (mensagens + delete da conversa LID)
    if (lidMergePairs.length) {
      const seen = new Set<string>()
      for (const { lid, pn } of lidMergePairs) {
        const k = `${lid}:${pn}`
        if (seen.has(k)) continue
        seen.add(k)
        void mergePeerIdentity(req.empresaId!, lid, pn).catch(() => null)
      }
    }

    void import('../baileys/manager.js').then(({ voidClassifyPeerKinds }) =>
      voidClassifyPeerKinds(req.empresaId!),
    )

    voidFetchMissingFotos(
      req.empresaId!,
      list.map((c) => ({
        id: c.cliente.id,
        telefone: c.cliente.telefone,
        waLid: c.cliente.waLid,
        fotoUrl: c.cliente.fotoUrl,
        tipoContato: c.cliente.tipoContato,
      })),
    )
    if (soCanais) {
      void import('../baileys/manager.js').then(({ voidEnrichChannels }) =>
        voidEnrichChannels(
          req.empresaId!,
          list.map((c) => ({
            telefone: c.telefone,
            waLid: c.cliente.waLid,
            nome: c.cliente.nome,
            fotoUrl: c.cliente.fotoUrl,
          })),
        ),
      )
    } else {
      // preenche Contato WhatsApp / máscaras — até 5000 por ciclo (throttle interno)
      void import('../baileys/manager.js').then(({ voidBackfillPeerNames }) =>
        voidBackfillPeerNames(req.empresaId!, 5000),
      )
    }

    return list.map((c) => {
      const row = enrichConversa(c)
      row.prioridade = c.atendimentoHumano || c.pendentePainel || c.alertaJanela24h || c.naoLidas > 0
      return row
    })
  })

  app.get('/api/clientes/:id/foto', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const cliente = await prisma.cliente.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { id: true },
    })
    if (!cliente) return reply.code(404).send({ error: 'Cliente não encontrado' })
    const buf = readClienteFoto(req.empresaId!, id)
    if (!buf) return reply.code(404).send({ error: 'Sem foto' })
    return reply
      .header('Cache-Control', 'private, max-age=86400')
      .type('image/jpeg')
      .send(buf)
  })

  /** Membros de um grupo WhatsApp (perfil do grupo). */
  app.get('/api/conversas/:id/membros', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: { select: { tipoContato: true, telefone: true, waLid: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    if (conv.cliente.tipoContato !== 'grupo') {
      return reply.code(400).send({ error: 'Conversa não é um grupo' })
    }
    try {
      const { listGroupMembers } = await import('../baileys/manager.js')
      const groupKey = conv.telefone.includes('@')
        ? conv.telefone
        : conv.cliente.waLid || conv.telefone
      return await listGroupMembers(req.empresaId!, groupKey)
    } catch (e) {
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao listar membros do grupo',
      })
    }
  })

  function grupoKeyFromConv(conv: {
    telefone: string
    cliente: { waLid: string | null }
  }) {
    return conv.telefone.includes('@') ? conv.telefone : conv.cliente.waLid || conv.telefone
  }

  /** Sai do grupo no WhatsApp e esconde no painel. */
  app.post('/api/conversas/:id/sair-grupo', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: { select: { tipoContato: true, waLid: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    if (conv.cliente.tipoContato !== 'grupo') {
      return reply.code(400).send({ error: 'Conversa não é um grupo' })
    }
    try {
      const { leaveWaGroup } = await import('../baileys/manager.js')
      await leaveWaGroup(req.empresaId!, grupoKeyFromConv(conv))
    } catch (e) {
      return reply.code(502).send({
        error: e instanceof Error ? e.message : 'Falha ao sair do grupo',
      })
    }
    await prisma.conversas.update({
      where: { id },
      data: {
        escondidaPainel: true,
        atendimentoHumano: false,
        pendentePainel: false,
        naoLidas: 0,
        atendenteId: null,
      },
    })
    await audit(req.empresaId!, req.user!.id, 'grupo_sair', id)
    return { ok: true }
  })

  /** Sai do grupo (best-effort) e apaga a conversa/mensagens do painel. */
  app.post('/api/conversas/:id/apagar-grupo', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: { select: { tipoContato: true, waLid: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    if (conv.cliente.tipoContato !== 'grupo') {
      return reply.code(400).send({ error: 'Conversa não é um grupo' })
    }
    try {
      const { leaveWaGroup } = await import('../baileys/manager.js')
      await leaveWaGroup(req.empresaId!, grupoKeyFromConv(conv))
    } catch {
      /* já saiu / WA offline — ainda apaga local */
    }
    const tels = messageTelefoneFilter(conv.telefone, conv.cliente.waLid)
    await prisma.mensagem.deleteMany({
      where: { empresaId: req.empresaId!, telefone: { in: tels } },
    })
    await prisma.notaInterna.deleteMany({ where: { conversaId: id } }).catch(() => null)
    await prisma.conversas.delete({ where: { id } })
    await audit(req.empresaId!, req.user!.id, 'grupo_apagar', id)
    return { ok: true }
  })

  app.get('/api/conversas/:id', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    if (
      req.user!.perfil === 'atendente' &&
      conv.atendenteId &&
      conv.atendenteId !== req.user!.id
    ) {
      return reply.code(403).send({ error: 'Conversa de outro atendente' })
    }
    const tels = messageTelefoneFilter(conv.telefone, conv.cliente.waLid)
    const q = req.query as { before?: string }
    let beforeAt: Date | undefined
    if (q.before) {
      const cursor = await prisma.mensagem.findFirst({
        where: { id: q.before, empresaId: req.empresaId! },
        select: { createdAt: true },
      })
      beforeAt = cursor?.createdAt
    }
    const page = await prisma.mensagem.findMany({
      where: {
        empresaId: req.empresaId!,
        telefone: { in: tels },
        ...(beforeAt ? { createdAt: { lt: beforeAt } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 300,
    })
    const mensagens = page.reverse()
    const { parseMsgMedia, parseMsgSender, msgMediaUrl } = await import('../msg-media.js')
    const isGrupoMsg = isGrupoTipo(conv.cliente.tipoContato)
    const isCanalMsg = isCanalTipo(conv.cliente.tipoContato)
    // promo/texto com link sem foto: tenta og:image em background
    void import('../baileys/manager.js').then(({ voidBackfillTextImages, voidBackfillMissingSenders }) => {
      voidBackfillTextImages(
        req.empresaId!,
        mensagens.map((m) => ({
          id: m.id,
          texto: m.texto,
          payloadJson: m.payloadJson,
          tipo: m.tipo,
        })),
      )
      if (isGrupoMsg || isCanalMsg) {
        voidBackfillMissingSenders(
          req.empresaId!,
          conv.cliente.waLid || conv.telefone,
          mensagens.map((m) => ({
            id: m.id,
            waMessageId: m.waMessageId,
            payloadJson: m.payloadJson,
            direcao: m.direcao,
          })),
        )
      }
    })
    const dmFallbackNome =
      !isGrupoMsg && !isCanalMsg ? (conv.cliente.nome || '').trim() || null : null
    const dmFallbackTel =
      !isGrupoMsg && !isCanalMsg ? String(conv.telefone || '').replace(/\D/g, '') || null : null
    const { peekSenderFromStore } = await import('../baileys/manager.js')
    const mensagensDto = mensagens.map((m) => {
      const media = parseMsgMedia(m.payloadJson)
      const sender =
        parseMsgSender(m.payloadJson) ||
        (m.direcao === 'in' ? peekSenderFromStore(req.empresaId!, m.waMessageId) : null)
      const inbound = m.direcao === 'in'
      return {
        ...m,
        mediaUrl: media ? msgMediaUrl(m.id) : null,
        mediaMime: media?.mime ?? null,
        mediaNome: media?.nome ?? null,
        // padrão WA: nome+nº; nunca devolve LID como se fosse celular
        remetenteNome: sender?.nome || (inbound ? dmFallbackNome : null),
        remetenteTelefone: (() => {
          const t = sender?.telefone || (inbound ? dmFallbackTel : null) || ''
          const d = String(t).replace(/\D/g, '')
          if (!d || isLikelyLid(d)) return null
          return d
        })(),
      }
    })
    const notas = await prisma.notaInterna.findMany({
      where: { conversaId: id },
      include: { autor: { select: { id: true, nome: true } } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    })
    // marcar lidas ao abrir
    if (conv.naoLidas > 0) {
      await prisma.conversas.update({ where: { id }, data: { naoLidas: 0 } })
    }
    return {
      conversa: enrichConversa({ ...conv, naoLidas: 0 }),
      mensagens: mensagensDto,
      hasMore: page.length === 300,
      notas: notas.map((n) => ({
        id: n.id,
        texto: n.texto,
        createdAt: n.createdAt,
        autorNome: n.autor.nome,
        autorId: n.autorId,
      })),
    }
  })

  app.post('/api/contatos', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const body = req.body as {
      nome?: string
      empresaNome?: string
      tipoContato?: string
      telefone?: string
    }
    const telefone = (body.telefone ?? '').replace(/\D/g, '')
    const nome = (body.nome ?? '').trim()
    if (!telefone || telefone.length < 10) {
      return reply.code(400).send({ error: 'Informe um número de celular válido' })
    }
    if (!nome) return reply.code(400).send({ error: 'Nome obrigatório' })
    if (isLikelyLid(telefone)) {
      return reply.code(400).send({ error: 'Use o número do celular com DDI (ex.: 5562…)' })
    }
    const tipos = new Set(['humano', 'robo', 'lead', 'outro'])
    const tipoContato = body.tipoContato && tipos.has(body.tipoContato) ? body.tipoContato : 'humano'
    const empresaNome = (body.empresaNome ?? '').trim() || null

    let cliente = await prisma.cliente.findUnique({
      where: { empresaId_telefone: { empresaId: req.empresaId!, telefone } },
    })
    if (cliente) {
      cliente = await prisma.cliente.update({
        where: { id: cliente.id },
        data: { nome, empresaNome, tipoContato, salvo: true },
      })
    } else {
      cliente = await prisma.cliente.create({
        data: {
          empresaId: req.empresaId!,
          telefone,
          nome,
          empresaNome,
          tipoContato,
          salvo: true,
        },
      })
    }

    let conv = await prisma.conversas.findUnique({
      where: { empresaId_telefone: { empresaId: req.empresaId!, telefone } },
    })
    if (!conv) {
      conv = await prisma.conversas.create({
        data: {
          empresaId: req.empresaId!,
          clienteId: cliente.id,
          telefone,
          estado: 'humano',
          atendimentoHumano: true,
          pendentePainel: false,
          escondidaPainel: false,
        },
      })
    } else {
      conv = await prisma.conversas.update({
        where: { id: conv.id },
        data: { escondidaPainel: false, atendimentoHumano: true, estado: 'humano' },
      })
    }

    const full = await prisma.conversas.findFirst({
      where: { id: conv.id },
      include: { cliente: true },
    })
    return { ok: true, cliente, conversa: full ? enrichConversa(full) : null }
  })

  app.post('/api/conversas/:id/contato', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as {
      nome?: string
      empresaNome?: string
      tipoContato?: string
      telefone?: string
    }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })

    const tipos = new Set(['humano', 'robo', 'lead', 'outro'])
    const tipoContato = body.tipoContato && tipos.has(body.tipoContato) ? body.tipoContato : conv.cliente.tipoContato
    const nome = (body.nome ?? conv.cliente.nome ?? '').trim() || null
    const empresaNome = (body.empresaNome ?? conv.cliente.empresaNome ?? '').trim() || null
    let telefoneCanon = conv.telefone

    const telInformado = (body.telefone ?? '').replace(/\D/g, '')
    if (telInformado && telInformado !== conv.telefone) {
      if (isLikelyLid(conv.telefone) && !isLikelyLid(telInformado)) {
        telefoneCanon = await mergePeerIdentity(req.empresaId!, conv.telefone, telInformado)
      } else if (!isLikelyLid(telInformado)) {
        // só permite trocar telefone se for PN válido e conversa ainda LID
        return reply.code(400).send({ error: 'Número só pode ser informado enquanto o contato for LID' })
      }
    }

    const cliente = await prisma.cliente.findFirst({
      where: { empresaId: req.empresaId!, telefone: telefoneCanon },
    })
    if (!cliente) return reply.code(404).send({ error: 'Cliente não encontrado após merge' })

    const updated = await prisma.cliente.update({
      where: { id: cliente.id },
      data: {
        nome,
        empresaNome,
        tipoContato,
        salvo: true,
        waLid: cliente.waLid ?? (isLikelyLid(conv.telefone) ? conv.telefone : cliente.waLid),
      },
    })

    const convAtual = await prisma.conversas.findFirst({
      where: { empresaId: req.empresaId!, telefone: telefoneCanon },
      include: { cliente: true },
    })
    return { ok: true, cliente: updated, conversa: convAtual ? enrichConversa(convAtual) : null }
  })

  app.post('/api/conversas/:id/encerrar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const updated = await encerrarConversa(req.empresaId!, id)
    if (!updated) return reply.code(404).send({ error: 'Conversa não encontrada' })
    await audit(req.empresaId!, req.user!.id, 'encerrar', id)
    return { ok: true, conversa: updated }
  })

  /** Fixar / desafixar conversa no topo da inbox. */
  app.post('/api/conversas/:id/fixar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { fixada?: boolean }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const next = body.fixada !== undefined ? Boolean(body.fixada) : !conv.fixada
    const updated = await prisma.conversas.update({
      where: { id },
      data: { fixada: next },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
    })
    return { ok: true, conversa: enrichConversa(updated) }
  })

  /** Apaga mensagens da conversa no painel (não desfaz no WhatsApp do celular). */
  app.post('/api/conversas/:id/limpar', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const tels = messageTelefoneFilter(conv.telefone, conv.cliente.waLid)
    const deleted = await prisma.mensagem.deleteMany({
      where: { empresaId: req.empresaId!, telefone: { in: tels } },
    })
    await prisma.conversas.update({
      where: { id },
      data: {
        ultimaPreview: null,
        ultimaPreviewAt: null,
        ultimaPreviewDir: null,
        ultimaPreviewStatus: null,
        naoLidas: 0,
      },
    })
    return { ok: true, apagadas: deleted.count }
  })

  app.post('/api/conversas/encerrar-lote', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const body = req.body as { ids?: string[] }
    const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : []
    if (!ids.length) return reply.code(400).send({ error: 'ids obrigatório' })
    let ok = 0
    for (const id of ids.slice(0, 50)) {
      // ponytail: lote sem aviso WA por chat (spam); só esconde + devolve bot
      const r = await encerrarConversa(req.empresaId!, id, false)
      if (r) ok += 1
    }
    return { ok: true, encerradas: ok }
  })

  app.post('/api/conversas/:id/bloquear', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    try {
      await setWaBlock(req.empresaId!, conv.telefone, true)
    } catch (e) {
      req.log.warn(e, 'bloqueio WA (seguindo no banco)')
    }
    const cliente = await prisma.cliente.update({
      where: { id: conv.clienteId },
      data: { bloqueado: true },
    })
    return { ok: true, bloqueado: true, cliente }
  })

  app.post('/api/conversas/:id/desbloquear', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({
      where: { id, empresaId: req.empresaId! },
      include: { cliente: true },
    })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    try {
      await setWaBlock(req.empresaId!, conv.telefone, false)
    } catch (e) {
      req.log.warn(e, 'desbloqueio WA (seguindo no banco)')
    }
    const cliente = await prisma.cliente.update({
      where: { id: conv.clienteId },
      data: { bloqueado: false },
    })
    return { ok: true, bloqueado: false, cliente }
  })

  app.post('/api/conversas/:id/assumir', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const updated = await prisma.conversas.update({
      where: { id },
      data: {
        atendimentoHumano: true,
        estado: 'humano',
        pendentePainel: true,
        atendenteId: req.user!.id,
      },
    })
    await audit(req.empresaId!, req.user!.id, 'assumir', id)
    publishEmpresa(req.empresaId!, 'inbox', { conversaId: id, atendenteId: req.user!.id })
    const conta = await prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } })
    if (conta) {
      const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
      if (tenant) {
        try {
          await sendFromPanel(tenant, conv.telefone, 'Um atendente assumiu sua conversa.')
        } catch (e) {
          req.log.error(e, 'aviso assumir')
        }
      }
    }
    return updated
  })

  app.post('/api/conversas/:id/transferir', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { atendenteId?: string | null }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    let atendenteId = body.atendenteId ?? null
    if (atendenteId) {
      const u = await prisma.usuarioPainel.findFirst({
        where: { id: atendenteId, empresaId: req.empresaId! },
      })
      if (!u) return reply.code(404).send({ error: 'Atendente não encontrado' })
    }
    const updated = await prisma.conversas.update({
      where: { id },
      data: {
        atendenteId,
        atendimentoHumano: true,
        estado: 'humano',
        pendentePainel: true,
      },
      include: { atendente: { select: { id: true, nome: true } }, cliente: true },
    })
    await audit(req.empresaId!, req.user!.id, 'transferir', `${id}→${atendenteId || 'fila'}`)
    publishEmpresa(req.empresaId!, 'inbox', { conversaId: id, atendenteId })
    return enrichConversa(updated)
  })

  app.post('/api/conversas/:id/devolver', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const updated = await prisma.conversas.update({
      where: { id },
      data: {
        atendimentoHumano: false,
        estado: 'menu',
        pendentePainel: false,
        atendenteId: null,
        contextoJson: JSON.stringify(emptyOrderCtx()),
      },
    })
    await audit(req.empresaId!, req.user!.id, 'devolver', id)
    const [conta, cfg] = await Promise.all([
      prisma.whatsappConta.findUnique({ where: { empresaId: req.empresaId! } }),
      prisma.configuracao.findUnique({
        where: { empresaId: req.empresaId! },
        select: { textosJson: true },
      }),
    ])
    if (conta) {
      const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
      if (tenant) {
        try {
          await sendFromPanel(tenant, conv.telefone, resolveMsgEncerrar(cfg?.textosJson))
        } catch (e) {
          req.log.error(e, 'aviso devolver')
        }
      }
    }
    return updated
  })

  app.put('/api/conversas/:id/tags', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { tags?: string[] }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const tags = (body.tags || [])
      .map((t) => String(t).trim().toLowerCase().replace(/\s+/g, '_'))
      .filter(Boolean)
      .slice(0, 12)
    const updated = await prisma.conversas.update({
      where: { id },
      data: { tagsJson: JSON.stringify(tags) },
      include: { cliente: true, atendente: { select: { id: true, nome: true } } },
    })
    return enrichConversa(updated)
  })

  app.get('/api/conversas/:id/notas', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    return prisma.notaInterna.findMany({
      where: { conversaId: id },
      include: { autor: { select: { id: true, nome: true } } },
      orderBy: { createdAt: 'asc' },
    })
  })

  app.post('/api/conversas/:id/notas', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { texto?: string }
    const texto = (body.texto || '').trim()
    if (!texto) return reply.code(400).send({ error: 'texto obrigatório' })
    const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
    if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
    const nota = await prisma.notaInterna.create({
      data: {
        empresaId: req.empresaId!,
        conversaId: id,
        autorId: req.user!.id,
        texto: texto.slice(0, 2000),
      },
      include: { autor: { select: { id: true, nome: true } } },
    })
    await audit(req.empresaId!, req.user!.id, 'nota', id)
    return nota
  })

  app.post('/api/conversas/:id/responder', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const body = req.body as { texto?: string; atalhoId?: string }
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

  app.get('/api/mensagens/:id/media', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const row = await prisma.mensagem.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { payloadJson: true, tipo: true, texto: true },
    })
    if (!row) return reply.code(404).send({ error: 'Mensagem não encontrada' })
    const { parseMsgMedia, readMsgMedia } = await import('../msg-media.js')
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
    const { retryMessageMedia } = await import('../baileys/manager.js')
    const ok = await retryMessageMedia(req.empresaId!, id)
    if (!ok) {
      return reply.code(502).send({
        ok: false,
        error: 'Não foi possível baixar. Peça para enviarem de novo se o botão continuar falhando.',
      })
    }
    return { ok: true }
  })

  app.post(
    '/api/conversas/:id/midia',
    { preHandler: [requireEmpresa], bodyLimit: 12 * 1024 * 1024 },
    async (req, reply) => {
      const { id } = req.params as { id: string }
      const body = req.body as {
        nome?: string
        mime?: string
        dataBase64?: string
        caption?: string
      }
      if (!body.nome || !body.mime || !body.dataBase64) {
        return reply.code(400).send({ error: 'nome, mime e dataBase64 obrigatórios' })
      }
      const conv = await prisma.conversas.findFirst({ where: { id, empresaId: req.empresaId! } })
      if (!conv) return reply.code(404).send({ error: 'Conversa não encontrada' })
      const raw = body.dataBase64.includes(',') ? body.dataBase64.split(',')[1]! : body.dataBase64
      const buffer = Buffer.from(raw, 'base64')
      if (buffer.length > 10 * 1024 * 1024) {
        return reply.code(400).send({ error: 'Arquivo máximo 10MB' })
      }
      const mime = body.mime
      const tipo = mime.startsWith('image/')
        ? 'image'
        : mime.startsWith('audio/')
          ? 'audio'
          : mime.startsWith('video/')
            ? 'video'
            : 'document'
      try {
        const { sendBaileysMedia } = await import('../baileys/manager.js')
        await sendBaileysMedia(req.empresaId!, conv.telefone, {
          tipo,
          buffer,
          mime,
          nome: body.nome,
          caption: body.caption,
        })
        await prisma.conversas.update({
          where: { id },
          data: {
            atendimentoHumano: true,
            atendenteId: conv.atendenteId || req.user!.id,
            pendentePainel: false,
          },
        })
        return { ok: true, tipo }
      } catch (e) {
        return reply.code(502).send({
          error: e instanceof Error ? e.message : 'Falha ao enviar mídia',
        })
      }
    },
  )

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

  // —— Suporte (chat com super_admin / operador) ——
  function mapSuporteMsg(m: {
    id: string
    texto: string
    file: string | null
    mime: string | null
    nomeFile: string | null
    createdAt: Date
    autor: { id: string; nome: string; perfil: string; fotoFile: string | null }
  }) {
    return {
      id: m.id,
      texto: m.texto,
      file: m.file,
      mime: m.mime,
      nomeFile: m.nomeFile,
      createdAt: m.createdAt.toISOString(),
      autor: {
        id: m.autor.id,
        nome: m.autor.nome,
        perfil: m.autor.perfil,
        hasFoto: Boolean(m.autor.fotoFile),
        fotoUrl: m.autor.fotoFile ? usuarioFotoUrl(m.autor.id) : null,
      },
    }
  }

  app.get('/api/suporte/mensagens', { preHandler: [requireEmpresa] }, async (req) => {
    const rows = await prisma.suporteMsg.findMany({
      where: { empresaId: req.empresaId! },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: {
        autor: { select: { id: true, nome: true, perfil: true, fotoFile: true } },
      },
    })
    return rows.map(mapSuporteMsg)
  })

  app.post('/api/suporte/mensagens', {
    preHandler: [requireEmpresa],
    bodyLimit: 10 * 1024 * 1024,
  }, async (req, reply) => {
    const body = req.body as {
      texto?: string
      nome?: string
      mime?: string
      dataBase64?: string
    }
    const texto = (body.texto || '').trim().slice(0, 4000)
    let file: string | null = null
    let mime: string | null = null
    let nomeFile: string | null = null
    if (body.dataBase64 && body.nome && body.mime) {
      try {
        const { saveSuporteAnexo } = await import('../suporte-anexos.js')
        const saved = saveSuporteAnexo(req.empresaId!, body.nome, body.mime, body.dataBase64)
        file = saved.file
        mime = saved.mime
        nomeFile = saved.nomeFile
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : 'Falha no anexo' })
      }
    }
    if (!texto && !file) return reply.code(400).send({ error: 'Envie texto ou arquivo' })
    const created = await prisma.suporteMsg.create({
      data: {
        empresaId: req.empresaId!,
        autorId: req.user!.id,
        texto,
        file,
        mime,
        nomeFile,
      },
      include: {
        autor: { select: { id: true, nome: true, perfil: true, fotoFile: true } },
      },
    })
    const mapped = mapSuporteMsg(created)
    publishEmpresa(req.empresaId!, 'suporte', mapped)
    return mapped
  })

  app.get('/api/suporte/mensagens/:id/arquivo', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const row = await prisma.suporteMsg.findFirst({
      where: { id, empresaId: req.empresaId! },
      select: { file: true, mime: true, nomeFile: true },
    })
    if (!row?.file) return reply.code(404).send({ error: 'Arquivo não encontrado' })
    const { readSuporteAnexo } = await import('../suporte-anexos.js')
    const buf = readSuporteAnexo(req.empresaId!, row.file)
    if (!buf) return reply.code(404).send({ error: 'Arquivo ausente' })
    const mime = row.mime || 'application/octet-stream'
    const nome = row.nomeFile || row.file
    return reply
      .type(mime)
      .header('Content-Disposition', `inline; filename="${nome.replace(/"/g, '')}"`)
      .send(buf)
  })

  app.post('/api/suporte/typing', { preHandler: [requireEmpresa] }, async (req) => {
    const body = (req.body || {}) as { typing?: boolean }
    publishEmpresa(req.empresaId!, 'suporte_typing', {
      userId: req.user!.id,
      nome: req.user!.nome,
      perfil: req.user!.perfil,
      typing: body.typing !== false,
    })
    return { ok: true }
  })

  // —— Dashboard operacional ——
  app.get('/api/mensalidade', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.empresaId! } })
    if (!empresa) return reply.code(404).send({ error: 'Empresa não encontrada' })
    const now = new Date()
    const snap = resolveBilling(empresa, now)
    const vencimento =
      snap.situacaoBase === 'teste'
        ? snap.trialFim
        : snap.pagoAte && snap.pagoAte.getTime() > now.getTime()
          ? snap.pagoAte
          : snap.pagoAte || snap.trialFim
    const msLeft = Math.max(0, vencimento.getTime() - now.getTime())
    const diasRestantes = Math.ceil(msLeft / 86_400_000)
    const horasRestantes = Math.ceil(msLeft / 3_600_000)
    // % restante: teste = vs 30d desde createdAt; pago = vs ciclo ~30d até pagoAte
    let totalMs = 30 * 86_400_000
    if (snap.situacaoBase === 'teste') {
      totalMs = Math.max(86_400_000, snap.trialFim.getTime() - empresa.createdAt.getTime())
    } else if (snap.pagoAte) {
      totalMs = Math.max(86_400_000, 30 * 86_400_000)
    }
    const percentualRestante =
      snap.situacao === 'devedor' || snap.situacao === 'suspensa'
        ? 0
        : Math.round(Math.min(100, (msLeft / totalMs) * 100))
    const periodoLabel =
      snap.situacaoBase === 'teste'
        ? 'Tempo livre'
        : snap.situacao === 'paga'
          ? 'Cobertura paga'
          : snap.situacao === 'devedor'
            ? 'Em atraso'
            : 'Suspensa'
    return {
      empresaNome: empresa.nome,
      situacao: snap.situacao,
      situacaoBase: snap.situacaoBase,
      podeComunicar: snap.podeComunicar,
      motivoBloqueio: snap.motivoBloqueio,
      trialFim: snap.trialFim.toISOString(),
      pagoAte: snap.pagoAte ? snap.pagoAte.toISOString() : null,
      cicloDiaIni: snap.cicloDiaIni,
      cicloDiaFim: snap.cicloDiaFim,
      vencimento: vencimento.toISOString(),
      diasRestantes: snap.situacao === 'suspensa' || snap.situacao === 'devedor' ? 0 : diasRestantes,
      horasRestantes: snap.situacao === 'suspensa' || snap.situacao === 'devedor' ? 0 : horasRestantes,
      percentualRestante,
      periodoLabel,
      priceLabel: env.priceLabel,
      pixCopiaCola: env.pixCopiaCola,
      pixBeneficiario: env.pixBeneficiario,
      pixQrUrl: '/pix-mensalidade.png',
      supportWhatsapp: env.supportWhatsapp || null,
      supportHours: env.supportHours,
    }
  })

  app.get('/api/dashboard', { preHandler: [requireEmpresa] }, async (req) => {
    const empresaId = req.empresaId!
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const [
      abertas,
      pendentes,
      naoLidas,
      foraHora,
      msgsIn,
      msgsOut,
      pedidos,
      porAtendente,
      wa,
    ] = await Promise.all([
      prisma.conversas.count({
        where: { empresaId, escondidaPainel: false, atendimentoHumano: true },
      }),
      prisma.conversas.count({
        where: { empresaId, escondidaPainel: false, pendentePainel: true },
      }),
      prisma.conversas.aggregate({
        where: { empresaId, escondidaPainel: false },
        _sum: { naoLidas: true },
      }),
      prisma.conversas.count({
        where: { empresaId, escondidaPainel: false, alertaJanela24h: true },
      }),
      prisma.mensagem.count({
        where: { empresaId, direcao: 'in', createdAt: { gte: since24h } },
      }),
      prisma.mensagem.count({
        where: { empresaId, direcao: 'out', createdAt: { gte: since24h } },
      }),
      prisma.pedido.count({ where: { empresaId, createdAt: { gte: since24h } } }),
      prisma.conversas.groupBy({
        by: ['atendenteId'],
        where: { empresaId, atendimentoHumano: true, escondidaPainel: false },
        _count: { _all: true },
      }),
      prisma.whatsappConta.findUnique({ where: { empresaId } }),
    ])

    const atendenteIds = porAtendente.map((p) => p.atendenteId).filter(Boolean) as string[]
    const users = atendenteIds.length
      ? await prisma.usuarioPainel.findMany({
          where: { id: { in: atendenteIds } },
          select: { id: true, nome: true, fotoFile: true },
        })
      : []
    const nomeById = Object.fromEntries(users.map((u) => [u.id, u.nome]))
    const fotoById = Object.fromEntries(
      users.map((u) => [u.id, u.fotoFile ? usuarioFotoUrl(u.id) : null]),
    )

    // TMA aproximado: média (updatedAt - createdAt) das conversas humanas recentes
    const sample = await prisma.conversas.findMany({
      where: {
        empresaId,
        atendimentoHumano: true,
        updatedAt: { gte: since24h },
      },
      select: { createdAt: true, updatedAt: true },
      take: 80,
    })
    const tmaMin =
      sample.length === 0
        ? 0
        : Math.round(
            sample.reduce((acc, c) => acc + (c.updatedAt.getTime() - c.createdAt.getTime()), 0) /
              sample.length /
              60000,
          )

    const { getLinkStatus } = await import('../baileys/manager.js')
    const link = getLinkStatus(empresaId)

    return {
      abertas,
      pendentes,
      naoLidas: naoLidas._sum.naoLidas ?? 0,
      foraHora,
      msgsIn24h: msgsIn,
      msgsOut24h: msgsOut,
      pedidos24h: pedidos,
      tmaMinutos: tmaMin,
      abandono: pendentes, // proxy: fila sem resposta
      porAtendente: porAtendente.map((p) => ({
        atendenteId: p.atendenteId,
        nome: p.atendenteId ? nomeById[p.atendenteId] || '—' : 'Fila',
        fotoUrl: p.atendenteId ? fotoById[p.atendenteId] || null : null,
        conversas: p._count._all,
      })),
      whatsapp: {
        status: link.status,
        phoneE164: link.phoneE164,
        msgsMes: wa?.msgsEnviadasMes ?? 0,
      },
    }
  })

  /** Relatório TXT das interações de um atendente (mensagens, notas, auditoria). */
  app.get(
    '/api/dashboard/atendentes/:id/relatorio',
    { preHandler: [requireEmpresa] },
    async (req, reply) => {
      const { id } = req.params as { id: string }
      const q = req.query as { dias?: string }
      const dias = Math.min(90, Math.max(1, Number(q.dias) || 30))
      const perfil = req.user!.perfil
      if (perfil === 'atendente' && req.user!.id !== id) {
        return reply.code(403).send({ error: 'Só pode baixar o próprio relatório' })
      }

      const empresaId = req.empresaId!
      const user = await prisma.usuarioPainel.findFirst({
        where: {
          id,
          OR: [{ empresaId }, { perfil: 'super_admin' }],
        },
        select: { id: true, nome: true, email: true, perfil: true },
      })
      if (!user) return reply.code(404).send({ error: 'Atendente não encontrado' })

      const since = new Date(Date.now() - dias * 24 * 60 * 60 * 1000)
      const [conversas, auditorias, notas] = await Promise.all([
        prisma.conversas.findMany({
          where: { empresaId, atendenteId: id },
          include: {
            cliente: {
              select: { nome: true, telefone: true, tipoContato: true, waLid: true },
            },
          },
          orderBy: { updatedAt: 'desc' },
          take: 200,
        }),
        prisma.auditoria.findMany({
          where: { empresaId, userId: id, createdAt: { gte: since } },
          orderBy: { createdAt: 'asc' },
          take: 2000,
        }),
        prisma.notaInterna.findMany({
          where: { empresaId, autorId: id, createdAt: { gte: since } },
          include: {
            conversa: {
              include: {
                cliente: { select: { nome: true, telefone: true } },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
          take: 500,
        }),
      ])

      const tels = new Set<string>()
      for (const c of conversas) {
        for (const t of messageTelefoneFilter(c.telefone, c.cliente.waLid)) tels.add(t)
      }
      for (const a of auditorias) {
        if (a.acao !== 'responder') continue
        const parts = a.detalhe.split('|')
        if (parts[1]) tels.add(parts[1].replace(/\D/g, '') || parts[1])
      }

      const telList = [...tels].filter(Boolean).slice(0, 120)
      const msgs = telList.length
        ? await prisma.mensagem.findMany({
            where: {
              empresaId,
              telefone: { in: telList },
              createdAt: { gte: since },
            },
            orderBy: { createdAt: 'asc' },
            take: 8000,
            select: {
              telefone: true,
              direcao: true,
              tipo: true,
              texto: true,
              status: true,
              payloadJson: true,
              createdAt: true,
            },
          })
        : []

      const byTel = new Map<string, typeof msgs>()
      for (const m of msgs) {
        const arr = byTel.get(m.telefone) || []
        arr.push(m)
        byTel.set(m.telefone, arr)
      }

      const fmt = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19)
      const lines: string[] = []
      lines.push('RELATÓRIO DE ATENDENTE — AtendeZap')
      lines.push(`Gerado em: ${fmt(new Date())}`)
      lines.push(`Período: últimos ${dias} dias (desde ${fmt(since)})`)
      lines.push(`Atendente: ${user.nome} <${user.email}> (${user.perfil})`)
      lines.push(`ID: ${user.id}`)
      lines.push('')

      lines.push('=== RESUMO ===')
      lines.push(`Conversas atribuídas agora: ${conversas.length}`)
      lines.push(`Ações de auditoria no período: ${auditorias.length}`)
      lines.push(`Notas internas no período: ${notas.length}`)
      lines.push(`Contatos no relatório: ${telList.length}`)
      lines.push(`Mensagens no período: ${msgs.length}`)
      const digitadas = msgs.filter((m) => {
        if (m.direcao !== 'out') return false
        try {
          const p = JSON.parse(m.payloadJson || '{}') as { panelUserId?: string }
          return p.panelUserId === id
        } catch {
          return false
        }
      })
      lines.push(`Mensagens enviadas por este atendente (marcadas): ${digitadas.length}`)
      lines.push('')

      lines.push('=== CONVERSAS ATRIBUÍDAS AGORA ===')
      if (!conversas.length) lines.push('(nenhuma)')
      for (const c of conversas) {
        const tags = parseTags(c.tagsJson).join(', ') || '—'
        lines.push(
          `- ${c.cliente.nome || 'Sem nome'} | ${formatPhoneBr(c.telefone)} | humano=${c.atendimentoHumano} | pendente=${c.pendentePainel} | tags=${tags}`,
        )
        lines.push(`  preview: ${(c.ultimaPreview || '—').slice(0, 160)}`)
        lines.push(`  atualizado: ${fmt(c.updatedAt)}`)
      }
      lines.push('')

      lines.push('=== O QUE O ATENDENTE DIGITOU (painel → WhatsApp) ===')
      if (!digitadas.length) {
        lines.push(
          '(nenhuma mensagem marcada com este usuário — envios antigos podem não ter atribuição; veja auditoria "responder")',
        )
      }
      for (const m of digitadas) {
        lines.push(`[${fmt(m.createdAt)}] → ${formatPhoneBr(m.telefone)} | ${m.tipo} | ${m.status || '—'}`)
        lines.push(`  ${(m.texto || `[${m.tipo}]`).slice(0, 500)}`)
      }
      lines.push('')

      lines.push('=== AUDITORIA (ações do atendente) ===')
      if (!auditorias.length) lines.push('(nenhuma no período)')
      for (const a of auditorias) {
        if (a.acao === 'responder') {
          const [convId, tel, ...rest] = a.detalhe.split('|')
          const texto = rest.join('|')
          lines.push(`[${fmt(a.createdAt)}] responder | conv=${convId} | ${formatPhoneBr(tel || '')}`)
          if (texto) lines.push(`  digitou: ${texto}`)
        } else {
          lines.push(`[${fmt(a.createdAt)}] ${a.acao} | ${a.detalhe}`)
        }
      }
      lines.push('')

      lines.push('=== NOTAS INTERNAS ===')
      if (!notas.length) lines.push('(nenhuma no período)')
      for (const n of notas) {
        const quem = n.conversa.cliente.nome || formatPhoneBr(n.conversa.cliente.telefone)
        lines.push(`[${fmt(n.createdAt)}] sobre ${quem} (${formatPhoneBr(n.conversa.telefone)})`)
        lines.push(`  ${n.texto}`)
      }
      lines.push('')

      lines.push('=== CONVERSAS COMPLETAS (thread no período) ===')
      if (!telList.length) lines.push('(nenhum contato)')
      for (const tel of telList) {
        const conv = conversas.find(
          (c) => c.telefone === tel || messageTelefoneFilter(c.telefone, c.cliente.waLid).includes(tel),
        )
        const nome = conv?.cliente.nome || 'Contato'
        const thread = byTel.get(tel) || []
        lines.push(`--- ${nome} | ${formatPhoneBr(tel)} | msgs=${thread.length} ---`)
        if (!thread.length) {
          lines.push('(sem mensagens no período)')
          continue
        }
        for (const m of thread) {
          let quem = m.direcao === 'in' ? 'CLIENTE' : 'PAINEL'
          try {
            const p = JSON.parse(m.payloadJson || '{}') as { panelUserId?: string }
            if (m.direcao === 'out' && p.panelUserId === id) quem = 'ATENDENTE'
            else if (m.direcao === 'out' && p.panelUserId) quem = 'OUTRO_PAINEL'
          } catch {
            /* ignore */
          }
          const body = (m.texto || `[${m.tipo}]`).replace(/\r?\n/g, ' ').slice(0, 400)
          lines.push(`[${fmt(m.createdAt)}] ${quem} (${m.tipo}/${m.status || '-'}): ${body}`)
        }
        lines.push('')
      }

      const body = lines.join('\n')
      const safeName = user.nome.replace(/[^\w\-]+/g, '_').slice(0, 40) || 'atendente'
      const filename = `relatorio_${safeName}_${dias}d.txt`
      return reply
        .header('Content-Type', 'text/plain; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .send(body)
    },
  )

  // —— Campanhas / broadcast ——
  /** Mínimo entre destinatários — reduz risco de ban no WA. */
  const CAMP_INTERVALO_MIN_SEC = 8
  const CAMP_INTERVALO_MAX_SEC = 300
  const CAMP_INTERVALO_DEFAULT_SEC = 15
  const CAMP_MAX_DEST = 200

  type CampAnexo = { file: string; mime: string; nome: string }
  type CampLocal = { lat: number; lng: number; name?: string; address?: string }
  type CampEnvio = {
    /** Segundos entre cada número (1 por vez). */
    intervaloSec: number
    /** Só quem está inativo há pelo menos N dias (0 = qualquer). */
    inatividadeMinDias: number
    /** Opcional: ignora quem está inativo há mais que N dias (1 = ativos hoje). */
    inatividadeMaxDias: number | null
    /** Se true, só contatos com aceitaPromo (opt-in). Default: false. */
    somenteAceitaPromo: boolean
  }
  type CampFiltro = { anexo?: CampAnexo; localizacao?: CampLocal; envio?: CampEnvio }

  function parseCampFiltro(raw: string | null | undefined): CampFiltro {
    try {
      return JSON.parse(raw || '{}') as CampFiltro
    } catch {
      return {}
    }
  }

  function normalizeCampEnvio(raw: Partial<CampEnvio> | undefined): CampEnvio {
    const intervaloSec = Math.min(
      CAMP_INTERVALO_MAX_SEC,
      Math.max(CAMP_INTERVALO_MIN_SEC, Math.round(Number(raw?.intervaloSec) || CAMP_INTERVALO_DEFAULT_SEC)),
    )
    const minD = Math.max(0, Math.round(Number(raw?.inatividadeMinDias) || 0))
    let maxD =
      raw?.inatividadeMaxDias == null || raw.inatividadeMaxDias === 0
        ? null
        : Math.max(0, Math.round(Number(raw.inatividadeMaxDias)))
    if (maxD != null && maxD > 0 && maxD < minD) maxD = minD
    return {
      intervaloSec,
      inatividadeMinDias: minD,
      inatividadeMaxDias: maxD,
      somenteAceitaPromo: Boolean(raw?.somenteAceitaPromo),
    }
  }

  function sleepMs(ms: number) {
    return new Promise((r) => setTimeout(r, ms))
  }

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
        const { saveMsgMedia } = await import('../msg-media.js')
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
    let anexoBuf: Buffer | null = null
    if (filtro.anexo?.file) {
      const { readMsgMedia } = await import('../msg-media.js')
      anexoBuf = readMsgMedia(req.empresaId!, filtro.anexo.file)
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

    const started = await prisma.campanha.update({
      where: { id },
      data: { status: 'enviando', enviados: 0, falhas: 0 },
    })

    // 1 número por vez, em background (HTTP não espera horas de throttle)
    void (async () => {
      let enviados = 0
      let falhas = 0
      const { sendBaileysMedia } = await import('../baileys/manager.js')
      const { sendWhatsApp } = await import('../whatsapp-client.js')
      const caption = camp.corpo.trim()
      const gap = envio.intervaloSec * 1000

      for (let i = 0; i < destinos.length; i++) {
        const c = destinos[i]!
        try {
          if (filtro.anexo && anexoBuf) {
            const mime = filtro.anexo.mime
            const tipo = mime.startsWith('image/')
              ? 'image'
              : mime.startsWith('audio/')
                ? 'audio'
                : mime.startsWith('video/')
                  ? 'video'
                  : 'document'
            await sendBaileysMedia(empresaId, c.telefone, {
              tipo,
              buffer: anexoBuf,
              mime,
              nome: filtro.anexo.nome,
              caption: tipo === 'audio' ? undefined : caption || undefined,
            })
            if (tipo === 'audio' && caption) {
              await sendFromPanel(tenant, c.telefone, caption)
            }
          } else if (caption) {
            await sendFromPanel(tenant, c.telefone, caption)
          }
          if (filtro.localizacao) {
            await sendWhatsApp(tenant, c.telefone, {
              type: 'location',
              location: {
                latitude: filtro.localizacao.lat,
                longitude: filtro.localizacao.lng,
                name: filtro.localizacao.name,
                address: filtro.localizacao.address,
              },
            })
          }
          enviados += 1
        } catch {
          falhas += 1
        }
        await prisma.campanha
          .update({ where: { id }, data: { enviados, falhas } })
          .catch(() => {})
        if (i < destinos.length - 1) await sleepMs(gap)
      }

      await prisma.campanha
        .update({ where: { id }, data: { status: 'concluida', enviados, falhas } })
        .catch(() => {})
      await audit(empresaId, userId, 'campanha', `${id} e=${enviados} f=${falhas} gap=${envio.intervaloSec}s`)
      void import('../events.js').then(({ publishEmpresa }) =>
        publishEmpresa(empresaId, 'inbox', { campanhaId: id, status: 'concluida' }),
      )
    })().catch(async (e) => {
      console.error('[campanha] envio', e)
      await prisma.campanha
        .update({ where: { id }, data: { status: 'rascunho' } })
        .catch(() => {})
    })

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

  // —— Atalhos ——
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
      fase: string
      titulo: string
      corpo: string
      tecla?: string
      pasta?: string
      pessoal?: boolean
    }
    if (!body.fase || !body.titulo || !body.corpo) {
      return reply.code(400).send({ error: 'fase, titulo e corpo obrigatórios' })
    }
    return prisma.atalho.create({
      data: {
        empresaId: req.empresaId!,
        usuarioId: body.pessoal ? req.user!.id : null,
        fase: body.fase,
        pasta: body.pasta || 'geral',
        titulo: body.titulo,
        corpo: body.corpo,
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
    const fase = body.fase !== undefined ? String(body.fase).trim() : row.fase
    if (!titulo || !corpo || !fase) {
      return reply.code(400).send({ error: 'fase, titulo e corpo obrigatórios' })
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
