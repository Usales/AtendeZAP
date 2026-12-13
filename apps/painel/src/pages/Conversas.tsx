import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, openEvents } from '../api'
import { ChatAvatar, GrupoMembroAva, PeerAvatar } from '../components/conversas/avatars'
import { BubbleMedia, isStickerMsg, MediaLightbox } from '../components/conversas/media-bubbles'
import { EditableStoreTitle } from '../components/EditableStoreTitle'
import {
  canEditOutbound,
  MsgContextMenu,
  MsgEditPrompt,
  MsgForwardModal,
  MsgReactPicker,
  MsgReactions,
  MsgReplyQuote,
  MsgSelectBar,
  type MsgMenuAction,
  type MsgReaction,
  type ReplyPreview,
} from '../components/MsgActions'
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
import { tickClass, tickTitle, ticks } from './conversas/delivery-ticks'
import { dayKey, dayLabel, formatTelBr, isLidDigits, NomeComVerificado } from './conversas/format'
import {
  IconAbaAtualizacoes,
  IconAbaComunidades,
  IconAbaConversas,
  IconAttach,
  IconCanal,
  IconEmoji,
  IconGrupo,
  IconMore,
  IconPin,
  IconRecent,
  IconSearch,
  IconSend,
} from './conversas/icons'
import { bucketInbox, INBOX_SECOES, precisaAssumir, sortInboxRows, TAG_PRESETS } from './conversas/inbox'
import type {
  Atalho,
  Conversa,
  InboxAba,
  InboxBucket,
  Mensagem,
  Nota,
  PopsingState,
  WaComunidade,
  WaStatus,
} from './conversas/types'

const KEEP_LINK_KEY = 'az_manter_ligacao'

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

