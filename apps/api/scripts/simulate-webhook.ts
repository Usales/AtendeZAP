/**
 * Simula webhooks da Meta sem WhatsApp real.
 * Uso: npm run simulate:webhook
 */
import { config as loadEnv } from 'dotenv'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { signBody } from '../src/crypto-sign.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
loadEnv({ path: resolve(root, '.env') })

const base = process.env.SIMULATE_BASE_URL ?? 'http://127.0.0.1:3000'
const phoneId = process.env.DON_SALERNO_PHONE_NUMBER_ID ?? 'don-salerno-phone-id'
const appSecret = process.env.DON_SALERNO_APP_SECRET ?? 'don-salerno-secret'
const verifyToken = process.env.DON_SALERNO_VERIFY_TOKEN ?? 'atendezap-don-salerno-verify'

async function verifyGet() {
  const url = `${base}/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=12345`
  const res = await fetch(url)
  const text = await res.text()
  console.log('GET /webhook', res.status, text)
}

async function postMessage(text: string, id = `wamid.sim.${Date.now()}`) {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_SIM',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550001111',
                phone_number_id: phoneId,
              },
              contacts: [{ profile: { name: 'Cliente Teste' }, wa_id: '5562999999999' }],
              messages: [
                {
                  from: '5562999999999',
                  id,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  }
  const raw = JSON.stringify(payload)
  const res = await fetch(`${base}/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': signBody(raw, appSecret),
    },
    body: raw,
  })
  console.log('POST /webhook', text, res.status, await res.text())
}

async function main() {
  await verifyGet()
  await postMessage('oi')
  // Idempotência: mesmo id
  await postMessage('oi de novo', 'wamid.sim.dup')
  await postMessage('oi de novo', 'wamid.sim.dup')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
