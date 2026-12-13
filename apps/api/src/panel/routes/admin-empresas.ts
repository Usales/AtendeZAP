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

export function registrarRotasAdminEmpresas(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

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
        const { getLinkStatus } = await import('../../baileys/manager.js')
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
              appSecret: (await import('../../secret-box.js')).sealSecret(
                randomBytes(32).toString('hex'),
              ),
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
      const { ensureDefaultBlocos } = await import('../../default-blocos.js')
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
      const { clearItemFotos } = await import('../../item-foto.js')
      for (const it of itens) clearItemFotos(id, it.id)
    }
    try {
      const { logoutLink } = await import('../../baileys/manager.js')
      await logoutLink(id).catch(() => {})
    } catch {
      /* sem sessão WA */
    }
    await prisma.empresa.delete({ where: { id } })
    clearEmpresaUploads(id)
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
            appSecret: randomBytes(32).toString('hex'),
            verifyToken: `verify-${body.slug}-${Date.now()}`,
            wabaId: '',
          },
        },
      },
    })
    invalidateTenantCache()
    const { ensureDefaultBlocos } = await import('../../default-blocos.js')
    await ensureDefaultBlocos(empresa.id)
    return empresa
  })

  // —— WhatsApp por QR (Baileys) ——
}
