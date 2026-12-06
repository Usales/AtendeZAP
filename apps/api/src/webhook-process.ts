import { Prisma } from '@prisma/client'
import { prisma } from './db.js'
import { handleIncoming, type Incoming } from './fsm.js'
import { tenantByPhoneNumberId, type TenantSnap } from './tenant-cache.js'
import { verifyXHubSignature256 } from './crypto-sign.js'

type WaChangeValue = {
  messaging_product?: string
  metadata?: { phone_number_id?: string; display_phone_number?: string }
  contacts?: { profile?: { name?: string }; wa_id?: string }[]
  messages?: WaMessage[]
  statuses?: WaStatus[]
}

type WaMessage = {
  from?: string
  id: string
  timestamp?: string
  type: string
  text?: { body?: string }
  interactive?: {
    type?: string
    button_reply?: { id: string; title: string }
    list_reply?: { id: string; title: string; description?: string }
  }
  location?: { latitude: number; longitude: number; name?: string; address?: string }
}

type WaStatus = {
  id: string
  status: string
  timestamp?: string
  recipient_id?: string
  errors?: unknown
}

export type WebhookBody = {
  object?: string
  entry?: { id?: string; changes?: { field?: string; value?: WaChangeValue }[] }[]
}

export async function assertSignatureForPayload(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  phoneNumberIdHint?: string,
): Promise<TenantSnap | null> {
  // Parse mínimo para achar phone_number_id e validar com o secret certo.
  let phoneId = phoneNumberIdHint
  if (!phoneId) {
    try {
      const parsed = JSON.parse(rawBody.toString('utf8')) as WebhookBody
      phoneId = parsed.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id
    } catch {
      return null
    }
  }
  if (!phoneId) return null
  const tenant = await tenantByPhoneNumberId(phoneId)
  if (!tenant) return null
  if (!verifyXHubSignature256(rawBody, signatureHeader, tenant.appSecret)) return null
  return tenant
}

export async function processWebhookBody(body: WebhookBody) {
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field && change.field !== 'messages') continue
      const value = change.value
      if (!value?.metadata?.phone_number_id) continue
      const tenant = await tenantByPhoneNumberId(value.metadata.phone_number_id)
      if (!tenant) {
        console.warn('[webhook] tenant não encontrado', value.metadata.phone_number_id)
        continue
      }
      if (value.statuses?.length) {
        await processStatuses(tenant, value.statuses)
      }
      if (value.messages?.length) {
        const name = value.contacts?.[0]?.profile?.name
        for (const msg of value.messages) {
          await processMessage(tenant, msg, name)
        }
      }
    }
  }
}

async function processStatuses(tenant: TenantSnap, statuses: WaStatus[]) {
  for (const st of statuses) {
    await prisma.mensagem.updateMany({
      where: { empresaId: tenant.empresaId, waMessageId: st.id },
      data: { status: st.status },
    })
  }
}

async function processMessage(tenant: TenantSnap, msg: WaMessage, profileName?: string) {
  const from = msg.from
  if (!from) return

  try {
    await prisma.mensagem.create({
      data: {
        empresaId: tenant.empresaId,
        telefone: from.replace(/\D/g, ''),
        waMessageId: msg.id,
        direcao: 'in',
        tipo: msg.type,
        texto: msg.text?.body ?? msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? null,
        payloadJson: JSON.stringify(msg),
      },
    })
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // Idempotência: Meta reenviou.
      return
    }
    throw e
  }

  const incoming = mapIncoming(msg)
  if (!incoming) return
  await handleIncoming(tenant, from, incoming, profileName)
}

function mapIncoming(msg: WaMessage): Incoming | null {
  switch (msg.type) {
    case 'text':
      return { kind: 'text', text: msg.text?.body ?? '' }
    case 'interactive': {
      if (msg.interactive?.type === 'button_reply' && msg.interactive.button_reply) {
        return { kind: 'button', id: msg.interactive.button_reply.id, title: msg.interactive.button_reply.title }
      }
      if (msg.interactive?.type === 'list_reply' && msg.interactive.list_reply) {
        return { kind: 'list', id: msg.interactive.list_reply.id, title: msg.interactive.list_reply.title }
      }
      return null
    }
    case 'location':
      if (!msg.location) return null
      return {
        kind: 'location',
        lat: msg.location.latitude,
        lng: msg.location.longitude,
        name: msg.location.name,
        address: msg.location.address,
      }
    case 'audio':
    case 'image':
    case 'sticker':
    case 'video':
    case 'document':
    case 'unsupported':
      return { kind: 'media' }
    default:
      return { kind: 'media' }
  }
}
