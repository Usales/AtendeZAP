/** Self-check: entrada do fluxo via nó WhatsApp. node src/entry-step-check.mjs */

function nextLinearStep(steps, currentId) {
  const i = steps.findIndex((s) => s.id === currentId)
  if (i < 0) return null
  const cur = steps[i]
  if (cur.nextStepId) return steps.find((s) => s.id === cur.nextStepId) ?? null
  return steps[i + 1] ?? null
}

function entryStepId(steps) {
  if (!steps.length) return null
  const wa = steps.find((s) => s.tipo === 'whatsapp')
  if (!wa) return steps[0].id
  const next = nextLinearStep(steps, wa.id)
  return next?.id ?? wa.id
}

console.assert(entryStepId([]) === null, 'empty')
console.assert(entryStepId([{ id: 'a', tipo: 'mensagem' }]) === 'a', 'sem wa')
console.assert(
  entryStepId([
    { id: 'wa', tipo: 'whatsapp', nextStepId: 'b' },
    { id: 'b', tipo: 'mensagem' },
  ]) === 'b',
  'wa → next',
)
console.assert(
  entryStepId([
    { id: 'wa', tipo: 'whatsapp', nextStepId: null },
    { id: 'b', tipo: 'mensagem' },
  ]) === 'b',
  'wa linear',
)
console.log('entry-step-check ok')
