/** Não puxa/exibe chat sem atividade há mais de ~6 meses (inbox útil do WA). */
export const INBOX_MAX_IDLE_MS = 183 * 24 * 60 * 60 * 1000

export function inboxCutoffDate(now = Date.now()) {
  return new Date(now - INBOX_MAX_IDLE_MS)
}

/** Aceita epoch em s ou ms. */
export function isRecentInboxActivity(ts: number | Date | null | undefined, now = Date.now()) {
  if (ts == null) return false
  const raw = typeof ts === 'number' ? ts : ts.getTime()
  if (!Number.isFinite(raw) || raw <= 0) return false
  const ms = raw < 1e12 ? raw * 1000 : raw
  return ms >= now - INBOX_MAX_IDLE_MS
}

// ponytail: teto = 6 meses; se a regra mudar, ajustar INBOX_MAX_IDLE_MS
const _now = Date.UTC(2026, 5, 1)
if (
  !isRecentInboxActivity(_now - 30 * 864e5, _now) ||
  isRecentInboxActivity(_now - 200 * 864e5, _now) ||
  !isRecentInboxActivity(Math.floor(_now / 1000) - 86400, _now)
) {
  throw new Error('inbox-window self-check failed')
}
