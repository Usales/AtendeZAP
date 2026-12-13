import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export type MsgReaction = { emoji: string; fromMe: boolean; participant?: string }

export type ReplyPreview = {
  texto: string
  direcao: string
  remetente?: string
}

const REACT_PRESET = ['👍', '❤️', '😂', '😮', '😢', '🙏']

export function MsgReplyQuote({
  preview,
  onClear,
}: {
  preview: ReplyPreview
  onClear?: () => void
}) {
  return (
    <div className={`msg-quote ${preview.direcao === 'out' ? 'out' : 'in'}`}>
      <div className="msg-quote-bar" aria-hidden />
      <div className="msg-quote-body">
        {preview.remetente ? <strong>{preview.remetente}</strong> : null}
        <span>{preview.texto}</span>
      </div>
      {onClear ? (
        <button type="button" className="btn-ghost msg-quote-x" onClick={onClear} title="Cancelar">
          ×
        </button>
      ) : null}
    </div>
  )
}

export function MsgReactions({
  reactions,
  onToggle,
}: {
  reactions: MsgReaction[]
  onToggle?: (emoji: string) => void
}) {
  if (!reactions.length) return null
  const counts = new Map<string, { n: number; mine: boolean }>()
  for (const r of reactions) {
    const cur = counts.get(r.emoji) || { n: 0, mine: false }
    cur.n += 1
    if (r.fromMe) cur.mine = true
    counts.set(r.emoji, cur)
  }
  return (
    <div className="msg-reactions">
      {[...counts.entries()].map(([emoji, v]) => (
        <button
          key={emoji}
          type="button"
          className={`msg-reaction-chip${v.mine ? ' mine' : ''}`}
          onClick={() => onToggle?.(emoji)}
        >
          {emoji}
          {v.n > 1 ? <small>{v.n}</small> : null}
        </button>
      ))}
    </div>
  )
}

export function MsgReactPicker({
  onPick,
  onClose,
}: {
  onPick: (emoji: string) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [onClose])
  return (
    <div className="msg-react-picker" ref={ref} role="dialog">
      {REACT_PRESET.map((e) => (
        <button key={e} type="button" onClick={() => onPick(e)}>
          {e}
        </button>
      ))}
    </div>
  )
}

export type MsgMenuAction =
  | 'reply'
  | 'react'
  | 'forward'
  | 'copy'
  | 'edit'
  | 'delete_wa'
  | 'delete_painel'
  | 'select'

export function MsgContextMenu({
  x,
  y,
  canEdit,
  canDeleteWa,
  onAction,
  onClose,
}: {
  x: number
  y: number
  canEdit: boolean
  canDeleteWa: boolean
  onAction: (a: MsgMenuAction) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const pad = 8
    const rect = el.getBoundingClientRect()
    setPos({
      left: Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad)),
      top: Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad)),
    })
  }, [x, y])
  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const items: { id: MsgMenuAction; label: string; disabled?: boolean }[] = [
    { id: 'reply', label: 'Responder' },
    { id: 'react', label: 'Reagir' },
    { id: 'forward', label: 'Encaminhar' },
    { id: 'copy', label: 'Copiar' },
    { id: 'edit', label: 'Editar', disabled: !canEdit },
    { id: 'delete_wa', label: 'Apagar para todos', disabled: !canDeleteWa },
    { id: 'delete_painel', label: 'Apagar só no painel' },
    { id: 'select', label: 'Selecionar' },
  ]

  return (
    <div
      ref={ref}
      className="msg-ctx-menu"
      style={{ left: pos.left, top: pos.top }}
      role="menu"
    >
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          role="menuitem"
          disabled={it.disabled}
          onClick={() => {
            if (it.disabled) return
            onAction(it.id)
            onClose()
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  )
}

export function MsgSelectBar({
  count,
  onCopy,
  onForward,
  onDelete,
  onCancel,
}: {
  count: number
  onCopy: () => void
  onForward: () => void
  onDelete: () => void
  onCancel: () => void
}) {
  return (
    <div className="msg-select-bar">
      <strong>{count} selecionada(s)</strong>
      <div className="msg-select-actions">
        <button type="button" className="btn secondary" disabled={!count} onClick={onCopy}>
          Copiar
        </button>
        <button type="button" className="btn secondary" disabled={!count} onClick={onForward}>
          Encaminhar
        </button>
        <button type="button" className="btn danger" disabled={!count} onClick={onDelete}>
          Apagar
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </div>
  )
}

export function MsgForwardModal({
  open,
  conversas,
  onConfirm,
  onClose,
}: {
  open: boolean
  conversas: { id: string; label: string }[]
  onConfirm: (ids: string[]) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!open) {
      setQ('')
      setPicked(new Set())
    }
  }, [open])
  if (!open) return null
  const filtered = conversas.filter((c) => c.label.toLowerCase().includes(q.toLowerCase())).slice(0, 40)
  return (
    <div className="msg-forward-backdrop" onClick={onClose}>
      <div className="msg-forward-modal" onClick={(e) => e.stopPropagation()} role="dialog">
        <header>
          <strong>Encaminhar para…</strong>
          <button type="button" className="btn-ghost" onClick={onClose}>
            ×
          </button>
        </header>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar conversa"
          autoFocus
        />
        <ul className="msg-forward-list">
          {filtered.map((c) => {
            const on = picked.has(c.id)
            return (
              <li key={c.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => {
                      setPicked((prev) => {
                        const next = new Set(prev)
                        if (next.has(c.id)) next.delete(c.id)
                        else if (next.size < 5) next.add(c.id)
                        return next
                      })
                    }}
                  />
                  <span>{c.label}</span>
                </label>
              </li>
            )
          })}
          {!filtered.length && <li className="muted">Nenhuma conversa</li>}
        </ul>
        <footer>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn"
            disabled={!picked.size}
            onClick={() => onConfirm([...picked])}
          >
            Encaminhar ({picked.size})
          </button>
        </footer>
      </div>
    </div>
  )
}

export function canEditOutbound(createdAt: string, direcao: string, apagadaEm?: string | null) {
  if (direcao !== 'out' || apagadaEm) return false
  return Date.now() - new Date(createdAt).getTime() <= 15 * 60 * 1000
}

export function MsgEditPrompt({
  initial,
  onSave,
  onClose,
}: {
  initial: string
  onSave: (t: string) => void
  onClose: () => void
}): ReactNode {
  const [t, setT] = useState(initial)
  return (
    <div className="msg-forward-backdrop" onClick={onClose}>
      <div className="msg-forward-modal" onClick={(e) => e.stopPropagation()}>
        <header>
          <strong>Editar mensagem</strong>
          <button type="button" className="btn-ghost" onClick={onClose}>
            ×
          </button>
        </header>
        <textarea rows={4} value={t} onChange={(e) => setT(e.target.value)} autoFocus />
        <footer>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn"
            disabled={!t.trim()}
            onClick={() => onSave(t.trim())}
          >
            Salvar
          </button>
        </footer>
      </div>
    </div>
  )
}
