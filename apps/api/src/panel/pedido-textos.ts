export const STATUS_MSG_DEFAULT: Record<string, string> = {
  novo: 'Recebemos seu pedido e já vamos preparar!',
  preparo: 'Seu pedido entrou em preparo.',
  saiu: 'Seu pedido saiu para entrega!',
  pronto: 'Seu pedido está pronto para retirada!',
  entregue: 'Pedido entregue. Bom apetite!',
  cancelado: 'Seu pedido foi cancelado. Qualquer dúvida, digite *atendente*.',
}

/** Lê textos custom em textosJson.pedidoStatusMsgs; senão o default. */
export function resolveStatusMsg(textosJson: string | null | undefined, status: string): string | null {
  if (!STATUS_MSG_DEFAULT[status]) return null
  try {
    const t = JSON.parse(textosJson || '{}') as { pedidoStatusMsgs?: Record<string, unknown> }
    const custom = t.pedidoStatusMsgs?.[status]
    if (typeof custom === 'string' && custom.trim()) return custom.trim().slice(0, 500)
  } catch {
    /* ignore */
  }
  return STATUS_MSG_DEFAULT[status]!
}
