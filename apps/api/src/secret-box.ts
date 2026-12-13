import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { env } from './config.js'

const PREFIX = 'azenc1:'

function keyBytes(): Buffer {
  // ponytail: teto = um processo/chave; upgrade = KMS/Vault + rotação
  return createHash('sha256').update(`atendezap-secrets-v1\0${env.jwtSecret}`).digest()
}

/** Cifra texto sensível (AES-256-GCM). Idempotente se já cifrado. */
export function sealSecret(plain: string): string {
  if (!plain) return plain
  if (plain.startsWith(PREFIX)) return plain
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyBytes(), iv)
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return PREFIX + Buffer.concat([iv, tag, enc]).toString('base64url')
}

/** Abre segredo; plaintext legado (sem prefixo) passa direto. */
export function openSecret(stored: string): string {
  if (!stored || !stored.startsWith(PREFIX)) return stored
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64url')
  if (raw.length < 12 + 16 + 1) throw new Error('segredo cifrado inválido')
  const iv = raw.subarray(0, 12)
  const tag = raw.subarray(12, 28)
  const data = raw.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', keyBytes(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

export function isSealedSecret(stored: string): boolean {
  return typeof stored === 'string' && stored.startsWith(PREFIX)
}

/** Cifra bytes (sessão Baileys). Retorna buffer com prefixo ASCII + payload. */
export function sealBytes(plain: Buffer): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyBytes(), iv)
  const enc = Buffer.concat([cipher.update(plain), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([Buffer.from(PREFIX, 'utf8'), iv, tag, enc])
}

export function openBytes(stored: Buffer): Buffer {
  const prefix = Buffer.from(PREFIX, 'utf8')
  if (stored.length < prefix.length || !stored.subarray(0, prefix.length).equals(prefix)) {
    return stored // legado plaintext
  }
  const raw = stored.subarray(prefix.length)
  if (raw.length < 12 + 16 + 1) throw new Error('bytes cifrados inválidos')
  const iv = raw.subarray(0, 12)
  const tag = raw.subarray(12, 28)
  const data = raw.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', keyBytes(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()])
}

export function isSealedBytes(stored: Buffer): boolean {
  const prefix = Buffer.from(PREFIX, 'utf8')
  return stored.length >= prefix.length && stored.subarray(0, prefix.length).equals(prefix)
}

// ponytail: self-check — `npx tsx src/secret-box-check.ts`
export function __selfcheckSecretBox() {
  const s = sealSecret('token-secreto')
  console.assert(isSealedSecret(s), 'deve marcar cifrado')
  console.assert(openSecret(s) === 'token-secreto', 'roundtrip texto')
  console.assert(openSecret('legado-plain') === 'legado-plain', 'legado ok')
  console.assert(sealSecret(s) === s, 'idempotente')
  const b = sealBytes(Buffer.from('creds-json'))
  console.assert(isSealedBytes(b), 'bytes cifrados')
  console.assert(openBytes(b).toString() === 'creds-json', 'roundtrip bytes')
  console.assert(openBytes(Buffer.from('plain')).toString() === 'plain', 'bytes legado')
}
