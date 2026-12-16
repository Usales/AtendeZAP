import { prisma } from './db.js'
import { getConfig } from './blocks.js'
import { formatBRL, parseBRLToCentavos } from './money.js'
import { emptyOrderCtx, lineTotal, subtotal, totalPedido, type CartItem, type OrderCtx } from './order-context.js'
import { statusLoja } from './store-status.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendButtons, sendList, sendText } from './wa-ui.js'

export const PAGE = 8 // deixa 2 slots p/ "Ver mais" / navegação dentro do limite 10

function norm(s: string) {
  return s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
}
export async function save(convId: string, estado: string, ctx: OrderCtx, falhas = 0) {
  await prisma.conversas.update({
    where: { id: convId },
    data: { estado, contextoJson: JSON.stringify(ctx), falhasSeguidas: falhas },
  })
}
export function precosItem(item: { precosJson: string }): Record<string, number> {
  try {
    return JSON.parse(item.precosJson) as Record<string, number>
  } catch {
    return {}
  }
}
export function resumoTexto(tenant: TenantSnap, ctx: OrderCtx): string {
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
function draftPronto(ctx: OrderCtx) {
  return Boolean(
    ctx.fromSmartPedido &&
      ctx.draft.itemId &&
      ctx.draft.nome &&
      ctx.draft.tamanho &&
      ctx.draft.precoUnitCentavos != null,
  )
}

export async function afterEnderecoOrTipo(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  if (draftPronto(ctx)) {
    await askAdicionais(tenant, to, convId, ctx)
    return
  }
  await askCategorias(tenant, to, convId, ctx)
}

export async function askTipoPedido(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  const cfg = await getConfig(tenant.empresaId)
  const entrega = cfg?.entregaAtiva !== false
  const retirada = cfg?.retiradaAtiva !== false
  const buttons = []
  if (entrega) buttons.push({ id: 'tipo_entrega', title: 'Entrega' })
  if (retirada) buttons.push({ id: 'tipo_retirada', title: 'Retirada' })
  if (!buttons.length) {
    await sendText(tenant, to, 'Pedidos desativados no momento. Digite *menu*.')
    return
  }
  await save(convId, 'pedido_tipo', ctx)
  await sendButtons(tenant, to, 'Seu pedido é para entrega ou retirada?', buttons)
}
export async function askEndereco(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_endereco', ctx)
  await sendText(
    tenant,
    to,
    'Envie a *localização* pelo WhatsApp ou digite o endereço (rua, número, bairro, complemento).',
  )
}

export async function askCategorias(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx, page = 0) {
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

export async function askSabores(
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
    const p = precosItem(i)
    const v = p.U ?? p.G ?? p.M ?? p.P ?? 0
    return { id: `item_${i.id}`, title: i.nome, description: formatBRL(v) }
  })
  if ((page + 1) * PAGE < itens.length) {
    rows.push({ id: `items_more_${categoriaId}_${page + 1}`, title: 'Ver mais', description: 'Próxima página' })
  }
  ctx.draft = { ...ctx.draft, categoriaId, page, adicionais: [] }
  await save(convId, 'pedido_sabor', ctx)
  await sendList(tenant, to, 'Escolha o sabor:', 'Sabores', rows)
}

export async function askTamanho(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx, itemId: string) {
  const item = await prisma.item.findFirst({
    where: { id: itemId, empresaId: tenant.empresaId, ativo: true },
  })
  if (!item) {
    await sendText(tenant, to, 'Item indisponível.')
    await askCategorias(tenant, to, convId, ctx)
    return
  }
  const p = precosItem(item)
  const tams = (['P', 'M', 'G', 'U'] as const).filter((t) => p[t] != null && p[t]! > 0)
  // um único valor = produto único do cardápio (sem perguntar tamanho)
  if (tams.length <= 1) {
    const key = tams[0] || 'U'
    ctx.draft = {
      ...ctx.draft,
      itemId: item.id,
      nome: item.nome,
      tamanho: key,
      precoUnitCentavos: p[key] ?? 0,
      adicionais: [],
    }
    await askAdicionais(tenant, to, convId, ctx)
    return
  }
  const buttons = tams
    .filter((t) => t !== 'U')
    .slice(0, 3)
    .map((t) => ({ id: `tam_${t}`, title: `${t} ${formatBRL(p[t]!)}`.slice(0, 20) }))
  ctx.draft = { ...ctx.draft, itemId: item.id, nome: item.nome, adicionais: [] }
  await save(convId, 'pedido_tamanho', ctx)
  await sendButtons(tenant, to, `Tamanho de *${item.nome}*:`, buttons)
}

