import { isDentroHorario, lojaOperacional } from '../src/horario.js'

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg)
}

// seg 18-23 — quarta 20:00
const map = JSON.stringify({
  seg: [['18:00', '23:00']],
  ter: [],
  qua: [['18:00', '23:00']],
  qui: [['18:00', '23:00']],
  sex: [['18:00', '23:00']],
  sab: [['18:00', '23:00']],
  dom: [['18:00', '23:00']],
})

const quaNoite = new Date('2026-05-06T20:00:00') // quarta
const terManha = new Date('2026-05-05T10:00:00') // terça fechada
assert(isDentroHorario(map, quaNoite) === true, 'qua 20h deve estar aberto')
assert(isDentroHorario(map, terManha) === false, 'terça vazia = fechado')

const op = lojaOperacional({ lojaAberta: true, lojaPausada: false, horariosJson: map })
assert(typeof op.aberta === 'boolean', 'lojaOperacional retorna aberta')

const legado = JSON.stringify({ abre: '18:00', fecha: '23:00', fechado: ['terca'] })
assert(isDentroHorario(legado, quaNoite) === true, 'legado qua ok')

console.log('horario.test.ts ok')
