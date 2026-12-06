import { mkdirSync, writeFileSync, unlinkSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')
const MAX_BYTES = 3 * 1024 * 1024

export function itemFotoDir(empresaId: string, itemId: string) {
  const dir = resolve(uploadsRoot, empresaId, 'itens', itemId)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function itemFotoAbs(empresaId: string, itemId: string, file: string) {
  return resolve(itemFotoDir(empresaId, itemId), basename(file))
}

export function clearItemFotos(empresaId: string, itemId: string) {
  const dir = resolve(uploadsRoot, empresaId, 'itens', itemId)
  if (!existsSync(dir)) return
  for (const f of readdirSync(dir)) {
    unlinkSync(resolve(dir, f))
  }
}

export function saveItemFoto(
  empresaId: string,
  itemId: string,
  nome: string,
  mime: string,
  dataBase64: string,
): { file: string; mime: string } {
  if (!mime.startsWith('image/')) throw new Error('Envie uma imagem (JPG, PNG, WEBP…)')
  const raw = dataBase64.includes(',') ? dataBase64.split(',')[1]! : dataBase64
  const buf = Buffer.from(raw, 'base64')
  if (!buf.length) throw new Error('Arquivo vazio')
  if (buf.length > MAX_BYTES) throw new Error('Imagem grande demais (máx 3MB)')
  clearItemFotos(empresaId, itemId)
  const ext = (nome.split('.').pop() || mime.split('/')[1] || 'jpg').replace(/[^\w]/g, '').slice(0, 8)
  const file = `${randomBytes(6).toString('hex')}.${ext}`
  writeFileSync(itemFotoAbs(empresaId, itemId, file), buf)
  return { file, mime }
}

export function deleteItemFoto(empresaId: string, itemId: string, file: string | null) {
  if (!file) return
  const abs = itemFotoAbs(empresaId, itemId, file)
  if (existsSync(abs)) unlinkSync(abs)
}

export function readItemFoto(empresaId: string, itemId: string, file: string) {
  const abs = itemFotoAbs(empresaId, itemId, file)
  if (!existsSync(abs)) return null
  return readFileSync(abs)
}
