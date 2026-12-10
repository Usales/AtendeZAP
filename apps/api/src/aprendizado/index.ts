import type { PrismaClient } from '@prisma/client'
import { normalizeIntentText, scoreIntentPhrase, type IntentRamo } from '../automacao-fluxo.js'
import { criarJob, hojeSP } from './job.js'
import { mascararDados } from './privacidade.js'

export type Id = string | number

// 0 = desligado (o bot fica idêntico ao de hoje)
// 1 = observação: só registra o que não foi entendido
// 2 = ativo: além de registrar, soma as frases aprendidas aos ramos de intenção
export type Modo = 0 | 1 | 2

const MIN_SCORE = 0.55 // mesmo limite padrão do matchIntentRamos
const TTL_MS = 60_000
const JANELA_VINCULO_MS = 3 * 60_000 // falha → ramo em até 3 min na mesma conversa

export function modoPara(empresaId: Id): Modo {
  const v = Number(process.env.APRENDIZADO_ATIVO ?? '0')
  if (v !== 1 && v !== 2) return 0
  const lista = (process.env.APRENDIZADO_EMPRESAS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (lista.length && !lista.includes(String(empresaId))) return 0
  return v as Modo
}

interface FluxoMin {
  steps?: Array<{
    id?: string
    tipo?: string
    texto?: string
    ramos?: Array<{ id?: string; rotulo?: string }>
  }>
}

const chaveRamo = (a: string, s: string, r: string) => `${a}|${s}|${r}`

export function criarAprendizado(prisma: PrismaClient) {
  const cache = new Map<string, { ate: number; porRamo: Map<string, string[]> }>()

  function invalidar() {
    cache.clear()
  }

  async function carregar(empresaId: string) {
    const c = cache.get(empresaId)
    if (c && c.ate > Date.now()) return c
    const rows = await prisma.fraseAprendida.findMany({
      where: { empresaId, ativa: true },
      select: { automacaoId: true, stepId: true, ramoId: true, texto: true },
    })
    const porRamo = new Map<string, string[]>()
    for (const r of rows as Array<{
      automacaoId: string
      stepId: string
      ramoId: string
      texto: string
    }>) {
      const k = chaveRamo(r.automacaoId, r.stepId, r.ramoId)
      const arr = porRamo.get(k)
      if (arr) arr.push(r.texto)
      else porRamo.set(k, [r.texto])
    }
    const novo = { ate: Date.now() + TTL_MS, porRamo }
    cache.set(empresaId, novo)
    return novo
  }

  async function metrica(empresaId: Id, campo: 'falhas' | 'resgates') {
    const e = String(empresaId)
    const data = hojeSP()
    await prisma.metricaDia.upsert({
      where: { empresaId_data: { empresaId: e, data } },
      create: {
        empresaId: e,
        data,
        falhas: campo === 'falhas' ? 1 : 0,
        resgates: campo === 'resgates' ? 1 : 0,
      },
      update: { [campo]: { increment: 1 } },
    })
  }

  /**
   * Devolve os ramos com as frases aprendidas somadas (só no modo 2).
   * Se não houver nada a somar, devolve o MESMO array recebido.
   * Nunca lança erro: em qualquer falha devolve os ramos originais.
   */
  async function ramosEnriquecidos(
    empresaId: Id,
    automacaoId: string,
    stepId: string,
    ramos: IntentRamo[],
  ): Promise<IntentRamo[]> {
    if (modoPara(empresaId) !== 2) return ramos
    try {
      const { porRamo } = await carregar(String(empresaId))
      if (porRamo.size === 0) return ramos
      let mudou = false
      const out = ramos.map((r) => {
        const extra = porRamo.get(chaveRamo(automacaoId, stepId, r.id))
        if (!extra?.length) return r
        mudou = true
        return { ...r, frases: [...r.frases, ...extra] }
      })
      return mudou ? out : ramos
    } catch (e) {
      console.error('[aprendizado] ramosEnriquecidos', e)
      return ramos
    }
  }

  /** Registra uma mensagem de texto que o bot não entendeu. Nunca lança erro. */
  async function aoNaoEntender(p: {
    empresaId: Id
    conversaId?: Id | null
    texto: string
    origem?: 'global' | 'intencao' | 'enquete'
    automacaoId?: string | null
    stepId?: string | null
  }): Promise<void> {
    if (modoPara(p.empresaId) === 0) return
    try {
      // dados pessoais são mascarados ANTES de gravar (o texto cru nunca vai para o banco)
      const seguro = mascararDados(p.texto).texto
      const norm = normalizeIntentText(seguro)
      if (norm.length < 3) return
      await prisma.mensagemNaoEntendida.create({
        data: {
          empresaId: String(p.empresaId),
          conversaId: p.conversaId == null ? null : String(p.conversaId),
          texto: seguro.slice(0, 500),
          textoNormalizado: norm.slice(0, 500),
          origem: p.origem ?? 'global',
          automacaoId: p.automacaoId ?? null,
          stepId: p.stepId ?? null,
        },
      })
      await metrica(p.empresaId, 'falhas')
    } catch (e) {
      console.error('[aprendizado] aoNaoEntender', e)
    }
  }

  /**
   * Chamar quando um ramo de intenção casou. Faz duas coisas:
   *  1) liga a última falha recente da conversa a este ramo (o "desfecho");
   *  2) se o casamento só aconteceu por causa de uma frase aprendida,
   *     conta o resgate. Nunca lança erro.
   */
  async function aoCasarRamo(p: {
    empresaId: Id
    conversaId?: Id | null
    automacaoId: string
    stepId: string
    ramo: IntentRamo
    texto: string
  }): Promise<void> {
    if (modoPara(p.empresaId) === 0) return
    try {
      const empresaId = String(p.empresaId)

      if (p.conversaId != null) {
        const ultima = await prisma.mensagemNaoEntendida.findFirst({
          where: {
            empresaId,
            conversaId: String(p.conversaId),
            destinoRamoId: null,
            criadaEm: { gte: new Date(Date.now() - JANELA_VINCULO_MS) },
          },
          orderBy: { criadaEm: 'desc' },
        })
        if (ultima) {
          await prisma.mensagemNaoEntendida.update({
            where: { id: ultima.id },
            data: {
              destinoAutomacaoId: p.automacaoId,
              destinoStepId: p.stepId,
              destinoRamoId: p.ramo.id,
            },
          })
        }
      }

      const { porRamo } = await carregar(empresaId)
      const aprendidas = porRamo.get(chaveRamo(p.automacaoId, p.stepId, p.ramo.id)) ?? []
      if (aprendidas.length) {
        const set = new Set(aprendidas)
        const originais = p.ramo.frases.filter((f) => !set.has(normalizeIntentText(f)))
        const melhorOriginal = originais.reduce(
          (m, f) => Math.max(m, scoreIntentPhrase(p.texto, f)),
          0,
        )
        let melhorTexto = ''
        let melhorAprendida = 0
        for (const f of aprendidas) {
          const sc = scoreIntentPhrase(p.texto, f)
          if (sc > melhorAprendida) {
            melhorAprendida = sc
            melhorTexto = f
          }
        }
        if (melhorAprendida >= MIN_SCORE && melhorOriginal < MIN_SCORE) {
          await metrica(empresaId, 'resgates')
          await prisma.fraseAprendida.updateMany({
            where: {
              empresaId,
              automacaoId: p.automacaoId,
              stepId: p.stepId,
              ramoId: p.ramo.id,
              texto: melhorTexto,
              ativa: true,
            },
            data: { usos: { increment: 1 } },
          })
        }
      }
    } catch (e) {
      console.error('[aprendizado] aoCasarRamo', e)
    }
  }

  async function garantirFrase(
    empresaId: string,
    automacaoId: string,
    stepId: string,
    ramoId: string,
    texto: string,
    origem: string,
  ): Promise<{ id: number }> {
    const existente = await prisma.fraseAprendida.findFirst({
      where: { empresaId, automacaoId, stepId, ramoId, texto },
    })
    if (existente) {
      if (!existente.ativa) {
        await prisma.fraseAprendida.update({
          where: { id: existente.id },
          data: { ativa: true },
        })
      }
      invalidar()
      return { id: existente.id }
    }
    const nova = await prisma.fraseAprendida.create({
      data: { empresaId, automacaoId, stepId, ramoId, texto, origem },
    })
    invalidar()
    return { id: nova.id }
  }

  /** Confere se o ramo ainda existe no fluxo e devolve um rótulo legível. */
  async function resolverDestino(
    empresaId: string,
    automacaoId: string,
    stepId: string,
    ramoId: string,
  ): Promise<{ label: string; rotuloRamo: string } | null> {
    const row = await prisma.automacao.findFirst({
      where: { id: automacaoId, empresaId },
    })
    if (!row) return null
    try {
      const doc = JSON.parse(row.fluxoJson || '{}') as FluxoMin
      const step = doc.steps?.find((s) => s.id === stepId && s.tipo === 'intencao')
      const ramo = step?.ramos?.find((r) => r.id === ramoId)
      if (!step || !ramo) return null
      const rotuloRamo = String(ramo.rotulo ?? 'Ramo')
      const passo = String(step.texto ?? '').trim().slice(0, 40) || 'Intenção'
      return { label: `${row.titulo} › ${passo} › ${rotuloRamo}`, rotuloRamo }
    } catch {
      return null
    }
  }

  /** Todos os ramos de intenção da empresa (para o seletor de destino no painel). */
  async function listarDestinos(empresaId: string) {
    const rows = await prisma.automacao.findMany({ where: { empresaId } })
    const out: Array<{
      automacaoId: string
      automacaoTitulo: string
      stepId: string
      stepTexto: string
      ramoId: string
      ramoRotulo: string
      label: string
    }> = []
    for (const a of rows) {
      try {
        const doc = JSON.parse(a.fluxoJson || '{}') as FluxoMin
        for (const s of doc.steps ?? []) {
          if (s.tipo !== 'intencao' || !s.id) continue
          for (const r of s.ramos ?? []) {
            if (!r.id) continue
            const passo = String(s.texto ?? '').trim().slice(0, 40) || 'Intenção'
            const rot = String(r.rotulo ?? 'Ramo')
            out.push({
              automacaoId: a.id,
              automacaoTitulo: a.titulo,
              stepId: s.id,
              stepTexto: passo,
              ramoId: r.id,
              ramoRotulo: rot,
              label: `${a.titulo} › ${passo} › ${rot}`,
            })
          }
        }
      } catch {
        /* fluxo inválido: ignora */
      }
    }
    return out
  }

  const job = criarJob(prisma, { invalidar, garantirFrase, resolverDestino })

  return {
    modoPara,
    ramosEnriquecidos,
    aoNaoEntender,
    aoCasarRamo,
    garantirFrase,
    resolverDestino,
    listarDestinos,
    invalidar,
    rodarJob: job.rodarJob,
    iniciarAgendador: job.iniciarAgendador,
  }
}

export type Aprendizado = ReturnType<typeof criarAprendizado>
