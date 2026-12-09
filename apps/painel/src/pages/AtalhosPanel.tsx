import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../api'

export type AtalhoRow = {
  id: string
  fase: string
  pasta: string
  titulo: string
  corpo: string
  tecla: string | null
  usuarioId: string | null
}

type Props = {
  onCount?: (n: number) => void
}

export function AtalhosPanel({ onCount }: Props) {
  const [rows, setRows] = useState<AtalhoRow[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [showNew, setShowNew] = useState(false)
  const [draft, setDraft] = useState({ titulo: '', corpo: '' })

  async function load() {
    const list = await api<AtalhoRow[]>('/api/atalhos')
    setRows(list)
    onCount?.(list.length)
  }

  useEffect(() => {
    let alive = true
    setLoading(true)
    api<AtalhoRow[]>('/api/atalhos')
      .then((list) => {
        if (!alive) return
        setRows(list)
        onCount?.(list.length)
      })
      .catch((e) => {
        if (alive) setErro(e.message)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [onCount])

  async function criar(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      await api('/api/atalhos', {
        method: 'POST',
        // ponytail: API ainda exige fase/pasta; atalho de inbox não usa isso na UI
        body: JSON.stringify({
          fase: 'atalho',
          pasta: 'geral',
          titulo: draft.titulo.trim(),
          corpo: draft.corpo.trim(),
        }),
      })
      setDraft({ titulo: '', corpo: '' })
      setShowNew(false)
      setMsg('Atalho criado.')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao criar')
    } finally {
      setBusy(false)
    }
  }

  async function salvar(id: string, patch: Pick<AtalhoRow, 'titulo' | 'corpo'>) {
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      await api(`/api/atalhos/${id}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      })
      setMsg('Atalho salvo.')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao salvar')
      throw err
    } finally {
      setBusy(false)
    }
  }

  async function excluir(row: AtalhoRow) {
    if (!window.confirm(`Excluir atalho “${row.titulo}”?`)) return
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      await api(`/api/atalhos/${row.id}`, { method: 'DELETE' })
      setMsg('Atalho excluído.')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao excluir')
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="settings-skel" style={{ margin: '0 1.35rem' }}>
        <div className="skel" style={{ height: 120 }} />
      </div>
    )
  }

  return (
    <>
      <div className="row" style={{ margin: '0 1.35rem 0.65rem', gap: '0.4rem', justifyContent: 'flex-end' }}>
        <button type="button" className="btn secondary" disabled={busy} onClick={() => setShowNew((v) => !v)}>
          {showNew ? 'Fechar' : 'Novo atalho'}
        </button>
      </div>

      {(msg || erro) && (
        <div className="settings-flash">
          {msg && <span className="ok">{msg}</span>}
          {erro && <span className="error">{erro}</span>}
        </div>
      )}

      {showNew && (
        <form className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }} onSubmit={criar}>
          <header>
            <h3>Novo atalho</h3>
          </header>
          <label>
            Título (chip na Inbox)
            <input
              value={draft.titulo}
              onChange={(e) => setDraft((d) => ({ ...d, titulo: e.target.value }))}
              required
              maxLength={40}
              autoFocus
            />
          </label>
          <label className="auto-field" style={{ display: 'block', marginTop: 8 }}>
            Mensagem enviada
            <textarea
              rows={4}
              value={draft.corpo}
              onChange={(e) => setDraft((d) => ({ ...d, corpo: e.target.value }))}
              required
            />
          </label>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn" type="submit" disabled={busy || !draft.titulo.trim() || !draft.corpo.trim()}>
              Criar
            </button>
            <button type="button" className="btn-ghost" onClick={() => setShowNew(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      <div className="auto-list">
        {rows.length === 0 && (
          <p className="muted" style={{ margin: '0 1.35rem' }}>
            Nenhum atalho. Crie o primeiro com “Novo atalho”.
          </p>
        )}
        {rows.map((row) => (
          <AtalhoEditor
            key={row.id}
            row={row}
            busy={busy}
            onSave={(patch) => salvar(row.id, patch)}
            onDelete={() => void excluir(row)}
          />
        ))}
      </div>
    </>
  )
}

function AtalhoEditor({
  row,
  busy,
  onSave,
  onDelete,
}: {
  row: AtalhoRow
  busy?: boolean
  onSave: (patch: Pick<AtalhoRow, 'titulo' | 'corpo'>) => Promise<void>
  onDelete: () => void
}) {
  const [open, setOpen] = useState(false)
  const [titulo, setTitulo] = useState(row.titulo)
  const [corpo, setCorpo] = useState(row.corpo)
  const [dirty, setDirty] = useState(false)
  const [localMsg, setLocalMsg] = useState('')

  useEffect(() => {
    setTitulo(row.titulo)
    setCorpo(row.corpo)
    setDirty(false)
  }, [row])

  const preview = row.corpo.replace(/\s+/g, ' ').trim().slice(0, 72)

  return (
    <article className={`auto-card ${dirty ? 'dirty' : ''} ${open ? 'open' : ''}`}>
      <div className="auto-card-toggle-row">
        <button type="button" className="auto-card-toggle" onClick={() => setOpen((v) => !v)}>
          <div>
            <strong>{row.titulo}</strong>
            <span className="muted">{preview}{row.corpo.length > 72 ? '…' : ''}</span>
          </div>
        </button>
        <div className="auto-card-aside">
          <button
            type="button"
            className={`auto-chevron-btn ${open ? 'open' : ''}`}
            aria-label={open ? 'Recolher' : 'Expandir'}
            onClick={() => setOpen((v) => !v)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
              <path
                fill="currentColor"
                d="M6.2 3.2a1 1 0 0 1 1.4 0l4.2 4.2a1 1 0 0 1 0 1.4L7.6 12.8a1 1 0 1 1-1.4-1.4L9.6 8 6.2 4.6a1 1 0 0 1 0-1.4z"
              />
            </svg>
          </button>
        </div>
      </div>

      {open && (
        <div className="auto-card-body">
          <div className="auto-split">
            <div>
              <label className="auto-field">
                Título
                <input
                  value={titulo}
                  maxLength={40}
                  onChange={(e) => {
                    setTitulo(e.target.value)
                    setDirty(true)
                    setLocalMsg('')
                  }}
                />
              </label>
              <label className="auto-field">
                Mensagem
                <textarea
                  rows={5}
                  value={corpo}
                  onChange={(e) => {
                    setCorpo(e.target.value)
                    setDirty(true)
                    setLocalMsg('')
                  }}
                />
              </label>
              {localMsg && <p className="ok" style={{ fontSize: '0.85rem' }}>{localMsg}</p>}
              <footer className="auto-card-foot">
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !dirty || !titulo.trim() || !corpo.trim()}
                  onClick={() =>
                    void onSave({
                      titulo: titulo.trim(),
                      corpo: corpo.trim(),
                    }).then(() => {
                      setDirty(false)
                      setLocalMsg('Salvo.')
                    })
                  }
                >
                  Salvar
                </button>
                {dirty && <span className="dirty-pill">Não salvo</span>}
                <button type="button" className="btn-ghost danger-text" disabled={busy} onClick={onDelete}>
                  Excluir
                </button>
              </footer>
            </div>
            <aside className="wa-preview" aria-label="Preview">
              <div className="wa-preview-head">Como o cliente vê</div>
              <div className="wa-preview-body">
                <div className="wa-bubble">
                  <div>{corpo || '…'}</div>
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
    </article>
  )
}
