/** Self-check: sanitize de perguntas/opções do Iniciar pedido. node src/pedido-perguntas-check.mjs */

function uid() {
  return `p_${Math.random().toString(36).slice(2, 8)}`
}

function parsePedidoOpcao(raw) {
  if (typeof raw === 'string') {
    const texto = raw.trim().slice(0, 80)
    if (!texto) return null
    return { id: uid(), texto, nextStepId: null }
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw
  const texto = String(o.texto ?? o.label ?? '').trim().slice(0, 80)
  if (!texto) return null
  return {
    id: String(o.id || uid()).slice(0, 40),
    texto,
    nextStepId: o.nextStepId ? String(o.nextStepId) : null,
  }
}

function parsePedidoPerguntas(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      const p = item && typeof item === 'object' ? item : {}
      const texto = String(p.texto ?? '').trim().slice(0, 200)
      const opcoes = Array.isArray(p.opcoes)
        ? p.opcoes.map(parsePedidoOpcao).filter(Boolean).slice(0, 24)
        : []
      if (!texto || opcoes.length < 2) return null
      return { id: String(p.id || uid()).slice(0, 40), texto, opcoes }
    })
    .filter(Boolean)
    .slice(0, 8)
}

console.assert(parsePedidoPerguntas(null).length === 0, 'null')
console.assert(parsePedidoPerguntas([{ texto: 'X', opcoes: ['a'] }]).length === 0, 'min 2 opts')
const legacy = parsePedidoPerguntas([
  { id: 'q1', texto: ' Quantos sabores? ', opcoes: ['1 sabor', ' 2 sabores '] },
])
console.assert(legacy.length === 1 && legacy[0].texto === 'Quantos sabores?', 'legacy strings')
console.assert(legacy[0].opcoes[0].texto === '1 sabor' && legacy[0].opcoes[0].nextStepId === null, 'legacy opt')
const linked = parsePedidoPerguntas([
  {
    texto: 'Tamanho',
    opcoes: [
      { id: 'a', texto: '35CM', nextStepId: 's_next' },
      { id: 'b', texto: '25CM', nextStepId: null },
    ],
  },
])
console.assert(linked[0].opcoes[0].nextStepId === 's_next', 'branch link')
console.log('pedido-perguntas-check ok')
