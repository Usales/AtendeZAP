import { prisma } from './db.js'
import { isSealedSecret, openSecret, sealSecret } from './secret-box.js'

export type TenantSnap = {
  empresaId: string
  nome: string
  slug: string
  phoneNumberId: string
  accessToken: string
  appSecret: string
  verifyToken: string
  wabaId: string
}

type Entry = { at: number; value: TenantSnap }

const byPhone = new Map<string, Entry>()
const byVerify = new Map<string, Entry>()
const TTL_MS = 60_000

function fresh(e: Entry | undefined) {
  return e && Date.now() - e.at < TTL_MS ? e.value : null
}

function put(t: TenantSnap) {
  const e = { at: Date.now(), value: t }
  byPhone.set(t.phoneNumberId, e)
  byVerify.set(t.verifyToken, e)
}

function snapFromRow(row: {
  empresaId: string
  phoneNumberId: string
  accessToken: string
  appSecret: string
  verifyToken: string
  wabaId: string
  empresa: { nome: string; slug: string; ativa: boolean }
}): TenantSnap {
  return {
    empresaId: row.empresaId,
    nome: row.empresa.nome,
    slug: row.empresa.slug,
    phoneNumberId: row.phoneNumberId,
    accessToken: openSecret(row.accessToken),
    appSecret: openSecret(row.appSecret),
    verifyToken: row.verifyToken,
    wabaId: row.wabaId,
  }
}

export function invalidateTenantCache() {
  byPhone.clear()
  byVerify.clear()
}

export async function tenantByPhoneNumberId(phoneNumberId: string): Promise<TenantSnap | null> {
  const hit = fresh(byPhone.get(phoneNumberId))
  if (hit) return hit
  const row = await prisma.whatsappConta.findUnique({
    where: { phoneNumberId },
    include: { empresa: true },
  })
  if (!row || !row.empresa.ativa) return null
  const t = snapFromRow(row)
  put(t)
  return t
}

export async function tenantByVerifyToken(verifyToken: string): Promise<TenantSnap | null> {
  const hit = fresh(byVerify.get(verifyToken))
  if (hit) return hit
  const row = await prisma.whatsappConta.findFirst({
    where: { verifyToken },
    include: { empresa: true },
  })
  if (!row || !row.empresa.ativa) return null
  const t = snapFromRow(row)
  put(t)
  return t
}

/** Cifra accessToken/appSecret legados no SQLite (uma vez no boot). */
export async function migrateWhatsappSecretsAtRest() {
  const rows = await prisma.whatsappConta.findMany({
    select: { id: true, accessToken: true, appSecret: true },
  })
  let n = 0
  for (const row of rows) {
    const data: { accessToken?: string; appSecret?: string } = {}
    if (row.accessToken && !isSealedSecret(row.accessToken)) {
      data.accessToken = sealSecret(row.accessToken)
    }
    if (row.appSecret && !isSealedSecret(row.appSecret)) {
      data.appSecret = sealSecret(row.appSecret)
    }
    if (!Object.keys(data).length) continue
    await prisma.whatsappConta.update({ where: { id: row.id }, data })
    n++
  }
  if (n) console.log(`[atendezap] secrets WA cifrados em ${n} conta(s)`)
  return n
}

/** Warm cache after seed / boot. */
export async function warmTenantCache() {
  const rows = await prisma.whatsappConta.findMany({ include: { empresa: true } })
  for (const row of rows) {
    if (!row.empresa.ativa) continue
    put(snapFromRow(row))
  }
}