export async function askAdicionais(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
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

export async function askQtd(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_qtd', ctx)
  await sendButtons(tenant, to, 'Quantidade?', [
    { id: 'qtd_1', title: '1' },
    { id: 'qtd_2', title: '2' },
    { id: 'qtd_3', title: '3' },
  ])
}

export async function afterItemAdded(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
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

export async function askObs(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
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

export async function askPagamento(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_pagto', ctx)
  await sendButtons(tenant, to, 'Forma de pagamento:', [
    { id: 'pag_pix', title: 'Pix' },
    { id: 'pag_cartao', title: 'Cartão' },
    { id: 'pag_dinheiro', title: 'Dinheiro' },
  ])
}

export async function askResumo(tenant: TenantSnap, to: string, convId: string, ctx: OrderCtx) {
  await save(convId, 'pedido_resumo', ctx)
  await sendButtons(tenant, to, resumoTexto(tenant, ctx), [
    { id: 'resumo_ok', title: 'Confirmar' },
    { id: 'resumo_alt', title: 'Alterar' },
    { id: 'resumo_cancel', title: 'Cancelar' },
  ])
}
/** Itens do pedido em texto (placeholder #{pedido}). */
function pedidoTexto(ctx: OrderCtx): string {
  if (!ctx.itens.length) return ''
  return ctx.itens
    .map((i) => {
      const ads = i.adicionais.length
        ? ` + ${i.adicionais.map((a) => a.nome).join(', ')}`
        : ''
      const tam = i.tamanho && i.tamanho !== '—' ? ` ${i.tamanho}` : ''
      return `• ${i.quantidade}x ${i.nome}${tam}${ads} — ${formatBRL(lineTotal(i))}`
    })
    .join('\n')
}

/** Catálogo ativo em texto (placeholder #{catalogo}). */
async function catalogoTexto(empresaId: string): Promise<string> {
  const cats = await prisma.categoria.findMany({
    where: { empresaId, ativa: true },
    orderBy: { ordem: 'asc' },
    include: {
      itens: {
        where: { ativo: true },
        orderBy: { nome: 'asc' },
        take: 40,
      },
    },
  })
  const blocks: string[] = []
  for (const c of cats) {
    if (!c.itens.length) continue
    const lines = c.itens.map((it) => {
      let precos: Record<string, number> = {}
      try {
        precos = JSON.parse(it.precosJson || '{}') as Record<string, number>
      } catch {
        precos = {}
      }
      const vals = Object.entries(precos)
        .filter(([, v]) => typeof v === 'number' && v > 0)
        .map(([t, v]) => `${t} ${formatBRL(v)}`)
      const preco = vals.length ? vals.join(' · ') : ''
      return preco ? `• ${it.nome} — ${preco}` : `• ${it.nome}`
    })
    blocks.push(`*${c.nome}*\n${lines.join('\n')}`)
  }
  return blocks.join('\n\n').slice(0, 3500)
}

function renderPedidoMsg(
  template: string,
  vars: {
    numero: number
    total: string
    pix?: string
    tempoMin?: number
    tipo?: string
    resposta?: string
    pedido?: string
    site?: string
    catalogo?: string
  },
) {
  let body = template
    .replace(/#\{numero\}/gi, String(vars.numero))
    .replace(/#\{total\}/gi, vars.total)
    .replace(/#\{tempo\}/gi, vars.tempoMin != null ? String(vars.tempoMin) : '')
    .replace(/#\{tipo\}/gi, vars.tipo || '')
    .replace(/#\{resposta\}/gi, vars.resposta || '')
    .replace(/#\{pedido\}/gi, vars.pedido || '')
    .replace(/#\{site\}/gi, vars.site || '')
    .replace(/#\{catalogo\}/gi, vars.catalogo || '')
    .replace(/#\{pix\}/gi, vars.pix || '')
  return body.trim()
}

export async function commitPedido(
  tenant: TenantSnap,
  to: string,
  convId: string,
  clienteId: string,
  ctx: OrderCtx,
  confirmMsg?: string,
  respostaLivre?: string,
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
      lidoEm: null,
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

  // Don Salerno: WhatsApp do dono (número em Configuração → textosJson.pedidoNotifWa)
  const { notifyPedidoNovo } = await import('./pedido-notif.js')
  notifyPedidoNovo(tenant, { numero: pedido.numero, totalCentavos: total })

  const custom = (confirmMsg || '').trim()
  if (custom) {
    const livre = (respostaLivre || ctx.respostaLivre || '').trim()
    const precisaCatalogo = /#\{catalogo\}/i.test(custom)
    let body = renderPedidoMsg(custom, {
      numero: pedido.numero,
      total: formatBRL(total),
      pix: (cfg?.chavePix || '').trim() || undefined,
      tempoMin: ctx.tipo === 'entrega' ? ctx.tempoMin ?? undefined : undefined,
      tipo: ctx.tipo ?? 'retirada',
      resposta: livre || undefined,
      pedido: pedidoTexto(ctx) || undefined,
      site: (cfg?.siteCardapioUrl || '').trim() || undefined,
      catalogo: precisaCatalogo ? (await catalogoTexto(tenant.empresaId)) || undefined : undefined,
    })
    if (ctx.pagamento === 'pix' && cfg?.chavePix && !body.includes(cfg.chavePix)) {
      body += `\nPix copia e cola:\n${cfg.chavePix}`
    }
    await sendText(tenant, to, body)
    return
  }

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
export async function matchBairro(empresaId: string, text: string) {
  const bairros = await prisma.bairro.findMany({ where: { empresaId, ativo: true } })
  const n = norm(text)
  return (
    bairros.find((b) => norm(b.nome) === n) ||
    bairros.find((b) => n.includes(norm(b.nome)) || norm(b.nome).includes(n)) ||
    null
  )
}

export async function applyBairro(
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
  await afterEnderecoOrTipo(tenant, to, convId, ctx)
}