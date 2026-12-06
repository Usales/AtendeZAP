import { mkdirSync, writeFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')
const FILE = 'avatar.jpg'

export function clienteFotoPath(empresaId: string, clienteId: string) {
  return resolve(uploadsRoot, empresaId, 'clientes', clienteId, FILE)
}

export function clienteFotoUrl(clienteId: string) {
  return `/api/clientes/${clienteId}/foto`
}

export function hasClienteFoto(empresaId: string, clienteId: string) {
  return existsSync(clienteFotoPath(empresaId, clienteId))
}

export function saveClienteFoto(empresaId: string, clienteId: string, buf: Buffer) {
  const abs = clienteFotoPath(empresaId, clienteId)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, buf)
  return clienteFotoUrl(clienteId)
}

export function readClienteFoto(empresaId: string, clienteId: string) {
  const abs = clienteFotoPath(empresaId, clienteId)
  if (!existsSync(abs)) return null
  return readFileSync(abs)
}

export function deleteClienteFoto(empresaId: string, clienteId: string) {
  const abs = clienteFotoPath(empresaId, clienteId)
  if (existsSync(abs)) unlinkSync(abs)
}

/** True se fotoUrl já aponta para cache local (ou arquivo existe). */
export function isLocalClienteFoto(empresaId: string, clienteId: string, fotoUrl: string | null | undefined) {
  if (hasClienteFoto(empresaId, clienteId)) return true
  return Boolean(fotoUrl && fotoUrl.startsWith('/api/clientes/') && fotoUrl.endsWith('/foto'))
}
