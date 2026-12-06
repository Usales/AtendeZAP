import { prisma } from './db.js'
import { getConfig } from './blocks.js'
import { formatBRL, parseBRLToCentavos } from './money.js'
import {
  emptyOrderCtx,
  lineTotal,
  parseCtx,
  subtotal,
  totalPedido,
  type CartItem,
  type OrderCtx,
} from './order-context.js'
import { statusLoja } from './store-status.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendButtons, sendList, sendText } from './wa-ui.js'
import type { Incoming } from './incoming.js'

const PAGE = 8 // deixa 2 slots p/ "Ver mais" / navegação dentro do limite 10

function norm(s: string) {
  return s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
}

async function save(convId: string, estado: string, ctx: OrderCtx, falhas = 0) {
  await prisma.conversas.update({
    where: { id: convId },
    data: { estado, contextoJson: JSON.stringify(ctx), falhasSeguidas: falhas },
  })
}

function precos(item: { precosJson: string }): Record<string, number> {
  try {
    return JSON.parse(item.precosJson) as Record<string, number>
  } catch {
    return {}
  }
}

function resumoTexto(tenant: TenantSnap, ctx: OrderCtx): string {
  const linhas = ctx.itens.map((i) => {
    const ads = i.adicionais.length ? ` + ${i.adicionais.map((a) => a.nome).join(', ')}` : ''
    return `• ${i.quantidade}x ${i.nome} ${i.tamanho}${ads} — ${formatBRL(lineTotal(i))}`
  })
  const taxa = ctx.tipo === 'entrega' ? `\nTaxa: ${formatBRL(ctx.taxaCentavos ?? 0)}` : ''
  const end =
    ctx.tipo === 'entrega'
      ? `\nEntrega: ${ctx.endereco ?? ''} (${ctx.bairroNome ?? ''}) ~${ctx.tempoMin ?? '?'} min`
      : '\nRetirada no balcão'
  const pag =
    ctx.pagamento === 'pix'
      ? 'Pix'
      : ctx.pagamento === 'cartao'
        ? 'Cartão'
        : ctx.pagamento === 'dinheiro'
          ? `Dinheiro${ctx.trocoCentavos != null ? ` (troco p/ ${formatBRL(ctx.trocoCentavos)})` : ''}`
          : '-'
  return (
    `*Resumo — ${tenant.nome}*\n` +
    linhas.join('\n') +
    taxa +
    `\n*Total: ${formatBRL(totalPedido(ctx))}*` +
    end +
    `\nPagamento: ${pag}` +
    (ctx.observacoes ? `\nObs: ${ctx.observacoes}` : '')
  )
}

export async function startOrder(tenant: TenantSnap, to: string, convId: string) {
  const cfg = await getConfig(tenant.empresaId)
  const st = statusLoja(cfg)
  if (!st.ok) {
    await sendText(tenant, to, st.msg)
    return
  }
  const entrega = cfg?.entregaAtiva !== false
  const retirada = cfg?.retiradaAtiva !== false
  if (!entrega && !retirada) {
    await sendText(tenant, to, 'Pedidos desativados no momento. Digite *menu*.')
    return
  }
  const ctx = emptyOrderCtx()
  const buttons = []
  if (entrega) buttons.push({ id: 'tipo_entrega', title: 'Entrega' })
  if (retirada) buttons.push({ id: 'tipo_retirada', title: 'Retirada' })
  await save(convId, 'pedido_tipo', ctx)
  await sendButtons(tenant, to, 'Seu pedido é para entrega ou retirada?', buttons)
}

async function askEndereco(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_endereco', ctx)
  await sendText(
    tenant,
    to,
    'Envie a *localização* pelo WhatsApp ou digite o endereço (rua, número, bairro, complemento).',
  )
}

async function askCategorias(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx, page = 0) {
  const cats = await prisma.categoria.findMany({
    where: { empresaId: tenant.empresaId, ativa: true },
    orderBy: { ordem: 'asc' },
  })
  if (!cats.length) {
    await sendText(tenant, to, 'Cardápio vazio. Digite *atendente*.')
    return
  }
  const slice = cats.slice(page * PAGE, page * PAGE + PAGE)
  const rows = slice.map((c) => ({ id: `cat_${c.id}`, title: c.nome }))
  if ((page + 1) * PAGE < cats.length) rows.push({ id: `cats_more_${page + 1}`, title: 'Ver mais' })
  ctx.catsPage = page
  await save(convId, 'pedido_categoria', ctx)
  await sendList(tenant, to, 'Escolha a categoria:', 'Categorias', rows, tenant.nome)
}

