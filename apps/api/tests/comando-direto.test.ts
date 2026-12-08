import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  matchComandoDiretoPrefix,
  parseReadyPedidoText,
} from '../src/automacao-fluxo.js'

describe('comando_direto', () => {
  const prefix = 'Olá, Don Salerno! Segue meu pedido:'

  it('casa quando a mensagem começa com o prefixo', () => {
    const msg =
      'Olá, Don Salerno! Segue meu pedido:\n' +
      '- Calabresa | Inteira | Tam. P | Qtd: 1 | Total: R$ 39,90\n' +
      'Total: R$ 39,90\nObrigado!'
    assert.equal(matchComandoDiretoPrefix(msg, prefix), true)
  })

  it('ignora diferença de acento/espaços', () => {
    assert.equal(
      matchComandoDiretoPrefix(
        'Ola,  Don Salerno! Segue meu pedido: - Mussarela',
        prefix,
      ),
      true,
    )
  })

  it('não casa frase comum', () => {
    assert.equal(matchComandoDiretoPrefix('Boa noite, tudo bem?', prefix), false)
  })

  it('parseia itens do pedido pronto', () => {
    const msg =
      'Olá, Don Salerno! Segue meu pedido:\n' +
      '- Calabresa | Inteira | Tam. P | Qtd: 1 | Total: R$ 39,90\n' +
      'Subtotal: R$ 39,90\nTotal: R$ 39,90\nObrigado!'
    const parsed = parseReadyPedidoText(msg)
    assert.equal(parsed.itens.length, 1)
    assert.equal(parsed.itens[0]!.nome, 'Calabresa')
    assert.equal(parsed.itens[0]!.tamanho, 'P')
    assert.equal(parsed.itens[0]!.quantidade, 1)
    assert.equal(parsed.itens[0]!.precoUnitCentavos, 3990)
  })
})
