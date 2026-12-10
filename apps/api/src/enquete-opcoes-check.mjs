/** ponytail: check — parse legado string[] → EnqueteOpcao com nextStepId. */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

// tsx registra .ts; em CI/local: npx tsx este arquivo após transpile via import dinâmico
const { parseEnqueteOpcoes, enqueteTitulos } = await import('./automacao-fluxo.ts')

const legacy = parseEnqueteOpcoes(['Cardápio', 'Pedido', ''])
console.assert(legacy.length === 2, 'legacy len')
console.assert(legacy[0].texto === 'Cardápio' && legacy[0].nextStepId === null, 'legacy text')

const linked = parseEnqueteOpcoes([
  { id: 'a', texto: 'A', nextStepId: 's1' },
  { id: 'b', texto: 'B', nextStepId: null },
])
console.assert(linked[0].nextStepId === 's1', 'branch link')
console.assert(enqueteTitulos(linked).join('|') === 'A|B', 'titulos')

console.log('enquete-opcoes-check ok')
