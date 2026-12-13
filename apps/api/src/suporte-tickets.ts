import { isDentroHorario } from './horario.js'
import type { PrismaClient } from '@prisma/client'

export const SUPORTE_STATUS = ['em_espera', 'em_atendimento', 'fora_hora', 'encerrado'] as const
export type SuporteStatus = (typeof SUPORTE_STATUS)[number]

export const SUPORTE_PRIORIDADES = ['baixa', 'normal', 'alta', 'urgente'] as const
export type SuportePrioridade = (typeof SUPORTE_PRIORIDADES)[number]

const OPEN_STATUSES: SuporteStatus[] = ['em_espera', 'em_atendimento', 'fora_hora']

/** Default: seg–sex 09–18 America/Sao_Paulo. Override via SUPORTE_HORARIOS_JSON. */
export function suporteHorariosJson(): string {
  const raw = (process.env.SUPORTE_HORARIOS_JSON || '').trim()
  if (raw) return raw
  return JSON.stringify({
    fuso: 'America/Sao_Paulo',
    seg: [['09:00', '18:00']],
    ter: [['09:00', '18:00']],
    qua: [['09:00', '18:00']],
    qui: [['09:00', '18:00']],
    sex: [['09:00', '18:00']],
    sab: [],
    dom: [],
  })
}

export function statusInicialNovoTicket(now = new Date()): SuporteStatus {
  return isDentroHorario(suporteHorariosJson(), now) ? 'em_espera' : 'fora_hora'
}

export function assuntoFromTexto(texto: string, max = 80): string {
  const t = texto.replace(/\s+/g, ' ').trim()
  if (!t) return 'Novo ticket'
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`
}

export function isOpenStatus(status: string): boolean {
  return OPEN_STATUSES.includes(status as SuporteStatus)
}

export async function nextTicketNumero(prisma: PrismaClient): Promise<number> {
  const last = await prisma.suporteTicket.findFirst({
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  return (last?.numero ?? 0) + 1
}

/** Ticket aberto da empresa (não encerrado), se existir. */
export async function findOpenTicket(prisma: PrismaClient, empresaId: string) {
  return prisma.suporteTicket.findFirst({
    where: { empresaId, status: { in: [...OPEN_STATUSES] } },
    orderBy: { ultimaMsgAt: 'desc' },
  })
}

export async function ensureOpenTicket(
  prisma: PrismaClient,
  empresaId: string,
  opts?: { textoAssunto?: string; now?: Date },
) {
  const existing = await findOpenTicket(prisma, empresaId)
  if (existing) return existing
  const now = opts?.now ?? new Date()
  const numero = await nextTicketNumero(prisma)
  return prisma.suporteTicket.create({
    data: {
      numero,
      empresaId,
      status: statusInicialNovoTicket(now),
      assunto: assuntoFromTexto(opts?.textoAssunto || ''),
      ultimaMsgAt: now,
    },
  })
}

/** Migra msgs sem ticket → 1 ticket por empresa. */
export async function migrateOrphanSuporteMsgs(prisma: PrismaClient) {
  const orphans = await prisma.suporteMsg.findMany({
    where: { ticketId: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true, empresaId: true, texto: true, createdAt: true },
  })
  if (!orphans.length) return { empresas: 0, msgs: 0 }

  const byEmp = new Map<string, typeof orphans>()
  for (const m of orphans) {
    const list = byEmp.get(m.empresaId) ?? []
    list.push(m)
    byEmp.set(m.empresaId, list)
  }

  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000
  let msgs = 0
  for (const [empresaId, list] of byEmp) {
    const last = list[list.length - 1]!
    const status: SuporteStatus = last.createdAt.getTime() >= weekAgo ? 'em_espera' : 'encerrado'
    const ticket = await prisma.suporteTicket.create({
      data: {
        numero: await nextTicketNumero(prisma),
        empresaId,
        status,
        assunto: assuntoFromTexto(list.find((x) => x.texto.trim())?.texto || 'Histórico'),
        ultimaMsgAt: last.createdAt,
        encerradoAt: status === 'encerrado' ? last.createdAt : null,
      },
    })
    await prisma.suporteMsg.updateMany({
      where: { id: { in: list.map((m) => m.id) } },
      data: { ticketId: ticket.id },
    })
    msgs += list.length
  }
  return { empresas: byEmp.size, msgs }
}

// ponytail: self-check — rodar via `npx tsx src/suporte-tickets-check.ts`
export function __selfcheckStatusInicial() {
  const openDay = new Date('2026-06-10T15:00:00-03:00') // qua 15h
  const closed = new Date('2026-06-10T22:00:00-03:00') // qua 22h
  const prev = process.env.SUPORTE_HORARIOS_JSON
  delete process.env.SUPORTE_HORARIOS_JSON
  console.assert(statusInicialNovoTicket(openDay) === 'em_espera', 'dentro → em_espera')
  console.assert(statusInicialNovoTicket(closed) === 'fora_hora', 'fora → fora_hora')
  if (prev !== undefined) process.env.SUPORTE_HORARIOS_JSON = prev
  console.assert(assuntoFromTexto('  oi  ').length > 0)
  console.assert(assuntoFromTexto('a'.repeat(100)).endsWith('…'))
  console.assert(isOpenStatus('em_espera') && !isOpenStatus('encerrado'))
}
