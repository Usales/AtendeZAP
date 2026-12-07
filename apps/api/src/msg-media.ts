import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')
const MAX_BYTES = 12 * 1024 * 1024

export type MsgMediaMeta = {
  file: string
  mime: string
  nome: string
}

export function msgMediaDir(empresaId: string) {
  const dir = resolve(uploadsRoot, empresaId, 'msgs')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function msgMediaAbs(empresaId: string, file: string) {
  return resolve(msgMediaDir(empresaId), basename(file))
}

export function saveMsgMedia(
  empresaId: string,
  key: string,
  mime: string,
  buffer: Buffer,
  nome: string,
): MsgMediaMeta {
  if (!buffer.length) throw new Error('Arquivo vazio')
  if (buffer.length > MAX_BYTES) throw new Error('Arquivo máximo 12MB')
  const safeKey = key.replace(/[^\w.-]/g, '').slice(0, 48) || `m${Date.now()}`
  const ext = (nome.split('.').pop() || mime.split('/')[1] || 'bin')
    .replace(/[^\w]/g, '')
    .slice(0, 8)
  const file = `${safeKey}.${ext}`
  writeFileSync(msgMediaAbs(empresaId, file), buffer)
  return { file, mime, nome: nome.slice(0, 180) }
}

export function readMsgMedia(empresaId: string, file: string): Buffer | null {
  const abs = msgMediaAbs(empresaId, file)
  if (!existsSync(abs)) return null
  return readFileSync(abs)
}

export function parseMsgMedia(payloadJson: string | null | undefined): MsgMediaMeta | null {
  try {
    const p = JSON.parse(payloadJson || '{}') as { media?: Partial<MsgMediaMeta> }
    if (!p.media?.file || !p.media.mime) return null
    return {
      file: String(p.media.file),
      mime: String(p.media.mime),
      nome: String(p.media.nome || p.media.file),
    }
  } catch {
    return null
  }
}

export function msgMediaUrl(mensagemId: string) {
  return `/api/mensagens/${mensagemId}/media`
}
