import { createHmac, timingSafeEqual } from 'node:crypto'

/** Valida X-Hub-Signature-256 (docs Meta). */
export function verifyXHubSignature256(rawBody: Buffer | string, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith('sha256=')) return false
  // Segredo vazio aceitaria qualquer HMAC com key '' — bloqueia tenant mal provisionado.
  if (!appSecret || !String(appSecret).trim()) return false
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex')
  const got = header.slice('sha256='.length)
  try {
    const a = Buffer.from(expected, 'utf8')
    const b = Buffer.from(got, 'utf8')
    if (a.length !== b.length) return false
    return timingSafeEqual(a, b)
  } catch {
    return false
  }
}

export function signBody(rawBody: string | Buffer, appSecret: string): string {
  return 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex')
}
