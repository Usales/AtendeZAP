import { useEffect, useRef } from 'react'
import { getEmpresaId } from '../../api'
import { useAuthBlobUrl } from '../../hooks/useAuthBlobUrl'

/** Electron/Cursor bloqueia blob:/data: em <audio>/<video> (URL safety check). Cookie + ?empresaId= basta. */
export function mediaElementSrc(url: string) {
  if (!url || url.startsWith('data:') || /^https?:\/\//i.test(url)) return url
  const emp = getEmpresaId()
  if (!emp) return url
  const u = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'http://local')
  if (!u.searchParams.has('empresaId')) u.searchParams.set('empresaId', emp)
  return `${u.pathname}${u.search}`
}

export function MediaLightbox({
  src,
  nome,
  onClose,
}: {
  src: string
  nome: string
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="media-lightbox" role="dialog" aria-modal="true" aria-label="Imagem" onClick={onClose}>
      <button type="button" className="media-lightbox-x" aria-label="Fechar" onClick={onClose}>
        ×
      </button>
      <a
        className="media-lightbox-dl"
        href={src}
        download={nome || 'imagem.jpg'}
        onClick={(e) => e.stopPropagation()}
      >
        Baixar
      </a>
      <img src={src} alt={nome || ''} onClick={(e) => e.stopPropagation()} />
    </div>
  )
}

export function isStickerMsg(tipo?: string | null, mime?: string | null, nome?: string | null) {
  if ((tipo || '').toLowerCase() === 'sticker') return true
  const nomeL = (nome || '').toLowerCase()
  if (nomeL.startsWith('sticker.')) return true
  return (mime || '').toLowerCase().includes('webp') && nomeL.includes('sticker')
}

function AudioBubble({
  src,
  type,
  onError,
  autoplay,
}: {
  src: string
  type?: string
  onError: () => void
  autoplay?: boolean
}) {
  const ref = useRef<HTMLAudioElement | null>(null)
  useEffect(() => {
    if (!autoplay || !ref.current) return
    void ref.current.play().catch(() => {})
  }, [autoplay, src])
  return (
    <audio
      ref={ref}
      className="bubble-media-audio"
      controls
      preload={autoplay ? 'auto' : 'metadata'}
      onError={onError}
    >
      <source src={src} type={type} />
      Seu navegador não reproduz este áudio.
    </audio>
  )
}

export function BubbleMedia({
  url,
  mime,
  nome,
  sticker,
  onOpenImage,
  autoplay,
}: {
  url: string
  mime: string | null
  nome: string | null
  sticker?: boolean
  onOpenImage?: (src: string, nome: string) => void
  autoplay?: boolean
}) {
  const mimeL = (mime || '').toLowerCase().split(';')[0]!.trim()
  const nomeL = (nome || '').toLowerCase()
  const isImg =
    mimeL.startsWith('image/') ||
    nomeL.endsWith('.webp') ||
    nomeL.endsWith('.png') ||
    nomeL.endsWith('.jpg') ||
    nomeL.endsWith('.jpeg') ||
    nomeL.startsWith('sticker.')
  const isAudio =
    mimeL.startsWith('audio/') ||
    nomeL.endsWith('.ogg') ||
    nomeL.endsWith('.opus') ||
    nomeL.endsWith('.mp3') ||
    nomeL.endsWith('.m4a') ||
    nomeL.startsWith('audio.')
  const isVideo = mimeL.startsWith('video/') || nomeL.endsWith('.mp4') || nomeL.startsWith('video.')
  // Áudio/vídeo: URL direta (sem blob). Imagem/doc: blob com auth header.
  const { src, failed, setFailed } = useAuthBlobUrl(isAudio || isVideo ? null : url)

  if (isAudio) {
    if (failed) return <div className="bubble-media-fallback">Áudio</div>
    const type = mimeL.includes('ogg') || nomeL.endsWith('.ogg') || nomeL.endsWith('.opus')
      ? 'audio/ogg; codecs=opus'
      : mimeL || undefined
    return (
      <AudioBubble
        src={mediaElementSrc(url)}
        type={type}
        autoplay={autoplay}
        onError={() => setFailed(true)}
      />
    )
  }
  if (isVideo) {
    if (failed) return <div className="bubble-media-fallback">{nome || 'Vídeo'}</div>
    return (
      <video
        className="bubble-media-video"
        controls
        src={mediaElementSrc(url)}
        preload="metadata"
        onError={() => setFailed(true)}
      />
    )
  }
  if (failed || !src) {
    return <div className="bubble-media-fallback">{nome || 'Mídia'}</div>
  }
  if (isImg) {
    return (
      <button
        type="button"
        className={`bubble-media ${sticker ? 'sticker' : ''}`}
        onClick={() => onOpenImage?.(src, nome || (sticker ? 'sticker.webp' : 'imagem.jpg'))}
      >
        <img src={src} alt={nome || ''} onError={() => setFailed(true)} />
      </button>
    )
  }
  return (
    <a className="bubble-media-doc" href={src} target="_blank" rel="noreferrer" download={nome || undefined}>
      {nome || 'Documento'}
    </a>
  )
}