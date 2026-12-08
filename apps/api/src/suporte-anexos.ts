import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')
const MAX_BYTES = 8 * 1024 * 1024

export function suporteAnexoDir(empresaId: string) {
  const dir = resolve(uploadsRoot, empresaId, 'suporte')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function saveSuporteAnexo(
  empresaId: string,
  nome: string,
  mime: string,
  dataBase64: string,
): { file: string; mime: string; nomeFile: string } {
  const raw = dataBase64.includes(',') ? dataBase64.split(',')[1]! : dataBase64
  const buf = Buffer.from(raw, 'base64')
  if (!buf.length) throw new Error('Arquivo vazio')
  if (buf.length > MAX_BYTES) throw new Error('Arquivo grande demais (máx 8MB)')
  const id = randomBytes(6).toString('hex')
  const ext = (nome.split('.').pop() || 'bin').replace(/[^\w]/g, '').slice(0, 8)
  const file = `${id}.${ext}`
  writeFileSync(resolve(suporteAnexoDir(empresaId), file), buf)
  return { file, mime: mime.slice(0, 120), nomeFile: nome.slice(0, 120) }
}

export function readSuporteAnexo(empresaId: string, file: string) {
  const abs = resolve(suporteAnexoDir(empresaId), basename(file))
  if (!existsSync(abs)) return null
  return readFileSync(abs)
}
