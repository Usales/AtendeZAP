/** ponytail: mapa em memória das opções numeradas (Baileys). Teto: perde no restart; upgrade = contextoJson. */
const pending = new Map<string, Record<string, string>>()

function key(empresaId: string, telefone: string) {
  return `${empresaId}:${telefone.replace(/\D/g, '')}`
}

export function setPendingChoices(empresaId: string, telefone: string, choices: { id: string; title: string }[]) {
  const map: Record<string, string> = {}
  choices.forEach((c, i) => {
    map[String(i + 1)] = c.id
  })
  pending.set(key(empresaId, telefone), map)
}

export function resolvePendingChoice(empresaId: string, telefone: string, text: string): string | null {
  const map = pending.get(key(empresaId, telefone))
  if (!map) return null
  const n = text.trim()
  const id = map[n]
  if (id) {
    pending.delete(key(empresaId, telefone))
    return id
  }
  return null
}

export function formatNumberedMenu(body: string, choices: { id: string; title: string; description?: string }[]) {
  const lines = choices.map((c, i) => {
    const extra = c.description ? ` — ${c.description}` : ''
    return `${i + 1}) ${c.title}${extra}`
  })
  return `${body}\n\n${lines.join('\n')}\n\nResponda com o *número* da opção.`
}
