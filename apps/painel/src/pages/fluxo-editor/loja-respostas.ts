/** Templates do nó Loja. Espelha apps/api/src/loja-replies.ts */

export type LojaReplyCfg = {
  lojaAberta: boolean
  lojaPausada: boolean
  lojaLotada: boolean
  entregaAtiva: boolean
  retiradaAtiva: boolean
  tempoEsperaMin: number
  chavePix: string
  enderecoTexto: string
  siteCardapioUrl: string
  horariosJson?: string
  msgForaHora?: string | null
  textosJson?: string | null
}

const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'] as const
const DIA_LABEL: Record<(typeof DIAS)[number], string> = {
  dom: 'Dom',
  seg: 'Seg',
  ter: 'Ter',
  qua: 'Qua',
  qui: 'Qui',
  sex: 'Sex',
  sab: 'Sáb',
}

export function horariosResumo(json: string | undefined): string {
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(json || '{}') as Record<string, unknown>
  } catch {
    return 'Horário não configurado.'
  }
  const linhas: string[] = []
  for (const d of DIAS) {
    const slots = Array.isArray(raw[d]) ? (raw[d] as [string, string][]) : []
    if (!slots.length) continue
    linhas.push(`${DIA_LABEL[d]}: ${slots.map(([a, b]) => `${a}–${b}`).join(', ')}`)
  }
  return linhas.length ? linhas.join('\n') : 'Horário não configurado.'
}

export function lojaGatilhoKey(campo: string, cfg: LojaReplyCfg): string {
  switch (campo) {
    case 'status':
      if (!cfg.lojaAberta) return 'status_fechada'
      if (cfg.lojaPausada) return 'status_pausada'
      return 'status_aberta'
    case 'lotada':
      return cfg.lojaLotada ? 'lotada_on' : 'lotada_off'
    case 'entrega':
      return cfg.entregaAtiva ? 'entrega_on' : 'entrega_off'
    case 'retirada':
      return cfg.retiradaAtiva ? 'retirada_on' : 'retirada_off'
    case 'pix':
      return (cfg.chavePix || '').trim() ? 'pix' : 'pix_vazio'
    case 'endereco':
      return (cfg.enderecoTexto || '').trim() ? 'endereco' : 'endereco_vazio'
    case 'cardapio':
      return (cfg.siteCardapioUrl || '').trim() ? 'cardapio' : 'cardapio_vazio'
    default:
      return campo
  }
}

export function defaultLojaTemplate(key: string): string {
  switch (key) {
    case 'status_fechada':
      return 'A {nome} está fechada no momento.'
    case 'status_pausada':
      return 'A {nome} está pausada no momento.'
    case 'status_aberta':
      return 'A {nome} está aberta.'
    case 'horario':
      return 'Horário de funcionamento — {nome}:\n{horario}'
    case 'lotada_on':
      return 'Sim, a {nome} está lotada no momento. Pode haver espera extra.'
    case 'lotada_off':
      return 'Não — a {nome} não está lotada agora.'
    case 'entrega_on':
      return 'Sim, fazemos entrega.'
    case 'entrega_off':
      return 'No momento não estamos fazendo entrega.'
    case 'retirada_on':
      return 'Sim, você pode retirar no local.'
    case 'retirada_off':
      return 'No momento não estamos atendendo retirada.'
    case 'espera':
      return 'Tempo médio de espera: {espera} min.'
    case 'pix':
      return 'Chave Pix da {nome}:\n{pix}'
    case 'pix_vazio':
      return 'Ainda não configuramos a chave Pix.'
    case 'endereco':
      return 'Endereço da {nome}:\n{endereco}'
    case 'endereco_vazio':
      return 'Endereço ainda não configurado.'
    case 'cardapio':
      return 'Cardápio online:\n{url}'
    case 'cardapio_vazio':
      return 'Link do cardápio ainda não configurado.'
    case 'fora_hora':
      return '{fora_hora}'
    default:
      return ''
  }
}

export function lojaVars(cfg: LojaReplyCfg, nome = 'loja'): Record<string, string> {
  const n = nome.trim() || 'loja'
  const fora = (cfg.msgForaHora || '').trim()
  return {
    nome: n,
    horario: horariosResumo(cfg.horariosJson),
    espera: String(Math.max(5, cfg.tempoEsperaMin || 5)),
    pix: (cfg.chavePix || '').trim(),
    endereco: (cfg.enderecoTexto || '').trim(),
    url: (cfg.siteCardapioUrl || '').trim(),
    fora_hora: fora || `Estamos fora do horário agora.\n${horariosResumo(cfg.horariosJson)}`,
  }
}

export function applyLojaTemplate(tpl: string, vars: Record<string, string>): string {
  let out = tpl
  for (const k of Object.keys(vars).sort((a, b) => vars[b]!.length - vars[a]!.length)) {
    out = out.split(`{${k}}`).join(vars[k] ?? '')
  }
  return out
}

export function extractLojaTemplate(display: string, vars: Record<string, string>): string {
  let out = display
  for (const k of Object.keys(vars).sort((a, b) => vars[b]!.length - vars[a]!.length)) {
    const v = vars[k]
    if (!v) continue
    out = out.split(v).join(`{${k}}`)
  }
  return out
}

export function parseLojaGatilhos(textosJson?: string | null): Record<string, string> {
  try {
    const t = JSON.parse(textosJson || '{}') as { lojaGatilhos?: unknown }
    const g = t.lojaGatilhos
    if (!g || typeof g !== 'object') return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(g as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

export function previewLojaReply(campo: string, cfg: LojaReplyCfg, nome = 'loja'): string {
  const key = lojaGatilhoKey(campo, cfg)
  const vars = lojaVars(cfg, nome)
  const custom = parseLojaGatilhos(cfg.textosJson)[key]
  const tpl = custom?.trim() || defaultLojaTemplate(key)
  return applyLojaTemplate(tpl, vars)
}
