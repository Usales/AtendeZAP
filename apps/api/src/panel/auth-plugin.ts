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
import {
  deleteUsuarioFoto,
  readUsuarioFoto,
  saveUsuarioFoto,
  usuarioFotoUrl,
} from '../usuario-foto.js'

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
    // Sessão = cookie httpOnly. Não devolve JWT no body (XSS).
    return {
      ok: true,
      user: {
        ...auth,
        hasFoto: Boolean(user.fotoFile),
        fotoUrl: user.fotoFile ? usuarioFotoUrl(user.id) : null,
        precisaAceite: !user.aceiteTermosAt || !user.aceiteBaileysAt,
        aceiteTermosAt: user.aceiteTermosAt,
        aceiteBaileysAt: user.aceiteBaileysAt,
      },
    }
  })

  app.post('/api/auth/logout', async (req, reply) => {
    reply.clearCookie(COOKIE, { path: '/' })
    return { ok: true }
  })

  app.get('/api/auth/me', { preHandler: [requireAuth] }, async (req) => {
    const row = await prisma.usuarioPainel.findUnique({
      where: { id: req.user!.id },
      select: { fotoFile: true, aceiteTermosAt: true, aceiteBaileysAt: true, prefsJson: true },
    })
    return {
      user: {
        ...req.user!,
        hasFoto: Boolean(row?.fotoFile),
        fotoUrl: row?.fotoFile ? usuarioFotoUrl(req.user!.id) : null,
        precisaAceite: !row?.aceiteTermosAt || !row?.aceiteBaileysAt,
        aceiteTermosAt: row?.aceiteTermosAt ?? null,
        aceiteBaileysAt: row?.aceiteBaileysAt ?? null,
      },
    }
  })

  app.get('/api/auth/me/prefs', { preHandler: [requireAuth] }, async (req) => {
    const row = await prisma.usuarioPainel.findUnique({
      where: { id: req.user!.id },
      select: { prefsJson: true },
    })
    let prefs: Record<string, unknown> = {}
    try {
      prefs = JSON.parse(row?.prefsJson || '{}') as Record<string, unknown>
    } catch {
      prefs = {}
    }
    return { prefs }
  })

  app.put('/api/auth/me/prefs', { preHandler: [requireAuth] }, async (req, reply) => {
    const body = req.body as { prefs?: Record<string, unknown> }
    if (!body.prefs || typeof body.prefs !== 'object') {
      return reply.code(400).send({ error: 'prefs obrigatório' })
    }
    const rawIn = JSON.stringify(body.prefs)
    if (rawIn.length > 20_000) return reply.code(400).send({ error: 'prefs grande demais' })
    const { parseUiPrefsInput } = await import('./schemas/ui-prefs.js')
    const parsed = parseUiPrefsInput(body.prefs)
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error })
    const raw = JSON.stringify(parsed.prefs)
    await prisma.usuarioPainel.update({
      where: { id: req.user!.id },
      data: { prefsJson: raw },
    })
    return { ok: true, prefs: parsed.prefs }
  })

  app.post('/api/auth/me/aceite', { preHandler: [requireAuth] }, async (req, reply) => {
    const body = req.body as { termos?: boolean; baileys?: boolean }
    if (!body.termos || !body.baileys) {
      return reply.code(400).send({ error: 'Aceite os Termos e o aviso do WhatsApp (Baileys)' })
    }
    const now = new Date()
    const row = await prisma.usuarioPainel.update({
      where: { id: req.user!.id },
      data: { aceiteTermosAt: now, aceiteBaileysAt: now },
      select: { aceiteTermosAt: true, aceiteBaileysAt: true },
    })
    return { ok: true, user: { precisaAceite: false, ...row } }
  })

  app.patch('/api/auth/me', { preHandler: [requireAuth] }, async (req, reply) => {
    const body = req.body as { senhaAtual?: string; senhaNova?: string }
    const senhaAtual = body.senhaAtual ?? ''
    const senhaNova = body.senhaNova ?? ''
    if (!senhaAtual || !senhaNova) {
      return reply.code(400).send({ error: 'Informe a senha atual e a nova senha' })
    }
    if (senhaNova.length < MIN_SENHA) {
      return reply.code(400).send({ error: `Senha deve ter pelo menos ${MIN_SENHA} caracteres` })
    }
    const row = await prisma.usuarioPainel.findUnique({ where: { id: req.user!.id } })
    if (!row || !verifyPassword(senhaAtual, row.senhaHash)) {
      return reply.code(400).send({ error: 'Senha atual inválida' })
    }
    await prisma.usuarioPainel.update({
      where: { id: row.id },
      data: { senhaHash: hashPassword(senhaNova) },
    })
    return { ok: true }
  })

  app.post('/api/auth/me/foto', {
    preHandler: [requireAuth],
    bodyLimit: 4 * 1024 * 1024,
  }, async (req, reply) => {
    const body = req.body as { nome?: string; mime?: string; dataBase64?: string }
    if (!body.nome || !body.mime || !body.dataBase64) {
      return reply.code(400).send({ error: 'nome, mime e dataBase64 obrigatórios' })
    }
    try {
      const saved = saveUsuarioFoto(req.user!.id, body.nome, body.mime, body.dataBase64)
      await prisma.usuarioPainel.update({
        where: { id: req.user!.id },
        data: { fotoFile: saved.file, fotoMime: saved.mime },
      })
      return { ok: true, fotoUrl: usuarioFotoUrl(req.user!.id), hasFoto: true }
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Falha no upload' })
    }
  })

  app.delete('/api/auth/me/foto', { preHandler: [requireAuth] }, async (req) => {
    const row = await prisma.usuarioPainel.findUnique({
      where: { id: req.user!.id },
      select: { fotoFile: true },
    })
    deleteUsuarioFoto(req.user!.id, row?.fotoFile ?? null)
    await prisma.usuarioPainel.update({
      where: { id: req.user!.id },
      data: { fotoFile: null, fotoMime: null },
    })
    return { ok: true, hasFoto: false, fotoUrl: null }
  })

  app.get('/api/auth/me/foto', { preHandler: [requireAuth] }, async (req, reply) => {
    const row = await prisma.usuarioPainel.findUnique({
      where: { id: req.user!.id },
      select: { fotoFile: true, fotoMime: true },
    })
    if (!row?.fotoFile) return reply.code(404).send({ error: 'Sem foto' })
    const buf = readUsuarioFoto(req.user!.id, row.fotoFile)
    if (!buf) return reply.code(404).send({ error: 'Arquivo não encontrado' })
    return reply
      .type(row.fotoMime || 'image/jpeg')
      .header('Cache-Control', 'private, max-age=3600')
      .send(buf)
  })
}

export async function requireAuth(req: FastifyRequest, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) {
  const header = req.headers.authorization
  const cookieTok = (req as FastifyRequest & { cookies?: Record<string, string> }).cookies?.[COOKIE]
  // Cookie httpOnly é o caminho. Bearer só em DEV (ATENDEZAP_PROD=0) — em prod amplia XSS/log.
  const { env } = await import('../config.js')
  const bearer =
    !env.isProd && header?.startsWith('Bearer ') ? header.slice(7) : ''
  const raw = (typeof cookieTok === 'string' && cookieTok) || bearer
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
