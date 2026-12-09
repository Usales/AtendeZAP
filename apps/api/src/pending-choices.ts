import { prisma } from './db.js'

/** Hot path em memória; espelho em contextoJson.pendingMenu sobrevive ao restart. */
const pending = new Map<string, Record<string, string>>()

function key(empresaId: string, telefone: string) {
  return `${empresaId}:${telefone.replace(/\D/g, '')}`
}

async function findConversa(empresaId: string, telefone: string) {
  const digits = telefone.replace(/\D/g, '')
  return prisma.conversas.findFirst({
    where: {
      empresaId,
      OR: [{ telefone: digits }, { cliente: { waLid: digits } }],
    },
    select: { id: true, contextoJson: true },
  })
}

function readPendingMenu(contextoJson: string | null | undefined): Record<string, string> | null {
  try {
    const p = JSON.parse(contextoJson || '{}') as { pendingMenu?: Record<string, string> }
    if (!p.pendingMenu || typeof p.pendingMenu !== 'object') return null
    return p.pendingMenu
  } catch {
    return null
  }
}

function writePendingMenu(contextoJson: string | null | undefined, menu: Record<string, string> | null) {
  let base: Record<string, unknown>
  try {
    base = JSON.parse(contextoJson || '{}') as Record<string, unknown>
  } catch {
    base = {}
  }
  if (menu) base.pendingMenu = menu
  else delete base.pendingMenu
  return JSON.stringify(base)
}

export async function setPendingChoices(
  empresaId: string,
  telefone: string,
  choices: { id: string; title: string }[],
) {
  const map: Record<string, string> = {}
  choices.forEach((c, i) => {
    map[String(i + 1)] = c.id
  })
  pending.set(key(empresaId, telefone), map)
  const conv = await findConversa(empresaId, telefone)
  if (!conv) return
  await prisma.conversas.update({
    where: { id: conv.id },
    data: { contextoJson: writePendingMenu(conv.contextoJson, map) },
  })
}

export async function resolvePendingChoice(
  empresaId: string,
  telefone: string,
  text: string,
): Promise<string | null> {
  const k = key(empresaId, telefone)
  let map = pending.get(k) || null
  if (!map) {
    const conv = await findConversa(empresaId, telefone)
    map = conv ? readPendingMenu(conv.contextoJson) : null
    if (map) pending.set(k, map)
  }
  if (!map) return null
  const id = map[text.trim()]
  if (!id) return null
  pending.delete(k)
  const conv = await findConversa(empresaId, telefone)
  if (conv) {
    await prisma.conversas.update({
      where: { id: conv.id },
      data: { contextoJson: writePendingMenu(conv.contextoJson, null) },
    })
  }
  return id
}

export function formatNumberedMenu(body: string, choices: { id: string; title: string; description?: string }[]) {
  const lines = choices.map((c, i) => {
    const extra = c.description ? ` — ${c.description}` : ''
    return `${i + 1}) ${c.title}${extra}`
  })
  return `${body}\n\n${lines.join('\n')}\n\nResponda com o *número* da opção.`
}
