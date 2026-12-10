import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, authFetchHeaders, getEmpresaId, openEvents } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'
import { WaFormattedText } from '../components/WaFormattedText'
import { EMOJI_CATS, loadRecentEmojis, pushRecentEmoji } from '../emoji-data'
import { UserAvatar } from '../EditPerfilModal'
import {
  loadUiPrefs,
  playNotifBeep,
  saveUiPrefs,
  setOpenInboxConversaId,
  type UiPrefs,
} from '../ui-prefs'

type Conversa = {
  id: string
  telefone: string
  telefoneFmt?: string
  nomeExibicao?: string
  estado: string
  atendimentoHumano: boolean
  pendentePainel: boolean
  alertaJanela24h: boolean
  janela24hAberta: boolean
  online?: boolean
  composing?: boolean
  statusTexto?: string
  bloqueado?: boolean
  isLid?: boolean
  isCanal?: boolean
  isGrupo?: boolean
  isWhatsAppOficial?: boolean
  waLid?: string | null
  empresaNome?: string | null
  tipoContato?: string
  salvo?: boolean
  fotoUrl?: string | null
  tags?: string[]
  naoLidas?: number
  ultimaPreview?: string | null
  ultimaPreviewAt?: string | null
  ultimaPreviewDir?: string | null
  ultimaPreviewStatus?: string | null
  atendenteId?: string | null
  atendenteNome?: string | null
  fixada?: boolean
  ultimaMsgClienteAt: string | null
  cliente: {
    id?: string
    nome: string | null
    telefone: string
    bloqueado?: boolean
    waLid?: string | null
    empresaNome?: string | null
    tipoContato?: string
    salvo?: boolean
    fotoUrl?: string | null
  }
}

type InboxAba = 'conversas' | 'atualizacoes' | 'comunidades'

type InboxBucket = 'fora_hora' | 'em_atendimento' | 'em_espera' | 'historico'

const INBOX_SECOES: { id: InboxBucket; label: string }[] = [
  { id: 'em_espera', label: 'Em espera' },
  { id: 'em_atendimento', label: 'Em atendimento' },
  { id: 'fora_hora', label: 'Fora de hora' },
]

function bucketInbox(c: Conversa): InboxBucket {
  const tags = c.tags || []
  const fora = c.estado === 'fora_hora' || tags.includes('fora_hora')
  if (fora && !c.atendenteId) return 'fora_hora'
  if (c.atendimentoHumano && c.atendenteId) return 'em_atendimento'
  // Robô ativo (fluxo / pedido) fica visível em Em espera — senão some no Histórico
  // (e some de vez com “esconder conversas antigas”).
  if (c.estado === 'auto' || c.estado.startsWith('pedido_')) return 'em_espera'
  if (c.pendentePainel || (c.atendimentoHumano && !c.atendenteId)) return 'em_espera'
  return 'historico'
}

/** Compose liberado só depois de assumir (1:1 sem dono). */
function precisaAssumir(c: Conversa) {
  if (c.isCanal || c.isGrupo || c.isWhatsAppOficial) return false
  return !c.atendimentoHumano || !c.atendenteId
}

function sortInboxRows(rows: Conversa[]) {
  return [...rows].sort((a, b) => {
    const fa = a.fixada ? 1 : 0
    const fb = b.fixada ? 1 : 0
    if (fb !== fa) return fb - fa
    const ta = a.ultimaPreviewAt ? new Date(a.ultimaPreviewAt).getTime() : 0
    const tb = b.ultimaPreviewAt ? new Date(b.ultimaPreviewAt).getTime() : 0
    if (tb !== ta) return tb - ta
    return (b.naoLidas ?? 0) - (a.naoLidas ?? 0)
  })
}

// ponytail: self-check da classificação exclusiva das filas
if (import.meta.env.DEV) {
  const stub = (p: Partial<Conversa>): Conversa =>
    ({
      id: 'x',
      telefone: '1',
      estado: 'ativo',
      atendimentoHumano: false,
      pendentePainel: false,
      alertaJanela24h: false,
      janela24hAberta: true,
      ultimaMsgClienteAt: null,
      cliente: { nome: null, telefone: '1' },
      ...p,
    }) as Conversa
  console.assert(bucketInbox(stub({ estado: 'fora_hora' })) === 'fora_hora')
  console.assert(bucketInbox(stub({ tags: ['fora_hora'], atendenteId: 'a', atendimentoHumano: true })) === 'em_atendimento')
  console.assert(bucketInbox(stub({ pendentePainel: true })) === 'em_espera')
  console.assert(bucketInbox(stub({ atendimentoHumano: true })) === 'em_espera')
  console.assert(bucketInbox(stub({ estado: 'pedido_smart_quiz' })) === 'em_espera')
  console.assert(bucketInbox(stub({ estado: 'auto' })) === 'em_espera')
  console.assert(bucketInbox(stub({})) === 'historico')
}

type WaComunidade = {
  id: string
  nome: string
  participantes: number
  anuncios: boolean
  fotoUrl?: string | null
}

type Mensagem = {
  id: string
  direcao: string
  tipo: string
  texto: string | null
  status: string | null
  apagadaEm?: string | null
  createdAt: string
  mediaUrl?: string | null
  mediaMime?: string | null
  mediaNome?: string | null
  remetenteNome?: string | null
  remetenteTelefone?: string | null
}

type Nota = {
  id: string
  texto: string
  createdAt: string
  autorNome?: string
  autor?: { nome: string }
}

type Atalho = {
  id: string
  fase: string
  pasta?: string
  titulo: string
  corpo: string
  tecla?: string | null
  usuarioId: string | null
}

type Atendente = {
  id: string
  nome: string
  perfil: string
  online: boolean
  hasFoto?: boolean
  fotoUrl?: string | null
}

type PopsingState = {
  conversaId: string | null
  mode: 'salvar' | 'renomear' | 'novo'
  nome: string
  empresaNome: string
  telefone: string
  tipoContato: string
  isLid: boolean
}

type WaStatus = {
  status: 'idle' | 'connecting' | 'qr' | 'open' | 'close'
  qrDataUrl: string | null
  phoneE164: string | null
  lastError: string | null
}

const KEEP_LINK_KEY = 'az_manter_ligacao'
const TAG_PRESETS = ['vip', 'atraso', 'reclamacao', 'fora_hora', 'pedido']

/** Estados WA: pending(relógio) → sent(1✓) → delivered(2✓ cinza) → read(2✓ azul) */
function tickTitle(status: string | null | undefined) {
  if (status === 'read') return 'Lida'
  if (status === 'delivered') return 'Entregue'
  if (status === 'sent') return 'Enviada'
  if (status === 'failed') return 'Falhou o envio'
  return 'Aguardando envio'
}

function TickClockIcon() {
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

function ticks(status: string | null | undefined) {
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

function tickClass(status: string | null | undefined) {
  if (status === 'read') return 'tick read'
  if (status === 'delivered') return 'tick delivered'
  if (status === 'sent') return 'tick sent'
  if (status === 'failed') return 'tick failed'
  return 'tick pending'
}

function IconMore() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="currentColor" d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" />
    </svg>
  )
}

function IconPin({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path fill="currentColor" d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z" />
    </svg>
  )
}

function IconAttach() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M16.5 6.5v10.2a4.5 4.5 0 0 1-9 0V6.1a2.9 2.9 0 0 1 5.8 0v9.7a1.3 1.3 0 0 1-2.6 0V7.2h1.5v8.6a2.8 2.8 0 0 0 5.6 0V6.1a4.4 4.4 0 0 0-8.8 0v10.6a5.9 5.9 0 0 0 11.8 0V6.5h-1.5z" />
    </svg>
  )
}

function IconEmoji() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-3.2 8.2a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4zm6.4 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4zM12 17.2c-2.2 0-4.1-1.2-5-3h10c-.9 1.8-2.8 3-5 3z"
      />
    </svg>
  )
}

function IconRecent({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm.5-13H11v6l5.2 3.1.8-1.3-4.5-2.7z"
      />
    </svg>
  )
}

function splitEmojis(s: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment: (t: string) => Iterable<{ segment: string }> } }).Segmenter
  if (Seg) {
    return [...new Seg(undefined, { granularity: 'grapheme' }).segment(s)]
      .map((x) => x.segment)
      .filter((g) => g.trim() && (/\p{Extended_Pictographic}/u.test(g) || /\p{Emoji_Presentation}/u.test(g)))
  }
  return Array.from(s).filter((g) => /\p{Extended_Pictographic}/u.test(g))
}

/** Texto só com 1–3 emojis (bolha grande estilo WA). */
function isEmojiOnlyText(text: string) {
  const t = text.trim()
  if (!t || t.length > 24) return false
  if (/[A-Za-z0-9\u00C0-\u024F]/.test(t)) return false
  const parts = splitEmojis(t)
  return parts.length > 0 && parts.length <= 3
}

function IconSearch() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="currentColor" d="M15.5 14h-.8l-.3-.3A6.5 6.5 0 1 0 14 15.5l.3.3v.8l5 5 1.5-1.5-5-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z" />
    </svg>
  )
}

function IconSend() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path fill="currentColor" d="M2 21 23 12 2 3v7l15 2-15 2v7z" />
    </svg>
  )
}

function IconAbaConversas() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M4 4h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm13 5h1a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-1v2l-3-2.2H11.5" />
    </svg>
  )
}

function IconAbaAtualizacoes() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M12 3a7 7 0 0 1 7 7c0 2.4-1.2 4.5-3 5.7V18a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-2.3A7 7 0 0 1 12 3zm-2 17h4v1a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-1z" />
    </svg>
  )
}

function IconAbaComunidades() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M8.5 13a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zm7-1a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM3 19.2C3 16.5 6.1 15 8.5 15s5.5 1.5 5.5 4.2V20H3v-.8zM14 20v-.6c0-1.5.6-2.7 1.6-3.5.9-.6 2.1-.9 3.4-.9 2.1 0 5 1.2 5 3.5V20H14z" />
    </svg>
  )
}

function IconCanal() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M12 3 4.5 6.2v5.1C4.5 16.1 7.7 20.3 12 21.5c4.3-1.2 7.5-5.4 7.5-10.2V6.2L12 3zm0 2.1 5.5 2.3v4c0 3.7-2.4 7-5.5 8.1-3.1-1.1-5.5-4.4-5.5-8.1v-4L12 5.1z" />
    </svg>
  )
}

function IconGrupo() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M8.5 13a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zm7-1a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM3 19.2C3 16.5 6.1 15 8.5 15s5.5 1.5 5.5 4.2V20H3v-.8zM14 20v-.6c0-1.5.6-2.7 1.6-3.5.9-.6 2.1-.9 3.4-.9 2.1 0 5 1.2 5 3.5V20H14z" />
    </svg>
  )
}

