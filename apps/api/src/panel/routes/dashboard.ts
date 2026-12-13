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
import { formatPhoneBr } from '../conversa-dto.js'
import type { DepsRotas } from './deps.js'

export function registrarRotasDashboard(app: FastifyInstance, deps: DepsRotas) {
  const { prisma } = deps

  // —— Dashboard operacional ——
  app.get('/api/mensalidade', { preHandler: [requireEmpresa] }, async (req, reply) => {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.empresaId! } })
    if (!empresa) return reply.code(404).send({ error: 'Empresa não encontrada' })
    const perfil = req.user!.perfil
    const podeVerPix = perfil === 'dono' || perfil === 'super_admin'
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
      // Pix só dono/super_admin — atendente vê status sem copia-e-cola
      pixCopiaCola: podeVerPix ? env.pixCopiaCola : null,
      pixBeneficiario: podeVerPix ? env.pixBeneficiario : null,
      pixQrUrl: podeVerPix ? '/pix-mensalidade.png' : null,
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

    const { getLinkStatus } = await import('../../baileys/manager.js')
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
}
