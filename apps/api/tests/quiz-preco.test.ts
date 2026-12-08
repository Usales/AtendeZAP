import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { foldQuizRespostasToItens, isMetaQuizAnswer } from '../src/order-flow.js'

describe('foldQuizRespostasToItens', () => {
  it('soma dois sabores com opProximo=somar', () => {
    const itens = foldQuizRespostasToItens(
      [
        {
          pergunta: '1º sabor',
          resposta: 'Calabresa',
          valorCentavos: 3990,
          opProximo: 'somar',
        },
        {
          pergunta: '2º sabor',
          resposta: 'Mussarela',
          valorCentavos: 3990,
          opProximo: null,
        },
      ],
      '35CM',
    )
    assert.equal(itens.length, 1)
    assert.equal(itens[0]!.precoUnitCentavos, 7980)
    assert.match(itens[0]!.nome, /Calabresa/)
    assert.match(itens[0]!.nome, /Mussarela/)
  })

  it('sem operação gera itens separados', () => {
    const itens = foldQuizRespostasToItens(
      [
        { pergunta: 'A', resposta: 'X', valorCentavos: 1000, opProximo: null },
        { pergunta: 'B', resposta: 'Y', valorCentavos: 2000, opProximo: null },
      ],
      'U',
    )
    assert.equal(itens.length, 2)
    assert.equal(itens[0]!.precoUnitCentavos, 1000)
    assert.equal(itens[1]!.precoUnitCentavos, 2000)
  })

  it('multiplica tratando o próximo valor como fator em reais', () => {
    const itens = foldQuizRespostasToItens(
      [
        { pergunta: 'Item', resposta: 'Pizza', valorCentavos: 4000, opProximo: 'multiplicar' },
        { pergunta: 'Qtd', resposta: '2', valorCentavos: 200, opProximo: null },
      ],
      'U',
    )
    assert.equal(itens.length, 1)
    assert.equal(itens[0]!.precoUnitCentavos, 8000)
  })

  it('ignora "1 sabor" mesmo com preço (não é produto)', () => {
    assert.equal(isMetaQuizAnswer('1 sabor'), true)
    assert.equal(isMetaQuizAnswer('2 sabores'), true)
    const itens = foldQuizRespostasToItens(
      [
        {
          pergunta: 'Quantos sabores?',
          resposta: '1 sabor',
          valorCentavos: 6999,
          opProximo: null,
        },
      ],
      '25CM',
    )
    assert.equal(itens.length, 0)
  })
})
