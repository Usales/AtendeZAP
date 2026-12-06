function slugifyChave(s) {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 48)
}

console.assert(slugifyChave('Saudação Extra!') === 'saudacao_extra', 'accents')
console.assert(slugifyChave('  Menu Principal  ') === 'menu_principal', 'spaces')
console.assert(slugifyChave('@@@') === '', 'empty')
console.log('slugify-chave-check ok')
