import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { api, authFetchHeaders, getUser, openEvents } from '../api'
import { EMOJI_CATS, loadRecentEmojis, pushRecentEmoji } from '../emoji-data'
import { UserAvatar } from '../EditPerfilModal'
import { SuporteInboxPage } from './SuporteInbox'

type Msg = {
  id: string
  ticketId?: string | null
  texto: string
  file: string | null
  mime: string | null
  nomeFile: string | null
  interna?: boolean
  createdAt: string
  autor: {
    id: string
    nome: string
    perfil: string
    hasFoto?: boolean
    fotoUrl?: string | null
  }
}

type TicketBrief = {
  id: string
  status: string
  numero: number
}

type TypingPeer = { userId: string; nome: string; perfil: string }

function IconAttach() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path
        fill="currentColor"
        d="M16.5 6.5v10.2a4.5 4.5 0 0 1-9 0V6.1a2.9 2.9 0 0 1 5.8 0v9.7a1.3 1.3 0 0 1-2.6 0V7.2h1.5v8.6a2.8 2.8 0 0 0 5.6 0V6.1a4.4 4.4 0 0 0-8.8 0v10.6a5.9 5.9 0 0 0 11.8 0V6.5h-1.5z"
      />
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

function fmtClock(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

function AnexoBubble({ m }: { m: Msg }) {
  const [url, setUrl] = useState<string | null>(null)
  const isImg = Boolean(m.mime?.startsWith('image/'))

  useEffect(() => {
    if (!m.file || !isImg) return
    let objectUrl = ''
    let cancelled = false
    ;(async () => {
      const res = await fetch(`/api/suporte/mensagens/${m.id}/arquivo`, {
        headers: authFetchHeaders(),
        credentials: 'include',
      })
      if (!res.ok || cancelled) return
      const blob = await res.blob()
      objectUrl = URL.createObjectURL(blob)
      if (!cancelled) setUrl(objectUrl)
    })().catch(() => {})
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [m.id, m.file, isImg])

  async function openFile() {
    const res = await fetch(`/api/suporte/mensagens/${m.id}/arquivo`, {
      headers: authFetchHeaders(),
      credentials: 'include',
    })
    if (!res.ok) throw new Error('Não foi possível abrir o arquivo')
    const blob = await res.blob()
    const u = URL.createObjectURL(blob)
    window.open(u, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(u), 60_000)
  }

  if (isImg && url) {
    return (
      <button type="button" className="bubble-media" onClick={() => void openFile()}>
        <img src={url} alt={m.nomeFile || 'Imagem'} />
      </button>
    )
  }

  return (
    <button type="button" className="bubble-media-doc" onClick={() => void openFile()}>
      📎 {m.nomeFile || 'Arquivo'}
    </button>
  )
}

function SuportePortalPage() {
  const me = getUser()
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [ticket, setTicket] = useState<TicketBrief | null>(null)
  const [texto, setTexto] = useState('')
  const [erro, setErro] = useState('')
  const [busy, setBusy] = useState(false)
  const [wa, setWa] = useState('')
  const [typingPeers, setTypingPeers] = useState<TypingPeer[]>([])
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [emojiCat, setEmojiCat] = useState<'recentes' | string>('smileys')
  const [emojiRecent, setEmojiRecent] = useState<string[]>(() => loadRecentEmojis())
  const bottomRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const composeTaRef = useRef<HTMLTextAreaElement | null>(null)
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const typingStop = useRef<ReturnType<typeof setTimeout> | null>(null)
  const peerTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const emojiItems = useMemo(() => {
    if (emojiCat === 'recentes') return emojiRecent
    return EMOJI_CATS.find((c) => c.id === emojiCat)?.items ?? []
  }, [emojiCat, emojiRecent])

  async function load() {
    const [list, tickets] = await Promise.all([
      api<Msg[]>('/api/suporte/mensagens'),
      api<TicketBrief[]>('/api/suporte/tickets').catch(() => [] as TicketBrief[]),
    ])
    setMsgs(list.filter((m) => !m.interna))
    const open = tickets.find((t) => t.status !== 'encerrado')
    setTicket(open || tickets[0] || null)
  }

  useEffect(() => {
    load().catch((e) => setErro(e instanceof Error ? e.message : 'Erro'))
    api<{ supportWhatsapp?: string | null }>('/api/public/info')
      .then((info) => setWa((info.supportWhatsapp || '').replace(/\D/g, '')))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const unsub = openEvents((name, data) => {
      if (name === 'suporte') {
        const m = data as Msg
        if (!m?.id || m.interna) return
        setMsgs((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))
        if (m.autor.id !== me?.id) {
          setTypingPeers((prev) => prev.filter((p) => p.userId !== m.autor.id))
        }
        return
      }
      if (name === 'suporte_ticket') {
        const t = data as TicketBrief
        if (!t?.id) return
        setTicket((prev) => (prev && prev.id === t.id ? { ...prev, ...t } : prev || t))
        return
      }
      if (name !== 'suporte_typing') return
      const t = data as { userId?: string; nome?: string; perfil?: string; typing?: boolean }
      if (!t.userId || t.userId === me?.id) return
      const prevTimer = peerTimers.current.get(t.userId)
      if (prevTimer) clearTimeout(prevTimer)
      if (t.typing === false) {
        setTypingPeers((prev) => prev.filter((p) => p.userId !== t.userId))
        return
      }
      setTypingPeers((prev) => {
        if (prev.some((p) => p.userId === t.userId)) return prev
        return [...prev, { userId: t.userId!, nome: t.nome || 'Alguém', perfil: t.perfil || '' }]
      })
      peerTimers.current.set(
        t.userId,
        setTimeout(() => {
          setTypingPeers((prev) => prev.filter((p) => p.userId !== t.userId))
          peerTimers.current.delete(t.userId!)
        }, 3500),
      )
    })
    return () => {
      unsub()
      peerTimers.current.forEach((tm) => clearTimeout(tm))
      peerTimers.current.clear()
    }
  }, [me?.id])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [msgs.length, typingPeers.length])

  function pingTyping(on: boolean) {
    api('/api/suporte/typing', {
      method: 'POST',
      body: JSON.stringify({ typing: on }),
    }).catch(() => {})
  }

  function onTextoChange(value: string) {
    setTexto(value)
    if (!value.trim()) {
      if (typingStop.current) clearTimeout(typingStop.current)
      pingTyping(false)
      return
    }
    if (!typingTimer.current) {
      pingTyping(true)
      typingTimer.current = setTimeout(() => {
        typingTimer.current = null
      }, 1200)
    }
    if (typingStop.current) clearTimeout(typingStop.current)
    typingStop.current = setTimeout(() => pingTyping(false), 2200)
  }

  function insertEmoji(emoji: string) {
    const ta = composeTaRef.current
    const start = ta?.selectionStart ?? texto.length
    const end = ta?.selectionEnd ?? texto.length
    const next = `${texto.slice(0, start)}${emoji}${texto.slice(end)}`
    onTextoChange(next)
    setEmojiRecent(pushRecentEmoji(emoji))
    requestAnimationFrame(() => {
      if (!ta) return
      ta.focus()
      const pos = start + emoji.length
      ta.setSelectionRange(pos, pos)
    })
  }

  async function enviar(e?: FormEvent) {
    e?.preventDefault()
    const t = texto.trim()
    if (!t || busy) return
    setBusy(true)
    setErro('')
    setEmojiOpen(false)
    pingTyping(false)
    try {
      const created = await api<Msg>('/api/suporte/mensagens', {
        method: 'POST',
        body: JSON.stringify({ texto: t }),
      })
      setTexto('')
      setMsgs((prev) => (prev.some((x) => x.id === created.id) ? prev : [...prev, created]))
      void load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function onFile(files: FileList | null) {
    const f = files?.[0]
    if (!f || busy) return
    setBusy(true)
    setErro('')
    pingTyping(false)
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result || ''))
        r.onerror = () => reject(new Error('Falha ao ler arquivo'))
        r.readAsDataURL(f)
      })
      const created = await api<Msg>('/api/suporte/mensagens', {
        method: 'POST',
        body: JSON.stringify({
          texto: texto.trim() || undefined,
          nome: f.name,
          mime: f.type || 'application/octet-stream',
          dataBase64,
        }),
      })
      setTexto('')
      setMsgs((prev) => (prev.some((x) => x.id === created.id) ? prev : [...prev, created]))
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const rows = useMemo(() => {
    const out: ({ type: 'day'; key: string; label: string } | { type: 'msg'; key: string; msg: Msg })[] = []
    let lastDay = ''
    for (const m of msgs) {
      const dk = dayKey(m.createdAt)
      if (dk !== lastDay) {
        out.push({ type: 'day', key: `d-${dk}`, label: dayLabel(m.createdAt) })
        lastDay = dk
      }
      out.push({ type: 'msg', key: m.id, msg: m })
    }
    return out
  }, [msgs])

  const typingLabel = useMemo(() => {
    if (typingPeers.length === 0) return ''
    if (typingPeers.length === 1) {
      const p = typingPeers[0]!
      const who = p.perfil === 'super_admin' ? 'Suporte' : p.nome.split(/\s+/)[0] || p.nome
      return `${who} está digitando`
    }
    return 'Várias pessoas estão digitando'
  }, [typingPeers])

  return (
    <div className="suporte-wa">
      <header className="suporte-wa-head">
        <div className="who">
          <span className="nav-avatar suporte-wa-ava" aria-hidden>
            <svg viewBox="0 0 24 24" width="18" height="18">
              <path
                fill="currentColor"
                d="M12 1a9 9 0 0 0-9 9v5a3 3 0 0 0 3 3h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H5v-1a7 7 0 0 1 14 0v1h-2a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h1a3 3 0 0 0 3-3v-5a9 9 0 0 0-9-9z"
              />
            </svg>
          </span>
          <div className="suporte-wa-who-meta">
            <strong>Suporte AtendeZap</strong>
            <small className="muted">
              {typingLabel ? (
                <span className="suporte-typing-label">{typingLabel}…</span>
              ) : (
                'Operador · dúvidas, orientação e comprovantes'
              )}
            </small>
          </div>
        </div>
        {wa && (
          <a
            className="btn-ghost"
            href={`https://wa.me/${wa}?text=${encodeURIComponent('Olá! Preciso de suporte no AtendeZap.')}`}
            target="_blank"
            rel="noreferrer"
            title="Abrir no WhatsApp"
          >
            WhatsApp
          </a>
        )}
      </header>

      {erro && (
        <div className="flash-msg">
          <span className="error">{erro}</span>
        </div>
      )}

      {ticket?.status === 'encerrado' && (
        <div className="flash-msg">
          <span className="muted">
            Ticket #{ticket.numero} encerrado. Envie uma mensagem para abrir um novo.
          </span>
        </div>
      )}

      <div className="suporte-wa-thread">
        {rows.length === 0 && (
          <div className="day-divider">Início da conversa com o suporte</div>
        )}
        {rows.map((row) => {
          if (row.type === 'day') {
            return (
              <div key={row.key} className="day-divider">
                {row.label}
              </div>
            )
          }
          const m = row.msg
          const mine = m.autor.id === me?.id
          const isOp = m.autor.perfil === 'super_admin'
          return (
            <div key={m.id} className={`bubble ${mine ? 'out' : 'in'}`}>
              {!mine && (
                <div className="suporte-wa-author">
                  <UserAvatar
                    userId={m.autor.id}
                    nome={m.autor.nome}
                    fotoUrl={m.autor.fotoUrl}
                    hasFoto={Boolean(m.autor.hasFoto)}
                  />
                  <span>{isOp ? 'Suporte' : m.autor.nome}</span>
                </div>
              )}
              {m.file && <AnexoBubble m={m} />}
              {m.texto && <div className="suporte-wa-text">{m.texto}</div>}
              <small>
                {fmtClock(m.createdAt)}
                {mine && <span className="tick sent"> ✓</span>}
              </small>
            </div>
          )
        })}

        {typingPeers.length > 0 && (
          <div className="bubble in suporte-typing-bubble" aria-live="polite">
            <span className="suporte-typing-dots" aria-hidden>
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        className="appchat-compose"
        onSubmit={(e) => void enviar(e)}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/*,audio/*,.pdf,.doc,.docx"
          hidden
          onChange={(e) => {
            void onFile(e.target.files)
            e.target.value = ''
          }}
        />
        <button
          type="button"
          className="attach-btn"
          title="Anexar"
          aria-label="Anexar arquivo"
          disabled={busy}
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
            disabled={busy}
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
                    {emojiCat === 'recentes'
                      ? 'Nenhum recente ainda — escolha um emoji.'
                      : 'Sem emojis nesta categoria.'}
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
          onChange={(e) => onTextoChange(e.target.value)}
          placeholder="Mensagem"
          disabled={busy}
          maxLength={4000}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEmojiOpen(false)
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (texto.trim()) void enviar()
            }
          }}
        />
        <button className="send-btn" type="submit" disabled={busy || !texto.trim()} aria-label="Enviar">
          <IconSend />
        </button>
      </form>
    </div>
  )
}

export function SuporteChatPage() {
  if (getUser()?.perfil === 'super_admin') return <SuporteInboxPage />
  return <SuportePortalPage />
}
