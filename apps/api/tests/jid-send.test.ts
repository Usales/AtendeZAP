import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

// Espelha a regra de resolveSendJid (sem socket): LID vs PN
function resolveSendJid(digits: string, remembered?: string) {
  if (remembered) return remembered
  if (digits.length >= 15 || (digits.length >= 14 && !digits.startsWith('55'))) {
    return `${digits}@lid`
  }
  return `${digits}@s.whatsapp.net`
}

function jidToPhone(jid: string) {
  const user = jid.split('@')[0] ?? ''
  const bare = user.split(':')[0] ?? ''
  return bare.replace(/\D/g, '')
}

describe('jid send / parse', () => {
  it('não mistura device id no número', () => {
    assert.equal(jidToPhone('5562952277749:10@s.whatsapp.net'), '5562952277749')
  })

  it('envia LID para @lid e celular BR para @s.whatsapp.net', () => {
    assert.equal(resolveSendJid('253600756420655'), '253600756420655@lid')
    assert.equal(resolveSendJid('5562999999999'), '5562999999999@s.whatsapp.net')
    assert.equal(
      resolveSendJid('253600756420655', '5562999999999@s.whatsapp.net'),
      '5562999999999@s.whatsapp.net',
    )
  })
})
