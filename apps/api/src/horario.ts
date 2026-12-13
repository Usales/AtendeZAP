type HorariosMap = Record<string, [string, string][]>

const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'] as const
const FUSO = 'America/Sao_Paulo'
const WD: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

function parseHm(hm: string): number {
  const [h, m] = hm.split(':').map((x) => Number(x))
  if (!Number.isFinite(h) || !Number.isFinite(m)) return -1
  return h * 60 + m
}

/** Relógio da loja em America/Sao_Paulo (não depende do fuso do servidor). */
export function agoraLoja(now = new Date(), fuso = FUSO): { day: number; mins: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const day = WD[get('weekday')] ?? 0
  const mins = Number(get('hour')) * 60 + Number(get('minute'))
  return { day, mins }
}

function fusoFromRaw(raw: Record<string, unknown>): string {
  return typeof raw.fuso === 'string' && raw.fuso.trim() ? raw.fuso.trim() : FUSO
}

/** True se a loja configurou ao menos um slot (ou legado abre/fecha). Sem grade = não restringe. */
export function temHorarioConfigurado(horariosJson: string | null | undefined): boolean {
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(horariosJson || '{}') as Record<string, unknown>
  } catch {
    return false
  }
  if (typeof raw.abre === 'string' && typeof raw.fecha === 'string') return true
  return DIAS.some((d) => {
    const slots = raw[d]
    return Array.isArray(slots) && slots.some((s) => Array.isArray(s) && s[0] && s[1])
  })
}

/** Aceita formato novo {seg:[[18:00,23:00]],...} ou legado {abre,fecha,fechado}. */
export function isDentroHorario(horariosJson: string | null | undefined, now = new Date()): boolean {
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(horariosJson || '{}') as Record<string, unknown>
  } catch {
    return true
  }
  // Nenhum dia aberto = horário comercial desligado (não força “fora de hora”)
  if (!temHorarioConfigurado(horariosJson)) return true

  const { day, mins } = agoraLoja(now, fusoFromRaw(raw))

  // legado
  if (typeof raw.abre === 'string' && typeof raw.fecha === 'string') {
    const fechado = Array.isArray(raw.fechado) ? (raw.fechado as string[]) : []
    const nomes = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado']
    const short = DIAS[day]
    const closed = fechado.map((d) =>
      d
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{M}/gu, ''),
    )
    if (
      closed.includes(nomes[day]!) ||
      closed.includes(short!) ||
      (day === 2 && (closed.includes('terca') || closed.includes('terça')))
    ) {
      return false
    }
    const a = parseHm(raw.abre)
    const f = parseHm(raw.fecha)
    if (a < 0 || f < 0) return true
    if (f > a) return mins >= a && mins < f
    return mins >= a || mins < f
  }

  const map = raw as HorariosMap
  const key = DIAS[day]!
  const slots = Array.isArray(map[key]) ? map[key]! : []
  if (!slots.length) return false
  return slots.some(([ini, fim]) => {
    const a = parseHm(ini)
    const f = parseHm(fim)
    if (a < 0 || f < 0) return false
    if (f > a) return mins >= a && mins < f
    return mins >= a || mins < f
  })
}

const DIA_LABEL: Record<(typeof DIAS)[number], string> = {
  dom: 'Domingo',
  seg: 'Segunda',
  ter: 'Terça',
  qua: 'Quarta',
  qui: 'Quinta',
  sex: 'Sexta',
  sab: 'Sábado',
}

/** Resumo da semana p/ respostas do nó Dados da loja. */
export function horariosSemanaLabel(horariosJson: string | null | undefined): string {
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(horariosJson || '{}') as Record<string, unknown>
  } catch {
    return 'Horário não configurado.'
  }
  if (typeof raw.abre === 'string' && typeof raw.fecha === 'string') {
    const fechado = Array.isArray(raw.fechado) ? (raw.fechado as string[]) : []
    const abertos = DIAS.filter((d) => {
      const closed = fechado.some((x) => {
        const n = x
          .toLowerCase()
          .normalize('NFD')
          .replace(/\p{M}/gu, '')
        return n === d || n.startsWith(DIA_LABEL[d].toLowerCase().slice(0, 3))
      })
      return !closed
    })
    if (!abertos.length) return 'Sem dias de funcionamento configurados.'
    const primeiro = abertos[0]!
    const ultimo = abertos[abertos.length - 1]!
    const faixa = `${raw.abre} às ${raw.fecha}`
    if (abertos.length === 7) return `Todos os dias, das ${faixa}.`
    if (abertos.length >= 2 && abertos.every((d, i) => i === 0 || DIAS.indexOf(d) === DIAS.indexOf(abertos[i - 1]!) + 1)) {
      return `De ${DIA_LABEL[primeiro]} a ${DIA_LABEL[ultimo]}, das ${faixa}.`
    }
    return `${abertos.map((d) => DIA_LABEL[d]).join(', ')}: das ${faixa}.`
  }
  const linhas: string[] = []
  for (const d of DIAS) {
    const slots = Array.isArray((raw as HorariosMap)[d])
      ? ((raw as HorariosMap)[d] as [string, string][])
      : []
    if (!slots.length) {
      linhas.push(`${DIA_LABEL[d]}: fechado`)
      continue
    }
    linhas.push(`${DIA_LABEL[d]}: ${slots.map(([a, b]) => `${a} às ${b}`).join(', ')}`)
  }
  return linhas.length ? linhas.join('\n') : 'Horário não configurado.'
}

/** Texto amigável do slot de hoje (p/ mensagem fora de hora). */
export function horarioHojeLabel(horariosJson: string | null | undefined, now = new Date()): string {
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(horariosJson || '{}') as Record<string, unknown>
  } catch {
    return '—'
  }
  const { day } = agoraLoja(now, fusoFromRaw(raw))
  if (typeof raw.abre === 'string' && typeof raw.fecha === 'string') {
    return `${raw.abre}–${raw.fecha}`
  }
  const slots = Array.isArray((raw as HorariosMap)[DIAS[day]!])
    ? ((raw as HorariosMap)[DIAS[day]!] as [string, string][])
    : []
  if (!slots.length) return 'fechado hoje'
  return slots.map(([a, b]) => `${a}–${b}`).join(', ')
}

export function lojaOperacional(
  cfg: {
    lojaAberta: boolean
    lojaPausada: boolean
    horariosJson: string
  } | null,
  now = new Date(),
): { aberta: boolean; motivo: 'ok' | 'fechada' | 'pausada' | 'fora_horario' } {
  if (!cfg) return { aberta: true, motivo: 'ok' }
  if (!cfg.lojaAberta) return { aberta: false, motivo: 'fechada' }
  if (cfg.lojaPausada) return { aberta: false, motivo: 'pausada' }
  if (!isDentroHorario(cfg.horariosJson, now)) return { aberta: false, motivo: 'fora_horario' }
  return { aberta: true, motivo: 'ok' }
}
