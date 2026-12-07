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

function containsAsWords(haystack, needle) {
  if (!haystack || !needle) return false
  return ` ${haystack} `.includes(` ${needle} `)
}

function scoreIntentPhrase(userRaw, phraseRaw) {
  const user = normalizeIntentText(userRaw)
  const phrase = normalizeIntentText(phraseRaw)
  if (!user || !phrase) return 0
  if (user === phrase) return 1
  if (containsAsWords(user, phrase)) return phrase.length >= 4 ? 0.92 : 0.75
  if (containsAsWords(phrase, user) && user.length >= 4) return 0.8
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

function match(user, frases) {
  let best = 0
  for (const f of frases) best = Math.max(best, scoreIntentPhrase(user, f))
  return best
}

const frases = ['cardapio', 'gostaria do cardapio', 'me ve o cardapio', 'menu']
console.assert(match('Opa, beleza? Gostaria do cardápio por favor.', frases) >= 0.55, 'variant1')
console.assert(match('Bom dia! Me vê o cardápio por favor.', frases) >= 0.55, 'variant2')
console.assert(match('quero o cardapio', frases) >= 0.55, 'simple')
console.assert(match('quanto custa o frete?', frases) < 0.55, 'negative')
console.assert(match('boa noite', ['oi', 'ola', 'cardapio']) < 0.55, 'boa-noite-not-oi')
console.assert(match('oi', ['oi', 'ola']) >= 0.55, 'oi-still-matches')
console.assert(match('oi tudo bem', ['oi']) >= 0.55, 'oi-as-word')
console.log('intent-match-check ok')
