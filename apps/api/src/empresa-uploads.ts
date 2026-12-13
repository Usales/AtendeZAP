import { existsSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')

/** Remove uploads/{empresaId}/ (msgs, chats, itens, blocos, suporte, …). */
export function clearEmpresaUploads(empresaId: string) {
  const id = String(empresaId || '').trim()
  if (!id || id.includes('..') || id.includes('/') || id.includes('\\')) return
  const dir = resolve(uploadsRoot, id)
  if (!dir.startsWith(uploadsRoot)) return
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
}
