import { getSocket, phoneJid } from './session-core.js'
import { presenceMap } from './session-state.js'

export function getPresence(empresaId: string, telefone: string) {
  return presenceMap.get(empresaId)?.get(telefone.replace(/\D/g, '')) ?? null
}

export function subscribePresence(empresaId: string, telefone: string) {
  const sock = getSocket(empresaId)
  if (!sock) return
  const digits = telefone.replace(/\D/g, '')
  if (!digits) return
  void sock.presenceSubscribe(phoneJid(digits)).catch(() => {})
}

export async function setWaBlock(empresaId: string, telefone: string, block: boolean) {
  const sock = getSocket(empresaId)
  if (!sock) throw new Error('WhatsApp desconectado. Escaneie o QR no painel.')
  await sock.updateBlockStatus(phoneJid(telefone), block ? 'block' : 'unblock')
}

