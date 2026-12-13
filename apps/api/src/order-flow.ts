import { prisma } from './db.js'
import { getConfig } from './blocks.js'
import { formatBRL, parseBRLToCentavos } from './money.js'
import { emptyOrderCtx, parseCtx, totalPedido, type CartItem, type OrderCtx } from './order-context.js'
import { matchCatalogFromText, parseTamanhoFromText, tamanhoLabels } from './catalog-match.js'
import { matchEnqueteOption, readAutoCtx } from './automacao-fluxo.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendButtons, sendList, sendText } from './wa-ui.js'
import type { Incoming } from './incoming.js'
import { advanceSmartQuiz, applyCatalogHit, askSmartConfirm, askSmartQuiz, askSmartTextoLivre, askSmartTamanho, beginSmartPedido, itensFromAutoCtx, quizObs } from './order-quiz.js'
import { afterEnderecoOrTipo, applyBairro, askAdicionais, askCategorias, askEndereco, askObs, askPagamento, askQtd, askResumo, askSabores, askTamanho, askTipoPedido, afterItemAdded, commitPedido, matchBairro, precosItem, save, startOrder } from './order-classic.js'

export { appendObservacaoLinha, appendQuizResposta, beginSmartPedido, dedupeObsPorPergunta, foldQuizRespostasToItens, isMetaQuizAnswer, respostasUltimoCiclo, setQuizBranchHandler } from './order-quiz.js'
export { startOrder } from './order-classic.js'

/**
 * Ação Finalizar pedido: grava no kanban (Novo) com escolhas do quiz / carrinho.
 * @returns true se o pedido foi gravado (fluxo pode seguir aos próximos nós).
 */
