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

const testDb = resolve(apiDir, 'prisma', 'peer-test.db')
process.env.DATABASE_URL = `file:${testDb}`
for (const f of [testDb, `${testDb}-journal`]) {
  if (existsSync(f)) unlinkSync(f)
}

execSync('npx prisma db push --skip-generate', { cwd: apiDir, env: { ...process.env }, stdio: 'inherit' })

const { prisma } = await import('../src/db.js')
const { mergePeerIdentity, messageTelefoneFilter, isLikelyLid, isWaChannelPeer, isWaGroupPeer } =
  await import('../src/peer-identity.js')

describe('peer identity LID→PN', () => {
  const empresaId = 'emp-peer-test'
  const lid = '253600756420655'
  const pn = '5562999887766'

  before(async () => {
    await prisma.empresa.create({
      data: { id: empresaId, nome: 'Peer Test', slug: `peer-${Date.now()}`, ativa: true },
    })
    const cliente = await prisma.cliente.create({
      data: { empresaId, telefone: lid, nome: 'Rhayka', waLid: lid },
    })
    await prisma.conversas.create({
      data: { empresaId, clienteId: cliente.id, telefone: lid, estado: 'humano', atendimentoHumano: true },
    })
    await prisma.mensagem.create({
      data: {
        empresaId,
        telefone: lid,
        waMessageId: `wamid.peer.${Date.now()}`,
        direcao: 'in',
        tipo: 'text',
        texto: 'oi',
        status: 'received',
      },
    })
  })

  after(async () => {
    await prisma.mensagem.deleteMany({ where: { empresaId } })
    await prisma.conversas.deleteMany({ where: { empresaId } })
    await prisma.cliente.deleteMany({ where: { empresaId } })
    await prisma.empresa.delete({ where: { id: empresaId } }).catch(() => {})
    await prisma.$disconnect()
  })

  it('detecta LID vs celular', () => {
    assert.equal(isLikelyLid(lid), true)
    assert.equal(isLikelyLid(pn), false)
  })

  it('detecta canal vs grupo pelo domínio do JID (120363 sozinho é ambíguo)', () => {
    assert.equal(isWaChannelPeer('120363404701403742'), false)
    assert.equal(isWaChannelPeer('120363404701403742@newsletter'), true)
    assert.equal(isWaChannelPeer('120363404701403742@g.us'), false)
    assert.equal(isWaGroupPeer('120363404701403742@g.us'), true)
    assert.equal(isWaGroupPeer('120363404701403742@newsletter'), false)
    assert.equal(isWaChannelPeer(pn), false)
    assert.equal(isWaChannelPeer(lid), false)
  })

  it('merge reassocia msgs e conversa para o PN', async () => {
    const canon = await mergePeerIdentity(empresaId, lid, pn)
    assert.equal(canon, pn)

    const cliente = await prisma.cliente.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: pn } },
    })
    assert.equal(cliente.waLid, lid)
    assert.equal(cliente.nome, 'Rhayka')

    const lidGone = await prisma.cliente.findUnique({
      where: { empresaId_telefone: { empresaId, telefone: lid } },
    })
    assert.equal(lidGone, null)

    const tels = messageTelefoneFilter(pn, cliente.waLid)
    assert.deepEqual(tels.sort(), [lid, pn].sort())

    const msgs = await prisma.mensagem.findMany({
      where: { empresaId, telefone: { in: tels } },
    })
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].telefone, pn)

    const conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: pn } },
    })
    assert.equal(conv.telefone, pn)
  })
})

