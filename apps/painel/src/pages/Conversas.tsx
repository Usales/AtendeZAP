import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, authFetchHeaders, getEmpresaId, openEvents } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'
import { UserAvatar } from '../EditPerfilModal'

const DENSITY_KEY = 'az_density'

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

type Mensagem = {
  id: string
  direcao: string
  tipo: string
  texto: string | null
  status: string | null
  createdAt: string
  mediaUrl?: string | null
  mediaMime?: string | null
  mediaNome?: string | null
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

function ticks(status: string | null | undefined) {
  if (status === 'read') return '✓✓'
  if (status === 'delivered') return '✓✓'
  if (status === 'sent') return '✓'
  if (status === 'failed') return '!'
  return ''
}

function tickClass(status: string | null | undefined) {
  if (status === 'read') return 'tick read'
  if (status === 'delivered') return 'tick delivered'
  if (status === 'sent') return 'tick sent'
  return 'tick'
}

function IconMore() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="currentColor" d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" />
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

function useAuthBlobUrl(url: string | null | undefined) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
    setSrc(null)
    if (!url) return
    if (url.startsWith('data:') || /^https?:\/\//i.test(url)) {
      setSrc(url)
      return
    }
    let objectUrl = ''
    let cancelled = false
    ;(async () => {
      const res = await fetch(url, { headers: authFetchHeaders(), credentials: 'include' })
      if (!res.ok || cancelled) {
        if (!cancelled) setFailed(true)
        return
      }
      const blob = await res.blob()
      const type = (res.headers.get('content-type') || blob.type || '').split(';')[0]!.trim()
      objectUrl = URL.createObjectURL(type ? new Blob([blob], { type }) : blob)
      if (!cancelled) setSrc(objectUrl)
    })().catch(() => {
      if (!cancelled) setFailed(true)
    })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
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
  const { src, failed, setFailed } = useAuthBlobUrl(foto)
  const showImg = Boolean(src) && !failed
  return (
    <div className={`appchat-ava ${online ? 'online' : ''} ${size || ''}`}>
      {showImg ? <img src={src!} alt="" onError={() => setFailed(true)} /> : iniciais(nome)}
      {online && <span className="dot-online" />}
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

function BubbleMedia({ url, mime, nome }: { url: string; mime: string | null; nome: string | null }) {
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
      <audio className="bubble-media-audio" controls preload="metadata" onError={() => setFailed(true)}>
        <source src={mediaElementSrc(url)} type={type} />
        Seu navegador não reproduz este áudio.
      </audio>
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
      <a className="bubble-media" href={src} target="_blank" rel="noreferrer">
        <img src={src} alt={nome || ''} onError={() => setFailed(true)} />
      </a>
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
  const modo = params.get('fila') === 'fora' ? 'fora' : 'andamento'
  const [lista, setLista] = useState<Conversa[]>([])
  const [loadingLista, setLoadingLista] = useState(true)
  const [loadingSala, setLoadingSala] = useState(false)
  const [countsFila, setCountsFila] = useState({ andamento: 0, fora: 0 })
  const [sel, setSel] = useState<string | null>(null)
  const [density, setDensity] = useState<'compact' | 'comfortable'>(() =>
    localStorage.getItem(DENSITY_KEY) === 'comfortable' ? 'comfortable' : 'compact',
  )
  const [mensagens, setMensagens] = useState<Mensagem[]>([])
  const [notas, setNotas] = useState<Nota[]>([])
  const [conv, setConv] = useState<Conversa | null>(null)
  const [texto, setTexto] = useState('')
  const [notaTxt, setNotaTxt] = useState('')
  const [atalhos, setAtalhos] = useState<Atalho[]>([])
  const [atalhoPasta, setAtalhoPasta] = useState('todas')
  const [atendentes, setAtendentes] = useState<Atendente[]>([])
  const [busca, setBusca] = useState('')
  const [filtroTag, setFiltroTag] = useState('')
  const [filtroModo, setFiltroModo] = useState<'todos' | 'humano' | 'bot' | 'naoLidas'>('todos')
  const [filtrosOpen, setFiltrosOpen] = useState(false)
  const [roomMenuOpen, setRoomMenuOpen] = useState(false)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [menuId, setMenuId] = useState<string | null>(null)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [popsing, setPopsing] = useState<PopsingState | null>(null)
  const [popsingBusy, setPopsingBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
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
  selRef.current = sel
  selectModeRef.current = selectMode

  function setFila(fila: 'andamento' | 'fora') {
    if (fila === 'fora') setParams({ fila: 'fora' })
    else setParams({})
  }

  function toggleDensity() {
    setDensity((d) => {
      const next = d === 'compact' ? 'comfortable' : 'compact'
      localStorage.setItem(DENSITY_KEY, next)
      return next
    })
  }

  async function loadLista(qOverride?: string) {
    const qsParams = new URLSearchParams()
    if (modo === 'fora') qsParams.set('filtro', 'janela24h')
    const q = qOverride ?? busca
    if (q.trim()) qsParams.set('q', q.trim())
    if (filtroTag) qsParams.set('tag', filtroTag)
    if (filtroModo === 'humano') qsParams.set('filtro', 'humano')
    if (filtroModo === 'bot') qsParams.set('filtro', 'bot')
    if (filtroModo === 'naoLidas') qsParams.set('naoLidas', '1')
    const qs = qsParams.toString()
    setLoadingLista(true)
    try {
      const [rows, all, fora] = await Promise.all([
        api<Conversa[]>(`/api/conversas${qs ? `?${qs}` : ''}`),
        api<Conversa[]>('/api/conversas').catch(() => [] as Conversa[]),
        api<Conversa[]>('/api/conversas?filtro=janela24h').catch(() => [] as Conversa[]),
      ])
      setCountsFila({
        andamento: all.length,
        fora: fora.length,
      })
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
      const data = await api<{ conversa: Conversa; mensagens: Mensagem[]; notas?: Nota[] }>(
        `/api/conversas/${id}`,
      )
      setConv(data.conversa)
      setMensagens(data.mensagens)
      setNotas(data.notas || [])
      setLista((prev) => prev.map((c) => (c.id === id ? { ...c, naoLidas: 0 } : c)))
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

  useEffect(() => {
    setSel(null)
    setConv(null)
    setMensagens([])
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
          const d = data as { dir?: string; naoLidas?: number }
          if (d.dir === 'in' && (d.naoLidas ?? 0) > 0) {
            try {
              // ponytail: WebAudio beep; upgrade = arquivo custom no config
              const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
              const ctx = new Ctx()
              const o = ctx.createOscillator()
              const g = ctx.createGain()
              o.connect(g)
              g.connect(ctx.destination)
              o.frequency.value = 880
              g.gain.value = 0.04
              o.start()
              o.stop(ctx.currentTime + 0.08)
            } catch {
              /* ignore */
            }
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
  }, [modo])

  useEffect(() => {
    const t = setTimeout(() => {
      loadLista().catch(() => {})
    }, 280)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busca, filtroTag, filtroModo])

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [mensagens])

  useEffect(() => {
    function close(e: MouseEvent) {
      const t = e.target as HTMLElement
      if (!t.closest('.item-menu') && !t.closest('.item-more')) setMenuId(null)
      if (!t.closest('.filter-pop') && !t.closest('[data-filter-btn]')) setFiltrosOpen(false)
      if (!t.closest('.room-menu') && !t.closest('[data-room-menu]')) setRoomMenuOpen(false)
    }
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && texto.trim() && sel) {
          e.preventDefault()
          void enviar()
        }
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
    return c.nomeExibicao || c.cliente.nome || c.telefoneFmt || c.telefone
  }

  function telefoneDe(c: Conversa) {
    return c.telefoneFmt || (c.isLid ? 'Aguardando número…' : c.telefone)
  }

  function statusDe(c: Conversa) {
    if (c.bloqueado || c.cliente.bloqueado) return 'bloqueado'
    if (c.composing) return 'digitando…'
    return c.statusTexto || (c.online ? 'online' : c.janela24hAberta ? 'visto recentemente' : 'offline')
  }

  function fotoDe(c: Conversa) {
    return c.fotoUrl || c.cliente.fotoUrl || null
  }

  function abrirPopsing(c: Conversa, mode: 'salvar' | 'renomear') {
    setMenuId(null)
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
      if (r.needsRescan) {
        setMsg(
          'Esta sessão já foi pareada: o WhatsApp não reenvia as conversas antigas. Desconecte e escaneie o QR de novo para puxar todas.',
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
    try {
      const link = await api<WaStatus>('/api/whatsapp/conectar', {
        method: 'POST',
        body: JSON.stringify({ force }),
      })
      setWa(link)
      if (link.status === 'qr' && link.qrDataUrl) setMsg('QR pronto — escaneie no celular.')
      else if (link.status === 'open') setMsg('WhatsApp conectado.')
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
    agendarEncerrar(c)
  }

  function finalizar() {
    if (!sel || !conv) return
    agendarEncerrar(conv)
  }

  function encerrarSelecionadas() {
    if (!selected.size) return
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
    return [...map.values()]
  }, [lista, pendingRemove])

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

  async function enviar(atalhoId?: string) {
    if (!sel) return
    setErro('')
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

  let lastDay = ''

  return (
    <div className={`appchat density-${density} ${conv ? 'has-room' : ''}`}>
      <aside className="appchat-list">
        <div className="appchat-list-head">
          <div className="inbox-title-row">
            <EditableStoreTitle field="inboxTitulo" defaultLabel="Inbox" className="inbox-title" />
          </div>
          <div className="list-head-row">
            <div className="fila-tabs" role="tablist" aria-label="Filas">
              <button
                type="button"
                role="tab"
                className={`fila-tab ${modo === 'andamento' ? 'on' : ''}`}
                aria-selected={modo === 'andamento'}
                onClick={() => setFila('andamento')}
              >
                Ativas
                {countsFila.andamento > 0 && <span className="fila-count">{countsFila.andamento}</span>}
              </button>
              <button
                type="button"
                role="tab"
                className={`fila-tab ${modo === 'fora' ? 'on' : ''}`}
                aria-selected={modo === 'fora'}
                onClick={() => setFila('fora')}
              >
                Fora de hora
                {countsFila.fora > 0 && <span className="fila-count">{countsFila.fora}</span>}
              </button>
            </div>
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
                <button
                  type="button"
                  className="head-icon-btn"
                  title={density === 'compact' ? 'Densidade confortável' : 'Densidade compacta'}
                  aria-label="Alternar densidade"
                  onClick={toggleDensity}
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path fill="currentColor" d="M3 5h18v2H3V5zm0 6h18v2H3v-2zm0 6h18v2H3v-2z" />
                  </svg>
                </button>
                <button type="button" className="head-icon-btn" title="Novo contato" aria-label="Novo contato" onClick={() => abrirNovoContato()}>
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path fill="currentColor" d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
                  </svg>
                </button>
              </div>
            )}
          </div>
          <div className="inbox-search-wrap">
            <span className="search-ico"><IconSearch /></span>
            <input
              className="inbox-search"
              placeholder="Buscar conversas"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              aria-label="Buscar conversas"
            />
          </div>
        </div>

        <div className="appchat-scroll">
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
          {!loadingLista && listaExibida.length === 0 && (
            <div className="appchat-list-empty">
              <strong style={{ display: 'block', color: 'var(--ink)', marginBottom: '0.25rem' }}>
                Fila vazia
              </strong>
              Nenhuma conversa nesta fila no momento.
            </div>
          )}
          {listaExibida.map((c) => {
            const nome = nomeDe(c)
            const removing = pendingRemove[c.id]
            const secsLeft = removing ? Math.max(1, Math.ceil((removing.endsAt - nowTick) / 1000)) : 0
            const preview = c.ultimaPreview || telefoneDe(c)
            const hora = c.ultimaPreviewAt
              ? new Date(c.ultimaPreviewAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
              : ''
            const unread = (c.naoLidas ?? 0) > 0
            return (
              <div
                key={c.id}
                className={`appchat-item-wrap ${selectMode ? 'selecting' : ''} ${sel === c.id ? 'active' : ''} ${unread ? 'unread' : ''} ${selected.has(c.id) ? 'picked' : ''} ${removing ? 'removing' : ''}`}
              >
                {selectMode && !removing && (
                  <label className="item-check" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggleSelect(c.id)} />
                  </label>
                )}
                <button
                  type="button"
                  className="appchat-item"
                  onClick={() => { if (!removing) openConv(c.id).catch(() => {}) }}
                  disabled={Boolean(removing)}
                >
                  <Avatar c={c} />
                  <div className="item-body">
                    <div className="item-top">
                      <strong>{nome}</strong>
                      {hora && <span className="item-time">{hora}</span>}
                      {unread && !removing && <span className="unread-badge">{c.naoLidas}</span>}
                    </div>
                    {removing ? (
                      <div className="sub remove-hint">Encerrando em {secsLeft}s…</div>
                    ) : (
                      <div className="preview-line">
                        {c.ultimaPreviewDir === 'out' && (
                          <span className={tickClass(c.ultimaPreviewStatus)}>{ticks(c.ultimaPreviewStatus)}</span>
                        )}
                        <span className="preview-txt">
                          {c.atendenteNome ? `${c.atendenteNome}: ` : ''}
                          {preview}
                        </span>
                      </div>
                    )}
                  </div>
                </button>
                {removing ? (
                  <button type="button" className="item-undo" aria-label="Cancelar" onClick={(e) => { e.stopPropagation(); cancelarEncerrar(c.id) }}>×</button>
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
                        <button type="button" onClick={() => encerrarUma(c.id)}>Encerrar</button>
                        <button type="button" onClick={() => { setSelectMode(true); setSelected(new Set([c.id])); setMenuId(null) }}>Selecionar</button>
                        <button type="button" onClick={() => abrirPopsing(c, c.salvo || c.cliente.salvo ? 'renomear' : 'salvar')}>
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
          })}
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
                Escolha uma conversa à esquerda, ou inicie um atendimento novo.
              </p>
              <div className="empty-actions">
                <button type="button" className="btn" onClick={() => abrirNovoContato()}>Iniciar atendimento</button>
                <button type="button" className="btn secondary" onClick={() => abrirQrPopup()}>Conexão WhatsApp</button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="appchat-room-head">
              <div className="who">
                <button type="button" className="btn-ghost back-mobile" aria-label="Voltar à lista" onClick={() => { setSel(null); setConv(null); setMensagens([]) }}>←</button>
                <Avatar c={conv} />
                <div style={{ minWidth: 0 }}>
                  <strong>{nomeDe(conv)}</strong>
                  <div className={`presenca-head ${statusDe(conv) === 'online' || statusDe(conv) === 'digitando…' ? 'on' : ''}`}>
                    {statusDe(conv)}
                  </div>
                </div>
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

            <div className="appchat-log" ref={logRef}>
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
                return (
                  <div key={m.id} className="msg-block">
                    {showDay && <div className="day-divider">{dayLabel(m.createdAt)}</div>}
                    <div className={`bubble ${m.direcao === 'out' ? 'out' : 'in'} ${m.tipo === 'blocked_24h' ? 'blocked' : ''} ${m.tipo === 'system' ? 'system' : ''}`}>
                      {m.mediaUrl && (
                        <BubbleMedia url={m.mediaUrl} mime={m.mediaMime || null} nome={m.mediaNome || m.texto} />
                      )}
                      {!m.mediaUrl && m.tipo === 'sticker' && (
                        <div className="bubble-media-fallback">Figurinha</div>
                      )}
                      {!m.mediaUrl && m.tipo === 'image' && (
                        <div className="bubble-media-fallback">Imagem</div>
                      )}
                      {!m.mediaUrl && m.tipo === 'audio' && (
                        <div className="bubble-media-fallback">Áudio</div>
                      )}
                      {!m.mediaUrl && m.tipo === 'video' && (
                        <div className="bubble-media-fallback">Vídeo</div>
                      )}
                      {(() => {
                        const caption = (m.texto || '').trim()
                        const nome = (m.mediaNome || '').trim()
                        const isFileOnly =
                          m.tipo === 'sticker' ||
                          m.tipo === 'image' ||
                          m.tipo === 'audio' ||
                          m.tipo === 'video' ||
                          /^(imagem\.jpe?g|sticker\.(webp|png)|video\.mp4|audio\.(ogg|opus|mp3|m4a)|Áudio|Figurinha|Imagem|Vídeo)$/i.test(
                            caption,
                          )
                        const hideNameOnly =
                          isFileOnly ||
                          (Boolean(m.mediaUrl) && caption && nome && caption === nome)
                        if (hideNameOnly) return null
                        if (!caption && m.mediaUrl) return null
                        return <div>{caption || `[${m.tipo}]`}</div>
                      })()}
                      <small>
                        {new Date(m.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                        {m.direcao === 'out' && <span className={tickClass(m.status)}> {ticks(m.status)}</span>}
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
              <button type="button" className="attach-btn" title="Anexar" aria-label="Anexar arquivo" onClick={() => fileRef.current?.click()}>
                <IconAttach />
              </button>
              <textarea
                rows={1}
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                placeholder="Mensagem"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    if (texto.trim()) enviar()
                  }
                }}
              />
              <button className="send-btn" type="submit" disabled={!texto.trim()} aria-label="Enviar">
                <IconSend />
              </button>
            </form>
          </>
        )}
      </section>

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
            {waErro && <p className="error">{waErro}</p>}
            {wa?.lastError && wa.status !== 'open' && <p className="error">{wa.lastError}</p>}
            <div className="popsing-actions" style={{ flexWrap: 'wrap' }}>
              <button type="button" className="btn-ghost" disabled={waBusy} onClick={() => setQrOpen(false)}>Fechar</button>
              <button type="button" className="btn secondary" disabled={waBusy} onClick={() => waConectar(true)}>Reiniciar</button>
              <button type="button" className="btn" disabled={waBusy} onClick={() => waConectar(!manterLigacao)}>Conectar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
