export type CartAdicional = { id: string; nome: string; precoCentavos: number }

export type CartItem = {
  itemId: string
  nome: string
  tamanho: string
  quantidade: number
  precoUnitCentavos: number
  adicionais: CartAdicional[]
}

export type DraftItem = {
  categoriaId?: string
  itemId?: string
  nome?: string
  tamanho?: string
  precoUnitCentavos?: number
  adicionais: CartAdicional[]
  page?: number
}

/** Operação do valor desta opção com o valor da resposta seguinte. */
export type PrecoOpProximo = 'somar' | 'subtrair' | 'multiplicar' | 'dividir'

export type SmartQuizOpcao = {
  id: string
  texto: string
  nextStepId: string | null
  /** Preço em centavos (opcional). */
  valorCentavos: number | null
  /** Como combinar com o próximo valor escolhido; null = item separado. */
  opProximo: PrecoOpProximo | null
}

export type SmartQuizPergunta = {
  id: string
  texto: string
  opcoes: SmartQuizOpcao[]
}

export type SmartQuizResposta = {
  pergunta: string
  resposta: string
  valorCentavos?: number | null
  opProximo?: PrecoOpProximo | null
}

export type OrderCtx = {
  tipo?: 'entrega' | 'retirada'
  endereco?: string
  bairroId?: string
  bairroNome?: string
  taxaCentavos?: number
  tempoMin?: number
  minimoCentavos?: number
  itens: CartItem[]
  draft: DraftItem
  pagamento?: 'pix' | 'cartao' | 'dinheiro'
  trocoCentavos?: number | null
  observacoes?: string
  /** Só a resposta do nó Pergunta livre (placeholder #{resposta}). */
  respostaLivre?: string
  catsPage?: number
  /** Pedido veio do matcher de cardápio (pula categoria/sabor/tamanho). */
  fromSmartPedido?: boolean
  /** Quiz embutido no Iniciar pedido (perguntas + progresso). */
  smartQuiz?: SmartQuizPergunta[]
  smartQuizIdx?: number
  smartQuizRespostas?: SmartQuizResposta[]
  smartPrompt?: string
  /** Automação dona do quiz (para ramificar opção → nó). */
  smartAutomacaoId?: string
  /** Ramo de opção do quiz adiado até a última pergunta. */
  smartQuizPendingBranch?: string | null
}

export function emptyOrderCtx(): OrderCtx {
  return { itens: [], draft: { adicionais: [] } }
}

export function parseCtx(json: string | null | undefined): OrderCtx {
  try {
    const raw = JSON.parse(json || '{}') as Partial<OrderCtx>
    return {
      ...emptyOrderCtx(),
      ...raw,
      itens: Array.isArray(raw.itens) ? raw.itens : [],
      draft: { adicionais: [], ...(raw.draft ?? {}) },
    }
  } catch {
    return emptyOrderCtx()
  }
}

export function lineTotal(item: CartItem): number {
  const extra = item.adicionais.reduce((s, a) => s + a.precoCentavos, 0)
  return (item.precoUnitCentavos + extra) * item.quantidade
}

export function subtotal(ctx: OrderCtx): number {
  return ctx.itens.reduce((s, i) => s + lineTotal(i), 0)
}

export function totalPedido(ctx: OrderCtx): number {
  return subtotal(ctx) + (ctx.taxaCentavos ?? 0)
}
