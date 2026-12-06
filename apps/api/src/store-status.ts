import type { Configuracao } from '@prisma/client'

const FUSO = 'America/Sao_Paulo'

type Horarios = {
  fuso?: string
  abre?: string // HH:MM
  fecha?: string
  fechado?: string[] // ex: terça / terca
}

const DIA: Record<string, string> = {
  Sun: 'domingo',
  Mon: 'segunda',
  Tue: 'terca',
  Wed: 'quarta',
  Thu: 'quinta',
  Fri: 'sexta',
  Sat: 'sabado',
}

function parseHm(s: string): number {
  const [h, m] = s.split(':').map(Number)
  return h * 60 + (m || 0)
}

export function statusLoja(cfg: Configuracao | null, agora = new Date()): { ok: boolean; msg: string } {
  if (!cfg) return { ok: false, msg: 'Loja sem configuração.' }
  if (!cfg.lojaAberta || cfg.lojaPausada) {
    return { ok: false, msg: 'No momento não estamos aceitando pedidos. Você pode ver o cardápio no menu.' }
  }
  if (cfg.lojaLotada) {
    return {
      ok: false,
      msg: `Estamos com muita demanda (espera ~${cfg.tempoEsperaMin} min). Pedidos novos pausados. Digite *menu*.`,
    }
  }

  let horarios: Horarios = {}
  try {
    horarios = JSON.parse(cfg.horariosJson || '{}') as Horarios
  } catch {
    horarios = {}
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: horarios.fuso || FUSO,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(agora)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const dia = DIA[get('weekday')] ?? ''
  const minutos = Number(get('hour')) * 60 + Number(get('minute'))
  const fechados = (horarios.fechado ?? []).map((d) =>
    d
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, ''),
  )
  if (fechados.includes(dia)) {
    return { ok: false, msg: 'Hoje estamos fechados. Digite *menu* para ver o cardápio.' }
  }
  const abre = parseHm(horarios.abre ?? '18:00')
  const fecha = parseHm(horarios.fecha ?? '23:00')
  if (minutos < abre || minutos >= fecha) {
    return {
      ok: false,
      msg: `Fora do horário (${horarios.abre ?? '18:00'}–${horarios.fecha ?? '23:00'}). Digite *menu*.`,
    }
  }
  return { ok: true, msg: 'ok' }
}
