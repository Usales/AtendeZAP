import { previewLojaReply } from './loja-respostas'
import { TOOLS, defaultStep, defaultLojaRamos, ensureLojaRamos, type StepTipo } from './types'

const tool = TOOLS.find((t) => t.tipo === 'loja')
if (!tool) throw new Error('TOOLS sem loja')
if (tool.color !== '#7c3aed') throw new Error('loja deve ser roxo')

const step = defaultStep('loja' as StepTipo, 10, 20)
if (step.tipo !== 'loja') throw new Error('defaultStep loja falhou')
if (step.enviarLocalizacao) throw new Error('loja default não envia pin')
if (step.ramos.length < 8) throw new Error('loja precisa de ramos-gatilho')

const ensured = ensureLojaRamos([])
if (ensured.length !== defaultLojaRamos().length) throw new Error('ensureLojaRamos incompleto')
if (TOOLS.some((t) => (t.tipo as string) === 'catalogo')) throw new Error('catalogo removido da paleta')

const prev = previewLojaReply('endereco', {
  lojaAberta: true,
  lojaPausada: false,
  lojaLotada: false,
  entregaAtiva: true,
  retiradaAtiva: true,
  tempoEsperaMin: 40,
  chavePix: '',
  enderecoTexto: 'Rua A, 1',
  siteCardapioUrl: '',
})
if (!prev.includes('Rua A, 1')) throw new Error('preview endereço falhou')
const custom = previewLojaReply('endereco', {
  lojaAberta: true,
  lojaPausada: false,
  lojaLotada: false,
  entregaAtiva: true,
  retiradaAtiva: true,
  tempoEsperaMin: 40,
  chavePix: '',
  enderecoTexto: 'Rua A, 1',
  siteCardapioUrl: '',
  textosJson: JSON.stringify({ lojaGatilhos: { endereco: 'Segue: {endereco}' } }),
})
if (custom !== 'Segue: Rua A, 1') throw new Error(`override endereço falhou: ${custom}`)

console.log('loja-node.check: ok')