describe('peer identity telefone cortado', () => {
  const empresaId = 'emp-peer-trunc'
  const lid = '68135562551525'
  const shortPn = '556295227774'
  const fullPn = '5562952277749'

  before(async () => {
    await prisma.empresa.create({
      data: { id: empresaId, nome: 'Trunc Test', slug: `trunc-${Date.now()}`, ativa: true },
    })
    const cliente = await prisma.cliente.create({
      data: { empresaId, telefone: shortPn, nome: 'Sales', waLid: lid },
    })
    await prisma.conversas.create({
      data: { empresaId, clienteId: cliente.id, telefone: shortPn, estado: 'idle' },
    })
    await prisma.mensagem.create({
      data: {
        empresaId,
        telefone: shortPn,
        waMessageId: `wamid.trunc.${Date.now()}`,
        direcao: 'in',
        tipo: 'text',
        texto: 'oi',
        status: 'received',
      },
    })
  })

  after(async () => {
    await prisma.mensagem.deleteMany({ where: { empresaId } })
    await prisma.conversas.deleteMany({ where: { empresaId } })
    await prisma.cliente.deleteMany({ where: { empresaId } })
    await prisma.empresa.delete({ where: { id: empresaId } }).catch(() => {})
  })

  it('estende PN curto com o mesmo LID', async () => {
    const { isTruncatedPhone } = await import('../src/peer-identity.js')
    assert.equal(isTruncatedPhone(shortPn, fullPn), true)
    const canon = await mergePeerIdentity(empresaId, lid, fullPn)
    assert.equal(canon, fullPn)
    const cliente = await prisma.cliente.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: fullPn } },
    })
    assert.equal(cliente.waLid, lid)
    assert.equal(cliente.nome, 'Sales')
    const shortGone = await prisma.cliente.findUnique({
      where: { empresaId_telefone: { empresaId, telefone: shortPn } },
    })
    assert.equal(shortGone, null)
    const msg = await prisma.mensagem.findFirst({ where: { empresaId } })
    assert.equal(msg?.telefone, fullPn)
  })
})

describe('peer identity PN+LID stub ambos existem', () => {
  const empresaId = 'emp-peer-dup'
  const lid = '137086816514229'
  const pn = '556181497503'

  before(async () => {
    await prisma.empresa.create({
      data: { id: empresaId, nome: 'Dup Test', slug: `dup-${Date.now()}`, ativa: true },
    })
    const pnCli = await prisma.cliente.create({
      data: { empresaId, telefone: pn, nome: 'Neide', waLid: lid },
    })
    const lidCli = await prisma.cliente.create({
      data: { empresaId, telefone: lid, nome: 'Neide', waLid: lid },
    })
    await prisma.conversas.create({
      data: {
        empresaId,
        clienteId: pnCli.id,
        telefone: pn,
        estado: 'idle',
        ultimaPreview: 'Pedido entregue',
        ultimaPreviewAt: new Date('2026-12-08T14:33:41.000Z'),
      },
    })
    await prisma.conversas.create({
      data: {
        empresaId,
        clienteId: lidCli.id,
        telefone: lid,
        estado: 'idle',
        ultimaPreview: 'Fora do horário',
        ultimaPreviewAt: new Date('2026-12-08T14:33:40.000Z'),
      },
    })
    await prisma.mensagem.create({
      data: {
        empresaId,
        telefone: lid,
        waMessageId: `wamid.dup.${Date.now()}`,
        direcao: 'out',
        tipo: 'text',
        texto: 'hi',
        status: 'sent',
      },
    })
  })

  after(async () => {
    await prisma.mensagem.deleteMany({ where: { empresaId } })
    await prisma.conversas.deleteMany({ where: { empresaId } })
    await prisma.cliente.deleteMany({ where: { empresaId } })
    await prisma.empresa.delete({ where: { id: empresaId } }).catch(() => {})
  })

  it('apaga stub LID e mantém uma conversa no PN', async () => {
    const canon = await mergePeerIdentity(empresaId, lid, pn)
    assert.equal(canon, pn)
    assert.equal(await prisma.cliente.findUnique({ where: { empresaId_telefone: { empresaId, telefone: lid } } }), null)
    assert.equal(await prisma.conversas.findUnique({ where: { empresaId_telefone: { empresaId, telefone: lid } } }), null)
    const conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: pn } },
    })
    assert.equal(conv.ultimaPreview, 'Pedido entregue')
    const msg = await prisma.mensagem.findFirst({ where: { empresaId } })
    assert.equal(msg?.telefone, pn)
  })
})
