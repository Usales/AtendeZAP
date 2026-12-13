/**
 * ponytail: smoke — parse/normalize da fila durable.
 * Rodar: npx tsx apps/api/src/campanha-envio.check.ts
 */
import { normalizeCampEnvio, parseCampFiltro } from './campanha-envio.js'

const f = parseCampFiltro(
  JSON.stringify({
    envio: { intervaloSec: 3, somenteAceitaPromo: true },
    fila: { tels: ['5511999', '5511888'], next: 1, userId: 'u1' },
  }),
)
if (!f.fila || f.fila.next !== 1 || f.fila.tels.length !== 2) throw new Error('fila parse')
const e = normalizeCampEnvio(f.envio)
if (e.intervaloSec < 8) throw new Error('intervalo deveria clamp >= 8')
if (!e.somenteAceitaPromo) throw new Error('somenteAceitaPromo')
console.log('ok: campanha-envio parse')