export function ConversasPage() {
  const [params, setParams] = useSearchParams()
  const aba: InboxAba =
    params.get('aba') === 'atualizacoes'
      ? 'atualizacoes'
      : params.get('aba') === 'comunidades'
        ? 'comunidades'
        : 'conversas'
  const [lista, setLista] = useState<Conversa[]>([])
  const [listaHasMore, setListaHasMore] = useState(false)
  const [listaCursor, setListaCursor] = useState<string | null>(null)
  const [loadingMaisLista, setLoadingMaisLista] = useState(false)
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
  const [replyTo, setReplyTo] = useState<Mensagem | null>(null)
  const [msgSelectMode, setMsgSelectMode] = useState(false)
  const [msgSelected, setMsgSelected] = useState<Set<string>>(new Set())
  const [msgMenu, setMsgMenu] = useState<{ msg: Mensagem; x: number; y: number } | null>(null)
  const [reactFor, setReactFor] = useState<Mensagem | null>(null)
  const [forwardIds, setForwardIds] = useState<string[] | null>(null)
  const [editMsg, setEditMsg] = useState<Mensagem | null>(null)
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

  async function loadLista(qOverride?: string, opts?: { append?: boolean; cursor?: string | null }) {
    if (aba === 'comunidades') {
      await loadComunidades()
      return [] as Conversa[]
    }
    const qsParams = new URLSearchParams()
    qsParams.set('limit', '200')
    if (aba === 'atualizacoes') qsParams.set('escopo', 'canais')
    const q = qOverride ?? busca
    if (q.trim()) qsParams.set('q', q.trim())
    if (aba === 'conversas') {
      if (filtroTag) qsParams.set('tag', filtroTag)
      if (filtroModo === 'humano') qsParams.set('filtro', 'humano')
      if (filtroModo === 'bot') qsParams.set('filtro', 'bot')
      if (filtroModo === 'naoLidas') qsParams.set('naoLidas', '1')
    }
    if (opts?.append && opts.cursor) qsParams.set('cursor', opts.cursor)
    const qs = qsParams.toString()
    if (opts?.append) setLoadingMaisLista(true)
    else setLoadingLista(true)
    try {
      const data = await api<{
        items: Conversa[]
        hasMore: boolean
        nextCursor: string | null
      }>(`/api/conversas?${qs}`)
      const rows = data.items || []
      if (opts?.append) {
        setLista((prev) => {
          const seen = new Set(prev.map((c) => c.id))
          return [...prev, ...rows.filter((r) => !seen.has(r.id))]
        })
      } else {
        setLista(rows)
      }
      setListaHasMore(Boolean(data.hasMore))
      setListaCursor(data.nextCursor)
      return rows
    } finally {
      setLoadingLista(false)
      setLoadingMaisLista(false)
    }
  }

  async function carregarMaisLista() {
    if (!listaHasMore || !listaCursor || loadingMaisLista) return
    await loadLista(undefined, { append: true, cursor: listaCursor })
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
    if (loadedFor.current !== id) {
      setReplyTo(null)
      setMsgSelectMode(false)
      setMsgSelected(new Set())
      setMsgMenu(null)
      setReactFor(null)
    }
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
    api<WaStatus>('/api/whatsapp').then(setWa).catch(() => {})

    let lastSseAt = Date.now()
    const unsub = openEvents((name, data) => {
      lastSseAt = Date.now()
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
    // Poll só se SSE estiver quieto (>45s) — evita carga duplicada com EventSource
    const poll = setInterval(() => {
      if (Date.now() - lastSseAt < 45_000) return
      loadLista().catch(() => {})
      const id = selRef.current
      if (id && !selectModeRef.current) openConv(id).catch(() => {})
    }, 30_000)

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
      const payload = atalhoId
        ? { atalhoId, replyToMsgId: replyTo?.id }
        : { texto, replyToMsgId: replyTo?.id }
      const res = await api<{ blocked24h?: boolean; message: string }>(`/api/conversas/${sel}/responder`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      setTexto('')
      setReplyTo(null)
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

  function copyMsgs(ids: string[]) {
    const texts = mensagens
      .filter((m) => ids.includes(m.id) && !m.apagadaEm)
      .map((m) => (m.texto || m.mediaNome || '').trim())
      .filter(Boolean)
    if (!texts.length) return
    void navigator.clipboard.writeText(texts.join('\n')).then(
      () => setMsg('Copiado.'),
      () => setErro('Não foi possível copiar'),
    )
  }

  async function onMsgAction(action: MsgMenuAction, m: Mensagem) {
    setErro('')
    try {
      if (action === 'reply') {
        setReplyTo(m)
        return
      }
      if (action === 'react') {
        setReactFor(m)
        return
      }
      if (action === 'forward') {
        setForwardIds([m.id])
        return
      }
      if (action === 'copy') {
        copyMsgs([m.id])
        return
      }
      if (action === 'edit') {
        setEditMsg(m)
        return
      }
      if (action === 'select') {
        setMsgSelectMode(true)
        setMsgSelected(new Set([m.id]))
        return
      }
      if (action === 'delete_wa' || action === 'delete_painel') {
        const scope = action === 'delete_wa' ? 'wa' : 'painel'
        if (!window.confirm(scope === 'wa' ? 'Apagar no WhatsApp para todos?' : 'Apagar só no painel?')) {
          return
        }
        await api(`/api/mensagens/${m.id}?scope=${scope}`, { method: 'DELETE' })
        if (sel) await openConv(sel)
        setMsg(scope === 'wa' ? 'Apagada no WhatsApp.' : 'Apagada no painel.')
      }
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha na ação')
    }
  }

  async function reactMsg(m: Mensagem, emoji: string) {
    setReactFor(null)
    try {
      await api(`/api/mensagens/${m.id}/reagir`, {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      })
      if (sel) await openConv(sel)
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao reagir')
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
            {listaHasMore && (
              <div className="inbox-sec" style={{ padding: '8px 12px' }}>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={loadingMaisLista}
                  onClick={() => void carregarMaisLista()}
                >
                  {loadingMaisLista ? 'Carregando…' : 'Carregar mais conversas'}
                </button>
              </div>
            )}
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
                const selectedMsg = msgSelected.has(m.id)
                const isSys = m.tipo === 'system' || m.tipo === 'blocked_24h'
                const rowDir = isSys ? 'center' : m.direcao === 'out' ? 'out' : 'in'
                return (
                  <div key={m.id} className="msg-block">
                    {showDay && <div className="day-divider">{dayLabel(m.createdAt)}</div>}
                    <div
                      className={`msg-row ${rowDir}${msgSelectMode && !isSys ? ' selectable' : ''}${selectedMsg ? ' selected' : ''}`}
                      onClick={() => {
                        if (!msgSelectMode || isSys) return
                        setMsgSelected((prev) => {
                          const next = new Set(prev)
                          if (next.has(m.id)) next.delete(m.id)
                          else next.add(m.id)
                          return next
                        })
                      }}
                    >
                      {msgSelectMode && !isSys && (
                        <input
                          type="checkbox"
                          className="msg-select-check"
                          checked={selectedMsg}
                          readOnly
                          tabIndex={-1}
                          aria-label="Selecionar mensagem"
                        />
                      )}
                    <div
                      className={`bubble ${m.direcao === 'out' ? 'out' : 'in'} ${m.mediaUrl && !sticker ? 'has-media' : ''} ${sticker ? 'sticker' : ''} ${emojiOnly ? 'emoji-only' : ''} ${m.tipo === 'blocked_24h' ? 'blocked' : ''} ${m.tipo === 'system' ? 'system' : ''} ${m.apagadaEm ? 'revoked' : ''}`}
                      onContextMenu={(e) => {
                        if (isSys) return
                        e.preventDefault()
                        setMsgMenu({ msg: m, x: e.clientX, y: e.clientY })
                        setReactFor(null)
                      }}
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
                      {m.encaminhada && !m.apagadaEm && (
                        <div className="msg-forwarded-label">Encaminhada</div>
                      )}
                      {m.replyPreview && !m.apagadaEm && <MsgReplyQuote preview={m.replyPreview} />}
                      {m.apagadaEm ? (
                        <div className="bubble-text muted">Mensagem apagada</div>
                      ) : (
                        <>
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
                          {!m.mediaUrl &&
                            (m.tipo === 'sticker' ||
                              m.tipo === 'image' ||
                              m.tipo === 'audio' ||
                              m.tipo === 'video') && (
                              <div className="bubble-media-fallback">
                                Não foi possível baixar
                                <button
                                  type="button"
                                  className="btn-ghost"
                                  disabled={rebaixando === m.id}
                                  onClick={() => {
                                    setRebaixando(m.id)
                                    api<{ ok: boolean }>(`/api/mensagens/${m.id}/rebaixar`, {
                                      method: 'POST',
                                    })
                                      .then(async () => {
                                        if (selRef.current) await openConv(selRef.current)
                                      })
                                      .catch((e) =>
                                        setErro(
                                          e instanceof Error ? e.message : 'Não foi possível baixar',
                                        ),
                                      )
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
                        </>
                      )}
                      {!m.apagadaEm && (
                        <MsgReactions
                          reactions={m.reactions || []}
                          onToggle={(emoji) => void reactMsg(m, emoji)}
                        />
                      )}
                      {reactFor?.id === m.id && (
                        <MsgReactPicker
                          onPick={(emoji) => void reactMsg(m, emoji)}
                          onClose={() => setReactFor(null)}
                        />
                      )}
                      <small>
                        {new Date(m.createdAt).toLocaleTimeString('pt-BR', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {m.editedAt ? ' · editada' : ''}
                        {m.direcao === 'out' && (
                          <span className={tickClass(m.status)} title={tickTitle(m.status)}>
                            {ticks(m.status)}
                          </span>
                        )}
                        {m.tipo === 'blocked_24h' ? ' · não enviado' : ''}
                      </small>
                    </div>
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
            ) : msgSelectMode ? (
              <MsgSelectBar
                count={msgSelected.size}
                onCopy={() => copyMsgs([...msgSelected])}
                onForward={() => setForwardIds([...msgSelected])}
                onDelete={() => {
                  if (!msgSelected.size) return
                  if (!window.confirm(`Apagar ${msgSelected.size} mensagem(ns) só no painel?`)) return
                  void api('/api/mensagens/acoes', {
                    method: 'POST',
                    body: JSON.stringify({
                      ids: [...msgSelected],
                      action: 'delete_painel',
                    }),
                  })
                    .then(async () => {
                      setMsgSelectMode(false)
                      setMsgSelected(new Set())
                      if (sel) await openConv(sel)
                      setMsg('Apagadas no painel.')
                    })
                    .catch((e) => setErro(e instanceof Error ? e.message : 'Falha ao apagar'))
                }}
                onCancel={() => {
                  setMsgSelectMode(false)
                  setMsgSelected(new Set())
                }}
              />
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

            {replyTo && (
              <div className="msg-reply-draft">
                <MsgReplyQuote
                  preview={{
                    texto: (replyTo.texto || replyTo.mediaNome || '[mídia]').slice(0, 240),
                    direcao: replyTo.direcao,
                    remetente: replyTo.remetenteNome || undefined,
                  }}
                  onClear={() => setReplyTo(null)}
                />
              </div>
            )}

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

      {msgMenu && (
        <MsgContextMenu
          x={msgMenu.x}
          y={msgMenu.y}
          canEdit={canEditOutbound(msgMenu.msg.createdAt, msgMenu.msg.direcao, msgMenu.msg.apagadaEm)}
          canDeleteWa={msgMenu.msg.direcao === 'out' && !msgMenu.msg.apagadaEm}
          onClose={() => setMsgMenu(null)}
          onAction={(a) => void onMsgAction(a, msgMenu.msg)}
        />
      )}

      <MsgForwardModal
        open={Boolean(forwardIds?.length)}
        conversas={lista
          .filter((c) => c.id !== sel)
          .map((c) => ({
            id: c.id,
            label: `${nomeDe(c) || c.telefoneFmt || c.telefone}${c.isGrupo ? ' (grupo)' : ''}`,
          }))}
        onClose={() => setForwardIds(null)}
        onConfirm={(destIds) => {
          const ids = forwardIds || []
          setForwardIds(null)
          void (async () => {
            try {
              for (const mid of ids) {
                await api(`/api/mensagens/${mid}/encaminhar`, {
                  method: 'POST',
                  body: JSON.stringify({ conversaIds: destIds }),
                })
              }
              setMsgSelectMode(false)
              setMsgSelected(new Set())
              setMsg('Encaminhada(s).')
              await loadLista()
            } catch (e) {
              setErro(e instanceof Error ? e.message : 'Falha ao encaminhar')
            }
          })()
        }}
      />

      {editMsg && (
        <MsgEditPrompt
          initial={editMsg.texto || ''}
          onClose={() => setEditMsg(null)}
          onSave={(t) => {
            const id = editMsg.id
            setEditMsg(null)
            void api(`/api/mensagens/${id}`, {
              method: 'PATCH',
              body: JSON.stringify({ texto: t }),
            })
              .then(async () => {
                if (sel) await openConv(sel)
                setMsg('Mensagem editada.')
              })
              .catch((e) => setErro(e instanceof Error ? e.message : 'Falha ao editar'))
          }}
        />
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
