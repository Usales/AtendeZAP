/** proto.HistorySync.HistorySyncType (WhatsApp / Baileys). */
export const HistorySyncType = {
  INITIAL_BOOTSTRAP: 0,
  INITIAL_STATUS_V3: 1,
  FULL: 2,
  RECENT: 3,
  PUSH_NAME: 4,
  NON_BLOCKING_DATA: 5,
  ON_DEMAND: 6,
} as const

/**
 * INITIAL_BOOTSTRAP emite "complete" antes de baixar o resto.
 * Só FULL encerra a espera. RECENT fica com o idle: o FULL pode chegar depois.
 */
export function historySyncSettled(
  syncType: number | null | undefined,
  status: string | undefined,
): boolean {
  if (status !== 'complete') return false
  return syncType === HistorySyncType.FULL
}
