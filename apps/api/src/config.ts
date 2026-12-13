import { config as loadEnv } from 'dotenv'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
loadEnv({ path: resolve(root, '.env') })
loadEnv({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env') })

function bool(v: string | undefined, fallback: boolean) {
  if (v === undefined || v === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())
}

const nodeEnv = (process.env.NODE_ENV || '').toLowerCase()
const isProd =
  bool(process.env.ATENDEZAP_PROD, false) ||
  nodeEnv === 'production' ||
  bool(process.env.AZ_PROD, false)

const weakJwt = 'atendezap-dev-secret-change-me'
const jwtFromEnv = (process.env.JWT_SECRET || '').trim()

if (isProd) {
  if (!jwtFromEnv || jwtFromEnv === weakJwt || jwtFromEnv.length < 32) {
    console.error(
      '[atendezap] JWT_SECRET obrigatório em produção (≥32 chars, sem fallback de dev). Defina no .env e reinicie.',
    )
    process.exit(1)
  }
} else if (!jwtFromEnv) {
  console.warn(
    '[atendezap] JWT_SECRET ausente — usando segredo temporário só para DEV. Não use em produção.',
  )
}

const jwtSecret = jwtFromEnv || `${weakJwt}-${randomBytes(8).toString('hex')}`

const extraOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

const allowTrycloudflare = bool(process.env.ALLOW_TRYCLOUDFLARE, !isProd)

export const env = {
  isProd,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  databaseUrl: process.env.DATABASE_URL ?? 'file:./dev.db',
  // Default false: omitir a env não silencia envios. Use WHATSAPP_DRY_RUN=true só em lab.
  dryRun: bool(process.env.WHATSAPP_DRY_RUN, false),
  /** Cloud API (Graph webhook + fallback de envio). Default off — go-live é Baileys-first. */
  cloudApiEnabled: bool(process.env.CLOUD_API_ENABLED, false),
  graphVersion: 'v27.0',
  jwtSecret,
  allowTrycloudflare,
  allowedOrigins: extraOrigins,
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
  supportWhatsapp: (process.env.SUPPORT_WHATSAPP || '').replace(/\D/g, ''),
  supportHours: process.env.SUPPORT_HOURS || 'Seg–Sex 9h–18h (horário de Brasília)',
  supportTelegram: (process.env.SUPPORT_TELEGRAM || '').trim(),
  companyName: process.env.COMPANY_LEGAL_NAME || 'AtendeZap',
  priceLabel: process.env.PRICE_LABEL || 'Consulte o valor no painel',
  pixCopiaCola: process.env.PIX_COPIA_COLA || '',
  pixBeneficiario: process.env.PIX_BENEFICIARIO || '',
  maxAtendentes: Number(process.env.MAX_ATENDENTES_PADRAO || 5),
  maxNumeros: Number(process.env.MAX_NUMEROS_WA_PADRAO || 1),
  /** 0 = sem teto. Alinha contagem msgsEnviadasMes ao plano comercial. */
  msgsMesLimite: Math.max(0, Number(process.env.MSGS_MES_LIMITE_PADRAO || 0)),
  /** Destinatários por campanha (clamp 1–1000). */
  campMaxDest: Math.min(1000, Math.max(1, Number(process.env.CAMP_MAX_DEST || 200))),
  // Inbox + WhatsApp fazem vários polls; 180/min estoura fácil no painel.
  rateLimitPerMin: Number(process.env.API_RATE_LIMIT_PER_MIN || 900),
  // Aberturas de EventSource por IP / min (separado do rate da API)
  sseConnectPerMin: Number(process.env.SSE_CONNECT_PER_MIN || 60),
  donSalerno: {
    phoneNumberId: process.env.DON_SALERNO_PHONE_NUMBER_ID ?? 'don-salerno-phone-id',
    accessToken: process.env.DON_SALERNO_ACCESS_TOKEN ?? 'don-salerno-token',
    appSecret: process.env.DON_SALERNO_APP_SECRET ?? 'don-salerno-secret',
    verifyToken: process.env.DON_SALERNO_VERIFY_TOKEN ?? 'atendezap-don-salerno-verify',
    wabaId: process.env.DON_SALERNO_WABA_ID ?? '',
  },
  demo: {
    phoneNumberId: process.env.DEMO_PHONE_NUMBER_ID ?? 'demo-phone-number-id',
    accessToken: process.env.DEMO_ACCESS_TOKEN ?? 'demo-token',
    appSecret: process.env.DEMO_APP_SECRET ?? 'demo-app-secret',
    verifyToken: process.env.DEMO_VERIFY_TOKEN ?? 'atendezap-demo-verify',
    wabaId: '',
  },
}

export function originAllowed(origin: string): boolean {
  try {
    const u = new URL(origin)
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true
    if (u.hostname.endsWith('.atendezap.local')) return true
    if (env.allowTrycloudflare && u.hostname.endsWith('.trycloudflare.com')) return true
    if (env.allowedOrigins.includes(origin)) return true
    if (env.publicUrl) {
      try {
        if (new URL(env.publicUrl).origin === u.origin) return true
      } catch {
        /* ignore */
      }
    }
    return env.allowedOrigins.some((o) => {
      try {
        return new URL(o).hostname === u.hostname
      } catch {
        return o === u.hostname
      }
    })
  } catch {
    return false
  }
}
