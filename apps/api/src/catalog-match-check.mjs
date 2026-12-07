function normalizeIntentText(s) {
  return s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function scoreIntentPhrase(userRaw, phraseRaw) {
  const user = normalizeIntentText(userRaw)
  const phrase = normalizeIntentText(phraseRaw)
  if (!user || !phrase) return 0
  if (user === phrase) return 1
  if (user.includes(phrase)) return phrase.length >= 4 ? 0.92 : 0.75
  if (phrase.includes(user) && user.length >= 4) return 0.8
  const ut = new Set(user.split(' ').filter((t) => t.length > 1))
  const pt = phrase.split(' ').filter((t) => t.length > 1)
  if (!pt.length || !ut.size) return 0
  let hit = 0
  for (const t of pt) if (ut.has(t)) hit++
  const overlap = hit / pt.length
  const strong = pt.some((t) => t.length >= 4 && ut.has(t))
  if (!strong && overlap < 0.67) return 0
  return overlap * 0.7
}

const SIZE_ALIASES = {
  P: ['p', 'pequeno', 'pequena', 'pq', 'peq'],
  M: ['m', 'medio', 'media', 'md'],
  G: ['g', 'grande', 'grd', 'gg'],
}

function parseTamanhoFromText(userRaw, tamanhos) {
  const n = normalizeIntentText(userRaw)
  const tokens = new Set(n.split(' ').filter(Boolean))
  for (const tam of tamanhos) {
    const key = tam.toUpperCase()
    const aliases = SIZE_ALIASES[key] || [tam.toLowerCase()]
    for (const a of aliases) if (tokens.has(a.toLowerCase())) return key
  }
  return null
}

const nome = 'Calabresa'
console.assert(scoreIntentPhrase('quero uma calabresa grande', nome) >= 0.55, 'match nome')
console.assert(parseTamanhoFromText('quero uma calabresa grande', ['P', 'M', 'G']) === 'G', 'tam G')
console.assert(parseTamanhoFromText('calabresa', ['P', 'M', 'G']) === null, 'sem tam')
console.assert(parseTamanhoFromText('calabresa m', ['P', 'M', 'G']) === 'M', 'tam M')
console.log('catalog-match-check ok')
