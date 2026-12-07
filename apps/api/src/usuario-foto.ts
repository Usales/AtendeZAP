import { mkdirSync, writeFileSync, unlinkSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')
const MAX_BYTES = 3 * 1024 * 1024

export function usuarioFotoDir(userId: string) {
  const dir = resolve(uploadsRoot, 'usuarios', userId)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function usuarioFotoAbs(userId: string, file: string) {
  return resolve(usuarioFotoDir(userId), basename(file))
}

export function clearUsuarioFotos(userId: string) {
  const dir = resolve(uploadsRoot, 'usuarios', userId)
  if (!existsSync(dir)) return
  for (const f of readdirSync(dir)) {
    unlinkSync(resolve(dir, f))
  }
}

export function saveUsuarioFoto(
  userId: string,
  nome: string,
  mime: string,
  dataBase64: string,
): { file: string; mime: string } {
  if (!mime.startsWith('image/')) throw new Error('Envie uma imagem (JPG, PNG, WEBP…)')
  const raw = dataBase64.includes(',') ? dataBase64.split(',')[1]! : dataBase64
  const buf = Buffer.from(raw, 'base64')
  if (!buf.length) throw new Error('Arquivo vazio')
  if (buf.length > MAX_BYTES) throw new Error('Imagem grande demais (máx 3MB)')
  clearUsuarioFotos(userId)
  const ext = (nome.split('.').pop() || mime.split('/')[1] || 'jpg').replace(/[^\w]/g, '').slice(0, 8)
  const file = `${randomBytes(6).toString('hex')}.${ext}`
  writeFileSync(usuarioFotoAbs(userId, file), buf)
  return { file, mime }
}

export function deleteUsuarioFoto(userId: string, file: string | null) {
  if (!file) return
  const abs = usuarioFotoAbs(userId, file)
  if (existsSync(abs)) unlinkSync(abs)
  clearUsuarioFotos(userId)
}

export function readUsuarioFoto(userId: string, file: string) {
  const abs = usuarioFotoAbs(userId, file)
  if (!existsSync(abs)) return null
  return readFileSync(abs)
}

export function usuarioFotoUrl(userId: string) {
  return `/api/usuarios/${userId}/foto`
}
