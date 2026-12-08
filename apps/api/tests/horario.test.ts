import {
  horarioHojeLabel,
  isDentroHorario,
  lojaOperacional,
  temHorarioConfigurado,
} from '../src/horario.js'

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg)
}

// seg 10-23 — formato novo (painel)
const map = JSON.stringify({
  seg: [['10:00', '23:00']],
  ter: [],
  qua: [['18:00', '23:00']],
  qui: [['18:00', '23:00']],
  sex: [['18:00', '23:00']],
  sab: [['18:00', '23:00']],
  dom: [['18:00', '23:00']],
})

// 2026-05-04 = segunda; 2026-05-05 = terça; 2026-05-06 = quarta (UTC-3 ≈ SP)
const segManha = new Date('2026-05-04T13:52:00.000Z') // 10:52 SP
const terManha = new Date('2026-05-05T13:00:00.000Z') // 10:00 SP terça fechada
const quaNoite = new Date('2026-05-06T23:00:00.000Z') // 20:00 SP

assert(isDentroHorario(map, segManha) === true, 'seg 10:52 deve estar aberto (10–23)')
assert(isDentroHorario(map, terManha) === false, 'terça vazia = fechado')
assert(isDentroHorario(map, quaNoite) === true, 'qua 20h deve estar aberto')
assert(horarioHojeLabel(map, segManha).includes('10:00'), 'label seg mostra 10:00')

const op = lojaOperacional({ lojaAberta: true, lojaPausada: false, horariosJson: map }, segManha)
assert(op.aberta === true, 'lojaOperacional seg manhã aberta')

const legado = JSON.stringify({ abre: '18:00', fecha: '23:00', fechado: ['terca'] })
assert(isDentroHorario(legado, quaNoite) === true, 'legado qua ok')

const vazio = JSON.stringify({
  seg: [],
  ter: [],
  qua: [],
  qui: [],
  sex: [],
  sab: [],
  dom: [],
})
assert(temHorarioConfigurado(vazio) === false, 'grade vazia = sem horário')
assert(isDentroHorario(vazio, segManha) === true, 'sem grade não restringe')
assert(temHorarioConfigurado(map) === true, 'map com slots = configurado')

console.log('horario.test.ts ok')
