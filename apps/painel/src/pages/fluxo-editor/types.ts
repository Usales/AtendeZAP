export type StepTipo =
  | 'whatsapp'
  | 'mensagem'
  | 'enquete'
  | 'pergunta_livre'
  | 'digitando'
  | 'espera'
  | 'encerrar'
  | 'intencao'
  | 'acao'
  | 'comando_direto'
  | 'loja'

export type AcaoBuiltIn =
  | 'cardapio'
  | 'horario'
  | 'pedido'
  | 'finalizar_pedido'
  | 'atendente'
  | 'menu'
  | 'arquivo'

export type FluxoAnexo = {
  id: string
  tipo: 'image' | 'video' | 'audio' | 'document'
  nome: string
  mime: string
  file: string
}

export type IntentRamo = {
  id: string
  rotulo: string
  frases: string[]
  nextStepId: string | null
}

export type PrecoOpProximo = 'somar' | 'subtrair' | 'multiplicar' | 'dividir'

export type EnqueteOpcao = {
  id: string
  texto: string
  nextStepId: string | null
}

export type PedidoOpcao = {
  id: string
  texto: string
  nextStepId: string | null
  valorCentavos: number | null
  opProximo: PrecoOpProximo | null
}

export const OPS_PROXIMO: { id: PrecoOpProximo | ''; label: string }[] = [
  { id: '', label: 'Nenhuma' },
  { id: 'somar', label: 'Somar' },
  { id: 'subtrair', label: 'Subtrair' },
  { id: 'multiplicar', label: 'Multiplicar' },
  { id: 'dividir', label: 'Dividir' },
]

export type PedidoPergunta = {
  id: string
  texto: string
  opcoes: PedidoOpcao[]
}

export type PortSide = 't' | 'r' | 'b' | 'l'
export type OutPort = { side: PortSide; t: number }

export type Step = {
  id: string
  tipo: StepTipo
  texto: string
  opcoes: EnqueteOpcao[]
  delayMs: number
  digitando: boolean
  ramos: IntentRamo[]
  nextStepId: string | null
  /** Saídas múltiplas (WhatsApp → Mensagem + Comando Direto). */
  nextStepIds: string[]
  fallbackNextId: string | null
  acao: AcaoBuiltIn | null
  anexos: FluxoAnexo[]
  perguntas: PedidoPergunta[]
  x: number
  y: number
  outPort: OutPort
  /** Nó Loja: junto com o texto de endereço, manda o pin (lat/lng da config). */
  enviarLocalizacao: boolean
}

export const NODE_W = 260
export const WA_NODE = 72
export const DEFAULT_PORT: OutPort = { side: 'r', t: 0.4 }
export const WA_ICON =
  'M12 2C6.5 2 2 6.5 2 12c0 1.9.5 3.6 1.4 5.1L2 22l5.1-1.3A9.9 9.9 0 0 0 12 22c5.5 0 10-4.5 10-10S17.5 2 12 2zm5.1 14.3c-.2.6-1.2 1.1-1.9 1.2-.5.1-1.1.2-3.6-.8-3.1-1.2-5.1-4.3-5.3-4.5-.2-.2-1.5-2-1.5-3.8s.9-2.7 1.3-3.1c.3-.3.7-.5 1-.5h.7c.2 0 .5 0 .7.6l1 2.4c.1.2 0 .5-.1.7l-.4.6c-.2.2-.4.4-.2.8.2.4.9 1.5 2 2.4 1.3 1.1 2.4 1.5 2.8 1.7.4.2.6.1.8-.1l.7-.8c.2-.2.4-.2.7-.1l2.1 1c.3.1.5.2.6.4.1.3.1 1.1-.2 1.7z'

/** Ícone cilindro / database (nó Loja). */
export const LOJA_DB_ICON =
  'M12 2C7.03 2 3 3.79 3 6v12c0 2.21 4.03 4 9 4s9-1.79 9-4V6c0-2.21-4.03-4-9-4zm0 2c4.14 0 7 .97 7 2s-2.86 2-7 2-7-.97-7-2 2.86-2 7-2zm0 16c-4.14 0-7-.97-7-2v-1.09c1.52.7 4.05 1.09 7 1.09s5.48-.39 7-1.09V18c0 1.03-2.86 2-7 2zm0-5c-4.14 0-7-.97-7-2v-1.09c1.52.7 4.05 1.09 7 1.09s5.48-.39 7-1.09V13c0 1.03-2.86 2-7 2zm0-5c-4.14 0-7-.97-7-2V7.91c1.52.7 4.05 1.09 7 1.09s5.48-.39 7-1.09V8c0 1.03-2.86 2-7 2z'

