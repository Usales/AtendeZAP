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
const { mergePeerIdentity, messageTelefoneFilter, isLikelyLid } = await import('../src/peer-identity.js')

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
