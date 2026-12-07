import type { Configuracao } from '@prisma/client'
import { horarioHojeLabel, lojaOperacional } from './horario.js'

export function statusLoja(cfg: Configuracao | null, agora = new Date()): { ok: boolean; msg: string } {
  if (!cfg) return { ok: false, msg: 'Loja sem configuração.' }
  if (cfg.lojaLotada) {
    return {
      ok: false,
      msg: `Estamos com muita demanda (espera ~${cfg.tempoEsperaMin} min). Pedidos novos pausados. Digite *menu*.`,
    }
  }
  const op = lojaOperacional(cfg, agora)
  if (op.motivo === 'fechada' || op.motivo === 'pausada') {
    return { ok: false, msg: 'No momento não estamos aceitando pedidos. Você pode ver o cardápio no menu.' }
  }
  if (op.motivo === 'fora_horario') {
    const faixa = horarioHojeLabel(cfg.horariosJson, agora)
    return {
      ok: false,
      msg: `Fora do horário (${faixa}). Digite *menu*.`,
    }
  }
  return { ok: true, msg: 'ok' }
}