/** Campos do nó Loja + frases-gatilho (ramos.rotulo = id). */
export const LOJA_CAMPOS: { id: string; label: string; exemplos: string[] }[] = [
  {
    id: 'status',
    label: 'Status',
    exemplos: ['loja aberta', 'está aberta', 'vocês estão abertos', 'está aberto agora', 'a loja está aberta'],
  },
  {
    id: 'horario',
    label: 'Horário',
    exemplos: [
      'que horas abre',
      'que hora abre',
      'horário',
      'que horas a loja abre',
      'abre que horas',
      'funciona que dia',
      'quando abre',
      'horário de funcionamento',
    ],
  },
  {
    id: 'lotada',
    label: 'Lotada',
    exemplos: ['está lotada', 'tem fila', 'lotado'],
  },
  {
    id: 'entrega',
    label: 'Entrega',
    exemplos: ['faz entrega', 'tem delivery', 'entregam', 'vocês entregam', 'fazem entrega', 'delivery'],
  },
  {
    id: 'retirada',
    label: 'Retirada',
    exemplos: ['posso retirar', 'tem retirada', 'buscar no local'],
  },
  {
    id: 'espera',
    label: 'Espera',
    exemplos: ['quanto tempo', 'tempo de espera', 'demora quanto'],
  },
  {
    id: 'pix',
    label: 'Chave Pix',
    exemplos: ['chave pix', 'pix', 'qual o pix'],
  },
  {
    id: 'endereco',
    label: 'Endereço',
    exemplos: ['endereço', 'onde fica', 'qual o endereço', 'manda a localização'],
  },
  {
    id: 'cardapio',
    label: 'Link do cardápio',
    exemplos: ['link do cardapio', 'site do cardapio', 'cardápio online'],
  },
  {
    id: 'fora_hora',
    label: 'Msg fora do horário',
    exemplos: ['fora do horario', 'já fechou', 'ainda abre'],
  },
]

export function defaultLojaRamos(): IntentRamo[] {
  return LOJA_CAMPOS.map((c) => ({
    id: c.id,
    rotulo: c.id,
    frases: [...c.exemplos],
    nextStepId: null,
  }))
}

export function ensureLojaRamos(ramos: IntentRamo[]): IntentRamo[] {
  return LOJA_CAMPOS.map((c) => {
    const hit = ramos.find((r) => r.id === c.id || r.rotulo === c.id)
    return hit
      ? { ...hit, id: c.id, rotulo: c.id }
      : { id: c.id, rotulo: c.id, frases: [...c.exemplos], nextStepId: null }
  })
}

export const EXEMPLOS_CARDAPIO = [
  'cardapio',
  'cardápio',
  'menu',
  'quero o cardapio',
  'me manda o cardapio',
  'gostaria do cardápio',
  'ver cardapio',
  'ver o menu',
  'quais os pratos',
  'o que voces tem',
  'preços',
  'lista de produtos',
]

export const TRASH_PATH =
  'M9 3h6l1 2h4v2H4V5h4l1-2Zm1 6h2v8h-2V9Zm4 0h2v8h-2V9ZM7 9h2v8H7V9Zm-1 12h12a1 1 0 0 0 1-1V8H5v12a1 1 0 0 0 1 1Z'
export const COPY_PATH =
  'M9 3h7a2 2 0 0 1 2 2v9h-2V5H9V3Zm-4 4h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm0 2v10h7V9H5Z'

export type Automacao = {
  id: string
  titulo: string
  ativo: boolean
  fluxoJson: string
}