/** Selo verificado estilo Meta/WhatsApp (conta oficial). */
function IconVerifiedMeta({ size = 16 }: { size?: number }) {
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

function dayKey(iso: string) {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function dayLabel(iso: string) {
  const d = new Date(iso)
  const today = new Date()
  const yest = new Date()
  yest.setDate(today.getDate() - 1)
  if (dayKey(iso) === dayKey(today.toISOString())) return 'Hoje'
  if (dayKey(iso) === dayKey(yest.toISOString())) return 'Ontem'
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
}

function iniciais(nome: string) {
  return nome
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('')
}

/** Cache de blob por URL — evita piscar iniciais a cada poll da inbox. */
const authBlobCache = new Map<string, string>()

function isPublicStaticUrl(url: string) {
  return url.startsWith('/') && !url.startsWith('/api/')
}

function useAuthBlobUrl(url: string | null | undefined) {
  const [src, setSrc] = useState<string | null>(() => {
    if (!url) return null
    if (url.startsWith('data:') || /^https?:\/\//i.test(url) || isPublicStaticUrl(url)) return url
    return authBlobCache.get(url) ?? null
  })
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!url) {
      setSrc(null)
      setFailed(false)
      return
    }
    if (url.startsWith('data:') || /^https?:\/\//i.test(url) || isPublicStaticUrl(url)) {
      setSrc(url)
      setFailed(false)
      return
    }
    const cached = authBlobCache.get(url)
    if (cached) {
      setSrc(cached)
      setFailed(false)
      return
    }
    // não zera src antigo → mantém foto enquanto busca (sem flash de iniciais)
    setFailed(false)
    let cancelled = false
    ;(async () => {
      const res = await fetch(url, { headers: authFetchHeaders(), credentials: 'include' })
      if (!res.ok || cancelled) {
        if (!cancelled && !authBlobCache.has(url)) setFailed(true)
        return
      }
      const blob = await res.blob()
      const type = (res.headers.get('content-type') || blob.type || '').split(';')[0]!.trim()
      const objectUrl = URL.createObjectURL(type ? new Blob([blob], { type }) : blob)
      authBlobCache.set(url, objectUrl)
      if (!cancelled) setSrc(objectUrl)
    })().catch(() => {
      if (!cancelled && !authBlobCache.has(url)) setFailed(true)
    })
    return () => {
      cancelled = true
      // ponytail: não revoke — cache global; upgrade = LRU se memória apertar
    }
  }, [url])

  return { src, failed, setFailed }
}