async function askSabores(
  tenant: TenantSnap,
  to: string,
  convId: string,
  ctx: OrderCtx,
  categoriaId: string,
  page = 0,
) {
  const itens = await prisma.item.findMany({
    where: { empresaId: tenant.empresaId, categoriaId, ativo: true },
    orderBy: { nome: 'asc' },
  })
  if (!itens.length) {
    await sendText(tenant, to, 'Sem itens nesta categoria.')
    await askCategorias(tenant, to, convId, ctx)
    return
  }
  const slice = itens.slice(page * PAGE, page * PAGE + PAGE)
  const rows = slice.map((i) => {
    const p = precos(i)
    const g = p.G ?? p.M ?? p.P ?? 0
    return { id: `item_${i.id}`, title: i.nome, description: `a partir de ${formatBRL(g)}` }
  })
  if ((page + 1) * PAGE < itens.length) {
    rows.push({ id: `items_more_${categoriaId}_${page + 1}`, title: 'Ver mais', description: 'Próxima página' })
  }
  ctx.draft = { ...ctx.draft, categoriaId, page, adicionais: [] }
  await save(convId, 'pedido_sabor', ctx)
  await sendList(tenant, to, 'Escolha o sabor:', 'Sabores', rows)
}

async function askTamanho(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx, itemId: string) {
  const item = await prisma.item.findFirst({
    where: { id: itemId, empresaId: tenant.empresaId, ativo: true },
  })
  if (!item) {
    await sendText(tenant, to, 'Item indisponível.')
    await askCategorias(tenant, to, convId, ctx)
    return
  }
  const p = precos(item)
  const buttons = (['P', 'M', 'G'] as const)
    .filter((t) => p[t] != null && p[t] > 0)
    .slice(0, 3)
    .map((t) => ({ id: `tam_${t}`, title: `${t} ${formatBRL(p[t]!)}`.slice(0, 20) }))
  if (!buttons.length) {
    // preço único
    const only = p.P ?? p.M ?? p.G ?? 0
    ctx.draft = {
      ...ctx.draft,
      itemId: item.id,
      nome: item.nome,
      tamanho: 'U',
      precoUnitCentavos: only,
      adicionais: [],
    }
    await askAdicionais(tenant, to, convId, ctx)
    return
  }
  ctx.draft = { ...ctx.draft, itemId: item.id, nome: item.nome, adicionais: [] }
  await save(convId, 'pedido_tamanho', ctx)
  await sendButtons(tenant, to, `Tamanho de *${item.nome}*:`, buttons)
}

async function askAdicionais(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  const ads = await prisma.adicional.findMany({
    where: { empresaId: tenant.empresaId, ativo: true },
    take: 9,
  })
  if (!ads.length) {
    await askQtd(tenant, to, convId, ctx)
    return
  }
  const rows = ads.map((a) => ({
    id: `ad_${a.id}`,
    title: a.nome,
    description: formatBRL(a.precoCentavos),
  }))
  rows.push({ id: 'ad_skip', title: 'Sem adicionais', description: 'Continuar' })
  await save(convId, 'pedido_adicionais', ctx)
  await sendList(tenant, to, 'Adicional? (opcional)', 'Adicionais', rows)
}

async function askQtd(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_qtd', ctx)
  await sendButtons(tenant, to, 'Quantidade?', [
    { id: 'qtd_1', title: '1' },
    { id: 'qtd_2', title: '2' },
    { id: 'qtd_3', title: '3' },
  ])
}

async function afterItemAdded(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_mais', ctx)
  await sendButtons(
    tenant,
    to,
    `Item adicionado. Subtotal ${formatBRL(subtotal(ctx))}.`,
    [
      { id: 'mais_sim', title: 'Adicionar mais' },
      { id: 'mais_nao', title: 'Finalizar' },
    ],
  )
}

async function askObs(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  if (ctx.tipo === 'entrega' && (ctx.minimoCentavos ?? 0) > subtotal(ctx)) {
    await sendText(
      tenant,
      to,
      `Pedido mínimo para ${ctx.bairroNome}: ${formatBRL(ctx.minimoCentavos ?? 0)}. Adicione mais itens.`,
    )
    await askCategorias(tenant, to, convId, ctx)
    return
  }
  await save(convId, 'pedido_obs', ctx)
  await sendButtons(tenant, to, 'Observações do pedido?', [
    { id: 'obs_nao', title: 'Sem observações' },
    { id: 'obs_sim', title: 'Quero escrever' },
  ])
}

