export function IconMore() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="currentColor" d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" />
    </svg>
  )
}

export function IconPin({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path fill="currentColor" d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z" />
    </svg>
  )
}

export function IconAttach() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M16.5 6.5v10.2a4.5 4.5 0 0 1-9 0V6.1a2.9 2.9 0 0 1 5.8 0v9.7a1.3 1.3 0 0 1-2.6 0V7.2h1.5v8.6a2.8 2.8 0 0 0 5.6 0V6.1a4.4 4.4 0 0 0-8.8 0v10.6a5.9 5.9 0 0 0 11.8 0V6.5h-1.5z" />
    </svg>
  )
}

export function IconEmoji() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-3.2 8.2a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4zm6.4 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4zM12 17.2c-2.2 0-4.1-1.2-5-3h10c-.9 1.8-2.8 3-5 3z"
      />
    </svg>
  )
}

export function IconRecent({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm.5-13H11v6l5.2 3.1.8-1.3-4.5-2.7z"
      />
    </svg>
  )
}

export function IconSearch() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="currentColor" d="M15.5 14h-.8l-.3-.3A6.5 6.5 0 1 0 14 15.5l.3.3v.8l5 5 1.5-1.5-5-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z" />
    </svg>
  )
}

export function IconSend() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path fill="currentColor" d="M2 21 23 12 2 3v7l15 2-15 2v7z" />
    </svg>
  )
}

export function IconAbaConversas() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M4 4h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm13 5h1a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-1v2l-3-2.2H11.5" />
    </svg>
  )
}

export function IconAbaAtualizacoes() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M12 3a7 7 0 0 1 7 7c0 2.4-1.2 4.5-3 5.7V18a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-2.3A7 7 0 0 1 12 3zm-2 17h4v1a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-1z" />
    </svg>
  )
}

export function IconAbaComunidades() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M8.5 13a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zm7-1a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM3 19.2C3 16.5 6.1 15 8.5 15s5.5 1.5 5.5 4.2V20H3v-.8zM14 20v-.6c0-1.5.6-2.7 1.6-3.5.9-.6 2.1-.9 3.4-.9 2.1 0 5 1.2 5 3.5V20H14z" />
    </svg>
  )
}

export function IconCanal() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M12 3 4.5 6.2v5.1C4.5 16.1 7.7 20.3 12 21.5c4.3-1.2 7.5-5.4 7.5-10.2V6.2L12 3zm0 2.1 5.5 2.3v4c0 3.7-2.4 7-5.5 8.1-3.1-1.1-5.5-4.4-5.5-8.1v-4L12 5.1z" />
    </svg>
  )
}

export function IconGrupo() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M8.5 13a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zm7-1a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM3 19.2C3 16.5 6.1 15 8.5 15s5.5 1.5 5.5 4.2V20H3v-.8zM14 20v-.6c0-1.5.6-2.7 1.6-3.5.9-.6 2.1-.9 3.4-.9 2.1 0 5 1.2 5 3.5V20H14z" />
    </svg>
  )
}

/** Selo verificado estilo Meta/WhatsApp (conta oficial). */
export function IconVerifiedMeta({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="wa-verified"
      viewBox="0 0 20 20"
      width={size}
      height={size}
      aria-label="Verificado"
      role="img"
    >
      <circle cx="10" cy="10" r="10" fill="#25D366" />
      <path
        fill="#fff"
        d="M8.7 13.6 5.4 10.3l1.2-1.2 2.1 2.1 4.7-4.7 1.2 1.2-5.9 5.9z"
      />
    </svg>
  )
}