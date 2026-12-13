import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  appendObservacaoLinha,
  appendQuizResposta,
  dedupeObsPorPergunta,
  foldQuizRespostasToItens,
  isMetaQuizAnswer,
  respostasUltimoCiclo,
} from '../src/order-flow.js'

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
    assert.equal(isMetaQuizAnswer('quero 1 sabor'), true)
    assert.equal(isMetaQuizAnswer('1 sabor!'), true)
    assert.equal(isMetaQuizAnswer('apenas um sabor'), true)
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

  it('dois ciclos concatenados: fold bruto soma demais; ultimo ciclo isola o pedido atual', () => {
    const bruto = [
      { pergunta: 'Tamanho', resposta: '25CM', valorCentavos: null, opProximo: null },
      { pergunta: 'Sabores', resposta: '2 sabores', valorCentavos: null, opProximo: null },
      {
        pergunta: '1º',
        resposta: 'Pizza de Mussarela 25cm — R$ 19,95',
        valorCentavos: 1995,
        opProximo: 'somar' as const,
      },
      {
        pergunta: '2º',
        resposta: 'Pizza Portuguesa 25cm — R$ 24,95',
        valorCentavos: 2495,
        opProximo: null,
      },
      { pergunta: 'Tamanho', resposta: '35CM', valorCentavos: null, opProximo: null },
      { pergunta: 'Sabores', resposta: '1 sabor', valorCentavos: null, opProximo: null },
      {
        pergunta: 'Sabor',
        resposta: 'Pizza de Calabresa 35cm — R$ 69,99',
        valorCentavos: 6999,
        opProximo: null,
      },
    ]
    const all = foldQuizRespostasToItens(bruto, '25CM')
    assert.equal(
      all.reduce((s, i) => s + i.precoUnitCentavos, 0),
      11489,
    )
    const ciclo = respostasUltimoCiclo(bruto)
    const itens = foldQuizRespostasToItens(ciclo, '35CM')
    assert.equal(itens.length, 1)
    assert.equal(itens[0]!.precoUnitCentavos, 6999)
  })

  it('re-responder tamanho corta o ciclo antigo (evita 2x Calabresa = 139,98)', () => {
    let rs = appendQuizResposta([], {
      pergunta: 'Escolha o tamanho da pizza:',
      resposta: '35CM',
      valorCentavos: null,
      opProximo: null,
    })
    rs = appendQuizResposta(rs, {
      pergunta: 'Quantos sabores?',
      resposta: '1 sabor',
      valorCentavos: null,
      opProximo: null,
    })
    rs = appendQuizResposta(rs, {
      pergunta: 'Qual sabor?',
      resposta: 'Pizza de Calabresa 35cm',
      valorCentavos: 6999,
      opProximo: null,
    })
    // Cliente recomeça o pedido
    rs = appendQuizResposta(rs, {
      pergunta: 'Escolha o tamanho da pizza:',
      resposta: '35CM',
      valorCentavos: null,
      opProximo: null,
    })
    rs = appendQuizResposta(rs, {
      pergunta: 'Quantos sabores?',
      resposta: '1 sabor',
      valorCentavos: null,
      opProximo: null,
    })
    rs = appendQuizResposta(rs, {
      pergunta: 'Qual sabor?',
      resposta: 'Pizza de Calabresa 35cm',
      valorCentavos: 6999,
      opProximo: null,
    })
    assert.equal(rs.length, 3)
    const itens = foldQuizRespostasToItens(rs, '35CM')
    assert.equal(itens.length, 1)
    assert.equal(itens[0]!.precoUnitCentavos, 6999)
  })

  it('observação livre: re-responder substitui (não acumula 3 linhas)', () => {
    let obs = appendObservacaoLinha('', 'Alguma observação?', 'sem cebola')
    obs = appendObservacaoLinha(obs, 'Alguma observação?', 'sem mussarella')
    obs = appendObservacaoLinha(obs, 'Alguma observação?', 'sem cebola')
    assert.equal(obs, 'Alguma observação?: sem cebola')
    assert.equal(
      dedupeObsPorPergunta(
        'Alguma observação?: sem cebola\nAlguma observação?: sem mussarella\nAlguma observação?: sem cebola',
      ),
      'Alguma observação?: sem cebola',
    )
  })
})