export const TOOLS: { tipo: StepTipo; label: string; hint: string; color: string; icon: string }[] = [
  {
    tipo: 'whatsapp',
    label: 'WhatsApp',
    hint: 'Entrada — pode ligar a vários nós',
    color: '#25D366',
    icon: WA_ICON,
  },
  {
    tipo: 'mensagem',
    label: 'Mensagem',
    hint: 'Texto ao cliente',
    color: '#1f7a4d',
    icon: 'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8A2.5 2.5 0 0 1 17.5 16H10l-4.2 3.15A.75.75 0 0 1 4.5 18.6V16H6.5A2.5 2.5 0 0 1 4 13.5v-8Z',
  },
  {
    tipo: 'intencao',
    label: 'Intenção',
    hint: 'Entende o que ele escreveu',
    color: '#0f766e',
    icon: 'M5 3.5a2 2 0 0 1 2 2V11h4.5A3.5 3.5 0 0 0 15 7.5V5.5a2 2 0 1 1 4 0v2A7.5 7.5 0 0 1 11.5 15H7v3.5a2 2 0 1 1-4 0v-13a2 2 0 0 1 2-2Z',
  },
  {
    tipo: 'enquete',
    label: 'Enquete',
    hint: 'Opções clicáveis',
    color: '#2563eb',
    icon: 'M5 6.5A1.5 1.5 0 0 1 6.5 5h11A1.5 1.5 0 0 1 19 6.5v1A1.5 1.5 0 0 1 17.5 9h-11A1.5 1.5 0 0 1 5 7.5v-1Zm0 5A1.5 1.5 0 0 1 6.5 10h8A1.5 1.5 0 0 1 16 11.5v1A1.5 1.5 0 0 1 14.5 14h-8A1.5 1.5 0 0 1 5 12.5v-1Zm0 5A1.5 1.5 0 0 1 6.5 15h5A1.5 1.5 0 0 1 13 16.5v1A1.5 1.5 0 0 1 11.5 19h-5A1.5 1.5 0 0 1 5 17.5v-1Z',
  },
  {
    tipo: 'pergunta_livre',
    label: 'Pergunta livre',
    hint: 'Pergunta nossa · resposta em texto',
    color: '#0891b2',
    icon: 'M5 4.5A1.5 1.5 0 0 1 6.5 3h11A1.5 1.5 0 0 1 19 4.5v9A1.5 1.5 0 0 1 17.5 15H10l-3.6 2.7A.75.75 0 0 1 5.25 17.1V15H6.5A1.5 1.5 0 0 1 5 13.5v-9Zm3.2 3.2v1.5h7.6V7.7H8.2Zm0 3.2v1.5h5.2v-1.5H8.2Z',
  },
  {
    tipo: 'acao',
    label: 'Ação',
    hint: 'Cardápio, pedido, humano…',
    color: '#b45309',
    icon: 'M13.2 3.2a.9.9 0 0 1 .86 1.2L12.6 9H18a.9.9 0 0 1 .7 1.48l-7.4 9.2a.9.9 0 0 1-1.56-.86L11.4 14H6a.9.9 0 0 1-.7-1.48l7.1-9.1a.9.9 0 0 1 .8-.22Z',
  },
  {
    tipo: 'digitando',
    label: 'Digitando…',
    hint: 'Presence no WhatsApp',
    color: '#7c3aed',
    icon: 'M7 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0zm7 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0zm7 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  },
  {
    tipo: 'espera',
    label: 'Espera',
    hint: 'Pausa humana',
    color: '#64748b',
    icon: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Zm0 2a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm.6 2.2v4.05l2.85 1.7a.9.9 0 1 1-.9 1.55l-3.35-2A.9.9 0 0 1 11 12.5V7.7a.9.9 0 0 1 1.8 0Z',
  },
  {
    tipo: 'encerrar',
    label: 'Encerrar',
    hint: 'Fim do fluxo',
    color: '#b91c1c',
    icon: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17Zm0 2a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm-2.1 3.4h4.2c.66 0 1.2.54 1.2 1.2v4.2c0 .66-.54 1.2-1.2 1.2h-4.2a1.2 1.2 0 0 1-1.2-1.2v-4.2c0-.66.54-1.2 1.2-1.2Z',
  },
  {
    tipo: 'comando_direto',
    label: 'Comando Direto',
    hint: 'Frase pronta → desvia o fluxo',
    color: '#0369a1',
    icon: 'M4.5 6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5v11A2.5 2.5 0 0 1 17 20H7a2.5 2.5 0 0 1-2.5-2.5v-11Zm3.2 2.1v1.6h8.6V8.6H7.7Zm0 3.4v1.6h5.8v-1.6H7.7Zm0 3.4v1.6h8.6v-1.6H7.7Z',
  },
  {
    tipo: 'loja',
    label: 'Dados da loja',
    hint: 'Gatilho universal — ligue ao WhatsApp',
    color: '#7c3aed',
    icon: LOJA_DB_ICON,
  },
]

export const ACOES: { id: AcaoBuiltIn; label: string }[] = [
  { id: 'cardapio', label: 'Enviar cardápio' },
  { id: 'arquivo', label: 'Enviar arquivo' },
  { id: 'horario', label: 'Horário / endereço' },
  { id: 'pedido', label: 'Iniciar pedido (cardápio)' },
  { id: 'finalizar_pedido', label: 'Finalizar pedido' },
  { id: 'atendente', label: 'Passar para humano' },
  { id: 'menu', label: 'Menu clássico' },
]

/** Prompt padrão do nó "Iniciar pedido (cardápio)" — ideia de tom e formato. */
export const PEDIDO_PROMPT_EXEMPLO =
  'Perfeito! Pode me dizer o *sabor* e o *tamanho*?\n' +
  'Ex.: Calabresa G · Margherita M · Pepperoni P\n' +
  'Se preferir, mande só o sabor que eu pergunto o tamanho.'

export const FINALIZAR_MSG_EXEMPLO =
  'Pedido *#{numero}* recebido!\n#{pedido}\nTotal #{total}.\nDigite *menu* se precisar de algo.'

export const FINALIZAR_PLACEHOLDERS: { key: string; hint: string }[] = [
  { key: '#{numero}', hint: 'Número do pedido' },
  { key: '#{pedido}', hint: 'Itens que o cliente pediu' },
  { key: '#{total}', hint: 'Valor total' },
  { key: '#{tipo}', hint: 'entrega ou retirada' },
  { key: '#{tempo}', hint: 'Previsão em minutos' },
  { key: '#{pix}', hint: 'Chave Pix (Configurações)' },
  { key: '#{site}', hint: 'Link do Catálogo (Configurações)' },
  { key: '#{catalogo}', hint: 'Produtos do Catálogo (cardápio)' },
  { key: '#{resposta}', hint: 'Resposta da Pergunta livre' },
]

export function uid() {
  return `s_${Math.random().toString(36).slice(2, 10)}`
}

export function emptyEnqueteOpcao(texto = ''): EnqueteOpcao {
  return { id: uid(), texto, nextStepId: null }
}

export function emptyOpcao(texto = ''): PedidoOpcao {
  return { id: uid(), texto, nextStepId: null, valorCentavos: null, opProximo: null }
}

export const PEDIDO_PERGUNTA_DEFAULT = (): PedidoPergunta => ({
  id: uid(),
  texto: 'Quantos sabores?',
  opcoes: [emptyOpcao('1 sabor'), emptyOpcao('2 sabores (meia a meia)')],
})

export function toolOf(tipo: StepTipo) {
  return TOOLS.find((t) => t.tipo === tipo) || TOOLS[0]!
}

export function defaultStep(tipo: StepTipo, x: number, y: number): Step {
  const base: Step = {
    id: uid(),
    tipo,
    texto: '',
    opcoes: [],
    delayMs: 900,
    digitando: false,
    ramos: [],
    nextStepId: null,
    nextStepIds: [],
    fallbackNextId: null,
    acao: null,
    anexos: [],
    perguntas: [],
    x,
    y,
    outPort: { ...DEFAULT_PORT },
    enviarLocalizacao: false,
  }
  switch (tipo) {
    case 'whatsapp':
      return { ...base, delayMs: 0, digitando: false }
    case 'mensagem':
      return { ...base, texto: 'Olá! Como posso ajudar?', digitando: true }
    case 'enquete':
      return {
        ...base,
        texto: 'Escolha uma opção:',
        opcoes: [
          emptyEnqueteOpcao('Ver cardápio'),
          emptyEnqueteOpcao('Fazer pedido'),
          emptyEnqueteOpcao('Falar com atendente'),
        ],
        digitando: true,
        delayMs: 700,
      }
    case 'pergunta_livre':
      return {
        ...base,
        texto: 'Qual o seu nome?',
        digitando: true,
        delayMs: 700,
      }
    case 'digitando':
      return { ...base, delayMs: 1600, digitando: true }
    case 'espera':
      return { ...base, delayMs: 2500 }
    case 'encerrar':
      return { ...base, texto: 'Atendimento encerrado. Obrigado!', delayMs: 400 }
    case 'comando_direto':
      return {
        ...base,
        delayMs: 0,
        texto: 'Olá, Don Salerno! Segue meu pedido:',
      }
    case 'intencao':
      return {
        ...base,
        delayMs: 0,
        ramos: [
          {
            id: uid(),
            rotulo: 'Cardápio',
            frases: ['cardapio', 'cardápio', 'menu', 'gostaria do cardapio'],
            nextStepId: null,
          },
          {
            id: uid(),
            rotulo: 'Pedido',
            frases: ['pedido', 'quero pedir'],
            nextStepId: null,
          },
        ],
      }
    case 'acao':
      return { ...base, acao: 'cardapio', delayMs: 500, digitando: true }
    case 'loja':
      // ponytail: listener global (ramos = gatilhos); arma ao ligar no WhatsApp
      return { ...base, delayMs: 0, texto: 'Dados da loja', ramos: defaultLojaRamos() }
    default:
      return base
  }
}