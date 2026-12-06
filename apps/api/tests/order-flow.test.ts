import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, unlinkSync } from 'node:fs'
import { config as loadEnv } from 'dotenv'
import { execSync } from 'node:child_process'

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(apiDir, '../..')
loadEnv({ path: resolve(root, '.env') })
loadEnv({ path: resolve(apiDir, '.env') })

const testDb = resolve(apiDir, 'prisma', 'order-test.db')
process.env.DATABASE_URL = `file:${testDb}`
process.env.WHATSAPP_DRY_RUN = 'true'
for (const f of [testDb, `${testDb}-journal`]) {
  if (existsSync(f)) unlinkSync(f)
}

execSync('npx prisma db push --skip-generate', {
  cwd: apiDir,
  env: { ...process.env },
  stdio: 'inherit',
})
execSync('npx tsx prisma/seed.ts', {
  cwd: apiDir,
  env: { ...process.env },
  stdio: 'inherit',
})

const { prisma } = await import('../src/db.js')
const { handleIncoming } = await import('../src/fsm.js')
const { tenantByPhoneNumberId, invalidateTenantCache } = await import('../src/tenant-cache.js')
const { invalidateBlockCache } = await import('../src/blocks.js')
const { env } = await import('../src/config.js')

async function openStore(empresaId: string) {
  await prisma.configuracao.update({
    where: { empresaId },
    data: {
      lojaAberta: true,
      lojaPausada: false,
      lojaLotada: false,
      entregaAtiva: true,
      retiradaAtiva: true,
      horariosJson: JSON.stringify({
        fuso: 'America/Sao_Paulo',
        abre: '00:00',
        fecha: '23:59',
        fechado: [],
      }),
    },
  })
}

async function tenant() {
  invalidateTenantCache()
  invalidateBlockCache()
  const t = await tenantByPhoneNumberId(env.donSalerno.phoneNumberId)
  assert.ok(t)
  return t!
}

const phone = '556211110002'

