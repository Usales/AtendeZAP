import { config as loadEnv } from 'dotenv'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
loadEnv({ path: resolve(root, '.env') })
loadEnv({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env') })

function bool(v: string | undefined, fallback: boolean) {
  if (v === undefined || v === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())
}

export const env = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  databaseUrl: process.env.DATABASE_URL ?? 'file:./dev.db',
  dryRun: bool(process.env.WHATSAPP_DRY_RUN, true),
  graphVersion: 'v27.0',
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
