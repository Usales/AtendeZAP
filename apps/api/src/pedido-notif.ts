import { getConfig } from './blocks.js'
import { formatBRL } from './money.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendText } from './wa-ui.js'

export const PEDIDO_NOTIF_DEFAULT = '62995227774'

/** Só Don Salerno — pedido novo → WhatsApp do dono. */
export function isDonSalernoTenant(tenant: { nome: string; slug: string }): boolean {
  const slug = tenant.slug.trim().toLowerCase()
  const nome = tenant.nome
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
  return slug === 'don-salerno' || nome.includes('don salerno')
}

export function normalizePedidoNotifWa(raw: string | null | undefined): string | null {
  let d = String(raw || '').replace(/\D/g, '')
  if (!d) return null
  if (d.startsWith('55') && d.length >= 12) return d
  if (d.length === 10 || d.length === 11) return `55${d}`
  if (d.length >= 12) return d
  return null
}

export function parsePedidoNotifWa(textosJson?: string | null): string {
  try {
    const t = JSON.parse(textosJson || '{}') as Record<string, unknown>
    const v = typeof t.pedidoNotifWa === 'string' ? t.pedidoNotifWa.replace(/\D/g, '') : ''
    return v || PEDIDO_NOTIF_DEFAULT
  } catch {
    return PEDIDO_NOTIF_DEFAULT
  }
}

/**
 * Avisa o número configurado (textosJson.pedidoNotifWa).
 * Fire-and-forget — nunca derruba o commit do pedido.
 */
export function notifyPedidoNovo(
  tenant: TenantSnap,
  info: { numero: number; totalCentavos: number },
): void {
  if (!isDonSalernoTenant(tenant)) return
  void (async () => {
    try {
      const cfg = await getConfig(tenant.empresaId)
      const digits = parsePedidoNotifWa(cfg?.textosJson)
      const to = normalizePedidoNotifWa(digits)
      if (!to) return
      const body =
        `*Caiu um pedido!*\n` +
        `Pedido *#${info.numero}* — ${formatBRL(info.totalCentavos)}\n` +
        `_Don Salerno_`
      await sendText(tenant, to, body)
    } catch (e) {
      console.error('[pedido-notif]', e instanceof Error ? e.message : e)
    }
  })()
}
