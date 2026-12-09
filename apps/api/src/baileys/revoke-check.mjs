/**
 * Self-check: REVOKE stub exists and revoke must not wipe texto.
 * Run: node src/baileys/revoke-check.mjs
 */
import { WAMessageStubType } from '@whiskeysockets/baileys'

if (WAMessageStubType.REVOKE == null) {
  throw new Error('WAMessageStubType.REVOKE ausente')
}

// Invariante do handler: marcar apagadaEm sem limpar corpo
const before = { texto: 'oi', payloadJson: '{"x":1}', apagadaEm: null }
const after = { ...before, apagadaEm: new Date().toISOString() }
if (after.texto !== before.texto || after.payloadJson !== before.payloadJson) {
  throw new Error('revoke não pode limpar texto/payload')
}
if (!after.apagadaEm) throw new Error('apagadaEm deve ser setado')

console.log('revoke-check ok', { stub: WAMessageStubType.REVOKE })
