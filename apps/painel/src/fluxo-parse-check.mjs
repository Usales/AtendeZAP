function parseFluxo(raw) {
  try {
    const p = JSON.parse(raw || '{}')
    const steps = Array.isArray(p.steps)
      ? p.steps.map((s) => ({
          id: String(s.id || 'x'),
          tipo: ['mensagem', 'enquete', 'digitando', 'espera', 'encerrar'].includes(String(s.tipo))
            ? s.tipo
            : 'mensagem',
          texto: String(s.texto ?? ''),
          opcoes: Array.isArray(s.opcoes) ? s.opcoes.map(String) : [],
          delayMs: Math.max(0, Number(s.delayMs) || 0),
          digitando: Boolean(s.digitando),
        }))
      : []
    return { steps }
  } catch {
    return { steps: [] }
  }
}

console.assert(parseFluxo('').steps.length === 0, 'empty')
console.assert(parseFluxo('{').steps.length === 0, 'bad json')
const f = parseFluxo(JSON.stringify({ steps: [{ tipo: 'mensagem', texto: 'Oi', delayMs: 500, digitando: true }] }))
console.assert(f.steps[0].tipo === 'mensagem' && f.steps[0].texto === 'Oi', 'msg')
console.assert(parseFluxo(JSON.stringify({ steps: [{ tipo: 'hack' }] })).steps[0].tipo === 'mensagem', 'sanitize')
console.log('fluxo-parse-check ok')