function ChatAvatar({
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

function PeerAvatar({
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

function GrupoMembroAva({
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

/** Electron/Cursor bloqueia blob:/data: em <audio>/<video> (URL safety check). Cookie + ?empresaId= basta. */
function mediaElementSrc(url: string) {
  if (!url || url.startsWith('data:') || /^https?:\/\//i.test(url)) return url
  const emp = getEmpresaId()
  if (!emp) return url
  const u = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'http://local')
  if (!u.searchParams.has('empresaId')) u.searchParams.set('empresaId', emp)
  return `${u.pathname}${u.search}`
}

/** LID WhatsApp ≠ celular (mesma heurística do backend). */
function isLidDigits(digits: string) {
  const d = digits.replace(/\D/g, '')
  return d.length >= 15 || (d.length >= 14 && !d.startsWith('55'))
}

function formatTelBr(digits: string) {
  const d = digits.replace(/\D/g, '')
  if (!d || isLidDigits(d)) return ''
  if (d.length >= 12 && d.startsWith('55')) {
    const rest = d.slice(2)
    if (rest.length === 11) return `+55 ${rest.slice(0, 2)} ${rest.slice(2, 7)}-${rest.slice(7)}`
    if (rest.length === 10) return `+55 ${rest.slice(0, 2)} ${rest.slice(2, 6)}-${rest.slice(6)}`
  }
  return d ? `+${d}` : ''
}

function MediaLightbox({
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

function isStickerMsg(tipo?: string | null, mime?: string | null, nome?: string | null) {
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

function BubbleMedia({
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

export function ConversasPage() {
  const [params, setParams] = useSearchParams()
  const aba: InboxAba =
    params.get('aba') === 'atualizacoes'
      ? 'atualizacoes'
      : params.get('aba') === 'comunidades'
        ? 'comunidades'
        : 'conversas'
  const [lista, setLista] = useState<Conversa[]>([])
  const [loadingLista, setLoadingLista] = useState(true)
  const [loadingSala, setLoadingSala] = useState(false)
  const [comunidades, setComunidades] = useState<WaComunidade[]>([])
  const [comunidadesOk, setComunidadesOk] = useState(false)
  const [comunidadesCache, setComunidadesCache] = useState(false)
  const [sel, setSel] = useState<string | null>(null)
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>(() => loadUiPrefs())
  const [density, setDensity] = useState<'compact' | 'comfortable'>(() => loadUiPrefs().density)
  const [mensagens, setMensagens] = useState<Mensagem[]>([])
  const [hasMore, setHasMore] = useState(false)
  const loadedFor = useRef<string | null>(null)
  const loadingOlder = useRef(false)
  const [notas, setNotas] = useState<Nota[]>([])
  const [conv, setConv] = useState<Conversa | null>(null)
  const [texto, setTexto] = useState('')
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [emojiCat, setEmojiCat] = useState<'recentes' | string>('smileys')
  const [emojiRecent, setEmojiRecent] = useState<string[]>(() => loadRecentEmojis())
  const composeTaRef = useRef<HTMLTextAreaElement | null>(null)
  const sendingRef = useRef(false)
  const emojiItems = useMemo(() => {
    if (emojiCat === 'recentes') return emojiRecent
    return EMOJI_CATS.find((c) => c.id === emojiCat)?.items ?? []
  }, [emojiCat, emojiRecent])
  const [notaTxt, setNotaTxt] = useState('')
  const [atalhos, setAtalhos] = useState<Atalho[]>([])
  const [atalhoPasta, setAtalhoPasta] = useState('todas')
  const [atendentes, setAtendentes] = useState<Atendente[]>([])
  const [busca, setBusca] = useState('')
  const [filtroTag, setFiltroTag] = useState('')
  const [filtroModo, setFiltroModo] = useState<'todos' | 'humano' | 'bot' | 'naoLidas'>(
    () => loadUiPrefs().inboxFiltro,
  )
  const inboxDefaultsApplied = useRef(false)
  const [filtrosOpen, setFiltrosOpen] = useState(false)
  const [listMenuOpen, setListMenuOpen] = useState(false)
  const [roomMenuOpen, setRoomMenuOpen] = useState(false)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [menuId, setMenuId] = useState<string | null>(null)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [popsing, setPopsing] = useState<PopsingState | null>(null)
  const [popsingBusy, setPopsingBusy] = useState(false)
  const [lightbox, setLightbox] = useState<{ src: string; nome: string } | null>(null)
  const [perfilOpen, setPerfilOpen] = useState(false)
  const [grupoMembros, setGrupoMembros] = useState<{
    subject: string
    desc: string | null
    membros: {
      jid: string
      telefone: string
      nome: string
      frase: string | null
      admin: boolean
      fotoUrl: string | null
    }[]
  } | null>(null)
  const [grupoMembrosBusy, setGrupoMembrosBusy] = useState(false)
  const [grupoMembrosErro, setGrupoMembrosErro] = useState('')
  const [limparBusy, setLimparBusy] = useState(false)
  const [grupoBusy, setGrupoBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [rebaixando, setRebaixando] = useState<string | null>(null)
  const [qrOpen, setQrOpen] = useState(false)
  const [wa, setWa] = useState<WaStatus | null>(null)
  const [waBusy, setWaBusy] = useState(false)
  const [waErro, setWaErro] = useState('')
  const [manterLigacao, setManterLigacao] = useState(() => localStorage.getItem(KEEP_LINK_KEY) !== '0')
  const [showNotas, setShowNotas] = useState(false)
  const filterBtnRef = useRef<HTMLButtonElement>(null)
  const [pendingRemove, setPendingRemove] = useState<
    Record<string, { conversa: Conversa; endsAt: number }>
  >({})
  const [nowTick, setNowTick] = useState(Date.now())
  const pendingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const logRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const selRef = useRef<string | null>(null)
  const selectModeRef = useRef(false)
  const listaRef = useRef<Conversa[]>([])
  selRef.current = sel
  selectModeRef.current = selectMode
  listaRef.current = lista

  function setAba(nextAba: InboxAba) {
    const next = new URLSearchParams(params)
    if (nextAba === 'conversas') next.delete('aba')
    else next.set('aba', nextAba)
    next.delete('fila')
    setSel(null)
    setConv(null)
    setMensagens([])
    setHasMore(false)
    loadedFor.current = null
    setSelectMode(false)
    setSelected(new Set())
    setMenuId(null)
    setLista([])
    setComunidades([])
    setLoadingLista(true)
    setParams(next)
  }

  function patchConvPrefs(partial: Partial<UiPrefs>) {
    const prefs = { ...loadUiPrefs(), ...partial }
    saveUiPrefs(prefs)
    setUiPrefs(prefs)
    if (partial.density) setDensity(partial.density)
  }

  useEffect(() => {
    function onPrefs(e: Event) {
      const next = (e as CustomEvent<UiPrefs>).detail || loadUiPrefs()
      setUiPrefs(next)
      setDensity(next.density)
    }
    window.addEventListener('az-ui-prefs', onPrefs)
    return () => window.removeEventListener('az-ui-prefs', onPrefs)
  }, [])

  useEffect(() => {
    setOpenInboxConversaId(sel)
    return () => setOpenInboxConversaId(null)
  }, [sel])

  useEffect(() => {
    if (params.get('fila')) {
      const next = new URLSearchParams(params)
      next.delete('fila')
      setParams(next, { replace: true })
    }
  }, [])

  useEffect(() => {
    if (inboxDefaultsApplied.current) return
    if (params.get('aba')) {
      inboxDefaultsApplied.current = true
      return
    }
    const p = loadUiPrefs()
    inboxDefaultsApplied.current = true
    if (p.inboxAba !== 'conversas') setAba(p.inboxAba)
  }, [])

  async function loadComunidades() {
    setLoadingLista(true)
    try {
      const data = await api<{ connected: boolean; items: WaComunidade[]; cached?: boolean }>(
        '/api/whatsapp/comunidades',
      )
      setComunidadesOk(Boolean(data.connected))
      setComunidadesCache(Boolean(data.cached) && !data.connected)
      setComunidades(data.items || [])
    } catch {
      setComunidadesOk(false)
      setComunidadesCache(false)
      setComunidades([])
    } finally {
      setLoadingLista(false)
    }
  }

  async function loadLista(qOverride?: string) {
    if (aba === 'comunidades') {
      await loadComunidades()
      return [] as Conversa[]
    }
    const qsParams = new URLSearchParams()
    if (aba === 'atualizacoes') qsParams.set('escopo', 'canais')
    const q = qOverride ?? busca
    if (q.trim()) qsParams.set('q', q.trim())
    if (aba === 'conversas') {
      if (filtroTag) qsParams.set('tag', filtroTag)
      if (filtroModo === 'humano') qsParams.set('filtro', 'humano')
      if (filtroModo === 'bot') qsParams.set('filtro', 'bot')
      if (filtroModo === 'naoLidas') qsParams.set('naoLidas', '1')
    }
    const qs = qsParams.toString()
    setLoadingLista(true)
    try {
      const rows = await api<Conversa[]>(`/api/conversas${qs ? `?${qs}` : ''}`)
      setLista(rows)
      return rows
    } finally {
      setLoadingLista(false)
    }
  }

  async function openConv(id: string) {
    if (selectModeRef.current) {
      toggleSelect(id)
      return
    }
    setSel(id)
    setMenuId(null)
    setMsg('')
    setErro('')
    setLoadingSala(true)
    try {
      const data = await api<{
        conversa: Conversa
        mensagens: Mensagem[]
        notas?: Nota[]
        hasMore?: boolean
      }>(`/api/conversas/${id}`)
      const first = loadedFor.current !== id
      if (first) loadedFor.current = id
      const conversa = data.conversa
      setConv(conversa)
      setMensagens((prev) => {
        if (first) return data.mensagens
        const oldest = data.mensagens[0]?.createdAt
        const older = oldest ? prev.filter((m) => m.createdAt < oldest) : []
        const byId = new Map(older.map((m) => [m.id, m]))
        for (const m of data.mensagens) byId.set(m.id, m)
        return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      })
      if (first) setHasMore(Boolean(data.hasMore))
      setNotas(data.notas || [])
      setLista((prev) =>
        prev.map((c) =>
          c.id === id
            ? {
                ...c,
                ...conversa,
                naoLidas: 0,
              }
            : c,
        ),
      )
    } catch (e) {
      const rows = await loadLista().catch(() => [] as Conversa[])
      const still = rows.find((r) => r.id === id)
      if (!still) {
        setSel(null)
        setConv(null)
        setMensagens([])
        setErro(e instanceof Error ? e.message : 'Conversa atualizada — selecione de novo')
      }
      throw e
    } finally {
      setLoadingSala(false)
    }
  }

  async function loadOlder() {
    const id = selRef.current
    const oldest = mensagens[0]
    if (!id || !oldest || !hasMore || loadingOlder.current) return
    loadingOlder.current = true
    const el = logRef.current
    const prevH = el?.scrollHeight ?? 0
    try {
      const data = await api<{ mensagens: Mensagem[]; hasMore?: boolean }>(
        `/api/conversas/${id}?before=${oldest.id}`,
      )
      if (selRef.current !== id) return
      setHasMore(Boolean(data.hasMore))
      setMensagens((prev) => {
        const ids = new Set(prev.map((m) => m.id))
        const older = data.mensagens.filter((m) => !ids.has(m.id))
        return [...older, ...prev]
      })
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - prevH
      })
    } catch {
      /* mantém o que já está na tela */
    } finally {
      loadingOlder.current = false
    }
  }

  useEffect(() => {
    if (!emojiOpen) return
    const onDoc = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (t?.closest('.emoji-wrap')) return
      setEmojiOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [emojiOpen])

  useEffect(() => {
    setEmojiOpen(false)
  }, [sel])

  useEffect(() => {
    if (!perfilOpen || !conv?.isGrupo || !conv.id) {
      setGrupoMembros(null)
      setGrupoMembrosErro('')
      return
    }
    let cancelled = false
    setGrupoMembrosBusy(true)
    setGrupoMembrosErro('')
    api<{
      subject: string
      desc: string | null
      membros: {
        jid: string
        telefone: string
        nome: string
        frase: string | null
        admin: boolean
        fotoUrl: string | null
      }[]
    }>(`/api/conversas/${conv.id}/membros`)
      .then((r) => {
        if (!cancelled) setGrupoMembros(r)
      })
      .catch((e) => {
        if (!cancelled) {
          setGrupoMembros(null)
          setGrupoMembrosErro(e instanceof Error ? e.message : 'Falha ao carregar membros')
        }
      })
      .finally(() => {
        if (!cancelled) setGrupoMembrosBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [perfilOpen, conv?.id, conv?.isGrupo])

  useEffect(() => {
    setSel(null)
    setConv(null)
    setMensagens([])
    setHasMore(false)
    loadedFor.current = null
    setSelectMode(false)
    setSelected(new Set())
    setMenuId(null)
    setPopsing(null)
    loadLista().catch((e) => setErro(e.message))
    api<Atalho[]>('/api/atalhos').then(setAtalhos).catch(() => {})
    api<Atendente[]>('/api/atendentes').then(setAtendentes).catch(() => {})
    api<WaStatus>('/api/whatsapp').then(setWa).catch(() => {})

    const unsub = openEvents((name, data) => {
      if (name === 'inbox' || name === 'receipt') {
        loadLista().catch(() => {})
        const id = selRef.current
        if (id) openConv(id).catch(() => {})
        if (name === 'inbox') {
          const d = data as {
            dir?: string
            naoLidas?: number
            conversaId?: string
            nome?: string
            preview?: string
          }
          if (d.dir === 'in' && (d.naoLidas ?? 0) > 0) {
            const fromList = d.conversaId
              ? listaRef.current.find((c) => c.id === d.conversaId)
              : undefined
            playNotifBeep({
              conversaId: d.conversaId || null,
              title: d.nome || fromList?.nomeExibicao || fromList?.telefoneFmt || 'Nova mensagem',
              body: d.preview || 'Mensagem recebida',
            })
          }
        }
      }
      if (name === 'presence') {
        const d = data as { telefone?: string; composing?: boolean; online?: boolean }
        if (selRef.current && conv?.telefone === d.telefone) {
          setConv((c) =>
            c
              ? {
                  ...c,
                  composing: d.composing,
                  online: d.online,
                  statusTexto: d.composing ? 'digitando…' : d.online ? 'online' : c.statusTexto,
                }
              : c,
          )
        }
        loadLista().catch(() => {})
      }
      if (name === 'wa') loadWa().catch(() => {})
    })

    const ping = setInterval(() => {
      api('/api/presence/ping', { method: 'POST', body: '{}' }).catch(() => {})
    }, 45000)
    const poll = setInterval(() => {
      loadLista().catch(() => {})
      const id = selRef.current
      if (id && !selectModeRef.current) openConv(id).catch(() => {})
    }, 12000)

    return () => {
      unsub()
      clearInterval(ping)
      clearInterval(poll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aba])

  useEffect(() => {
    if (aba === 'comunidades') return
    const t = setTimeout(() => {
      loadLista().catch(() => {})
    }, 280)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busca, filtroTag, filtroModo, aba])

  const tailId = mensagens[mensagens.length - 1]?.id
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [tailId, sel])

  useEffect(() => {
    function close(e: MouseEvent) {
      const t = e.target as HTMLElement
      if (!t.closest('.item-menu') && !t.closest('.item-more')) setMenuId(null)
      if (!t.closest('.filter-pop') && !t.closest('[data-filter-btn]')) setFiltrosOpen(false)
      if (!t.closest('.room-menu') && !t.closest('[data-room-menu]')) setRoomMenuOpen(false)
      if (!t.closest('.list-settings-menu') && !t.closest('[data-list-menu]')) setListMenuOpen(false)
    }
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const prefs = loadUiPrefs()
      const inField =
        e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement

      // Enter no compose fica só no onKeyDown do textarea → form submit (evita double send)
      if (inField) return

      if (!prefs.atalhosTeclado) {
        if (e.altKey && e.key.length === 1) {
          const a = atalhos.find((x) => (x.tecla || '').toLowerCase() === e.key.toLowerCase())
          if (a && sel) {
            e.preventDefault()
            void enviar(a.id)
          }
        }
        return
      }

      if (e.key === 'Escape') {
        if (emojiOpen) {
          setEmojiOpen(false)
          return
        }
        if (lightbox) {
          setLightbox(null)
          return
        }
        if (perfilOpen) {
          setPerfilOpen(false)
          return
        }
        if (roomMenuOpen) {
          setRoomMenuOpen(false)
          return
        }
        if (sel) {
          setSel(null)
          setConv(null)
          setMensagens([])
        }
        return
      }

      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && aba !== 'comunidades') {
        e.preventDefault()
        const ids = listaExibida.map((c) => c.id)
        if (!ids.length) return
        const idx = sel ? ids.indexOf(sel) : -1
        const next =
          e.key === 'ArrowDown'
            ? ids[Math.min(ids.length - 1, Math.max(0, idx + 1))]
            : ids[Math.max(0, idx <= 0 ? 0 : idx - 1)]
        if (next) void openConv(next)
        return
      }

      if (e.altKey && e.key.length === 1) {
        const a = atalhos.find((x) => (x.tecla || '').toLowerCase() === e.key.toLowerCase())
        if (a && sel) {
          e.preventDefault()
          void enviar(a.id)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const pastas = useMemo(() => {
    const s = new Set(atalhos.map((a) => a.pasta || 'geral'))
    return ['todas', ...[...s].sort()]
  }, [atalhos])

  const atalhosVisiveis = useMemo(() => {
    const list =
      atalhoPasta === 'todas' ? atalhos : atalhos.filter((a) => (a.pasta || 'geral') === atalhoPasta)
    return list.slice(0, 16)
  }, [atalhos, atalhoPasta])

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function nomeDe(c: Conversa) {
    if (c.isWhatsAppOficial) return 'WhatsApp'
    return c.nomeExibicao || c.cliente.nome || c.telefoneFmt || c.telefone
  }

  function telefoneDe(c: Conversa) {
    if (c.isWhatsAppOficial) return 'Conta oficial do WhatsApp'
    return c.telefoneFmt || (c.isLid ? 'Aguardando número…' : c.telefone)
  }

  function statusDe(c: Conversa) {
    if (c.isWhatsAppOficial) return 'Conta oficial do WhatsApp'
    if (c.bloqueado || c.cliente.bloqueado) return 'bloqueado'
    if (c.composing) return 'digitando…'
    return c.statusTexto || (c.online ? 'online' : c.janela24hAberta ? 'visto recentemente' : 'offline')
  }

  function fotoDe(c: Conversa) {
    if (c.isWhatsAppOficial) return c.fotoUrl || '/whatsapp-oficial.svg'
    return c.fotoUrl || c.cliente.fotoUrl || null
  }

  function NomeComVerificado({ c }: { c: Conversa }) {
    const nome = nomeDe(c)
    if (!c.isWhatsAppOficial) return <>{nome}</>
    return (
      <span className="wa-oficial-nome">
        <IconVerifiedMeta />
        <span>{nome}</span>
      </span>
    )
  }

  function abrirPopsing(c: Conversa, mode: 'salvar' | 'renomear') {
    setMenuId(null)
    setPerfilOpen(false)
    setPopsing({
      conversaId: c.id,
      mode,
      nome: c.cliente.nome || c.nomeExibicao || '',
      empresaNome: c.empresaNome || c.cliente.empresaNome || '',
      telefone: c.isLid ? '' : c.telefone,
      tipoContato: c.tipoContato || c.cliente.tipoContato || 'humano',
      isLid: Boolean(c.isLid),
    })
  }

  async function sairDoGrupo() {
    if (!conv?.isGrupo) return
    if (!window.confirm('Sair deste grupo no WhatsApp? Ele some da Inbox.')) return
    setGrupoBusy(true)
    setErro('')
    try {
      await api(`/api/conversas/${conv.id}/sair-grupo`, { method: 'POST', body: '{}' })
      setPerfilOpen(false)
      setSel(null)
      setConv(null)
      setMensagens([])
      setMsg('Você saiu do grupo.')
      await loadLista()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao sair do grupo')
    } finally {
      setGrupoBusy(false)
    }
  }

  async function apagarGrupo() {
    if (!conv?.isGrupo) return
    if (
      !window.confirm(
        'Apagar este grupo do painel e sair no WhatsApp? Mensagens locais serão removidas.',
      )
    ) {
      return
    }
    setGrupoBusy(true)
    setErro('')
    try {
      await api(`/api/conversas/${conv.id}/apagar-grupo`, { method: 'POST', body: '{}' })
      setPerfilOpen(false)
      setSel(null)
      setConv(null)
      setMensagens([])
      setMsg('Grupo apagado.')
      await loadLista()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao apagar grupo')
    } finally {
      setGrupoBusy(false)
    }
  }

  async function limparConversaMsgs() {
    if (!conv) return
    if (
      loadUiPrefs().confirmLimpar &&
      !window.confirm('Limpar todas as mensagens desta conversa no painel? (não apaga no WhatsApp do celular)')
    ) {
      return
    }
    setLimparBusy(true)
    try {
      await api(`/api/conversas/${conv.id}/limpar`, { method: 'POST', body: '{}' })
      setMensagens([])
      setMsg('Conversa limpa no painel.')
      setPerfilOpen(false)
      await loadLista()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao limpar')
    } finally {
      setLimparBusy(false)
    }
  }

  function abrirNovoContato() {
    setMenuId(null)
    setPopsing({
      conversaId: null,
      mode: 'novo',
      nome: '',
      empresaNome: '',
      telefone: '',
      tipoContato: 'humano',
      isLid: false,
    })
  }

  async function salvarPopsing() {
    if (!popsing) return
    setPopsingBusy(true)
    setErro('')
    try {
      if (popsing.mode === 'novo') {
        const res = await api<{ conversa: Conversa | null }>('/api/contatos', {
          method: 'POST',
          body: JSON.stringify({
            nome: popsing.nome,
            empresaNome: popsing.empresaNome,
            tipoContato: popsing.tipoContato,
            telefone: popsing.telefone,
          }),
        })
        setPopsing(null)
        setMsg('Contato adicionado.')
        await loadLista()
        if (res.conversa?.id) await openConv(res.conversa.id).catch(() => {})
        return
      }
      if (!popsing.conversaId) throw new Error('Conversa inválida')
      const res = await api<{ conversa: Conversa | null }>(`/api/conversas/${popsing.conversaId}/contato`, {
        method: 'POST',
        body: JSON.stringify({
          nome: popsing.nome,
          empresaNome: popsing.empresaNome,
          tipoContato: popsing.tipoContato,
          telefone: popsing.telefone || undefined,
        }),
      })
      setPopsing(null)
      setMsg(popsing.mode === 'renomear' ? 'Contato atualizado.' : 'Contato salvo.')
      await loadLista()
      const nextId = res.conversa?.id || popsing.conversaId
      await openConv(nextId).catch(() => {})
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao salvar contato')
    } finally {
      setPopsingBusy(false)
    }
  }

  async function recarregar() {
    setRefreshing(true)
    setErro('')
    setMsg('Sincronizando conversas do WhatsApp…')
    try {
      const r = await api<{
        ok: boolean
        restored: number
        chats: number
        messages: number
        needsRescan?: boolean
      }>('/api/conversas/recarregar', { method: 'POST' })
      await loadLista()
      if (selRef.current) await openConv(selRef.current).catch(() => {})
      // needsRescan = WA não reenvia histórico nesta sessão. NÃO derruba a ligação / NÃO abre QR.
      if (r.needsRescan) {
        const parts = [
          r.restored ? `${r.restored} reaberta(s)` : '',
          r.chats ? `${r.chats} chat(s)` : '',
          r.messages ? `${r.messages} msg(s)` : '',
        ].filter(Boolean)
        setMsg(
          parts.length
            ? `Lista atualizada · ${parts.join(' · ')}. Histórico antigo só volta com novo QR (botão QR) — conexão mantida.`
            : 'Lista atualizada. Histórico antigo só volta com novo QR (botão QR) — conexão mantida.',
        )
        return
      }
      const parts = [
        r.chats ? `${r.chats} chat(s)` : '',
        r.messages ? `${r.messages} msg(s)` : '',
        r.restored ? `${r.restored} reaberta(s)` : '',
      ].filter(Boolean)
      setMsg(parts.length ? `WhatsApp sincronizado · ${parts.join(' · ')}` : 'Lista atualizada.')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao sincronizar WhatsApp')
      setMsg('')
    } finally {
      setRefreshing(false)
    }
  }

  async function loadWa() {
    const data = await api<WaStatus>('/api/whatsapp')
    setWa(data)
    return data
  }

  async function abrirQrPopup() {
    setQrOpen(true)
    setWaErro('')
    try {
      const link = await loadWa()
      // Se caiu no restart da API, tenta retomar credenciais em disco (sem apagar sessão)
      if (link && link.status !== 'open' && link.status !== 'qr' && link.status !== 'connecting') {
        await waConectar(false)
      }
    } catch (e) {
      setWaErro(e instanceof Error ? e.message : 'Falha ao carregar status')
    }
  }

  async function waConectar(force: boolean) {
    setWaBusy(true)
    setWaErro('')
    // limpa erro velho na hora — senão "Connection Terminated" parece travar o modal
    setWa((cur) => (cur ? { ...cur, lastError: null, status: 'connecting', qrDataUrl: null } : cur))
    try {
      const link = await api<WaStatus>('/api/whatsapp/conectar', {
        method: 'POST',
        body: JSON.stringify({ force }),
      })
      setWa(link)
      if (link.status === 'qr' && link.qrDataUrl) setMsg('QR pronto — escaneie no celular.')
      else if (link.status === 'open') setMsg('WhatsApp conectado.')
      else if (link.status === 'close' || link.lastError) {
        setWaErro(link.lastError || 'Ainda desconectado. Tente Reiniciar para gerar QR novo.')
      }
      await loadWa()
    } catch (e) {
      setWaErro(e instanceof Error ? e.message : 'Falha ao conectar')
    } finally {
      setWaBusy(false)
    }
  }

  useEffect(() => {
    if (!qrOpen) return
    const t = setInterval(() => {
      loadWa().catch(() => {})
    }, 2500)
    return () => clearInterval(t)
  }, [qrOpen])

  function toggleManterLigacao(v: boolean) {
    setManterLigacao(v)
    localStorage.setItem(KEEP_LINK_KEY, v ? '1' : '0')
  }

  async function assumirSePreciso() {
    if (!sel || !conv) return
    if (!conv.atendimentoHumano || !conv.atendenteId) {
      await api(`/api/conversas/${sel}/assumir`, { method: 'POST', body: '{}' })
    }
  }

  async function assumirConversa(id: string) {
    setMenuId(null)
    setRoomMenuOpen(false)
    try {
      const updated = await api<Conversa>(`/api/conversas/${id}/assumir`, { method: 'POST', body: '{}' })
      setLista((prev) => prev.map((c) => (c.id === id ? { ...c, ...updated, naoLidas: c.naoLidas } : c)))
      if (selRef.current === id) {
        setConv((cur) => (cur ? { ...cur, ...updated } : cur))
      } else {
        await openConv(id).catch(() => {})
      }
      void loadLista().catch(() => {})
      setMsg('Conversa assumida.')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao assumir')
    }
  }

  function cancelarEncerrar(id: string) {
    const t = pendingTimers.current[id]
    if (t) clearTimeout(t)
    delete pendingTimers.current[id]
    setPendingRemove((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  function agendarEncerrar(c: Conversa) {
    const id = c.id
    if (pendingTimers.current[id]) clearTimeout(pendingTimers.current[id])
    setMenuId(null)
    setPendingRemove((prev) => ({
      ...prev,
      [id]: { conversa: c, endsAt: Date.now() + 10_000 },
    }))
    if (selRef.current === id) {
      setSel(null)
      setConv(null)
      setMensagens([])
    }
    pendingTimers.current[id] = setTimeout(() => {
      void (async () => {
        try {
          await api(`/api/conversas/${id}/encerrar`, { method: 'POST', body: '{}' })
        } catch (e) {
          setErro(e instanceof Error ? e.message : 'Falha ao encerrar')
          cancelarEncerrar(id)
          return
        }
        delete pendingTimers.current[id]
        setPendingRemove((prev) => {
          const next = { ...prev }
          delete next[id]
          return next
        })
        await loadLista().catch(() => {})
      })()
    }, 10_000)
  }

  function encerrarUma(id: string) {
    const c = lista.find((x) => x.id === id) || pendingRemove[id]?.conversa
    if (!c) return
    if (loadUiPrefs().confirmEncerrar && !window.confirm(`Encerrar conversa com ${c.nomeExibicao || c.telefoneFmt || c.telefone}?`)) {
      return
    }
    agendarEncerrar(c)
  }

  function finalizar() {
    if (!sel || !conv) return
    if (
      loadUiPrefs().confirmEncerrar &&
      !window.confirm(`Encerrar conversa com ${conv.nomeExibicao || conv.telefoneFmt || conv.telefone}?`)
    ) {
      return
    }
    agendarEncerrar(conv)
  }

  function encerrarSelecionadas() {
    if (!selected.size) return
    if (
      loadUiPrefs().confirmEncerrar &&
      !window.confirm(`Encerrar ${selected.size} conversa(s) selecionada(s)?`)
    ) {
      return
    }
    const ids = [...selected]
    for (const id of ids) {
      const c = lista.find((x) => x.id === id)
      if (c) agendarEncerrar(c)
    }
    setSelected(new Set())
    setSelectMode(false)
  }

  useEffect(() => {
    const ids = Object.keys(pendingRemove)
    if (!ids.length) return
    const t = setInterval(() => setNowTick(Date.now()), 250)
    return () => clearInterval(t)
  }, [pendingRemove])

  useEffect(() => {
    return () => {
      for (const t of Object.values(pendingTimers.current)) clearTimeout(t)
    }
  }, [])

  const listaExibida = useMemo(() => {
    const map = new Map(lista.map((c) => [c.id, c]))
    for (const [id, p] of Object.entries(pendingRemove)) {
      if (!map.has(id)) map.set(id, p.conversa)
    }
    let rows = [...map.values()]

    // “Esconder antigas” = some histórico; ficam só filas (espera / atendimento / fora de hora)
    if (uiPrefs.esconderConversasAntigas) {
      rows = rows.filter((c) => {
        if (c.fixada) return true
        if (c.isCanal || c.isGrupo || c.isWhatsAppOficial) return false
        return bucketInbox(c) !== 'historico'
      })
    }

    return sortInboxRows(rows)
  }, [lista, pendingRemove, uiPrefs.esconderConversasAntigas])

  const filasAtendente = useMemo(() => {
    if (!uiPrefs.modoAtendente || aba !== 'conversas') return null
    const groups: Record<InboxBucket, Conversa[]> = {
      em_espera: [],
      em_atendimento: [],
      fora_hora: [],
      historico: [],
    }
    for (const c of listaExibida) {
      if (c.isCanal || c.isGrupo || c.isWhatsAppOficial) {
        groups.historico.push(c)
        continue
      }
      groups[bucketInbox(c)].push(c)
    }
    if (uiPrefs.esconderConversasAntigas) groups.historico = []
    return groups
  }, [listaExibida, uiPrefs.modoAtendente, uiPrefs.esconderConversasAntigas, aba])

  async function toggleFixar(c: Conversa) {
    setMenuId(null)
    setRoomMenuOpen(false)
    try {
      const res = await api<{ conversa: Conversa }>(`/api/conversas/${c.id}/fixar`, {
        method: 'POST',
        body: JSON.stringify({ fixada: !c.fixada }),
      })
      const next = res.conversa
      setLista((prev) => prev.map((x) => (x.id === c.id ? { ...x, fixada: next.fixada } : x)))
      if (conv?.id === c.id) setConv((cur) => (cur ? { ...cur, fixada: next.fixada } : cur))
      setMsg(next.fixada ? 'Conversa fixada.' : 'Conversa desafixada.')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao fixar')
    }
  }

  async function toggleBloqueio(c: Conversa) {
    setMenuId(null)
    const bloqueado = c.bloqueado || c.cliente.bloqueado
    await api(`/api/conversas/${c.id}/${bloqueado ? 'desbloquear' : 'bloquear'}`, {
      method: 'POST',
      body: '{}',
    })
    setMsg(bloqueado ? 'Contato desbloqueado.' : 'Contato bloqueado.')
    if (sel === c.id) await openConv(c.id)
    await loadLista()
  }

  function insertEmoji(emoji: string) {
    const ta = composeTaRef.current
    const start = ta?.selectionStart ?? texto.length
    const end = ta?.selectionEnd ?? texto.length
    const next = `${texto.slice(0, start)}${emoji}${texto.slice(end)}`
    setTexto(next)
    setEmojiRecent(pushRecentEmoji(emoji))
    requestAnimationFrame(() => {
      if (!ta) return
      ta.focus()
      const pos = start + emoji.length
      ta.setSelectionRange(pos, pos)
    })
  }

  async function enviar(atalhoId?: string) {
    if (!sel) return
    if (sendingRef.current) return
    if (!atalhoId && !texto.trim()) return
    sendingRef.current = true
    setErro('')
    setEmojiOpen(false)
    try {
      await assumirSePreciso()
      const res = await api<{ blocked24h?: boolean; message: string }>(`/api/conversas/${sel}/responder`, {
        method: 'POST',
        body: JSON.stringify(atalhoId ? { atalhoId } : { texto }),
      })
      setTexto('')
      if (res.blocked24h) setErro(res.message)
      else setMsg(res.message)
      await openConv(sel)
      await loadLista()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao enviar')
    } finally {
      sendingRef.current = false
    }
  }

  async function enviarMidia(file: File) {
    if (!sel) return
    setErro('')
    try {
      await assumirSePreciso()
      const buf = await file.arrayBuffer()
      const bytes = new Uint8Array(buf)
      let binary = ''
      const chunk = 0x8000
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
      }
      const b64 = btoa(binary)
      await api(`/api/conversas/${sel}/midia`, {
        method: 'POST',
        body: JSON.stringify({
          nome: file.name,
          mime: file.type || 'application/octet-stream',
          dataBase64: b64,
          caption: texto.trim() || undefined,
        }),
      })
      setTexto('')
      setMsg('Mídia enviada.')
      await openConv(sel)
      await loadLista()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha na mídia')
    }
  }

  async function toggleTag(tag: string) {
    if (!conv || !sel) return
    const cur = new Set(conv.tags || [])
    if (cur.has(tag)) cur.delete(tag)
    else cur.add(tag)
    const updated = await api<Conversa>(`/api/conversas/${sel}/tags`, {
      method: 'PUT',
      body: JSON.stringify({ tags: [...cur] }),
    })
    setConv(updated)
    await loadLista()
  }

  async function transferir(atendenteId: string | null) {
    if (!sel) return
    if (loadUiPrefs().confirmTransferir) {
      const quem = atendenteId
        ? atendentes.find((a) => a.id === atendenteId)?.nome || 'atendente'
        : 'a fila'
      if (!window.confirm(`Transferir conversa para ${quem}?`)) return
    }
    const updated = await api<Conversa>(`/api/conversas/${sel}/transferir`, {
      method: 'POST',
      body: JSON.stringify({ atendenteId }),
    })
    setConv(updated)
    setMsg(atendenteId ? 'Transferido.' : 'Voltou para a fila.')
    await loadLista()
  }

  async function salvarNota() {
    if (!sel || !notaTxt.trim()) return
    const n = await api<Nota>(`/api/conversas/${sel}/notas`, {
      method: 'POST',
      body: JSON.stringify({ texto: notaTxt }),
    })
    setNotas((prev) => [...prev, n])
    setNotaTxt('')
  }

  function Avatar({ c, size }: { c: Conversa; size?: 'sm' }) {
    const st = statusDe(c)
    return (
      <ChatAvatar
        foto={fotoDe(c)}
        nome={nomeDe(c)}
        online={st === 'online' || st === 'digitando…'}
        size={size}
      />
    )
  }

  function renderConversaRow(c: Conversa) {
    const removing = pendingRemove[c.id]
    const secsLeft = removing ? Math.max(1, Math.ceil((removing.endsAt - nowTick) / 1000)) : 0
    const preview = c.isWhatsAppOficial
      ? 'Conta oficial do WhatsApp'
      : c.ultimaPreview || telefoneDe(c)
    const hora = c.isWhatsAppOficial
      ? ''
      : c.ultimaPreviewAt
        ? new Date(c.ultimaPreviewAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
        : ''
    const unread = (c.naoLidas ?? 0) > 0
    return (
      <div
        key={c.id}
        className={`appchat-item-wrap ${selectMode ? 'selecting' : ''} ${sel === c.id ? 'active' : ''} ${unread ? 'unread' : ''} ${c.fixada ? 'pinned' : ''} ${selected.has(c.id) ? 'picked' : ''} ${removing ? 'removing' : ''} ${c.isWhatsAppOficial ? 'wa-oficial' : ''}`}
      >
        {selectMode && !removing && (
          <label className="item-check" onClick={(e) => e.stopPropagation()}>
            <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggleSelect(c.id)} />
          </label>
        )}
        <button
          type="button"
          className="appchat-item"
          onClick={() => {
            if (!removing) openConv(c.id).catch(() => {})
          }}
          disabled={Boolean(removing)}
        >
          {c.isCanal || aba === 'atualizacoes' ? (
            <PeerAvatar foto={fotoDe(c)} className="canal-ava" fallback={<IconCanal />} />
          ) : c.isGrupo ? (
            <PeerAvatar foto={fotoDe(c)} className="grupo-ava" fallback={<IconGrupo />} />
          ) : (
            <Avatar c={c} />
          )}
          <div className="item-body">
            <div className="item-top">
              <strong>
                {c.fixada ? (
                  <span className="item-pin" title="Fixada" aria-hidden="true">
                    <IconPin size={12} />
                  </span>
                ) : null}
                <NomeComVerificado c={c} />
              </strong>
              {hora && <span className="item-time">{hora}</span>}
              {unread && !removing && <span className="unread-badge">{c.naoLidas}</span>}
            </div>
            {removing ? (
              <div className="sub remove-hint">Encerrando em {secsLeft}s…</div>
            ) : (
              <div className="preview-line">
                {!c.isWhatsAppOficial && c.ultimaPreviewDir === 'out' && (
                  <span className={tickClass(c.ultimaPreviewStatus)} title={tickTitle(c.ultimaPreviewStatus)}>
                    {ticks(c.ultimaPreviewStatus)}
                  </span>
                )}
                <span className="preview-txt">
                  {!c.isWhatsAppOficial && c.atendenteNome ? `${c.atendenteNome}: ` : ''}
                  {preview}
                </span>
              </div>
            )}
          </div>
        </button>
        {removing ? (
          <button
            type="button"
            className="item-undo"
            aria-label="Cancelar"
            onClick={(e) => {
              e.stopPropagation()
              cancelarEncerrar(c.id)
            }}
          >
            ×
          </button>
        ) : (
          <>
            <button
              type="button"
              className="item-more"
              aria-label="Mais opções"
              onClick={(e) => {
                e.stopPropagation()
                setMenuId(menuId === c.id ? null : c.id)
              }}
            >
              <IconMore />
            </button>
            {menuId === c.id && (
              <div className="item-menu" role="menu">
                {precisaAssumir(c) && (
                  <button type="button" onClick={() => void assumirConversa(c.id)}>
                    Assumir conversa
                  </button>
                )}
                <button type="button" className="item-menu-pin" onClick={() => void toggleFixar(c)}>
                  <IconPin size={15} />
                  {c.fixada ? 'Desafixar' : 'Fixar'}
                </button>
                <button type="button" onClick={() => encerrarUma(c.id)}>
                  Encerrar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectMode(true)
                    setSelected(new Set([c.id]))
                    setMenuId(null)
                  }}
                >
                  Selecionar
                </button>
                <button
                  type="button"
                  onClick={() => abrirPopsing(c, c.salvo || c.cliente.salvo ? 'renomear' : 'salvar')}
                >
                  {c.salvo || c.cliente.salvo ? 'Renomear' : 'Salvar contato'}
                </button>
                <button type="button" onClick={() => toggleBloqueio(c).catch((e) => setErro(e.message))}>
                  {c.bloqueado || c.cliente.bloqueado ? 'Desbloquear' : 'Bloquear'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    )
  }

  let lastDay = ''

  return (
    <div className={`appchat density-${density} ${conv ? 'has-room' : ''}`}>
      <aside className="appchat-list">
        <div className="appchat-list-head">
          <div className="inbox-title-row">
            <EditableStoreTitle field="inboxTitulo" defaultLabel="Inbox" className="inbox-title" />
          </div>
          <div className="list-head-row">
            {aba !== 'conversas' && (
              <p className="inbox-aba-hint">
                {aba === 'atualizacoes'
                  ? 'Canais e packs que você acompanha'
                  : 'Comunidades do WhatsApp conectado'}
              </p>
            )}
            {selectMode ? (
              <div className="select-actions">
                <button type="button" className="btn-ghost" onClick={() => { setSelectMode(false); setSelected(new Set()) }}>
                  Cancelar
                </button>
                <button type="button" className="btn-finalizar" disabled={!selected.size} onClick={() => encerrarSelecionadas()}>
                  Finalizar ({selected.size})
                </button>
              </div>
            ) : (
              <div className="head-icons" role="toolbar" aria-label="Ações da inbox">
                <button type="button" className="head-icon-btn" title="Recarregar" aria-label="Recarregar" disabled={refreshing} onClick={() => recarregar()}>
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path fill="currentColor" d="M17.65 6.35A7.95 7.95 0 0 0 12 4V1L7 6l5 5V7c2.76 0 5 2.24 5 5a5 5 0 0 1-8.66 3.54l-1.42 1.42A7 7 0 0 0 19 12c0-1.93-.78-3.68-2.05-4.95zM6 12a5 5 0 0 1 8.66-3.54l1.42-1.42A7 7 0 0 0 5 12c0 1.93.78 3.68 2.05 4.95A7.95 7.95 0 0 0 12 20v3l5-5-5-5v3a5 5 0 0 1-6-4z" />
                  </svg>
                </button>
                <button type="button" className="head-icon-btn" title="QR WhatsApp" aria-label="QR WhatsApp" onClick={() => abrirQrPopup()}>
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path fill="currentColor" d="M3 3h8v8H3V3zm2 2v4h4V5H5zm8-2h8v8h-8V3zm2 2v4h4V5h-4zM3 13h8v8H3v-8zm2 2v4h4v-4H5zm13-2h-3v2h2v2h-2v2h2v-2h2v-2h-2v-2zm0 6h2v2h-2v-2zm-3 0h2v2h-2v-2z" />
                  </svg>
                </button>
                {aba === 'conversas' && (
                  <>
                    <button
                      ref={filterBtnRef}
                      type="button"
                      data-filter-btn
                      className={`head-icon-btn ${filtrosOpen || filtroModo !== 'todos' || filtroTag ? 'active' : ''}`}
                      title="Filtros"
                      aria-label="Filtros"
                      aria-expanded={filtrosOpen}
                      onClick={(e) => {
                        e.stopPropagation()
                        setFiltrosOpen((v) => !v)
                      }}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                        <path fill="currentColor" d="M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z" />
                      </svg>
                      {(filtroModo !== 'todos' || filtroTag) && <span className="head-icon-dot" />}
                    </button>
                    {filtrosOpen && (
                      <div className="filter-pop" id="inbox-filter-row" onClick={(e) => e.stopPropagation()}>
                        <label>
                          Situação
                          <select value={filtroModo} onChange={(e) => setFiltroModo(e.target.value as typeof filtroModo)}>
                            <option value="todos">Todos</option>
                            <option value="humano">Humano</option>
                            <option value="bot">Bot</option>
                            <option value="naoLidas">Não lidas</option>
                          </select>
                        </label>
                        <label>
                          Etiqueta
                          <select value={filtroTag} onChange={(e) => setFiltroTag(e.target.value)}>
                            <option value="">Qualquer</option>
                            {TAG_PRESETS.map((t) => (
                              <option key={t} value={t}>{t}</option>
                            ))}
                          </select>
                        </label>
                        {(filtroModo !== 'todos' || filtroTag) && (
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => {
                              setFiltroModo('todos')
                              setFiltroTag('')
                            }}
                          >
                            Limpar filtros
                          </button>
                        )}
                      </div>
                    )}
                    <button type="button" className="head-icon-btn" title="Novo contato" aria-label="Novo contato" onClick={() => abrirNovoContato()}>
                      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                        <path fill="currentColor" d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
                      </svg>
                    </button>
                  </>
                )}
                <div className="list-settings-wrap">
                  <button
                    type="button"
                    data-list-menu
                    className={`head-icon-btn ${listMenuOpen ? 'active' : ''}`}
                    title="Configurações das conversas"
                    aria-label="Configurações das conversas"
                    aria-expanded={listMenuOpen}
                    onClick={(e) => {
                      e.stopPropagation()
                      setFiltrosOpen(false)
                      setListMenuOpen((v) => !v)
                    }}
                  >
                    <IconMore />
                  </button>
                  {listMenuOpen && (
                    <div className="list-settings-menu" role="menu" onClick={(e) => e.stopPropagation()}>
                      <label className="list-settings-row">
                        <span>
                          <strong>Esconder conversas antigas</strong>
                          <small className="muted">Oculta o histórico; ficam só as filas</small>
                        </span>
                        <label className="switch" title="Esconder conversas antigas">
                          <input
                            type="checkbox"
                            checked={uiPrefs.esconderConversasAntigas}
                            onChange={(e) =>
                              patchConvPrefs({ esconderConversasAntigas: e.target.checked })
                            }
                          />
                          <span />
                        </label>
                      </label>
                      <label className="list-settings-row">
                        <span>
                          <strong>Modo atendente</strong>
                          <small className="muted">Separa Em espera, Em atendimento e Fora de hora</small>
                        </span>
                        <label className="switch" title="Modo atendente">
                          <input
                            type="checkbox"
                            checked={uiPrefs.modoAtendente}
                            onChange={(e) => patchConvPrefs({ modoAtendente: e.target.checked })}
                          />
                          <span />
                        </label>
                      </label>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
          {aba !== 'comunidades' && (
            <div className="inbox-search-wrap">
              <span className="search-ico"><IconSearch /></span>
              <input
                className="inbox-search"
                placeholder={aba === 'atualizacoes' ? 'Buscar canais' : 'Buscar conversas'}
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                aria-label={aba === 'atualizacoes' ? 'Buscar canais' : 'Buscar conversas'}
              />
            </div>
          )}
          <nav className="inbox-page-tabs" role="tablist" aria-label="Páginas da inbox">
            <button
              type="button"
              role="tab"
              className={`inbox-page-tab ${aba === 'conversas' ? 'on' : ''}`}
              aria-selected={aba === 'conversas'}
              onClick={() => setAba('conversas')}
            >
              <IconAbaConversas />
              <span>Conversas</span>
            </button>
            <button
              type="button"
              role="tab"
              className={`inbox-page-tab ${aba === 'atualizacoes' ? 'on' : ''}`}
              aria-selected={aba === 'atualizacoes'}
              onClick={() => setAba('atualizacoes')}
            >
              <IconAbaAtualizacoes />
              <span>Atualizações</span>
            </button>
            <button
              type="button"
              role="tab"
              className={`inbox-page-tab ${aba === 'comunidades' ? 'on' : ''}`}
              aria-selected={aba === 'comunidades'}
              onClick={() => setAba('comunidades')}
            >
              <IconAbaComunidades />
              <span>Comunidades</span>
            </button>
          </nav>
        </div>

        <div className="appchat-scroll">
          {aba === 'comunidades' ? (
            <>
              <button
                type="button"
                className="comunidade-create"
                onClick={() =>
                  window.open('https://faq.whatsapp.com/495856382285115/?locale=pt_BR', '_blank', 'noreferrer')
                }
              >
                <span className="comunidade-create-ico" aria-hidden="true">+</span>
                <span>
                  <strong>Nova comunidade</strong>
                  <small>Crie pelo app WhatsApp no celular</small>
                </span>
              </button>
              {loadingLista && comunidades.length === 0 && (
                <div className="skel-list" aria-hidden="true">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="skel-item">
                      <div className="skel circle" />
                      <div className="skel-lines">
                        <div className="skel line w70" />
                        <div className="skel line w40" />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {!loadingLista && !comunidadesOk && comunidades.length === 0 && (
                <div className="appchat-list-empty">
                  <strong style={{ display: 'block', color: 'var(--ink)', marginBottom: '0.25rem' }}>
                    WhatsApp desconectado
                  </strong>
                  Conecte o QR para ver as comunidades desta conta.
                </div>
              )}
              {!loadingLista && !comunidadesOk && comunidadesCache && comunidades.length > 0 && (
                <div className="comunidade-stale" role="status">
                  Lista em cache — reconecte o WhatsApp para atualizar.
                </div>
              )}
              {!loadingLista && comunidadesOk && comunidades.length === 0 && (
                <div className="appchat-list-empty">
                  <strong style={{ display: 'block', color: 'var(--ink)', marginBottom: '0.25rem' }}>
                    Nenhuma comunidade
                  </strong>
                  Esta conta ainda não participa de comunidades no WhatsApp.
                </div>
              )}
              {comunidades.map((g) => (
                <div key={g.id} className="appchat-item-wrap comunidade-item">
                  <div className="appchat-item comunidade-row">
                    <PeerAvatar
                      foto={g.fotoUrl || null}
                      className="comunidade-ava"
                      fallback={<IconAbaComunidades />}
                    />
                    <div className="item-body">
                      <div className="item-top">
                        <strong>{g.nome}</strong>
                      </div>
                      <div className="item-preview">
                        <span className="preview-txt">
                          {g.participantes > 0
                            ? `${g.participantes} participante${g.participantes === 1 ? '' : 's'}`
                            : 'Comunidade'}
                          {g.anuncios ? ' · Anúncios' : ''}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </>
          ) : (
            <>
          {loadingLista && listaExibida.length === 0 && (
            <div className="skel-list" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="skel-item">
                  <div className="skel circle" />
                  <div className="skel-lines">
                    <div className="skel line w70" />
                    <div className="skel line w40" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {!loadingLista && listaExibida.length === 0 && !filasAtendente && (
            <div className="appchat-list-empty">
              <strong style={{ display: 'block', color: 'var(--ink)', marginBottom: '0.25rem' }}>
                {aba === 'atualizacoes' ? 'Sem canais' : 'Fila vazia'}
              </strong>
              {aba === 'atualizacoes'
                ? 'Nenhum canal ou pack de figurinhas sincronizado ainda.'
                : 'Nenhuma conversa nesta fila no momento.'}
            </div>
          )}
          {filasAtendente
            ? (
              <>
                {INBOX_SECOES.map((sec) => {
                  const rows = filasAtendente[sec.id]
                  return (
                    <div key={sec.id} className="inbox-sec">
                      <div className="inbox-sec-head" role="heading" aria-level={3}>
                        {sec.label}
                        <span className="inbox-sec-count">{rows.length}</span>
                      </div>
                      {rows.length === 0 ? (
                        <div className="inbox-sec-empty">Nenhuma</div>
                      ) : (
                        rows.map((c) => renderConversaRow(c))
                      )}
                    </div>
                  )
                })}
                {!uiPrefs.esconderConversasAntigas && (
                  <div className="inbox-sec">
                    <div className="inbox-sec-head" role="heading" aria-level={3}>
                      Histórico
                      <span className="inbox-sec-count">{filasAtendente.historico.length}</span>
                    </div>
                    {filasAtendente.historico.length === 0 ? (
                      <div className="inbox-sec-empty">Nenhuma</div>
                    ) : (
                      filasAtendente.historico.map((c) => renderConversaRow(c))
                    )}
                  </div>
                )}
              </>
            )
            : listaExibida.map((c) => renderConversaRow(c))}
            </>
          )}
        </div>
      </aside>

      <section className="appchat-room">
        {!conv ? (
          <div className="appchat-empty">
            <div className="empty-card">
              <div className="empty-mark" aria-hidden="true">
                <svg viewBox="0 0 32 32" width="30" height="30">
                  <path
                    fill="currentColor"
                    d="M16 4C8.3 4 2 9.7 2 16.8c0 4.3 2.2 8.1 5.6 10.5L5 28l5.4-2.7c1.7.6 3.6.9 5.6.9 7.7 0 14-5.7 14-12.8S23.7 4 16 4z"
                  />
                  <path
                    fill="none"
                    stroke="#fff"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M11.2 16.4l3.1 3.1 6.5-7"
                  />
                </svg>
              </div>
              <h2>AtendeZap</h2>
              <p className="muted">
                {aba === 'atualizacoes'
                  ? 'Abra um canal à esquerda para acompanhar as atualizações.'
                  : aba === 'comunidades'
                    ? 'Comunidades são gerenciadas no WhatsApp. Use Nova comunidade para começar no celular.'
                    : 'Escolha uma conversa à esquerda, ou inicie um atendimento novo.'}
              </p>
              <div className="empty-actions">
                {aba === 'conversas' && (
                  <button type="button" className="btn" onClick={() => abrirNovoContato()}>Iniciar atendimento</button>
                )}
                <button type="button" className="btn secondary" onClick={() => abrirQrPopup()}>Conexão WhatsApp</button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="appchat-room-head">
              <div className="who">
                <button type="button" className="btn-ghost back-mobile" aria-label="Voltar à lista" onClick={() => { setSel(null); setConv(null); setMensagens([]); setPerfilOpen(false) }}>←</button>
                <button
                  type="button"
                  className="who-hit"
                  onClick={() => setPerfilOpen(true)}
                  title="Ver perfil"
                >
                  {conv.isCanal ? (
                    <PeerAvatar
                      foto={fotoDe(conv)}
                      className="canal-ava"
                      fallback={<IconCanal />}
                    />
                  ) : conv.isGrupo ? (
                    <PeerAvatar
                      foto={fotoDe(conv)}
                      className="grupo-ava"
                      fallback={<IconGrupo />}
                    />
                  ) : (
                    <Avatar c={conv} />
                  )}
                  <div style={{ minWidth: 0, textAlign: 'left' }}>
                    <strong><NomeComVerificado c={conv} /></strong>
                    <div className={`presenca-head ${statusDe(conv) === 'online' || statusDe(conv) === 'digitando…' ? 'on' : ''}`}>
                      {conv.isWhatsAppOficial
                        ? 'Conta oficial do WhatsApp'
                        : conv.isCanal
                          ? 'Canal · só leitura'
                          : conv.isGrupo
                            ? 'Grupo'
                            : statusDe(conv)}
                    </div>
                  </div>
                </button>
              </div>
              <div className="room-actions">
                <button type="button" className="btn-ghost hide-sm" onClick={() => setShowNotas((v) => !v)}>
                  Notas{notas.length ? ` (${notas.length})` : ''}
                </button>
                <div className="room-menu-wrap">
                  <button
                    type="button"
                    className="head-icon-btn"
                    data-room-menu
                    title="Mais"
                    aria-label="Mais ações"
                    aria-expanded={roomMenuOpen}
                    onClick={(e) => {
                      e.stopPropagation()
                      setRoomMenuOpen((v) => !v)
                    }}
                  >
                    <IconMore />
                  </button>
                  {roomMenuOpen && (
                    <div className="room-menu" onClick={(e) => e.stopPropagation()}>
                      <div className="xfer-block">
                        <div className="xfer-label">Transferir para</div>
                        <div className="xfer-avatars">
                          <button
                            type="button"
                            className={`xfer-ava ${!conv.atendenteId ? 'active' : ''}`}
                            title="Fila (sem dono)"
                            onClick={() => {
                              transferir(null).catch((err) => setErro(err.message))
                              setRoomMenuOpen(false)
                            }}
                          >
                            <span className="nav-avatar">∅</span>
                            <span>Fila</span>
                          </button>
                          {atendentes.map((a) => (
                            <button
                              key={a.id}
                              type="button"
                              className={`xfer-ava ${conv.atendenteId === a.id ? 'active' : ''}`}
                              title={`${a.nome}${a.online ? ' · online' : ''}`}
                              onClick={() => {
                                transferir(a.id).catch((err) => setErro(err.message))
                                setRoomMenuOpen(false)
                              }}
                            >
                              <UserAvatar
                                userId={a.id}
                                nome={a.nome}
                                fotoUrl={a.fotoUrl}
                                hasFoto={Boolean(a.hasFoto || a.fotoUrl)}
                              />
                              <span>{a.nome.split(/\s+/)[0]}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                      <div style={{ padding: '0.35rem 0.9rem', fontSize: '0.75rem', color: 'var(--muted)' }}>Etiquetas</div>
                      {TAG_PRESETS.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => toggleTag(t).catch((e) => setErro(e.message))}
                        >
                          {(conv.tags || []).includes(t) ? '✓ ' : ''}{t}
                        </button>
                      ))}
                      <button type="button" className="item-menu-pin" onClick={() => void toggleFixar(conv)}>
                        <IconPin size={15} />
                        {conv.fixada ? 'Desafixar conversa' : 'Fixar conversa'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          abrirPopsing(conv, conv.salvo || conv.cliente.salvo ? 'renomear' : 'salvar')
                          setRoomMenuOpen(false)
                        }}
                      >
                        {conv.salvo || conv.cliente.salvo ? 'Renomear contato' : 'Salvar contato'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowNotas(true)
                          setRoomMenuOpen(false)
                        }}
                      >
                        Notas internas
                      </button>
                      <button type="button" onClick={() => { toggleBloqueio(conv).catch((e) => setErro(e.message)); setRoomMenuOpen(false) }}>
                        {conv.bloqueado || conv.cliente.bloqueado ? 'Desbloquear' : 'Bloquear'}
                      </button>
                    </div>
                  )}
                </div>
                <button type="button" className="btn-finalizar" onClick={() => finalizar()}>
                  Finalizar
                </button>
              </div>
            </div>

            <div className="tag-strip" aria-label="Etiquetas">
              {TAG_PRESETS.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`chip tag-chip ${(conv.tags || []).includes(t) ? 'on' : ''}`}
                  onClick={() => toggleTag(t).catch((e) => setErro(e.message))}
                >
                  {t}
                </button>
              ))}
            </div>

            {(erro || msg) && (
              <div className="flash-msg">
                {erro && <span className="error">{erro}</span>}
                {msg && <span className="ok">{msg}</span>}
              </div>
            )}

            <div
              className="appchat-log"
              ref={logRef}
              onScroll={(e) => {
                if (e.currentTarget.scrollTop < 48) void loadOlder()
              }}
            >
              {loadingSala && mensagens.length === 0 && (
                <div className="skel-sala" aria-hidden="true">
                  <div className="skel bubble-skel in" />
                  <div className="skel bubble-skel out" />
                  <div className="skel bubble-skel in" />
                </div>
              )}
              {mensagens.map((m) => {
                const dk = dayKey(m.createdAt)
                const showDay = dk !== lastDay
                lastDay = dk
                const sticker = isStickerMsg(m.tipo, m.mediaMime, m.mediaNome)
                const emojiOnly = !m.mediaUrl && !sticker && isEmojiOnlyText(m.texto || '')
                return (
                  <div key={m.id} className="msg-block">
                    {showDay && <div className="day-divider">{dayLabel(m.createdAt)}</div>}
                    <div
                      className={`bubble ${m.direcao === 'out' ? 'out' : 'in'} ${m.mediaUrl && !sticker ? 'has-media' : ''} ${sticker ? 'sticker' : ''} ${emojiOnly ? 'emoji-only' : ''} ${m.tipo === 'blocked_24h' ? 'blocked' : ''} ${m.tipo === 'system' ? 'system' : ''} ${m.apagadaEm ? 'revoked' : ''}`}
                    >
                      {m.direcao === 'in' && m.tipo !== 'system' && m.tipo !== 'blocked_24h' && (
                        <div className="bubble-sender">
                          <span className="bubble-sender-name">
                            {m.remetenteNome
                              ? `~ ${m.remetenteNome}`
                              : conv?.isGrupo || conv?.isCanal
                                ? 'Participante'
                                : nomeDe(conv!) || 'Contato'}
                          </span>
                          {(() => {
                            const rawTel =
                              m.remetenteTelefone ||
                              (!(conv?.isGrupo || conv?.isCanal)
                                ? String(conv?.telefone || '').replace(/\D/g, '')
                                : '')
                            const shown = formatTelBr(rawTel)
                            return shown ? <span className="bubble-sender-tel">{shown}</span> : null
                          })()}
                        </div>
                      )}
                      {m.mediaUrl && (
                        <BubbleMedia
                          url={m.mediaUrl}
                          mime={m.mediaMime || null}
                          nome={m.mediaNome || (sticker ? 'sticker.webp' : 'imagem.jpg')}
                          sticker={sticker}
                          autoplay={
                            uiPrefs.audioAutoplay &&
                            m.direcao === 'in' &&
                            m.id === mensagens[mensagens.length - 1]?.id
                          }
                          onOpenImage={(src, nome) => setLightbox({ src, nome })}
                        />
                      )}
                      {!m.mediaUrl && (m.tipo === 'sticker' || m.tipo === 'image' || m.tipo === 'audio' || m.tipo === 'video') && (
                        <div className="bubble-media-fallback">
                          Não foi possível baixar
                          <button
                            type="button"
                            className="btn-ghost"
                            disabled={rebaixando === m.id}
                            onClick={() => {
                              setRebaixando(m.id)
                              api<{ ok: boolean }>(`/api/mensagens/${m.id}/rebaixar`, { method: 'POST' })
                                .then(async () => {
                                  if (selRef.current) await openConv(selRef.current)
                                })
                                .catch((e) => setErro(e instanceof Error ? e.message : 'Não foi possível baixar'))
                                .finally(() => setRebaixando(null))
                            }}
                          >
                            {rebaixando === m.id ? 'Baixando…' : 'Tentar de novo'}
                          </button>
                        </div>
                      )}
                      {(() => {
                        const caption = (m.texto || '').trim()
                        if (!caption) return null
                        const nome = (m.mediaNome || '').trim()
                        // só esconde placeholders de arquivo — legenda de imagem/promo aparece
                        const placeholderOnly =
                          (nome && caption === nome) ||
                          /^(imagem\.jpe?g|preview\.jpe?g|sticker\.(webp|png)|video\.mp4|audio\.(ogg|opus|mp3|m4a)|Áudio|Figurinha|Imagem|Vídeo)$/i.test(
                            caption,
                          )
                        if (placeholderOnly) return null
                        return (
                          <div className="bubble-text">
                            <WaFormattedText text={caption} />
                          </div>
                        )
                      })()}
                      <small>
                        {new Date(m.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                        {m.direcao === 'out' && (
                          <span className={tickClass(m.status)} title={tickTitle(m.status)}>
                            {ticks(m.status)}
                          </span>
                        )}
                        {m.tipo === 'blocked_24h' ? ' · não enviado' : ''}
                      </small>
                    </div>
                  </div>
                )
              })}
            </div>

            {showNotas && (
              <div className="notas-panel">
                <div className="notas-panel-head">
                  <strong>Notas internas</strong>
                  <button type="button" className="btn-ghost" onClick={() => setShowNotas(false)}>Fechar</button>
                </div>
                <p className="muted" style={{ margin: '0 0 0.4rem', fontSize: '0.75rem' }}>Só no painel — não vai ao WhatsApp.</p>
                <div className="notas-list">
                  {notas.length === 0 && <p className="muted">Nenhuma nota.</p>}
                  {notas.map((n) => (
                    <div key={n.id} className="nota-item">
                      <div>{n.texto}</div>
                      <small>{n.autorNome || n.autor?.nome || '—'} · {new Date(n.createdAt).toLocaleString('pt-BR')}</small>
                    </div>
                  ))}
                </div>
                <div className="nota-compose">
                  <input value={notaTxt} onChange={(e) => setNotaTxt(e.target.value)} placeholder="Escrever nota…" />
                  <button type="button" className="btn" disabled={!notaTxt.trim()} onClick={() => salvarNota().catch((e) => setErro(e.message))}>Salvar</button>
                </div>
              </div>
            )}

            {conv.isCanal ? (
              <div className="canal-readonly" role="status">
                <IconCanal />
                <div>
                  <strong>Canal — só leitura</strong>
                  <p>Você só acompanha as atualizações. Respostas pelo painel ficam bloqueadas.</p>
                </div>
              </div>
            ) : precisaAssumir(conv) ? (
              <div className="appchat-compose compose-assumir">
                <button
                  type="button"
                  className="btn btn-assumir"
                  onClick={() => void assumirConversa(conv.id)}
                >
                  Assumir conversa
                </button>
              </div>
            ) : (
              <>
            <div className="atalhos-bar">
              <select className="pasta-select" value={atalhoPasta} onChange={(e) => setAtalhoPasta(e.target.value)} aria-label="Pasta de atalhos">
                {pastas.map((p) => (
                  <option key={p} value={p}>{p === 'todas' ? 'Atalhos' : p}</option>
                ))}
              </select>
              <div className="atalhos-group">
                {atalhosVisiveis.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    className="chip"
                    title={a.tecla ? `Alt+${a.tecla}` : a.corpo.slice(0, 80)}
                    onClick={() => enviar(a.id)}
                  >
                    {a.tecla ? `${a.tecla} · ` : ''}{a.titulo}
                  </button>
                ))}
              </div>
            </div>

            <form
              className="appchat-compose"
              onSubmit={(e) => {
                e.preventDefault()
                if (texto.trim()) enviar()
              }}
            >
              <input
                ref={fileRef}
                type="file"
                accept="image/*,audio/*,.pdf,.doc,.docx"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void enviarMidia(f)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                className="attach-btn"
                title="Anexar"
                aria-label="Anexar arquivo"
                onClick={() => {
                  setEmojiOpen(false)
                  fileRef.current?.click()
                }}
              >
                <IconAttach />
              </button>
              <div className="emoji-wrap">
                <button
                  type="button"
                  className={`attach-btn emoji-btn ${emojiOpen ? 'on' : ''}`}
                  title="Emojis"
                  aria-label="Abrir emojis"
                  aria-expanded={emojiOpen}
                  onClick={() => setEmojiOpen((v) => !v)}
                >
                  <IconEmoji />
                </button>
                {emojiOpen && (
                  <div className="emoji-panel" role="dialog" aria-label="Emojis">
                    <div className="emoji-cats" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={emojiCat === 'recentes'}
                        className={`emoji-cat-icon ${emojiCat === 'recentes' ? 'on' : ''}`}
                        onClick={() => setEmojiCat('recentes')}
                        title="Recentes"
                      >
                        <IconRecent />
                      </button>
                      {EMOJI_CATS.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          role="tab"
                          aria-selected={emojiCat === c.id}
                          className={emojiCat === c.id ? 'on' : ''}
                          onClick={() => setEmojiCat(c.id)}
                          title={c.id}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                    <div className="emoji-grid">
                      {emojiItems.length === 0 ? (
                        <p className="emoji-empty muted">
                          {emojiCat === 'recentes' ? 'Nenhum recente ainda — escolha um emoji.' : 'Sem emojis nesta categoria.'}
                        </p>
                      ) : (
                        emojiItems.map((em, i) => (
                          <button
                            key={`${emojiCat}-${i}-${em}`}
                            type="button"
                            className="emoji-item"
                            onClick={() => insertEmoji(em)}
                          >
                            {em}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
              <textarea
                ref={composeTaRef}
                rows={1}
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                placeholder="Mensagem"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setEmojiOpen(false)
                  if (e.key !== 'Enter' || e.shiftKey) return
                  const prefs = loadUiPrefs()
                  const withMod = e.ctrlKey || e.metaKey
                  if (!prefs.enterEnvia && !withMod) return
                  e.preventDefault()
                  if (texto.trim()) e.currentTarget.form?.requestSubmit()
                }}
              />
              <button className="send-btn" type="submit" disabled={!texto.trim()} aria-label="Enviar">
                <IconSend />
              </button>
            </form>
              </>
            )}
          </>
        )}
      </section>

      {perfilOpen && conv && (
        <div className="popsing-backdrop" role="presentation" onClick={() => setPerfilOpen(false)}>
          <div
            className="perfil-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Perfil do contato"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="perfil-sheet-x"
              aria-label="Fechar perfil"
              onClick={() => setPerfilOpen(false)}
            >
              ×
            </button>
            <div className="perfil-sheet-hero">
              {conv.isCanal ? (
                <PeerAvatar foto={fotoDe(conv)} className="perfil-sheet-ava canal-ava" fallback={<IconCanal />} />
              ) : conv.isGrupo ? (
                <PeerAvatar foto={fotoDe(conv)} className="perfil-sheet-ava grupo-ava" fallback={<IconGrupo />} />
              ) : (
                <div className="perfil-sheet-ava-wrap">
                  <Avatar c={conv} />
                </div>
              )}
              <h3><NomeComVerificado c={conv} /></h3>
              <p className="perfil-sheet-status">
                {conv.isWhatsAppOficial
                  ? 'Conta oficial do WhatsApp'
                  : conv.isCanal
                    ? 'Canal · só leitura'
                    : conv.isGrupo
                      ? 'Grupo do WhatsApp'
                      : statusDe(conv)}
              </p>
            </div>
            <div className="perfil-sheet-rows">
              {!conv.isGrupo && (
                <div className="perfil-sheet-row">
                  <span className="muted">{conv.isWhatsAppOficial ? 'Conta' : 'Número'}</span>
                  <strong>{telefoneDe(conv)}</strong>
                </div>
              )}
              {(conv.empresaNome || conv.cliente.empresaNome) && (
                <div className="perfil-sheet-row">
                  <span className="muted">Empresa</span>
                  <strong>{conv.empresaNome || conv.cliente.empresaNome}</strong>
                </div>
              )}
              <div className="perfil-sheet-row">
                <span className="muted">Tipo</span>
                <strong>
                  {conv.isCanal ? 'Canal' : conv.isGrupo ? 'Grupo' : conv.tipoContato || conv.cliente.tipoContato || 'humano'}
                </strong>
              </div>
              {conv.isGrupo && grupoMembros?.desc && (
                <div className="perfil-sheet-row perfil-sheet-desc">
                  <span className="muted">Descrição</span>
                  <strong>{grupoMembros.desc}</strong>
                </div>
              )}
            </div>
            {conv.isGrupo && (
              <div className="perfil-grupo-membros">
                <div className="perfil-grupo-membros-head">
                  <span className="muted">Participantes</span>
                  <strong>
                    {grupoMembrosBusy
                      ? '…'
                      : grupoMembros
                        ? `${grupoMembros.membros.length}`
                        : '—'}
                  </strong>
                </div>
                {grupoMembrosBusy && <p className="perfil-grupo-membros-status muted">Carregando membros…</p>}
                {!grupoMembrosBusy && grupoMembrosErro && (
                  <p className="perfil-grupo-membros-status erro">{grupoMembrosErro}</p>
                )}
                {!grupoMembrosBusy && grupoMembros && grupoMembros.membros.length === 0 && (
                  <p className="perfil-grupo-membros-status muted">Nenhum participante listado.</p>
                )}
                {!grupoMembrosBusy && grupoMembros && grupoMembros.membros.length > 0 && (
                  <ul className="perfil-grupo-membros-list">
                    {grupoMembros.membros.map((m) => (
                      <li key={m.jid} className="perfil-grupo-membro">
                        <GrupoMembroAva
                          foto={m.fotoUrl}
                          nome={m.nome}
                          onOpen={(src, nome) => setLightbox({ src, nome })}
                        />
                        <div className="perfil-grupo-membro-meta">
                          <div className="perfil-grupo-membro-nome">
                            <strong>{m.nome}</strong>
                            {m.admin && <span className="perfil-grupo-membro-admin">admin</span>}
                          </div>
                          <span className="perfil-grupo-membro-tel muted">
                            {formatTelBr(m.telefone) || 'Aguardando número…'}
                          </span>
                          {m.frase && <span className="perfil-grupo-membro-frase">{m.frase}</span>}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="perfil-sheet-actions">
              {!conv.isCanal && !conv.isGrupo && (
                <button
                  type="button"
                  className="btn secondary"
                  onClick={() =>
                    abrirPopsing(conv, conv.salvo || conv.cliente.salvo ? 'renomear' : 'salvar')
                  }
                >
                  ✎ Editar perfil
                </button>
              )}
              {conv.isGrupo && (
                <>
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={grupoBusy}
                    onClick={() => void sairDoGrupo()}
                  >
                    {grupoBusy ? 'Aguarde…' : 'Sair do grupo'}
                  </button>
                  <button
                    type="button"
                    className="btn danger"
                    disabled={grupoBusy}
                    onClick={() => void apagarGrupo()}
                  >
                    Apagar grupo
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn danger"
                disabled={limparBusy || grupoBusy}
                onClick={() => void limparConversaMsgs()}
              >
                {limparBusy ? 'Limpando…' : 'Limpar conversa'}
              </button>
            </div>
          </div>
        </div>
      )}

      {lightbox && (
        <MediaLightbox
          src={lightbox.src}
          nome={lightbox.nome}
          onClose={() => setLightbox(null)}
        />
      )}

      {popsing && (
        <div className="popsing-backdrop" role="presentation" onClick={() => !popsingBusy && setPopsing(null)}>
          <div className="popsing" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>
              {popsing.mode === 'renomear' ? 'Renomear contato' : popsing.mode === 'novo' ? 'Novo atendimento' : 'Salvar contato'}
            </h3>
            <label className="popsing-field">
              Nome
              <input value={popsing.nome} onChange={(e) => setPopsing({ ...popsing, nome: e.target.value })} autoFocus />
            </label>
            <label className="popsing-field">
              Empresa (opcional)
              <input value={popsing.empresaNome} onChange={(e) => setPopsing({ ...popsing, empresaNome: e.target.value })} />
            </label>
            <label className="popsing-field">
              Celular com DDI
              <input
                value={popsing.telefone}
                onChange={(e) => setPopsing({ ...popsing, telefone: e.target.value })}
                placeholder="5562…"
                readOnly={popsing.mode !== 'novo' && !popsing.isLid}
              />
            </label>
            <label className="popsing-field">
              Tipo
              <select value={popsing.tipoContato} onChange={(e) => setPopsing({ ...popsing, tipoContato: e.target.value })}>
                <option value="humano">Humano</option>
                <option value="robo">Robô</option>
                <option value="lead">Lead</option>
                <option value="outro">Outro</option>
              </select>
            </label>
            <div className="popsing-actions">
              <button type="button" className="btn-ghost" disabled={popsingBusy} onClick={() => setPopsing(null)}>Cancelar</button>
              <button
                type="button"
                className="btn"
                disabled={popsingBusy || !popsing.nome.trim() || (popsing.mode === 'novo' && popsing.telefone.replace(/\D/g, '').length < 10)}
                onClick={salvarPopsing}
              >
                {popsingBusy ? 'Salvando…' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {qrOpen && (
        <div className="popsing-backdrop" role="presentation" onClick={() => !waBusy && setQrOpen(false)}>
          <div className="popsing popsing-qr" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>Conectar WhatsApp</h3>
            <p className="muted" style={{ marginTop: 0 }}>
              Status:{' '}
              <strong>
                {wa?.status === 'open' ? 'Conectado' : wa?.status === 'qr' ? 'Escaneie o QR' : wa?.status === 'connecting' ? 'Conectando…' : 'Desconectado'}
              </strong>
              {wa?.phoneE164 && wa.status === 'open' ? ` · +${wa.phoneE164}` : ''}
            </p>
            {wa?.qrDataUrl && (wa.status === 'qr' || wa.status === 'connecting') ? (
              <img src={wa.qrDataUrl} alt="QR Code WhatsApp" width={240} height={240} className="qr-preview" />
            ) : wa?.status === 'open' ? (
              <p className="ok">Sessão ativa.</p>
            ) : (
              <p className="muted">
                Desconectado após restart do servidor? Use <strong>Conectar</strong> (com “Manter ligação”)
                para retomar. <strong>Reiniciar</strong> apaga a sessão e pede QR novo.
              </p>
            )}
            <label className="popsing-check">
              <input type="checkbox" checked={manterLigacao} onChange={(e) => toggleManterLigacao(e.target.checked)} />
              Manter ligação
            </label>
            {waErro && !waBusy && <p className="error">{waErro}</p>}
            {wa?.lastError && wa.status !== 'open' && wa.status !== 'connecting' && !waBusy && (
              <p className="error">{wa.lastError}</p>
            )}
            <div className="popsing-actions" style={{ flexWrap: 'wrap' }}>
              <button type="button" className="btn-ghost" disabled={waBusy} onClick={() => setQrOpen(false)}>Fechar</button>
              <button type="button" className="btn secondary" disabled={waBusy} onClick={() => waConectar(true)}>
                {waBusy ? 'Aguardando…' : 'Reiniciar'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={waBusy}
                onClick={() => waConectar(manterLigacao ? false : true)}
              >
                {waBusy ? 'Aguardando…' : 'Conectar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
