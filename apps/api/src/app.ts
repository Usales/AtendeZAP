import Fastify from 'fastify'
import cors from '@fastify/cors'
import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import { existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tenantByVerifyToken, warmTenantCache } from './tenant-cache.js'
import { assertSignatureForPayload, processWebhookBody, type WebhookBody } from './webhook-process.js'
import { registerPanelRoutes } from './panel/routes.js'

function painelDistPath() {
  // src/ → ../../painel/dist | dist/ → ../../../painel/dist
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    resolve(here, '../../painel/dist'),
    resolve(here, '../../../painel/dist'),
  ]
  return candidates.find((p) => existsSync(resolve(p, 'index.html'))) ?? null
}

export async function buildApp() {
  const app = Fastify({ logger: true })

  await app.register(cookie)
  await app.register(cors, {
    // painel servido na mesma origem; libera localhost (Vite) e túneis Cloudflare
    origin: (origin, cb) => {
      if (!origin) return cb(null, true)
      try {
        const u = new URL(origin)
        const ok =
          u.hostname === 'localhost' ||
          u.hostname === '127.0.0.1' ||
          u.hostname.endsWith('.trycloudflare.com') ||
          u.hostname.endsWith('.atendezap.local')
        cb(null, ok)
      } catch {
        cb(null, false)
      }
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Empresa-Id', 'X-Hub-Signature-256'],
  })

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('X-Frame-Options', 'DENY')
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin')
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
    )
    return payload
  })

  // JSON: body parseado; rawBody guardado para HMAC do webhook.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    ;(req as { rawBody?: Buffer }).rawBody = body as Buffer
    const url = req.url?.split('?')[0] ?? ''
    if (url === '/webhook' && req.method === 'POST') {
      done(null, body)
      return
    }
    try {
      const text = (body as Buffer).toString('utf8')
      done(null, text ? JSON.parse(text) : {})
    } catch (err) {
      done(err as Error, undefined)
    }
  })

  app.get('/health', async () => ({ ok: true, service: 'atendezap-api' }))

  app.get('/webhook', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>
    const mode = q['hub.mode']
    const token = q['hub.verify_token']
    const challenge = q['hub.challenge']
    if (mode === 'subscribe' && token && challenge) {
      const tenant = await tenantByVerifyToken(token)
      if (tenant) {
        reply.code(200).type('text/plain').send(challenge)
        return
      }
    }
    reply.code(403).send('Forbidden')
  })

  app.post('/webhook', async (req, reply) => {
    const raw =
      (req as { rawBody?: Buffer }).rawBody ??
      (Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.from(JSON.stringify(req.body ?? {})))
    const signature = req.headers['x-hub-signature-256'] as string | undefined

    const tenant = await assertSignatureForPayload(raw, signature)
    if (!tenant) {
      reply.code(401).send('invalid signature')
      return
    }

    reply.code(200).send('EVENT_RECEIVED')

    let parsed: WebhookBody
    try {
      parsed = JSON.parse(raw.toString('utf8')) as WebhookBody
    } catch (e) {
      req.log.error(e, 'webhook json inválido')
      return
    }

    setImmediate(() => {
      processWebhookBody(parsed).catch((err) => {
        req.log.error(err, 'falha ao processar webhook')
      })
    })
  })

  await registerPanelRoutes(app)

  const painelRoot = painelDistPath()
  if (painelRoot) {
    await app.register(fastifyStatic, {
      root: painelRoot,
      prefix: '/',
      // precisa servir /assets/*; false só registra a raiz e o SPA vira tela branca
      wildcard: true,
    })
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0] ?? ''
      if (
        path.startsWith('/api') ||
        path.startsWith('/webhook') ||
        path.startsWith('/health') ||
        path.startsWith('/assets/')
      ) {
        return reply.code(404).send({ error: 'Not found' })
      }
      return reply.sendFile('index.html')
    })
    app.log.info({ painelRoot }, 'painel estático ativo')
  } else {
    app.log.warn('painel/dist não encontrado — rode npm run build:painel')
  }

  await warmTenantCache()
  return app
}
