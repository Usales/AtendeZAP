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

// DB isolado — sem --force-reset (bloqueado por segurança do Prisma em agents).
const testDb = resolve(apiDir, 'prisma', 'test.db')
process.env.DATABASE_URL = `file:${testDb}`
process.env.WHATSAPP_DRY_RUN = 'true'
process.env.CLOUD_API_ENABLED = '1'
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
const { buildApp } = await import('../src/app.js')
const { signBody } = await import('../src/crypto-sign.js')
const { env } = await import('../src/config.js')

describe('webhook multi-tenant', () => {
  let app: Awaited<ReturnType<typeof buildApp>>

  before(async () => {
    app = await buildApp()
    await app.ready()
  })

  after(async () => {
    await app.close()
    await prisma.$disconnect()
  })

  it('GET verifica token do tenant', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(env.donSalerno.verifyToken)}&hub.challenge=999`,
    })
    assert.equal(res.statusCode, 200)
    assert.equal(res.body, '999')
  })

  it('POST rejeita assinatura errada', async () => {
    const raw = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: { metadata: { phone_number_id: env.donSalerno.phoneNumberId } },
            },
          ],
        },
      ],
    })
    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=00',
      },
      payload: Buffer.from(raw),
    })
    assert.equal(res.statusCode, 401)
  })

  it('POST processa oi e é idempotente', async () => {
    const waId = 'wamid.test.idem.1'
    const payload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: env.donSalerno.phoneNumberId },
                contacts: [{ profile: { name: 'Ana' }, wa_id: '5562888888888' }],
                messages: [
                  {
                    from: '5562888888888',
                    id: waId,
                    timestamp: '1710000000',
                    type: 'text',
                    text: { body: 'oi' },
                  },
                ],
              },
            },
          ],
        },
      ],
    }
    const raw = JSON.stringify(payload)
    const headers = {
      'content-type': 'application/json',
      'x-hub-signature-256': signBody(raw, env.donSalerno.appSecret),
    }

    const r1 = await app.inject({ method: 'POST', url: '/webhook', headers, payload: Buffer.from(raw) })
    assert.equal(r1.statusCode, 200)
    await new Promise((r) => setTimeout(r, 500))

    const r2 = await app.inject({ method: 'POST', url: '/webhook', headers, payload: Buffer.from(raw) })
    assert.equal(r2.statusCode, 200)
    await new Promise((r) => setTimeout(r, 300))

    const empresa = await prisma.empresa.findUniqueOrThrow({ where: { slug: 'don-salerno' } })
    const inbound = await prisma.mensagem.count({
      where: { empresaId: empresa.id, waMessageId: waId, direcao: 'in' },
    })
    assert.equal(inbound, 1)

    const outbound = await prisma.mensagem.count({
      where: { empresaId: empresa.id, direcao: 'out' },
    })
    assert.ok(outbound >= 2, `esperava saudação+menu, got ${outbound}`)
  })

  it('isola tenants por phone_number_id', async () => {
    const raw = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: env.demo.phoneNumberId },
                contacts: [{ profile: { name: 'Bob' }, wa_id: '5562777777777' }],
                messages: [
                  {
                    from: '5562777777777',
                    id: 'wamid.demo.1',
                    timestamp: '1710000001',
                    type: 'text',
                    text: { body: 'oi' },
                  },
                ],
              },
            },
          ],
        },
      ],
    })
    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signBody(raw, env.demo.appSecret),
      },
      payload: Buffer.from(raw),
    })
    assert.equal(res.statusCode, 200)
    await new Promise((r) => setTimeout(r, 500))

    const demo = await prisma.empresa.findUniqueOrThrow({ where: { slug: 'empresa-demo' } })
    const ds = await prisma.empresa.findUniqueOrThrow({ where: { slug: 'don-salerno' } })
    const demoIn = await prisma.mensagem.count({
      where: { empresaId: demo.id, waMessageId: 'wamid.demo.1' },
    })
    const leak = await prisma.mensagem.count({
      where: { empresaId: ds.id, waMessageId: 'wamid.demo.1' },
    })
    assert.equal(demoIn, 1)
    assert.equal(leak, 0)
  })
})
