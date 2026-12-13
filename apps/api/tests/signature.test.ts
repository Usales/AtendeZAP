import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { signBody, verifyXHubSignature256 } from '../src/crypto-sign.js'

describe('X-Hub-Signature-256', () => {
  it('aceita assinatura válida', () => {
    const body = '{"ok":true}'
    const secret = 'test-secret'
    const header = signBody(body, secret)
    assert.equal(verifyXHubSignature256(body, header, secret), true)
  })

  it('rejeita assinatura inválida', () => {
    const body = '{"ok":true}'
    assert.equal(verifyXHubSignature256(body, 'sha256=deadbeef', 'test-secret'), false)
    assert.equal(verifyXHubSignature256(body, undefined, 'test-secret'), false)
  })

  it('rejeita appSecret vazio', () => {
    const body = '{"ok":true}'
    const header = signBody(body, '')
    assert.equal(verifyXHubSignature256(body, header, ''), false)
    assert.equal(verifyXHubSignature256(body, header, '   '), false)
  })
})
