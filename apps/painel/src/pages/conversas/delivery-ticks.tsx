/** Estados WA: pending(relógio) → sent(1✓) → delivered(2✓ cinza) → read(2✓ azul) */
export function tickTitle(status: string | null | undefined) {
  if (status === 'read') return 'Lida'
  if (status === 'delivered') return 'Entregue'
  if (status === 'sent') return 'Enviada'
  if (status === 'failed') return 'Falhou o envio'
  return 'Aguardando envio'
}

export function TickClockIcon() {
  return (
    <svg className="tick-clock" viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M8 4.75V8.1l2.35 1.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ticks(status: string | null | undefined) {
  if (status === 'read' || status === 'delivered') {
    return (
      <>
        <span>✓</span>
        <span>✓</span>
      </>
    )
  }
  if (status === 'sent') return <span>✓</span>
  if (status === 'failed') return <span>!</span>
  return <TickClockIcon />
}

export function tickClass(status: string | null | undefined) {
  if (status === 'read') return 'tick read'
  if (status === 'delivered') return 'tick delivered'
  if (status === 'sent') return 'tick sent'
  if (status === 'failed') return 'tick failed'
  return 'tick pending'
}