/** ponytail: check mínimo da marcação WA (*bold* etc.) */
const WA_TOKEN_RE = /(```[\s\S]+?```|\*[^*\n]+?\*|_[^_\n]+?_|~[^~\n]+?~)/g
const sample = '*ATENÇÃO CLIENTES*\nEstá quarta-feira.'
const parts = sample.split(WA_TOKEN_RE).filter(Boolean)
const bold = parts.find((p) => p.startsWith('*') && p.endsWith('*'))
if (!bold || bold !== '*ATENÇÃO CLIENTES*') {
  console.error('fail', parts)
  process.exit(1)
}
console.log('ok', bold.slice(1, -1))
