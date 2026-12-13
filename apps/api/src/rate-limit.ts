/**
 * Rate limit in-memory (por IP).
 * ponytail: reseta no restart e não escala multi-processo.
 * Upgrade: Redis (INCR + EXPIRE) compartilhado entre workers/instâncias.
 */
const buckets = new Map<string, { n: number; reset: number }>()

export function checkRateLimit(key: string, limit: number, windowMs = 60_000): boolean {
  const now = Date.now()
  const row = buckets.get(key)
  if (!row || row.reset < now) {
    buckets.set(key, { n: 1, reset: now + windowMs })
    return true
  }
  if (row.n >= limit) return false
  row.n += 1
  return true
}

export function clientIp(req: { ip?: string; headers: Record<string, unknown> }): string {
  const xf = req.headers['x-forwarded-for']
  if (typeof xf === 'string' && xf.trim()) return xf.split(',')[0]!.trim()
  return req.ip || 'unknown'
}
