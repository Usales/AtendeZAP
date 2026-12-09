import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')

function jidKey(jid: string) {
  return createHash('sha1').update(jid.trim()).digest('hex').slice(0, 24)
}

export function waChatFotoPath(empresaId: string, jid: string) {
  return resolve(uploadsRoot, empresaId, 'chats', jidKey(jid), 'avatar.jpg')
}

export function waChatFotoUrl(jid: string) {
  return `/api/whatsapp/chats/foto?jid=${encodeURIComponent(jid)}`
}

export function hasWaChatFoto(empresaId: string, jid: string) {
  return existsSync(waChatFotoPath(empresaId, jid))
}

export function saveWaChatFoto(empresaId: string, jid: string, buf: Buffer) {
  const abs = waChatFotoPath(empresaId, jid)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, buf)
  return waChatFotoUrl(jid)
}

export function readWaChatFoto(empresaId: string, jid: string) {
  const abs = waChatFotoPath(empresaId, jid)
  if (!existsSync(abs)) return null
  return readFileSync(abs)
}
