import {
  mkdirSync,
  writeFileSync,
  unlinkSync,
  existsSync,
  readFileSync,
  rmSync,
  readdirSync,
  copyFileSync,
} from 'node:fs'
import { resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

export type BlocoAnexo = {
  id: string
  tipo: 'image' | 'video' | 'audio' | 'document'
  nome: string
  mime: string
  file: string
}

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')

export function anexoDir(empresaId: string, blocoId: string) {
  const dir = resolve(uploadsRoot, empresaId, blocoId)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function anexoAbsPath(empresaId: string, blocoId: string, file: string) {
  const safe = basename(file)
  return resolve(anexoDir(empresaId, blocoId), safe)
}

export function mimeToTipo(mime: string): BlocoAnexo['tipo'] {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'document'
}

export function parseAnexos(payloadJson: string): BlocoAnexo[] {
  try {
    const p = JSON.parse(payloadJson) as { anexos?: BlocoAnexo[] }
    return Array.isArray(p.anexos) ? p.anexos : []
  } catch {
    return []
  }
}

export function withAnexos(payloadJson: string, anexos: BlocoAnexo[]): string {
  let p: Record<string, unknown>
  try {
    p = JSON.parse(payloadJson) as Record<string, unknown>
  } catch {
    p = { type: 'text', text: { body: '' } }
  }
  p.anexos = anexos
  return JSON.stringify(p)
}

export function stripAnexos(payload: Record<string, unknown>) {
  const { anexos: _, ...rest } = payload
  return rest
}

const MAX_BYTES: Record<BlocoAnexo['tipo'], number> = {
  image: 3 * 1024 * 1024,
  video: 12 * 1024 * 1024,
  audio: 5 * 1024 * 1024,
  document: 8 * 1024 * 1024,
}

export function saveAnexoFile(
  empresaId: string,
  blocoId: string,
  nome: string,
  mime: string,
  dataBase64: string,
): BlocoAnexo {
  const tipo = mimeToTipo(mime)
  const raw = dataBase64.includes(',') ? dataBase64.split(',')[1]! : dataBase64
  const buf = Buffer.from(raw, 'base64')
  if (!buf.length) throw new Error('Arquivo vazio')
  if (buf.length > MAX_BYTES[tipo]) {
    throw new Error(`Arquivo grande demais para ${tipo} (máx ${Math.round(MAX_BYTES[tipo] / 1024 / 1024)}MB)`)
  }
  const id = randomBytes(6).toString('hex')
  const ext = (nome.split('.').pop() || 'bin').replace(/[^\w]/g, '').slice(0, 8)
  const file = `${id}.${ext}`
  writeFileSync(anexoAbsPath(empresaId, blocoId, file), buf)
  return { id, tipo, nome: nome.slice(0, 120), mime, file }
}

export function deleteAnexoFile(empresaId: string, blocoId: string, file: string) {
  const abs = anexoAbsPath(empresaId, blocoId, file)
  if (existsSync(abs)) unlinkSync(abs)
}

export function clearBlocoAnexosDir(empresaId: string, blocoId: string) {
  const dir = resolve(uploadsRoot, empresaId, blocoId)
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
}

/** Copia anexos entre blocos/automações (mesmo ou outro empresaId). */
export function copyAnexosDir(
  fromEmpresaId: string,
  fromId: string,
  toId: string,
  toEmpresaId = fromEmpresaId,
) {
  if (fromEmpresaId === toEmpresaId && fromId === toId) return
  const from = resolve(uploadsRoot, fromEmpresaId, fromId)
  if (!existsSync(from)) return
  const to = anexoDir(toEmpresaId, toId)
  for (const name of readdirSync(from)) {
    const src = resolve(from, name)
    const dest = resolve(to, basename(name))
    if (existsSync(src)) copyFileSync(src, dest)
  }
}

export function readAnexoFile(empresaId: string, blocoId: string, file: string) {
  const abs = anexoAbsPath(empresaId, blocoId, file)
  if (!existsSync(abs)) return null
  return readFileSync(abs)
}
