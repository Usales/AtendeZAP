import { prisma } from './db.js'
import { normalizeIntentText, scoreIntentPhrase } from './automacao-fluxo.js'

const SIZE_ALIASES: Record<string, string[]> = {
  P: ['p', 'pequeno', 'pequena', 'pq', 'peq'],
  M: ['m', 'medio', 'media', 'md'],
  G: ['g', 'grande', 'grd', 'gg'],
  U: ['u', 'unico', 'unica', 'um'],
}

export type CatalogHit = {
  itemId: string
  nome: string
  categoriaId: string
  score: number
  precos: Record<string, number>
  tamanho: string | null
  precoUnitCentavos: number | null
}

function parsePrecos(precosJson: string): Record<string, number> {
  try {
    const p = JSON.parse(precosJson) as Record<string, number>
    return Object.fromEntries(
      Object.entries(p).filter(([, v]) => Number.isFinite(v) && Number(v) > 0),
    )
  } catch {
    return {}
  }
}

/** Detecta tamanho no texto do cliente entre as chaves disponíveis (P/M/G…). */
export function parseTamanhoFromText(userRaw: string, tamanhos: string[]): string | null {
  if (!tamanhos.length) return null
  const n = normalizeIntentText(userRaw)
  if (!n) return null
  const tokens = new Set(n.split(' ').filter(Boolean))

  for (const tam of tamanhos) {
    const key = tam.toUpperCase()
    const aliases = SIZE_ALIASES[key] || [tam.toLowerCase()]
    for (const a of aliases) {
      if (tokens.has(a.toLowerCase())) return key
    }
    // "tamanho g" / "tam g"
    if (n.includes(`tamanho ${tam.toLowerCase()}`) || n.includes(`tam ${tam.toLowerCase()}`)) {
      return key
    }
  }
  return null
}

export function tamanhoLabels(precos: Record<string, number>): string[] {
  return Object.keys(precos).sort((a, b) => a.localeCompare(b))
}

/** Casa texto livre com itens ativos do cardápio (mesmo score das intenções). */
export async function matchCatalogFromText(
  empresaId: string,
  userText: string,
  minScore = 0.55,
): Promise<CatalogHit | null> {
  const items = await prisma.item.findMany({
    where: { empresaId, ativo: true },
    select: { id: true, nome: true, categoriaId: true, precosJson: true },
    take: 200,
  })
  if (!items.length) return null

  let best: CatalogHit | null = null
  for (const item of items) {
    const precos = parsePrecos(item.precosJson)
    const score = Math.max(
      scoreIntentPhrase(userText, item.nome),
      // “pizza calabresa” vs nome “Calabresa”
      scoreIntentPhrase(userText, `pizza ${item.nome}`),
      scoreIntentPhrase(userText, `quero ${item.nome}`),
    )
    if (score < minScore) continue
    const tams = tamanhoLabels(precos)
    const tamanho = parseTamanhoFromText(userText, tams)
    const precoUnitCentavos =
      tamanho && precos[tamanho] != null
        ? precos[tamanho]!
        : tams.length === 1
          ? precos[tams[0]!]!
          : null
    const hit: CatalogHit = {
      itemId: item.id,
      nome: item.nome,
      categoriaId: item.categoriaId,
      score,
      precos,
      tamanho: tamanho || (tams.length === 1 ? tams[0]! : null),
      precoUnitCentavos,
    }
    if (!best || hit.score > best.score) best = hit
  }
  return best
}