async function askPagamento(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_pagto', ctx)
  await sendButtons(tenant, to, 'Forma de pagamento:', [
    { id: 'pag_pix', title: 'Pix' },
    { id: 'pag_cartao', title: 'Cartão' },
    { id: 'pag_dinheiro', title: 'Dinheiro' },
  ])
}

async function askResumo(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_resumo', ctx)
  await sendButtons(tenant, to, resumoTexto(tenant, ctx), [
    { id: 'resumo_ok', title: 'Confirmar' },
    { id: 'resumo_alt', title: 'Alterar' },
    { id: 'resumo_cancel', title: 'Cancelar' },
  ])
}

async function commitPedido(
  tenant: TenantSnap,
  to: string,
  convId: string,
  clienteId: string,
  ctx: OrderCtx,
) {
  const cfg = await getConfig(tenant.empresaId)
  const last = await prisma.pedido.findFirst({
    where: { empresaId: tenant.empresaId },
    orderBy: { numero: 'desc' },
    select: { numero: true },
  })
  const numero = (last?.numero ?? 0) + 1
  const total = totalPedido(ctx)
  const pedido = await prisma.pedido.create({
    data: {
      empresaId: tenant.empresaId,
      clienteId,
      numero,
      status: 'novo',
      tipo: ctx.tipo ?? 'retirada',
      pagamento: ctx.pagamento ?? null,
      trocoCentavos: ctx.trocoCentavos ?? null,
      observacoes: ctx.observacoes ?? null,
      taxaCentavos: ctx.taxaCentavos ?? 0,
      totalCentavos: total,
      enderecoTexto: ctx.endereco ?? null,
      bairroNome: ctx.bairroNome ?? null,
      tempoMin: ctx.tempoMin ?? cfg?.tempoEsperaMin ?? null,
      itens: {
        create: ctx.itens.map((i) => ({
          itemId: i.itemId,
          nome: i.nome,
          tamanho: i.tamanho,
          quantidade: i.quantidade,
          precoUnitCentavos: i.precoUnitCentavos,
          adicionaisJson: JSON.stringify(i.adicionais),
        })),
      },
    },
  })

  if (ctx.endereco) {
    await prisma.cliente.update({
      where: { id: clienteId },
      data: { ultimoEndereco: ctx.endereco },
    })
  }

  await save(convId, 'idle', emptyOrderCtx())

  let body = `Pedido *#${pedido.numero}* recebido! Total ${formatBRL(total)}.`
  if (ctx.pagamento === 'pix' && cfg?.chavePix) {
    body += `\nPix copia e cola:\n${cfg.chavePix}`
  }
  if (ctx.tipo === 'entrega' && ctx.tempoMin) {
    body += `\nPrevisão ~${ctx.tempoMin} min.`
  }
  body += '\nDigite *menu* se precisar de algo.'
  await sendText(tenant, to, body)
}

async function matchBairro(empresaId: string, text: string) {
  const bairros = await prisma.bairro.findMany({ where: { empresaId, ativo: true } })
  const n = norm(text)
  return (
    bairros.find((b) => norm(b.nome) === n) ||
    bairros.find((b) => n.includes(norm(b.nome)) || norm(b.nome).includes(n)) ||
    null
  )
}

async function applyBairro(
  tenant: TenantSnap,
  to: string,
  convId: string,
  ctx: OrderCtx,
  bairro: { id: string; nome: string; taxaCentavos: number; tempoMin: number; minimoCentavos: number },
) {
  ctx.bairroId = bairro.id
  ctx.bairroNome = bairro.nome
  ctx.taxaCentavos = bairro.taxaCentavos
  ctx.tempoMin = bairro.tempoMin
  ctx.minimoCentavos = bairro.minimoCentavos
  await sendText(
    tenant,
    to,
    `${bairro.nome}: taxa ${formatBRL(bairro.taxaCentavos)}, ~${bairro.tempoMin} min, mínimo ${formatBRL(bairro.minimoCentavos)}.`,
  )
  await askCategorias(tenant, to, convId, ctx)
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
        await askCategorias(tenant, to, convId, ctx)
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
      const p = precos(item)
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
        await askCategorias(tenant, to, convId, ctx)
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
