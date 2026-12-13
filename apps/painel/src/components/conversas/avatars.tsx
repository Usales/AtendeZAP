import type { ReactNode } from 'react'
import { iniciais } from '../../pages/conversas/format'
import { useAuthBlobUrl } from '../../hooks/useAuthBlobUrl'

export function ChatAvatar({
  foto,
  nome,
  online,
  size,
}: {
  foto: string | null
  nome: string
  online: boolean
  size?: 'sm'
}) {
  const { src } = useAuthBlobUrl(foto)
  // com foto carregada: mantém; iniciais só se nunca houve src
  return (
    <div className={`appchat-ava ${online ? 'online' : ''} ${size || ''}`}>
      {src ? <img src={src} alt="" /> : iniciais(nome)}
      {online && <span className="dot-online" />}
    </div>
  )
}

export function PeerAvatar({
  foto,
  className,
  fallback,
}: {
  foto: string | null
  className?: string
  fallback: ReactNode
}) {
  const { src } = useAuthBlobUrl(foto)
  return (
    <div className={`appchat-ava ${className || ''}`} aria-hidden="true">
      {src ? <img src={src} alt="" /> : fallback}
    </div>
  )
}

export function GrupoMembroAva({
  foto,
  nome,
  onOpen,
}: {
  foto: string | null
  nome: string
  onOpen?: (src: string, nome: string) => void
}) {
  const { src } = useAuthBlobUrl(foto)
  if (src && onOpen) {
    return (
      <button
        type="button"
        className="perfil-grupo-membro-ava clickable"
        title="Ver foto"
        aria-label={`Ver foto de ${nome || 'participante'}`}
        onClick={(e) => {
          e.stopPropagation()
          onOpen(src, `${(nome || 'participante').replace(/[^\w\-]+/gi, '_').slice(0, 40)}.jpg`)
        }}
      >
        <img src={src} alt="" />
      </button>
    )
  }
  return (
    <div className="perfil-grupo-membro-ava" aria-hidden="true">
      {src ? <img src={src} alt="" /> : <span>{(nome || '?').slice(0, 1).toUpperCase()}</span>}
    </div>
  )
}