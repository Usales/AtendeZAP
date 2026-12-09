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

const testDb = resolve(apiDir, 'prisma', 'pending-menu-test.db')
process.env.DATABASE_URL = `file:${testDb}`
for (const f of [testDb, `${testDb}-journal`]) {
  if (existsSync(f)) unlinkSync(f)
}

execSync('npx prisma db push --skip-generate', { cwd: apiDir, env: { ...process.env }, stdio: 'inherit' })

const { prisma } = await import('../src/db.js')
const { setPendingChoices, resolvePendingChoice } = await import('../src/pending-choices.js')

describe('pending menu no contextoJson', () => {
  const empresaId = 'emp-menu-test'
  const phone = '5562999000111'

  before(async () => {
    await prisma.empresa.create({
      data: { id: empresaId, nome: 'Menu Test', slug: `menu-${Date.now()}`, ativa: true },
    })
    const cliente = await prisma.cliente.create({
      data: { empresaId, telefone: phone, nome: 'Cliente' },
    })
    await prisma.conversas.create({
      data: {
        empresaId,
        clienteId: cliente.id,
        telefone: phone,
        estado: 'menu',
        contextoJson: JSON.stringify({ carrinho: [] }),
      },
    })
  })

  after(async () => {
    await prisma.conversas.deleteMany({ where: { empresaId } })
    await prisma.cliente.deleteMany({ where: { empresaId } })
    await prisma.empresa.delete({ where: { id: empresaId } }).catch(() => {})
    await prisma.$disconnect()
  })

  it('grava, sobrevive sem memória e limpa ao consumir', async () => {
    await setPendingChoices(empresaId, phone, [
      { id: 'opt_a', title: 'A' },
      { id: 'opt_b', title: 'B' },
    ])
    const conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: phone } },
    })
    const ctx = JSON.parse(conv.contextoJson) as {
      pendingMenu?: Record<string, string>
      carrinho?: unknown[]
    }
    assert.deepEqual(ctx.pendingMenu, { '1': 'opt_a', '2': 'opt_b' })
    assert.ok(Array.isArray(ctx.carrinho))

    // esvazia o Map consumindo "1"
    assert.equal(await resolvePendingChoice(empresaId, phone, '1'), 'opt_a')

    // simula restart: só o banco tem o menu (reescreve como se o processo tivesse morrido antes do consume)
    await prisma.conversas.update({
      where: { id: conv.id },
      data: {
        contextoJson: JSON.stringify({
          carrinho: [],
          pendingMenu: { '1': 'opt_a', '2': 'opt_b' },
        }),
      },
    })
    assert.equal(await resolvePendingChoice(empresaId, phone, '2'), 'opt_b')

    const after = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: phone } },
    })
    const ctx2 = JSON.parse(after.contextoJson) as { pendingMenu?: unknown; carrinho?: unknown[] }
    assert.equal(ctx2.pendingMenu, undefined)
    assert.ok(Array.isArray(ctx2.carrinho))
  })
})
