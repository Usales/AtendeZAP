/**
 * Runnable check: npx tsx src/billing.selfcheck.ts
 * Fail-fast se a lógica de situação cadastral quebrar.
 */
import { addDays, pagamentoEmDia, resolveBilling, type EmpresaBilling } from './billing.js'

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg)
}

const base: EmpresaBilling = {
  situacao: 'teste',
  cicloDiaIni: 1,
  cicloDiaFim: 5,
  pagoAte: null,
  trialFim: null,
  disponivelDe: null,
  disponivelAte: null,
  createdAt: new Date('2026-01-01T12:00:00Z'),
}

{
  const now = new Date('2026-01-15T12:00:00Z')
  const s = resolveBilling({ ...base, trialFim: addDays(base.createdAt, 30) }, now)
  assert(s.situacao === 'teste' && s.podeComunicar, 'teste dentro do período deve comunicar')
}

{
  const now = new Date('2026-02-05T12:00:00Z')
  const s = resolveBilling({ ...base, trialFim: addDays(base.createdAt, 30) }, now)
  assert(s.situacao === 'devedor' && !s.podeComunicar, 'teste expirado → devedor')
}

{
  const now = new Date('2026-03-10T12:00:00Z')
  const s = resolveBilling(
    {
      ...base,
      situacao: 'paga',
      pagoAte: new Date('2026-03-01T00:00:00Z'),
      cicloDiaIni: 1,
      cicloDiaFim: 5,
    },
    now,
  )
  assert(s.situacao === 'devedor' && !s.podeComunicar, 'paga após virada sem renovar → devedor')
}

{
  const now = new Date('2026-03-03T12:00:00Z')
  const e = {
    ...base,
    situacao: 'paga' as const,
    pagoAte: null,
    cicloDiaIni: 1,
    cicloDiaFim: 5,
  }
  assert(pagamentoEmDia(e, now), 'ainda na janela dia 1–5')
  const s = resolveBilling(e, now)
  assert(s.situacao === 'paga' && s.podeComunicar, 'paga na janela de cobrança')
}

{
  // 23h BRT do dia 5 = ainda ciclo 1–5; em UTC já é dia 6 → bug antigo
  const now = new Date('2026-03-05T23:00:00-03:00')
  const e = {
    ...base,
    situacao: 'paga' as const,
    pagoAte: null,
    cicloDiaIni: 1,
    cicloDiaFim: 5,
  }
  assert(pagamentoEmDia(e, now), '23h BRT do dia 5 ainda na janela (não UTC)')
  const s = resolveBilling(e, now)
  assert(s.situacao === 'paga' && s.podeComunicar, 'paga às 23h SP no fim do ciclo')
}

{
  const now = new Date('2026-03-10T12:00:00Z')
  const s = resolveBilling(
    {
      ...base,
      situacao: 'paga',
      pagoAte: new Date('2026-04-01T00:00:00Z'),
      disponivelDe: new Date('2026-03-01T00:00:00Z'),
      disponivelAte: new Date('2026-03-05T00:00:00Z'),
    },
    now,
  )
  assert(s.situacao === 'paga' && !s.podeComunicar, 'fora disponível → status paga, sem comunicação')
}

{
  const now = new Date('2026-03-10T12:00:00Z')
  const s = resolveBilling({ ...base, situacao: 'suspensa' }, now)
  assert(s.situacao === 'suspensa' && !s.podeComunicar, 'suspensa bloqueia')
}

console.log('billing.selfcheck: ok')
