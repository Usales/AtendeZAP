/** Situação cadastral / comunicação do tenant. */

import { prisma } from './db.js'

export type SituacaoBase = 'paga' | 'teste' | 'suspensa'
export type SituacaoEfetiva = 'paga' | 'teste' | 'suspensa' | 'devedor'

export type EmpresaBilling = {
  situacao: string
  cicloDiaIni: number
  cicloDiaFim: number
  pagoAte: Date | null
  trialFim: Date | null
  disponivelDe: Date | null
  disponivelAte: Date | null
  createdAt: Date
}

export type BillingSnap = {
  situacao: SituacaoEfetiva
  situacaoBase: SituacaoBase
  podeComunicar: boolean
  motivoBloqueio: string | null
  trialFim: Date
  pagoAte: Date | null
  cicloDiaIni: number
  cicloDiaFim: number
  disponivelDe: Date | null
  disponivelAte: Date | null
}

const BASE: SituacaoBase[] = ['paga', 'teste', 'suspensa']
const FUSO_COBRANCA = 'America/Sao_Paulo'

/** Dia civil do ciclo de cobrança (loja BR), não UTC do servidor. */
export function diaCicloBilling(now: Date, fuso = FUSO_COBRANCA): number {
  const day = Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: fuso, day: 'numeric' }).format(now),
  )
  return Number.isFinite(day) ? day : now.getUTCDate()
}

export function addDays(d: Date, days: number) {
  const x = new Date(d.getTime())
  x.setUTCDate(x.getUTCDate() + days)
  return x
}

export function normalizeBase(s: string): SituacaoBase {
  return BASE.includes(s as SituacaoBase) ? (s as SituacaoBase) : 'teste'
}

export function trialEnd(e: Pick<EmpresaBilling, 'trialFim' | 'createdAt'>) {
  return e.trialFim ?? addDays(e.createdAt, 30)
}

/** Janela disponível/indisponível — site libera, comunicação não. */
function dentroDisponivel(e: EmpresaBilling, now: Date) {
  if (e.disponivelDe && now < e.disponivelDe) return false
  if (e.disponivelAte && now > e.disponivelAte) return false
  return true
}

/**
 * Em dia com cobertura?
 * - pagoAte no futuro → coberto até a virada
 * - sem cobertura: ok só entre cicloDiaIni e cicloDiaFim (America/Sao_Paulo); após a virada → atraso
 * Mesma regra para conta paga e para teste (quando usa ciclo).
 */
export function pagamentoEmDia(e: EmpresaBilling, now: Date) {
  if (e.pagoAte && now.getTime() <= e.pagoAte.getTime()) return true
  const day = diaCicloBilling(now)
  const ini = Math.min(Math.max(1, e.cicloDiaIni || 1), 28)
  const fim = Math.min(Math.max(ini, e.cicloDiaFim || ini), 28)
  return day >= ini && day <= fim
}

export function resolveBilling(e: EmpresaBilling, now = new Date()): BillingSnap {
  const situacaoBase = normalizeBase(e.situacao)
  const trialFim = trialEnd(e)
  const disp = dentroDisponivel(e, now)

  const snap = (
    situacao: SituacaoEfetiva,
    podeComunicar: boolean,
    motivoBloqueio: string | null,
  ): BillingSnap => ({
    situacao,
    situacaoBase,
    podeComunicar,
    motivoBloqueio,
    trialFim,
    pagoAte: e.pagoAte,
    cicloDiaIni: e.cicloDiaIni,
    cicloDiaFim: e.cicloDiaFim,
    disponivelDe: e.disponivelDe,
    disponivelAte: e.disponivelAte,
  })

  if (situacaoBase === 'suspensa') {
    return snap('suspensa', false, 'Conta suspensa')
  }

  if (situacaoBase === 'teste') {
    // teste 30 dias: a “virada” é trialFim (mesmo efeito de não pagar no vencimento)
    if (now.getTime() > trialFim.getTime()) {
      return snap('devedor', false, 'Período de teste encerrado')
    }
    if (!disp) return snap('teste', false, 'Fora da janela de comunicação')
    return snap('teste', true, null)
  }

  // paga
  if (!pagamentoEmDia(e, now)) {
    return snap('devedor', false, 'Pagamento em atraso')
  }
  if (!disp) return snap('paga', false, 'Fora da janela de comunicação')
  return snap('paga', true, null)
}

export class OutboundBlockedError extends Error {
  situacao: SituacaoEfetiva
  constructor(snap: BillingSnap) {
    super(snap.motivoBloqueio || 'Comunicação bloqueada')
    this.name = 'OutboundBlockedError'
    this.situacao = snap.situacao
  }
}

export async function assertOutboundAllowed(empresaId: string) {
  const e = await prisma.empresa.findUnique({ where: { id: empresaId } })
  if (!e) throw new Error('Empresa não encontrada')
  // Empresa.inativa = plano desligado: bloqueia envio, preserva todos os dados.
  if (!e.ativa) {
    throw new OutboundBlockedError({
      situacao: 'suspensa',
      situacaoBase: 'suspensa',
      podeComunicar: false,
      motivoBloqueio: 'Empresa desativada',
      trialFim: trialEnd(e),
      pagoAte: e.pagoAte,
      cicloDiaIni: e.cicloDiaIni,
      cicloDiaFim: e.cicloDiaFim,
      disponivelDe: e.disponivelDe,
      disponivelAte: e.disponivelAte,
    })
  }
  const snap = resolveBilling(e)
  if (!snap.podeComunicar) throw new OutboundBlockedError(snap)
  return snap
}