export async function finalizePedidoFromAuto(
  tenant: TenantSnap,
  to: string,
  convId: string,
  confirmMsg?: string,
): Promise<boolean> {
  const conv = await prisma.conversas.findUnique({ where: { id: convId } })
  if (!conv) {
    await sendText(tenant, to, 'Não consegui finalizar o pedido. Digite *menu*.')
    return false
  }
  const ctx = parseCtx(conv.contextoJson)
  const itens = itensFromAutoCtx(ctx)
  if (!itens.length) {
    // Quiz parou em meta ("1 sabor") ou pulou o sabor — não grava pedido fantasma
    await sendText(
      tenant,
      to,
      'Ainda falta escolher o *sabor* (ou o produto). Responda com o número ou o nome, ou digite *menu*.',
    )
    if (ctx.fromSmartPedido) {
      const quiz = ctx.smartQuiz || []
      const answered = (ctx.smartQuizRespostas || []).length
      if (quiz.length > answered) {
        await askSmartQuiz(tenant, to, convId, ctx, answered)
      } else {
        await askSmartTextoLivre(tenant, to, convId, ctx)
      }
    }
    return false
  }
  const obs = quizObs(ctx)
  const respostaLivre =
    (ctx.respostaLivre || '').trim() ||
    readAutoCtx(conv.contextoJson)?.lastUserText?.trim() ||
    ''
  const next: OrderCtx = {
    ...ctx,
    fromSmartPedido: true,
    itens,
    tipo: ctx.tipo ?? 'retirada',
    ...(obs ? { observacoes: obs } : {}),
    respostaLivre: respostaLivre || undefined,
    taxaCentavos: ctx.taxaCentavos ?? 0,
  }
  await commitPedido(tenant, to, convId, conv.clienteId, next, confirmMsg, respostaLivre)
  return true
}
export async function handleOrderStep(
  tenant: TenantSnap,
  to: string,
  convId: string,
  clienteId: string,
  estado: string,
  ctxRaw: string,
  incoming: Incoming,
): Promise<boolean> {
  if (!estado.startsWith('pedido_')) return false
  const ctx = parseCtx(ctxRaw)

  // Interactive ids
  if (incoming.kind === 'button' || incoming.kind === 'list') {
    const id = incoming.id

    if (estado === 'pedido_smart_quiz' && id.startsWith('smart_quiz_')) {
      const parts = id.split('_')
      const qi = Number(parts[2])
      const oi = Number(parts[3])
      if (Number.isNaN(qi) || Number.isNaN(oi)) {
        await sendText(tenant, to, 'Opção inválida. Escolha um dos botões.')
        return true
      }
      await advanceSmartQuiz(tenant, to, convId, ctx, qi, oi)
      return true
    }

    if (estado === 'pedido_smart_confirm') {
      if (id === 'smart_ok') {
        await askTipoPedido(tenant, to, convId, ctx)
        return true
      }
      if (id === 'smart_no') {
        ctx.draft = { adicionais: [] }
        await save(convId, 'pedido_smart_texto', ctx)
        await sendText(
          tenant,
          to,
          'Sem problema. Me diga outro item (ex.: *Margherita M* ou só o sabor).',
        )
        return true
      }
    }

    if (estado === 'pedido_smart_tamanho' && id.startsWith('smart_tam_')) {
      const tam = id.slice('smart_tam_'.length)
      const item = await prisma.item.findFirst({
        where: { id: ctx.draft.itemId, empresaId: tenant.empresaId, ativo: true },
      })
      if (!item) {
        await beginSmartPedido(tenant, to, convId)
        return true
      }
      let precos: Record<string, number> = {}
      try {
        precos = JSON.parse(item.precosJson) as Record<string, number>
      } catch {
        precos = {}
      }
      if (precos[tam] == null) {
        await sendText(tenant, to, 'Tamanho inválido. Escolha um dos botões.')
        return true
      }
      ctx.draft.tamanho = tam
      ctx.draft.precoUnitCentavos = precos[tam]
      await askSmartConfirm(tenant, to, convId, ctx)
      return true
    }

    if (estado === 'pedido_tipo') {
      if (id === 'tipo_entrega') {
        ctx.tipo = 'entrega'
        await askEndereco(tenant, to, convId, ctx)
        return true
      }
      if (id === 'tipo_retirada') {
        ctx.tipo = 'retirada'
        ctx.taxaCentavos = 0
        const cfg = await getConfig(tenant.empresaId)
        ctx.tempoMin = cfg?.tempoEsperaMin ?? 30
        await afterEnderecoOrTipo(tenant, to, convId, ctx)
        return true
      }
    }

    if (estado === 'pedido_categoria') {
      if (id.startsWith('cats_more_')) {
        await askCategorias(tenant, to, convId, ctx, Number(id.split('_').pop()))
        return true
      }
      if (id.startsWith('cat_')) {
        await askSabores(tenant, to, convId, ctx, id.slice(4), 0)
        return true
      }
    }

    if (estado === 'pedido_sabor') {
      if (id.startsWith('items_more_')) {
        const parts = id.split('_')
        // items_more_{categoriaId}_{page}
        const page = Number(parts.pop())
        const categoriaId = parts.slice(2).join('_')
        await askSabores(tenant, to, convId, ctx, categoriaId, page)
        return true
      }
      if (id.startsWith('item_')) {
        await askTamanho(tenant, to, convId, ctx, id.slice(5))
        return true
      }
    }

    if (estado === 'pedido_tamanho' && id.startsWith('tam_')) {
      const tam = id.slice(4)
      const item = await prisma.item.findFirst({
        where: { id: ctx.draft.itemId, empresaId: tenant.empresaId },
      })
      if (!item) return true
      const p = precosItem(item)
      ctx.draft.tamanho = tam
      ctx.draft.precoUnitCentavos = p[tam] ?? 0
      ctx.draft.nome = item.nome
      await askAdicionais(tenant, to, convId, ctx)
      return true
    }

    if (estado === 'pedido_adicionais') {
      if (id === 'ad_skip') {
        await askQtd(tenant, to, convId, ctx)
        return true
      }
      if (id.startsWith('ad_')) {
        const ad = await prisma.adicional.findFirst({
          where: { id: id.slice(3), empresaId: tenant.empresaId, ativo: true },
        })
        if (ad) {
          ctx.draft.adicionais = [
            ...ctx.draft.adicionais.filter((a) => a.id !== ad.id),
            { id: ad.id, nome: ad.nome, precoCentavos: ad.precoCentavos },
          ]
        }
        await askQtd(tenant, to, convId, ctx)
        return true
      }
    }

    if (estado === 'pedido_qtd' && id.startsWith('qtd_')) {
      const qtd = Number(id.slice(4))
      if (!ctx.draft.itemId || !ctx.draft.nome || ctx.draft.precoUnitCentavos == null) return true
      const line: CartItem = {
        itemId: ctx.draft.itemId,
        nome: ctx.draft.nome,
        tamanho: ctx.draft.tamanho ?? 'U',
        quantidade: qtd || 1,
        precoUnitCentavos: ctx.draft.precoUnitCentavos,
        adicionais: ctx.draft.adicionais,
      }
      ctx.itens.push(line)
      ctx.draft = { adicionais: [] }
      await afterItemAdded(tenant, to, convId, ctx)
      return true
    }

    if (estado === 'pedido_mais') {
      if (id === 'mais_sim') {
        await askCategorias(tenant, to, convId, ctx)
        return true
      }
      if (id === 'mais_nao') {
        await askObs(tenant, to, convId, ctx)
        return true
      }
    }

    if (estado === 'pedido_obs') {
      if (id === 'obs_nao') {
        ctx.observacoes = undefined
        await askPagamento(tenant, to, convId, ctx)
        return true
      }
      if (id === 'obs_sim') {
        await save(convId, 'pedido_obs_texto', ctx)
        await sendText(tenant, to, 'Digite as observações:')
        return true
      }
    }

    if (estado === 'pedido_pagto') {
      if (id === 'pag_pix') {
        ctx.pagamento = 'pix'
        ctx.trocoCentavos = null
        await askResumo(tenant, to, convId, ctx)
        return true
      }
      if (id === 'pag_cartao') {
        ctx.pagamento = 'cartao'
        ctx.trocoCentavos = null
        await askResumo(tenant, to, convId, ctx)
        return true
      }
      if (id === 'pag_dinheiro') {
        ctx.pagamento = 'dinheiro'
        await save(convId, 'pedido_troco', ctx)
        await sendButtons(tenant, to, 'Precisa de troco?', [
          { id: 'troco_nao', title: 'Não' },
          { id: 'troco_sim', title: 'Sim' },
        ])
        return true
      }
    }

    if (estado === 'pedido_troco') {
      if (id === 'troco_nao') {
        ctx.trocoCentavos = null
        await askResumo(tenant, to, convId, ctx)
        return true
      }
      if (id === 'troco_sim') {
        await save(convId, 'pedido_troco_valor', ctx)
        await sendText(tenant, to, 'Troco para quanto? (ex.: 50 ou 50,00)')
        return true
      }
    }

    if (estado === 'pedido_resumo') {
      if (id === 'resumo_ok') {
        await commitPedido(tenant, to, convId, clienteId, ctx)
        return true
      }
      if (id === 'resumo_alt') {
        await startOrder(tenant, to, convId)
        return true
      }
      if (id === 'resumo_cancel') {
        await save(convId, 'idle', emptyOrderCtx())
        await sendText(tenant, to, 'Pedido cancelado. Digite *menu*.')
        return true
      }
    }

    if (estado === 'pedido_bairro_lista' || estado === 'pedido_fora_area') {
      if (id === 'fora_retirada') {
        ctx.tipo = 'retirada'
        ctx.taxaCentavos = 0
        ctx.bairroId = undefined
        ctx.bairroNome = undefined
        ctx.endereco = undefined
        const cfg = await getConfig(tenant.empresaId)
        ctx.tempoMin = cfg?.tempoEsperaMin ?? 30
        await afterEnderecoOrTipo(tenant, to, convId, ctx)
        return true
      }
      if (id === 'fora_menu') {
        await save(convId, 'idle', emptyOrderCtx())
        await sendText(tenant, to, 'Ok. Digite *menu*.')
        return true
      }
      if (id.startsWith('bairro_')) {
        const b = await prisma.bairro.findFirst({
          where: { id: id.slice(7), empresaId: tenant.empresaId, ativo: true },
        })
        if (!b) {
          await sendText(tenant, to, 'Bairro inválido.')
          return true
        }
        await applyBairro(tenant, to, convId, ctx, b)
        return true
      }
    }
  }

  // Quiz do Iniciar pedido (texto em vez de botão)
  if (estado === 'pedido_smart_quiz' && incoming.kind === 'text') {
    const idx = ctx.smartQuizIdx ?? 0
    const perguntas = ctx.smartQuiz || []
    const q = perguntas[idx]
    if (!q) {
      await askSmartTextoLivre(tenant, to, convId, ctx)
      return true
    }
    const oi = matchEnqueteOption(
      incoming.text,
      q.opcoes.map((o) => o.texto),
    )
    if (oi < 0) {
      await sendText(tenant, to, 'Não entendi. Escolha uma das opções ou toque no botão.')
      return true
    }
    await advanceSmartQuiz(tenant, to, convId, ctx, idx, oi)
    return true
  }

  // Pedido inteligente (texto livre → cardápio)
  if (estado === 'pedido_smart_texto' && incoming.kind === 'text') {
    const hit = await matchCatalogFromText(tenant.empresaId, incoming.text)
    if (!hit) {
      await sendText(
        tenant,
        to,
        'Não achei esse item no cardápio. Tente o nome do sabor (ex.: *Calabresa*) ou digite *cardapio* / *menu*.',
      )
      return true
    }
    await applyCatalogHit(tenant, to, convId, ctx, hit)
    return true
  }

  if (estado === 'pedido_smart_tamanho' && incoming.kind === 'text') {
    const item = await prisma.item.findFirst({
      where: { id: ctx.draft.itemId, empresaId: tenant.empresaId, ativo: true },
    })
    if (!item) {
      await beginSmartPedido(tenant, to, convId)
      return true
    }
    let precos: Record<string, number> = {}
    try {
      precos = JSON.parse(item.precosJson) as Record<string, number>
    } catch {
      precos = {}
    }
    const tam = Object.keys(precos).length
      ? parseTamanhoFromText(incoming.text, tamanhoLabels(precos))
      : null
    if (!tam || precos[tam] == null) {
      await sendText(tenant, to, 'Não entendi o tamanho. Use um dos botões (P, M ou G).')
      return true
    }
    ctx.draft.tamanho = tam
    ctx.draft.precoUnitCentavos = precos[tam]
    await askSmartConfirm(tenant, to, convId, ctx)
    return true
  }

  // Texto / localização
  if (estado === 'pedido_endereco') {
    if (incoming.kind === 'location') {
      ctx.endereco =
        incoming.address ||
        incoming.name ||
        `Localização (${incoming.lat.toFixed(5)}, ${incoming.lng.toFixed(5)})`
      await save(convId, 'pedido_bairro_texto', ctx)
      await sendText(tenant, to, 'Qual o *bairro* da entrega?')
      return true
    }
    if (incoming.kind === 'text') {
      ctx.endereco = incoming.text.trim()
      const maybe = await matchBairro(tenant.empresaId, incoming.text)
      if (maybe) {
        await applyBairro(tenant, to, convId, ctx, maybe)
        return true
      }
      await save(convId, 'pedido_bairro_texto', ctx)
      await sendText(tenant, to, 'Qual o *bairro*? (se não atendermos, oferecemos retirada)')
      return true
    }
  }

  if (estado === 'pedido_bairro_texto' && incoming.kind === 'text') {
    const b = await matchBairro(tenant.empresaId, incoming.text)
    if (!b) {
      const bairros = await prisma.bairro.findMany({
        where: { empresaId: tenant.empresaId, ativo: true },
        take: 10,
      })
      await save(convId, 'pedido_fora_area', ctx)
      await sendText(tenant, to, 'Fora da área de entrega.')
      if (bairros.length) {
        await sendList(
          tenant,
          to,
          'Bairros atendidos (ou escolha retirada):',
          'Bairros',
          [
            ...bairros.map((x) => ({
              id: `bairro_${x.id}`,
              title: x.nome,
              description: `Taxa ${formatBRL(x.taxaCentavos)}`,
            })),
          ].slice(0, 9).concat([{ id: 'fora_retirada', title: 'Retirada no balcão', description: 'Sem taxa' }]),
        )
        await save(convId, 'pedido_bairro_lista', ctx)
      } else {
        await sendButtons(tenant, to, 'Prefere retirada?', [
          { id: 'fora_retirada', title: 'Retirada' },
          { id: 'fora_menu', title: 'Menu' },
        ])
      }
      return true
    }
    await applyBairro(tenant, to, convId, ctx, b)
    return true
  }

  if (estado === 'pedido_obs_texto' && incoming.kind === 'text') {
    ctx.observacoes = incoming.text.trim() || undefined
    await askPagamento(tenant, to, convId, ctx)
    return true
  }

  if (estado === 'pedido_troco_valor' && incoming.kind === 'text') {
    const cents = parseBRLToCentavos(incoming.text)
    if (cents == null || cents < totalPedido(ctx)) {
      await sendText(
        tenant,
        to,
        `Valor inválido. Informe um valor ≥ ${formatBRL(totalPedido(ctx))}.`,
      )
      return true
    }
    ctx.trocoCentavos = cents
    await askResumo(tenant, to, convId, ctx)
    return true
  }

  // Não entendeu neste estado
  await sendText(tenant, to, 'Não entendi. Use os botões ou digite *menu* / *cancelar*.')
  return true
}

export async function lastOrderStatus(tenant: TenantSnap, to: string, clienteId: string) {
  const p = await prisma.pedido.findFirst({
    where: { empresaId: tenant.empresaId, clienteId },
    orderBy: { createdAt: 'desc' },
  })
  if (!p) {
    await sendText(tenant, to, 'Nenhum pedido neste número. Digite *menu*.')
    return
  }
  await sendText(
    tenant,
    to,
    `Pedido *#${p.numero}* — status: *${p.status}*\nTotal ${formatBRL(p.totalCentavos)}\nDigite *menu*.`,
  )
}