import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { api, getUser, openEvents } from '../api'
import { UserAvatar } from '../EditPerfilModal'

type TicketStatus = 'em_espera' | 'em_atendimento' | 'fora_hora' | 'encerrado'
type Prioridade = 'baixa' | 'normal' | 'alta' | 'urgente'

type Ticket = {
  id: string
  numero: number
  empresaId: string
  status: TicketStatus
  prioridade: Prioridade
  assunto: string
  tags: string[]
  assigneeId: string | null
  ultimaMsgAt: string
  encerradoAt: string | null
  createdAt: string
  updatedAt: string
  empresa: { id: string; nome: string; slug: string } | null
  assignee: { id: string; nome: string; perfil: string } | null
  preview: string
}

type Msg = {
  id: string
  ticketId: string | null
  texto: string
  file: string | null
  mime: string | null
  nomeFile: string | null
  interna: boolean
  createdAt: string
  autor: {
    id: string
    nome: string
    perfil: string
    hasFoto?: boolean
    fotoUrl?: string | null
  }
}

const VIEWS: { id: TicketStatus; label: string }[] = [
  { id: 'em_espera', label: 'Em espera' },
  { id: 'em_atendimento', label: 'Em atendimento' },
  { id: 'fora_hora', label: 'Fora de hora' },
  { id: 'encerrado', label: 'Encerrado' },
]

const PRIOS: Prioridade[] = ['baixa', 'normal', 'alta', 'urgente']

