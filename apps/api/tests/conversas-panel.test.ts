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

const testDb = resolve(apiDir, 'prisma', 'conv-test.db')
process.env.DATABASE_URL = `file:${testDb}`
process.env.WHATSAPP_DRY_RUN = 'true'
for (const f of [testDb, `${testDb}-journal`]) {
  if (existsSync(f)) unlinkSync(f)
}

execSync('npx prisma db push --skip-generate', { cwd: apiDir, env: { ...process.env }, stdio: 'inherit' })
execSync('npx tsx prisma/seed.ts', { cwd: apiDir, env: { ...process.env }, stdio: 'inherit' })

const { prisma } = await import('../src/db.js')
const { buildApp } = await import('../src/app.js')
const { handleIncoming } = await import('../src/fsm.js')
const { tenantByPhoneNumberId, invalidateTenantCache } = await import('../src/tenant-cache.js')
const { env } = await import('../src/config.js')

describe('painel conversas etapa 4', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  let token = ''
  let empresaId = ''
  const phone = '556211119999'

  before(async () => {
    invalidateTenantCache()
    const empresa = await prisma.empresa.findUniqueOrThrow({ where: { slug: 'don-salerno' } })
    empresaId = empresa.id
    await prisma.conversas.deleteMany({ where: { empresaId, telefone: phone } })
    await prisma.cliente.deleteMany({ where: { empresaId, telefone: phone } })

    app = await buildApp()
    await app.ready()

    const senha = process.env.PAINEL_SENHA_INICIAL || 'admin123'
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'dono@donsalerno.local', senha },
    })
    assert.equal(login.statusCode, 200)
    const cookie = login.cookies.find((c) => c.name === 'az_session')
    assert.ok(cookie?.value, 'cookie az_session')
    token = cookie!.value

    const t = await tenantByPhoneNumberId(env.donSalerno.phoneNumberId)
    assert.ok(t)
    await handleIncoming(t!, phone, { kind: 'text', text: 'atendente' })
  })

  after(async () => {
    await app.close()
    await prisma.$disconnect()
  })

  it('lista aguardando humano e permite responder/devolver', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/conversas?filtro=humano',
      headers: { cookie: `az_session=${token}`, 'x-empresa-id': empresaId },
    })
    assert.equal(list.statusCode, 200)
    const payload = list.json() as {
      items: { id: string; telefone: string; atendimentoHumano: boolean }[]
    }
    const rows = payload.items
    const mine = rows.find((r) => r.telefone === phone)
    assert.ok(mine)
    assert.equal(mine.atendimentoHumano, true)

    const send = await app.inject({
      method: 'POST',
      url: `/api/conversas/${mine.id}/responder`,
      headers: { cookie: `az_session=${token}`, 'x-empresa-id': empresaId },
      payload: { texto: 'Olá, sou o atendente' },
    })
    assert.equal(send.statusCode, 200)
    assert.equal(send.json().blocked24h, false)

    const back = await app.inject({
      method: 'POST',
      url: `/api/conversas/${mine.id}/devolver`,
      headers: { cookie: `az_session=${token}`, 'x-empresa-id': empresaId },
      payload: {},
    })
    assert.equal(back.statusCode, 200)
    const conv = await prisma.conversas.findUniqueOrThrow({ where: { id: mine.id } })
    assert.equal(conv.atendimentoHumano, false)
  })

  it('atalho resolve no servidor', async () => {
    const t = await tenantByPhoneNumberId(env.donSalerno.phoneNumberId)
    await handleIncoming(t!, phone, { kind: 'text', text: 'atendente' })
    const conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: phone } },
    })
    const atalho = await prisma.atalho.findFirstOrThrow({
      where: { empresaId, usuarioId: null },
    })
    const res = await app.inject({
      method: 'POST',
      url: `/api/conversas/${conv.id}/responder`,
      headers: { cookie: `az_session=${token}`, 'x-empresa-id': empresaId },
      payload: { atalhoId: atalho.id },
    })
    assert.equal(res.statusCode, 200)
    const out = await prisma.mensagem.findFirst({
      where: { empresaId, telefone: phone, direcao: 'out', texto: atalho.corpo },
      orderBy: { createdAt: 'desc' },
    })
    assert.ok(out)
  })

  it('encerrar mantém a conversa na lista e bloquear marca cliente', async () => {
    const t = await tenantByPhoneNumberId(env.donSalerno.phoneNumberId)
    await handleIncoming(t!, phone, { kind: 'text', text: 'atendente' })
    const conv = await prisma.conversas.findUniqueOrThrow({
      where: { empresaId_telefone: { empresaId, telefone: phone } },
    })
    await prisma.conversas.update({ where: { id: conv.id }, data: { escondidaPainel: false } })

    const block = await app.inject({
      method: 'POST',
      url: `/api/conversas/${conv.id}/bloquear`,
      headers: { cookie: `az_session=${token}`, 'x-empresa-id': empresaId },
      payload: {},
    })
    assert.equal(block.statusCode, 200)
    const cliente = await prisma.cliente.findUniqueOrThrow({ where: { id: conv.clienteId } })
    assert.equal(cliente.bloqueado, true)

    const end = await app.inject({
      method: 'POST',
      url: `/api/conversas/${conv.id}/encerrar`,
      headers: { cookie: `az_session=${token}`, 'x-empresa-id': empresaId },
      payload: {},
    })
    assert.equal(end.statusCode, 200)
    const after = await prisma.conversas.findUniqueOrThrow({ where: { id: conv.id } })
    assert.equal(after.escondidaPainel, false)
    assert.equal(after.atendimentoHumano, false)
    assert.equal(after.estado, 'idle')

    const list = await app.inject({
      method: 'GET',
      url: '/api/conversas',
      headers: { cookie: `az_session=${token}`, 'x-empresa-id': empresaId },
    })
    assert.equal(list.statusCode, 200)
    const payload = list.json() as { items: { id: string }[] }
    assert.equal(payload.items.some((r) => r.id === conv.id), true)

    await app.inject({
      method: 'POST',
      url: `/api/conversas/${conv.id}/desbloquear`,
      headers: { cookie: `az_session=${token}`, 'x-empresa-id': empresaId },
      payload: {},
    })
  })
})
