import pino from 'pino'
import type { WAMessage, WAMessageKey, WASocket } from '@whiskeysockets/baileys'

export type WaLinkStatus = 'idle' | 'connecting' | 'qr' | 'open' | 'close'

export type Session = {
  sock?: WASocket
  status: WaLinkStatus
  qrDataUrl?: string
  phoneE164?: string
  lastError?: string
}

export const sessions = new Map<string, Session>()
export const logger = pino({ level: 'silent' })
/** Incrementa a cada start/logout — handlers antigos ignoram eventos. */
export const linkEpoch = new Map<string, number>()
/** Cache curto p/ getMessage / retry de mídia (stickers). */
export const msgStore = new Map<string, Map<string, WAMessage>>()
/** Presence em memória por empresa → telefone. */
export const presenceMap = new Map<
  string,
  Map<string, { online: boolean; lastSeenAt: number | null; composing: boolean }>
>()

export function rememberMsg(empresaId: string, msg: WAMessage) {
  const id = msg.key?.id
  if (!id) return
  let bag = msgStore.get(empresaId)
  if (!bag) {
    bag = new Map()
    msgStore.set(empresaId, bag)
  }
  bag.set(id, msg)
  if (bag.size > 400) {
    const oldest = bag.keys().next().value
    if (oldest) bag.delete(oldest)
  }
}

export function recallMsg(empresaId: string, key: WAMessageKey): WAMessage | undefined {
  const id = key.id
  if (!id) return undefined
  return msgStore.get(empresaId)?.get(id)
}