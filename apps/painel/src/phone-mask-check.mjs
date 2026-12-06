const PHONE_MAX_DIGITS = 15

const PHONE_COUNTRIES = [
  { iso: 'BR', dial: '55', mask: '(00) 00000-0000' },
  { iso: 'PT', dial: '351', mask: '000 000 000' },
  { iso: 'US', dial: '1', mask: '(000) 000-0000' },
]

const PHONE_BY_ISO = Object.fromEntries(PHONE_COUNTRIES.map((c) => [c.iso, c]))
const PHONE_BY_DIAL = [...PHONE_COUNTRIES].sort((a, b) => b.dial.length - a.dial.length)

function onlyDigits(v, max = PHONE_MAX_DIGITS) {
  return String(v).replace(/\D/g, '').slice(0, max)
}

function nationalMaskFor(country, nationalDigits) {
  if (country.iso === 'BR' && nationalDigits.length > 0 && nationalDigits.length <= 10) {
    return '(00) 0000-0000'
  }
  return country.mask
}

function formatByMask(digits, template) {
  const d = onlyDigits(digits, template.replace(/\D/g, '').length || 15)
  let i = 0
  let out = ''
  for (const ch of template) {
    if (ch === '0') {
      if (i >= d.length) break
      out += d[i++]
    } else {
      if (i >= d.length) break
      out += ch
    }
  }
  return out
}

function parsePhoneDigits(digits) {
  const d = onlyDigits(digits)
  if (!d) return { country: PHONE_BY_ISO.BR, national: '' }
  for (const c of PHONE_BY_DIAL) {
    if (d.startsWith(c.dial)) return { country: c, national: d.slice(c.dial.length) }
  }
  if (d.length >= 10 && d.length <= 11) return { country: PHONE_BY_ISO.BR, national: d }
  return { country: PHONE_BY_ISO.BR, national: d }
}

function formatFull(digits) {
  const { country, national } = parsePhoneDigits(digits)
  const mask = nationalMaskFor(country, national)
  return `+${country.dial} ${formatByMask(national, mask)}`.trim()
}

console.assert(formatByMask('62982399800', '(00) 00000-0000') === '(62) 98239-9800', 'br mobile')
console.assert(formatByMask('6233334444', '(00) 0000-0000') === '(62) 3333-4444', 'br land')
console.assert(parsePhoneDigits('5562982399800').country.iso === 'BR', 'parse br')
console.assert(parsePhoneDigits('351912345678').country.iso === 'PT', 'parse pt')
console.assert(parsePhoneDigits('12125551234').country.iso === 'US', 'parse us')
console.assert(formatFull('351912345678') === '+351 912 345 678', 'pt full')
console.assert(formatFull('12125551234') === '+1 (212) 555-1234', 'us full')
console.log('phone-mask-check ok')
