import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '@prisma/client'
import type { Aprendizado } from './index.js'
import { normalizeIntentText } from '../automacao-fluxo.js'
import { mascararDados } from './privacidade.js'

export interface DepsRotas {
  prisma: PrismaClient
  aprendizado: Aprendizado
  // Os mesmos preHandlers das rotas atuais (ex.: [requireEmpresa])
  preHandler: any
  // Como as rotas atuais descobrem a empresa da requisição
  getEmpresaId: (req: any) => string | number | null | undefined
}

const TAM_MIN_FRASE = 4

export function registrarRotasAprendizado(app: FastifyInstance, deps: DepsRotas) {
  const { prisma, aprendizado, preHandler, getEmpresaId } = deps
  const opts = { preHandler }

  function empresa(req: any, reply: any): string | null {
    const id = getEmpresaId(req)
    if (id == null) {
      reply.code(400).send({ erro: 'empresa não definida' })
      return null
    }
    return String(id)
  }

  // --- Seletor de destino: todos os ramos de intenção da empresa ----------
  app.get('/api/aprendizado/destinos', opts, async (req: any, reply) => {
    const e = empresa(req, reply)
    if (!e) return
    return aprendizado.listarDestinos(e)
  })

  // --- Saúde: falhas por dia, resgates e as mensagens mais frequentes ------
  app.get('/api/aprendizado/saude', opts, async (req: any, reply) => {
    const e = empresa(req, reply)
    if (!e) return

    const desde = new Date(Date.now() - 28 * 86_400_000).toLocaleDateString('en-CA', {
      timeZone: 'America/Sao_Paulo',
    })
    const dias = await prisma.metricaDia.findMany({
      where: { empresaId: e, data: { gte: desde } },
      orderBy: { data: 'asc' },
    })
    let falhas = 0
    let resgates = 0
    for (const d of dias as Array<{ falhas: number; resgates: number }>) {
      falhas += d.falhas
      resgates += d.resgates
    }

    const recentes = await prisma.mensagemNaoEntendida.findMany({
      where: {
        empresaId: e,
        destinoRamoId: null,
        criadaEm: { gte: new Date(Date.now() - 14 * 86_400_000) },
      },
      select: { texto: true, textoNormalizado: true, origem: true },
      take: 5000,
    })
    const cont = new Map<string, { texto: string; n: number; origem: string }>()
    for (const r of recentes as Array<{ texto: string; textoNormalizado: string; origem: string }>) {
      const c = cont.get(r.textoNormalizado)
      if (c) c.n++
      else cont.set(r.textoNormalizado, { texto: r.texto, n: 1, origem: r.origem })
    }
    const topNaoEntendidas = [...cont.values()].sort((a, b) => b.n - a.n).slice(0, 10)

    return {
      dias,
      totais: { falhas, resgates },
      // % das situações problemáticas que a camada aprendida resolveu
      taxaResolucao: falhas + resgates ? resgates / (falhas + resgates) : null,
      topNaoEntendidas,
    }
  })

  // --- Fila de revisão -----------------------------------------------------
  app.get('/api/aprendizado/sugestoes', opts, async (req: any, reply) => {
    const e = empresa(req, reply)
    if (!e) return
    const status = String(req.query?.status ?? 'pendente')
    return prisma.sugestaoFrase.findMany({
      where: { empresaId: e, status },
      orderBy: [{ ocorrencias: 'desc' }],
      take: 200,
    })
  })

  // body: { automacaoId, stepId, ramoId, texto? }  (texto = versão editada pelo revisor)
  app.post('/api/aprendizado/sugestoes/:id/aprovar', opts, async (req: any, reply) => {
    const e = empresa(req, reply)
    if (!e) return
    const id = Number(req.params.id)
    const { automacaoId, stepId, ramoId } = req.body ?? {}
    const sug = await prisma.sugestaoFrase.findFirst({ where: { id, empresaId: e } })
    if (!sug) return reply.code(404).send({ erro: 'sugestão não encontrada' })

    const destino = await aprendizado.resolverDestino(
      e,
      String(automacaoId ?? ''),
      String(stepId ?? ''),
      String(ramoId ?? ''),
    )
    if (!destino) return reply.code(400).send({ erro: 'destino inválido (ramo não existe mais?)' })

    const texto = normalizeIntentText(String(req.body?.texto ?? sug.textoSugerido))
    if (texto.length < TAM_MIN_FRASE) {
      return reply.code(400).send({ erro: `frase muito curta (mín. ${TAM_MIN_FRASE} letras)` })
    }
    if (mascararDados(texto).mudou) {
      return reply.code(400).send({ erro: 'a frase contém dado pessoal (telefone, endereço, CPF...)' })
    }

    const frase = await aprendizado.garantirFrase(
      e,
      String(automacaoId),
      String(stepId),
      String(ramoId),
      texto,
      'sugerida',
    )
    await prisma.sugestaoFrase.update({
      where: { id },
      data: {
        status: 'aprovada',
        fraseId: frase.id,
        automacaoId: String(automacaoId),
        stepId: String(stepId),
        ramoId: String(ramoId),
        destinoLabel: destino.label,
      },
    })
    return { ok: true }
  })

  app.post('/api/aprendizado/sugestoes/:id/rejeitar', opts, async (req: any, reply) => {
    const e = empresa(req, reply)
    if (!e) return
    const id = Number(req.params.id)
    const sug = await prisma.sugestaoFrase.findFirst({ where: { id, empresaId: e } })
    if (!sug) return reply.code(404).send({ erro: 'sugestão não encontrada' })
    await prisma.sugestaoFrase.update({ where: { id }, data: { status: 'rejeitada' } })
    return { ok: true }
  })

  // --- Frases aprendidas ---------------------------------------------------
  app.get('/api/aprendizado/frases', opts, async (req: any, reply) => {
    const e = empresa(req, reply)
    if (!e) return
    const destinos = await aprendizado.listarDestinos(e)
    const label = new Map(
      destinos.map((d) => [`${d.automacaoId}|${d.stepId}|${d.ramoId}`, d.label] as const),
    )
    const rows = await prisma.fraseAprendida.findMany({
      where: { empresaId: e, ativa: true },
      orderBy: { id: 'desc' },
      take: 1000,
    })
    return (rows as any[]).map((r) => ({
      id: r.id,
      texto: r.texto,
      origem: r.origem,
      usos: r.usos,
      destino: label.get(`${r.automacaoId}|${r.stepId}|${r.ramoId}`) ?? '(ramo removido)',
    }))
  })

  // Desfazer (inclusive promoções automáticas)
  app.post('/api/aprendizado/frases/:id/desativar', opts, async (req: any, reply) => {
    const e = empresa(req, reply)
    if (!e) return
    const id = Number(req.params.id)
    const frase = await prisma.fraseAprendida.findFirst({ where: { id, empresaId: e } })
    if (!frase) return reply.code(404).send({ erro: 'frase não encontrada' })
    await prisma.fraseAprendida.update({ where: { id }, data: { ativa: false } })
    await prisma.sugestaoFrase.updateMany({
      where: { empresaId: e, fraseId: id },
      data: { status: 'rejeitada' },
    })
    aprendizado.invalidar()
    return { ok: true }
  })

  // Adicionar/importar frases à mão: { automacaoId, stepId, ramoId, frases: string[] }
  app.post('/api/aprendizado/frases', opts, async (req: any, reply) => {
    const e = empresa(req, reply)
    if (!e) return
    const { automacaoId, stepId, ramoId, frases } = req.body ?? {}
    if (!Array.isArray(frases) || frases.length > 500) {
      return reply.code(400).send({ erro: "envie 'frases' como lista (máx. 500)" })
    }
    const destino = await aprendizado.resolverDestino(
      e,
      String(automacaoId ?? ''),
      String(stepId ?? ''),
      String(ramoId ?? ''),
    )
    if (!destino) return reply.code(400).send({ erro: 'destino inválido' })

    const unicas = new Set<string>()
    for (const f of frases) {
      const n = normalizeIntentText(String(f))
      if (n.length >= TAM_MIN_FRASE && !mascararDados(n).mudou) unicas.add(n)
    }
    for (const texto of unicas) {
      await aprendizado.garantirFrase(
        e,
        String(automacaoId),
        String(stepId),
        String(ramoId),
        texto,
        'manual',
      )
    }
    return { ok: true, importadas: unicas.size }
  })
}
