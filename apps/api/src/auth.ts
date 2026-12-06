import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { SignJWT, jwtVerify } from 'jose'
import { env } from './config.js'

const JWT_SECRET = new TextEncoder().encode(
  process.env.JWT_SECRET || 'atendezap-dev-secret-change-me',
)

export type AuthUser = {
  id: string
  email: string
  nome: string
  perfil: 'super_admin' | 'dono' | 'atendente'
  empresaId: string | null
}

const loginAttempts = new Map<string, { n: number; until: number }>()

export function hashPassword(senha: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(senha, salt, 64).toString('hex')
  return `${salt}:${hash}`
}

export function verifyPassword(senha: string, stored: string): boolean {
  const [salt, hash] = stored.split(':')
  if (!salt || !hash) return false
  const got = scryptSync(senha, salt, 64)
  const expected = Buffer.from(hash, 'hex')
  if (got.length !== expected.length) return false
  return timingSafeEqual(got, expected)
}

export async function signToken(user: AuthUser): Promise<string> {
  return new SignJWT({ ...user })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(JWT_SECRET)
}

export async function verifyToken(token: string): Promise<AuthUser | null> {
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET)
    return {
      id: String(payload.id ?? payload.sub),
      email: String(payload.email),
      nome: String(payload.nome),
      perfil: payload.perfil as AuthUser['perfil'],
      empresaId: (payload.empresaId as string | null) ?? null,
    }
  } catch {
    return null
  }
}

export function checkLoginRate(email: string): boolean {
  const key = createHash('sha256').update(email.toLowerCase()).digest('hex')
  const now = Date.now()
  const row = loginAttempts.get(key)
  if (row && row.until > now && row.n >= 8) return false
  return true
}

export function recordLoginFail(email: string) {
  const key = createHash('sha256').update(email.toLowerCase()).digest('hex')
  const now = Date.now()
  const row = loginAttempts.get(key)
  if (!row || row.until < now) {
    loginAttempts.set(key, { n: 1, until: now + 15 * 60_000 })
    return
  }
  row.n += 1
}

export function clearLoginFail(email: string) {
  const key = createHash('sha256').update(email.toLowerCase()).digest('hex')
  loginAttempts.delete(key)
}

/** Resolve empresa alvo: super_admin pode passar header X-Empresa-Id */
export function resolveEmpresaId(user: AuthUser, headerEmpresaId?: string): string | null {
  if (user.perfil === 'super_admin') {
    return headerEmpresaId || user.empresaId
  }
  return user.empresaId
}

void env // keep config side-effect load
