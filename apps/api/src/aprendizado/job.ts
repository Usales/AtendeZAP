import type { PrismaClient } from '@prisma/client'
import { sugerirTexto } from './texto.js'
import { MARCA } from './privacidade.js'

export function hojeSP(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
}

function horaSP(): number {
  const h = new Date().toLocaleString('en-GB', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    hour12: false,
  })
  return Number(h) % 24
}

// Limites da promoção automática (só valem com AUTO_PROMOVER=1)
const MIN_VOTOS = 5
const MIN_CONVERSAS = 2
const MIN_CONSISTENCIA = 0.9
// Ramos com estes rótulos nunca recebem frase automática (só com aprovação humana)
const ROTULO_PROTEGIDO = /cancel|pagament|pix|reembols|estorn/i

export interface DepsJob {
  invalidar: () => void
  garantirFrase: (
    empresaId: string,
    automacaoId: string,
    stepId: string,
    ramoId: string,
    texto: string,
    origem: string,
  ) => Promise<{ id: number }>
  resolverDestino: (
    empresaId: string,
    automacaoId: string,
    stepId: string,
    ramoId: string,
  ) => Promise<{ label: string; rotuloRamo: string } | null>
}

interface Grupo {
  empresaId: string
  texto: string
  total: number
  conversas: Set<string>
  votos: Map<string, { n: number; a: string; s: string; r: string }>
}

export function criarJob(prisma: PrismaClient, deps: DepsJob) {
  async function rodarJob(): Promise<{ grupos: number; promovidas: number; apagadas: number }> {
    const desde = new Date(Date.now() - 30 * 86_400_000)
    const rows = await prisma.mensagemNaoEntendida.findMany({
      where: { criadaEm: { gte: desde }, processada: false },
      select: {
        empresaId: true,
        conversaId: true,
        textoNormalizado: true,
        origem: true,
        destinoAutomacaoId: true,
        destinoStepId: true,
        destinoRamoId: true,
      },
      take: 50_000,
    })

    const grupos = new Map<string, Grupo>()
    for (const r of rows) {
      if (r.textoNormalizado.length < 3) continue // "k", "a", "ok"...
      if (r.origem === 'enquete') continue // enquete não tem ramos: nada a aprender
      if (r.textoNormalizado.includes(MARCA)) continue // tinha dado pessoal: nunca vira sugestão
      const chave = `${r.empresaId}|${r.textoNormalizado}`
      let g = grupos.get(chave)
      if (!g) {
        g = {
          empresaId: r.empresaId,
          texto: r.textoNormalizado,
          total: 0,
          conversas: new Set(),
          votos: new Map(),
        }
        grupos.set(chave, g)
      }
      g.total++
      if (r.conversaId) g.conversas.add(r.conversaId)
      if (r.destinoAutomacaoId && r.destinoStepId && r.destinoRamoId) {
        const k = `${r.destinoAutomacaoId}|${r.destinoStepId}|${r.destinoRamoId}`
        const v = g.votos.get(k)
        if (v) v.n++
        else
          g.votos.set(k, {
            n: 1,
            a: r.destinoAutomacaoId,
            s: r.destinoStepId,
            r: r.destinoRamoId,
          })
      }
    }

    const autoLigado = process.env.AUTO_PROMOVER === '1'
    let promovidas = 0

    for (const g of grupos.values()) {
      let top: { n: number; a: string; s: string; r: string } | null = null
      let totalVotos = 0
      for (const v of g.votos.values()) {
        totalVotos += v.n
        if (!top || v.n > top.n) top = v
      }
      const consistencia = top && totalVotos ? top.n / totalVotos : 0
      const confianca = top ? consistencia * Math.min(1, top.n / MIN_VOTOS) : 0
      const destino = top
        ? await deps.resolverDestino(g.empresaId, top.a, top.s, top.r)
        : null // ramo apagado/alterado no editor: sem destino válido
      const dados = {
        ocorrencias: g.total,
        automacaoId: destino && top ? top.a : null,
        stepId: destino && top ? top.s : null,
        ramoId: destino && top ? top.r : null,
        destinoLabel: destino?.label ?? null,
        confianca: destino ? confianca : 0,
      }

      let sug = await prisma.sugestaoFrase.findFirst({
        where: { empresaId: g.empresaId, textoNormalizado: g.texto },
      })
      if (!sug) {
        sug = await prisma.sugestaoFrase.create({
          data: {
            empresaId: g.empresaId,
            textoNormalizado: g.texto,
            textoSugerido: sugerirTexto(g.texto),
            ...dados,
          },
        })
      } else if (sug.status === 'pendente') {
        sug = await prisma.sugestaoFrase.update({ where: { id: sug.id }, data: dados })
      } else {
        continue // já aprovada/rejeitada/auto: não mexe
      }

      if (
        autoLigado &&
        sug.status === 'pendente' &&
        top &&
        destino &&
        !ROTULO_PROTEGIDO.test(destino.rotuloRamo) &&
        top.n >= MIN_VOTOS &&
        g.conversas.size >= MIN_CONVERSAS &&
        consistencia >= MIN_CONSISTENCIA
      ) {
        const frase = await deps.garantirFrase(
          g.empresaId,
          top.a,
          top.s,
          top.r,
          sug.textoSugerido,
          'auto',
        )
        await prisma.sugestaoFrase.update({
          where: { id: sug.id },
          data: { status: 'auto', fraseId: frase.id },
        })
        promovidas++
      }
    }

    if (promovidas) deps.invalidar()

    // Retenção: apaga mensagens antigas e sugestões paradas (padrão 90 dias, mínimo 7)
    const dias = Math.max(7, Number(process.env.APRENDIZADO_RETENCAO_DIAS ?? '90') || 90)
    const corte = new Date(Date.now() - dias * 86_400_000)
    const m = await prisma.mensagemNaoEntendida.deleteMany({ where: { criadaEm: { lt: corte } } })
    const sg = await prisma.sugestaoFrase.deleteMany({
      where: { status: { in: ['pendente', 'rejeitada'] }, atualizadaEm: { lt: corte } },
    })

    return { grupos: grupos.size, promovidas, apagadas: (m.count ?? 0) + (sg.count ?? 0) }
  }

  // Roda 1x por dia, por volta das 03h (horário de Brasília).
  function iniciarAgendador() {
    const ativo = process.env.APRENDIZADO_ATIVO
    if (!ativo || ativo === '0') return null
    let ultimoDia = ''
    const t = setInterval(async () => {
      const dia = hojeSP()
      if (horaSP() === 3 && ultimoDia !== dia) {
        ultimoDia = dia
        try {
          const r = await rodarJob()
          console.log('[aprendizado] job noturno', r)
        } catch (e) {
          console.error('[aprendizado] job noturno falhou', e)
        }
      }
    }, 30 * 60_000)
    t.unref?.()
    return t
  }

  return { rodarJob, iniciarAgendador }
}