describe('FSM pedido (etapa 2)', () => {
  let empresaId: string
  let itemId: string

  before(async () => {
    const empresa = await prisma.empresa.findUniqueOrThrow({ where: { slug: 'don-salerno' } })
    empresaId = empresa.id
    await openStore(empresaId)
    const item = await prisma.item.findFirstOrThrow({ where: { empresaId, ativo: true } })
    itemId = item.id
    // limpa conversa/pedidos do telefone de teste
    await prisma.mensagem.deleteMany({ where: { empresaId } })
    await prisma.pedido.deleteMany({ where: { empresaId } })
    await prisma.conversas.deleteMany({ where: { empresaId, telefone: phone } })
    await prisma.cliente.deleteMany({ where: { empresaId, telefone: phone } })
  })

  after(async () => {
    await prisma.$disconnect()
  })

  it('pedido completo retirada + pix', async () => {
    const t = await tenant()
    await handleIncoming(t, phone, { kind: 'text', text: 'oi' })
    await handleIncoming(t, phone, { kind: 'list', id: 'menu_pedido', title: 'Fazer pedido' })
    await handleIncoming(t, phone, { kind: 'button', id: 'tipo_retirada', title: 'Retirada' })

    const cat = await prisma.categoria.findFirstOrThrow({ where: { empresaId } })
    await handleIncoming(t, phone, { kind: 'list', id: `cat_${cat.id}`, title: cat.nome })
    await handleIncoming(t, phone, { kind: 'list', id: `item_${itemId}`, title: 'Item' })

    const convTam = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: phone } },
    })
    assert.equal(convTam.estado, 'pedido_tamanho')
    await handleIncoming(t, phone, { kind: 'button', id: 'tam_G', title: 'G' })

    // adicionais ou qtd
    let conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: phone } },
    })
    if (conv.estado === 'pedido_adicionais') {
      await handleIncoming(t, phone, { kind: 'list', id: 'ad_skip', title: 'Sem' })
      conv = await prisma.conversas.findUniqueOrThrow({
        where: { empresaId_telefone: { empresaId, telefone: phone } },
      })
    }
    assert.equal(conv.estado, 'pedido_qtd')
    await handleIncoming(t, phone, { kind: 'button', id: 'qtd_1', title: '1' })
    await handleIncoming(t, phone, { kind: 'button', id: 'mais_nao', title: 'Finalizar' })
    await handleIncoming(t, phone, { kind: 'button', id: 'obs_nao', title: 'Sem' })
    await handleIncoming(t, phone, { kind: 'button', id: 'pag_pix', title: 'Pix' })
    await handleIncoming(t, phone, { kind: 'button', id: 'resumo_ok', title: 'Confirmar' })

    const pedido = await prisma.pedido.findFirst({
      where: { empresaId },
      orderBy: { numero: 'desc' },
      include: { itens: true },
    })
    assert.ok(pedido)
    assert.equal(pedido.tipo, 'retirada')
    assert.equal(pedido.pagamento, 'pix')
    assert.equal(pedido.status, 'novo')
    assert.ok(pedido.itens.length >= 1)
    assert.ok(pedido.totalCentavos > 0)

    const out = await prisma.mensagem.findMany({
      where: { empresaId, direcao: 'out' },
      orderBy: { createdAt: 'desc' },
      take: 3,
    })
    assert.ok(out.some((m) => (m.texto ?? '').includes(`#${pedido.numero}`)))
  })

  it('endereço fora da área oferece retirada', async () => {
    const tel = '556211110003'
    const t = await tenant()
    await prisma.conversas.deleteMany({ where: { empresaId, telefone: tel } })
    await handleIncoming(t, tel, { kind: 'text', text: 'menu' })
    await handleIncoming(t, tel, { kind: 'list', id: 'menu_pedido', title: 'Pedido' })
    await handleIncoming(t, tel, { kind: 'button', id: 'tipo_entrega', title: 'Entrega' })
    await handleIncoming(t, tel, { kind: 'text', text: 'Rua X, 10, Bairro Inexistente Total' })
    await handleIncoming(t, tel, { kind: 'text', text: 'Bairro Inexistente Total' })

    const conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: tel } },
    })
    assert.ok(['pedido_bairro_lista', 'pedido_fora_area'].includes(conv.estado))

    await handleIncoming(t, tel, { kind: 'list', id: 'fora_retirada', title: 'Retirada' })
    const after = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: tel } },
    })
    assert.equal(after.estado, 'pedido_categoria')
    const ctx = JSON.parse(after.contextoJson) as { tipo: string }
    assert.equal(ctx.tipo, 'retirada')
  })

  it('troco em dinheiro', async () => {
    const tel = '556211110004'
    const t = await tenant()
    await prisma.conversas.deleteMany({ where: { empresaId, telefone: tel } })
    await handleIncoming(t, tel, { kind: 'text', text: 'menu' })
    await handleIncoming(t, tel, { kind: 'list', id: 'menu_pedido', title: 'Pedido' })
    await handleIncoming(t, tel, { kind: 'button', id: 'tipo_retirada', title: 'Retirada' })
    const cat = await prisma.categoria.findFirstOrThrow({ where: { empresaId } })
    await handleIncoming(t, tel, { kind: 'list', id: `cat_${cat.id}`, title: cat.nome })
    await handleIncoming(t, tel, { kind: 'list', id: `item_${itemId}`, title: 'Item' })
    await handleIncoming(t, tel, { kind: 'button', id: 'tam_P', title: 'P' })
    let conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: tel } },
    })
    if (conv.estado === 'pedido_adicionais') {
      await handleIncoming(t, tel, { kind: 'list', id: 'ad_skip', title: 'Sem' })
    }
    await handleIncoming(t, tel, { kind: 'button', id: 'qtd_1', title: '1' })
    await handleIncoming(t, tel, { kind: 'button', id: 'mais_nao', title: 'Finalizar' })
    await handleIncoming(t, tel, { kind: 'button', id: 'obs_nao', title: 'Sem' })
    await handleIncoming(t, tel, { kind: 'button', id: 'pag_dinheiro', title: 'Dinheiro' })
    await handleIncoming(t, tel, { kind: 'button', id: 'troco_sim', title: 'Sim' })
    await handleIncoming(t, tel, { kind: 'text', text: '100' })
    await handleIncoming(t, tel, { kind: 'button', id: 'resumo_ok', title: 'Confirmar' })

    const pedido = await prisma.pedido.findFirst({
      where: { empresaId, cliente: { telefone: tel } },
      orderBy: { createdAt: 'desc' },
    })
    assert.ok(pedido)
    assert.equal(pedido.pagamento, 'dinheiro')
    assert.equal(pedido.trocoCentavos, 10000)
  })

  it('humano assume e bot para', async () => {
    const tel = '556211110005'
    const t = await tenant()
    await prisma.conversas.deleteMany({ where: { empresaId, telefone: tel } })
    await handleIncoming(t, tel, { kind: 'text', text: 'menu' })
    const before = await prisma.mensagem.count({ where: { empresaId, direcao: 'out' } })
    await handleIncoming(t, tel, { kind: 'text', text: 'atendente' })
    const conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: tel } },
    })
    assert.equal(conv.atendimentoHumano, true)
    const mid = await prisma.mensagem.count({ where: { empresaId, direcao: 'out' } })
    await handleIncoming(t, tel, { kind: 'text', text: 'quero pizza' })
    const after = await prisma.mensagem.count({ where: { empresaId, direcao: 'out' } })
    assert.equal(after, mid)
    assert.ok(mid > before)
  })
})
