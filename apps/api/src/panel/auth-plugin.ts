import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { prisma } from '../db.js'
import {
  checkLoginRate,
  clearLoginFail,
  hashPassword,
  recordLoginFail,
  resolveEmpresaId,
  signToken,
  verifyPassword,
  verifyToken,
  type AuthUser,
} from '../auth.js'

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser
    empresaId?: string | null
  }
}

const COOKIE = 'az_session'
const MIN_SENHA = 8

function cookieSecure(req: FastifyRequest) {
  const xf = req.headers['x-forwarded-proto']
  return req.protocol === 'https' || xf === 'https'
}

function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(req),
    maxAge: 60 * 60 * 12,
  })
}

export async function registerAuthRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', async (req, reply) => {
    const body = req.body as { email?: string; senha?: string }
    const email = (body.email ?? '').trim().toLowerCase()
    const senha = body.senha ?? ''
    if (!email || !senha) return reply.code(400).send({ error: 'Informe e-mail e senha' })
    if (senha.length < MIN_SENHA) {
      return reply.code(400).send({ error: `Senha deve ter pelo menos ${MIN_SENHA} caracteres` })
    }
    if (!checkLoginRate(email)) {
      return reply.code(429).send({ error: 'Muitas tentativas. Aguarde 15 min e tente de novo.' })
    }

    const user = await prisma.usuarioPainel.findUnique({ where: { email } })
    if (!user || !verifyPassword(senha, user.senhaHash)) {
      recordLoginFail(email)
      return reply.code(401).send({ error: 'E-mail ou senha inválidos' })
    }
    clearLoginFail(email)
    const auth: AuthUser = {
      id: user.id,
      email: user.email,
      nome: user.nome,
      perfil: user.perfil as AuthUser['perfil'],
      empresaId: user.empresaId,
    }
    const token = await signToken(auth)
    setSessionCookie(req, reply, token)
    return { token, user: auth }
  })

  app.post('/api/auth/logout', async (req, reply) => {
    reply.clearCookie(COOKIE, { path: '/' })
    return { ok: true }
  })

  app.get('/api/auth/me', { preHandler: [requireAuth] }, async (req) => {
    return { user: req.user }
  })
}

export async function requireAuth(req: FastifyRequest, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) {
  const header = req.headers.authorization
  const q = req.query as { token?: string }
  const cookieTok = (req as FastifyRequest & { cookies?: Record<string, string> }).cookies?.[COOKIE]
  const raw =
    (typeof cookieTok === 'string' && cookieTok) ||
    (header?.startsWith('Bearer ') ? header.slice(7) : '') ||
    (typeof q.token === 'string' ? q.token : '')
  if (!raw) {
    return reply.code(401).send({ error: 'Não autenticado' })
  }
  const user = await verifyToken(raw)
  if (!user) return reply.code(401).send({ error: 'Sessão inválida' })
  req.user = user
  const empHeader = req.headers['x-empresa-id']
  const empQ = (req.query as { empresaId?: string }).empresaId
  req.empresaId = resolveEmpresaId(
    user,
    typeof empHeader === 'string' ? empHeader : typeof empQ === 'string' ? empQ : undefined,
  )
}

export async function requireEmpresa(req: FastifyRequest, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) {
  await requireAuth(req, reply)
  if (!req.empresaId) return reply.code(400).send({ error: 'Selecione uma empresa (X-Empresa-Id)' })
}

export { hashPassword, verifyPassword }