function fmtClock(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

function fmtWhen(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return fmtClock(iso)
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
}

export function SuporteInboxPage() {
  const me = getUser()
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [view, setView] = useState<TicketStatus>('em_espera')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [texto, setTexto] = useState('')
  const [modo, setModo] = useState<'resposta' | 'nota'>('resposta')
  const [erro, setErro] = useState('')
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)

  const selected = useMemo(
    () => tickets.find((t) => t.id === selectedId) || null,
    [tickets, selectedId],
  )

  const counts = useMemo(() => {
    const c: Record<TicketStatus, number> = {
      em_espera: 0,
      em_atendimento: 0,
      fora_hora: 0,
      encerrado: 0,
    }
    for (const t of tickets) c[t.status] = (c[t.status] || 0) + 1
    return c
  }, [tickets])

  const lista = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return tickets
      .filter((t) => t.status === view)
      .filter((t) => {
        if (!needle) return true
        return (
          String(t.numero).includes(needle) ||
          t.assunto.toLowerCase().includes(needle) ||
          (t.empresa?.nome || '').toLowerCase().includes(needle)
        )
      })
  }, [tickets, view, q])

  async function loadTickets() {
    const list = await api<Ticket[]>('/api/suporte/tickets')
    setTickets(list)
  }

  async function fetchMsgs(ticketId: string) {
    return api<Msg[]>(`/api/suporte/mensagens?ticketId=${encodeURIComponent(ticketId)}`)
  }

  useEffect(() => {
    loadTickets().catch((e) => setErro(e instanceof Error ? e.message : 'Erro'))
  }, [])

  useEffect(() => {
    if (!selectedId) {
      setMsgs([])
      return
    }
    let cancelled = false
    fetchMsgs(selectedId)
      .then((list) => {
        if (!cancelled) setMsgs(list)
      })
      .catch((e) => {
        if (!cancelled) setErro(e instanceof Error ? e.message : 'Erro')
      })
    return () => {
      cancelled = true
    }
  }, [selectedId])

  // Ao trocar de view, mantém o ticket se ainda estiver nela; senão pega o primeiro.
  useEffect(() => {
    if (!tickets.length) return
    const inView = tickets.filter((t) => t.status === view)
    setSelectedId((prev) => {
      if (prev && inView.some((t) => t.id === prev)) return prev
      return inView[0]?.id ?? null
    })
  }, [view, tickets])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [msgs.length])

  useEffect(() => {
    const unsub = openEvents((name, data) => {
      if (name === 'suporte_ticket') {
        const t = data as Ticket
        if (!t?.id) return
        setTickets((prev) => {
          const i = prev.findIndex((x) => x.id === t.id)
          if (i < 0) return [t, ...prev]
          const next = [...prev]
          next[i] = { ...next[i]!, ...t }
          return next.sort(
            (a, b) => new Date(b.ultimaMsgAt).getTime() - new Date(a.ultimaMsgAt).getTime(),
          )
        })
        return
      }
      if (name === 'suporte') {
        const m = data as Msg
        if (!m?.id || !m.ticketId) return
        if (m.ticketId !== selectedId) return
        setMsgs((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))
      }
    })
    return unsub
  }, [selectedId])

  async function patchTicket(patch: Partial<Ticket> & { tags?: string[] }) {
    if (!selectedId) return
    setBusy(true)
    setErro('')
    try {
      const updated = await api<Ticket>(`/api/suporte/tickets/${selectedId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      })
      setTickets((prev) => prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)))
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function assumir() {
    if (!selectedId) return
    setBusy(true)
    setErro('')
    try {
      const updated = await api<Ticket>(`/api/suporte/tickets/${selectedId}/assumir`, {
        method: 'POST',
        body: '{}',
      })
      setTickets((prev) => prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)))
      setView('em_atendimento')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function encerrar() {
    if (!selectedId) return
    setBusy(true)
    setErro('')
    try {
      const updated = await api<Ticket>(`/api/suporte/tickets/${selectedId}/encerrar`, {
        method: 'POST',
        body: '{}',
      })
      setTickets((prev) => prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)))
      setView('encerrado')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function enviar(e?: FormEvent) {
    e?.preventDefault()
    const t = texto.trim()
    if (!t || !selectedId || busy) return
    if (selected?.status === 'encerrado' && modo === 'resposta') {
      setErro('Ticket encerrado. Aguarde o cliente abrir um novo.')
      return
    }
    setBusy(true)
    setErro('')
    try {
      const created = await api<Msg>('/api/suporte/mensagens', {
        method: 'POST',
        body: JSON.stringify({
          texto: t,
          ticketId: selectedId,
          interna: modo === 'nota',
        }),
      })
      setTexto('')
      setMsgs((prev) => (prev.some((x) => x.id === created.id) ? prev : [...prev, created]))
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="zd-agent">
      <aside className="zd-views">
        <div className="zd-views-head">
          <strong>Suporte</strong>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar #, assunto, empresa…"
            aria-label="Buscar tickets"
          />
        </div>
        <nav className="zd-view-tabs" aria-label="Views de tickets">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className={view === v.id ? 'on' : ''}
              onClick={() => setView(v.id)}
            >
              <span>{v.label}</span>
              <span className="zd-count">{counts[v.id]}</span>
            </button>
          ))}
        </nav>
        <div className="zd-ticket-list">
          {lista.length === 0 && <p className="muted zd-empty">Nenhum ticket nesta view.</p>}
          {lista.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`zd-ticket-row ${selectedId === t.id ? 'on' : ''}`}
              onClick={() => setSelectedId(t.id)}
            >
              <div className="zd-ticket-row-top">
                <span className="zd-num">#{t.numero}</span>
                <span className={`zd-prio zd-prio-${t.prioridade}`}>{t.prioridade}</span>
                <span className="muted">{fmtWhen(t.ultimaMsgAt)}</span>
              </div>
              <strong className="zd-assunto">{t.assunto || 'Sem assunto'}</strong>
              <small className="muted">{t.empresa?.nome || 'Empresa'}</small>
              {t.preview ? <span className="zd-preview">{t.preview}</span> : null}
            </button>
          ))}
        </div>
      </aside>

      <section className="zd-thread">
        {!selected ? (
          <div className="zd-thread-empty muted">Selecione um ticket à esquerda.</div>
        ) : (
          <>
            <header className="zd-thread-head">
              <div>
                <strong title={`#${selected.numero} · ${selected.assunto || 'Sem assunto'}`}>
                  #{selected.numero} · {selected.assunto || 'Sem assunto'}
                </strong>
                <small className="muted">{selected.empresa?.nome}</small>
              </div>
              <div className="zd-thread-actions">
                {selected.status !== 'encerrado' && selected.assigneeId !== me?.id && (
                  <button type="button" className="btn" disabled={busy} onClick={() => void assumir()}>
                    Assumir
                  </button>
                )}
                {selected.status !== 'encerrado' && (
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={busy}
                    onClick={() => void encerrar()}
                  >
                    Encerrar
                  </button>
                )}
              </div>
            </header>

            {erro && (
              <div className="flash-msg">
                <span className="error">{erro}</span>
              </div>
            )}

            <div className="zd-msgs">
              {msgs.length === 0 && (
                <div className="day-divider">Sem mensagens neste ticket</div>
              )}
              {msgs.map((m) => {
                const mine = m.autor.id === me?.id
                return (
                  <div
                    key={m.id}
                    className={`bubble ${mine ? 'out' : 'in'} ${m.interna ? 'zd-note' : ''}`}
                  >
                    {m.interna && <span className="zd-note-badge">Nota interna</span>}
                    {!mine && (
                      <div className="suporte-wa-author">
                        <UserAvatar
                          userId={m.autor.id}
                          nome={m.autor.nome}
                          fotoUrl={m.autor.fotoUrl}
                          hasFoto={Boolean(m.autor.hasFoto)}
                        />
                        <span>
                          {m.autor.perfil === 'super_admin' ? 'Suporte' : m.autor.nome}
                        </span>
                      </div>
                    )}
                    {m.texto && <div className="suporte-wa-text">{m.texto}</div>}
                    <small>
                      {fmtClock(m.createdAt)}
                      {mine && <span className="tick sent"> ✓</span>}
                    </small>
                  </div>
                )
              })}
              <div ref={bottomRef} />
            </div>

            <form className="zd-compose" onSubmit={(e) => void enviar(e)}>
              <div className="zd-compose-tabs">
                <button
                  type="button"
                  className={modo === 'resposta' ? 'on' : ''}
                  onClick={() => setModo('resposta')}
                >
                  Resposta
                </button>
                <button
                  type="button"
                  className={modo === 'nota' ? 'on' : ''}
                  onClick={() => setModo('nota')}
                >
                  Nota interna
                </button>
              </div>
              <textarea
                rows={3}
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                placeholder={modo === 'nota' ? 'Nota só para operadores…' : 'Resposta pública…'}
                maxLength={4000}
                disabled={busy}
              />
              <div className="zd-compose-foot">
                <span className="muted">
                  {modo === 'nota' ? 'Cliente não vê esta nota.' : 'Visível para o cliente.'}
                </span>
                <button className="btn" type="submit" disabled={busy || !texto.trim()}>
                  Enviar
                </button>
              </div>
            </form>
          </>
        )}
      </section>

      <aside className="zd-props">
        <h3>Propriedades</h3>
        {!selected ? (
          <p className="muted">—</p>
        ) : (
          <div className="zd-props-fields">
            <label>
              Status
              <select
                value={selected.status}
                disabled={busy}
                onChange={(e) => void patchTicket({ status: e.target.value as TicketStatus })}
              >
                {VIEWS.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Prioridade
              <select
                value={selected.prioridade}
                disabled={busy}
                onChange={(e) => void patchTicket({ prioridade: e.target.value as Prioridade })}
              >
                {PRIOS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Responsável
              <input
                readOnly
                value={selected.assignee?.nome || '—'}
              />
            </label>
            <label>
              Empresa
              <input readOnly value={selected.empresa?.nome || '—'} />
            </label>
            <label>
              Criado
              <input
                readOnly
                value={new Date(selected.createdAt).toLocaleString('pt-BR')}
              />
            </label>
            <label>
              Atualizado
              <input
                readOnly
                value={new Date(selected.updatedAt).toLocaleString('pt-BR')}
              />
            </label>
            {selected.tags.length > 0 && (
              <div className="zd-tags">
                {selected.tags.map((tag) => (
                  <span key={tag} className="zd-tag">
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
