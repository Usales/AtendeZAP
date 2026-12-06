const PHONE_TEMPLATE = '+00 (00) 00000-0000'

function onlyDigits(v, max = 13) {
  return v.replace(/\D/g, '').slice(0, max)
}

function formatPhoneMask(digits) {
  const d = onlyDigits(digits)
  let i = 0
  let out = ''
  for (const ch of PHONE_TEMPLATE) {
    if (ch === '0') {
      if (i >= d.length) break
      out += d[i++]
    } else {
      if (i === 0 && ch !== '+') continue
      if (i >= d.length) break
      out += ch
    }
  }
  if (d.length > 0 && !out.startsWith('+')) out = `+${out}`
  return out
}

console.assert(formatPhoneMask('') === '', 'empty')
console.assert(formatPhoneMask('55') === '+55', 'ddi')
console.assert(formatPhoneMask('5562') === '+55 (62', 'ddd')
console.assert(formatPhoneMask('5562982399800') === '+55 (62) 98239-9800', 'full')
console.log('phone-mask-check ok')
