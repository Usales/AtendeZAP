import { useEffect, useRef, useState } from 'react'
import { api } from '../api'

function parseTextos(raw?: string | null): Record<string, unknown> {
  try {
    const p = JSON.parse(raw || '{}') as unknown
    return p && typeof p === 'object' ? (p as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

type Props = {
  /** Chave em textosJson, ex.: lojaTitulo */
  field: string
  defaultLabel: string
  /** Evento custom pra atualizar o menu (az-nav-label) */
  eventName?: string
  className?: string
}

export function EditableStoreTitle({
  field,
  defaultLabel,
  eventName = 'az-nav-label',
  className = '',
}: Props) {
  const [label, setLabel] = useState(defaultLabel)
  const [textos, setTextos] = useState<Record<string, unknown>>({})
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    api<{ textosJson?: string }>('/api/config')
      .then((cfg) => {
        const t = parseTextos(cfg?.textosJson)
        setTextos(t)
        const nome = String(t[field] || '').trim() || defaultLabel
        setLabel(nome)
      })
      .catch(() => {})
  }, [field, defaultLabel])

  useEffect(() => {
    if (!editing) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [editing])

  async function salvar() {
    const nome = draft.trim() || defaultLabel
    setSaving(true)
    try {
      const next = { ...textos, [field]: nome }
      const saved = await api<{ textosJson?: string }>('/api/config', {
        method: 'PUT',
        body: JSON.stringify({ textosJson: JSON.stringify(next) }),
      })
      const t = parseTextos(saved?.textosJson)
      setTextos(t)
      setLabel(nome)
      setEditing(false)
      window.dispatchEvent(new CustomEvent(eventName, { detail: { field, label: nome } }))
    } catch {
      // mantém rascunho aberto
    } finally {
      setSaving(false)
    }
  }

  if (editing) {
    return (
      <form
        className="settings-title-form"
        onSubmit={(e) => {
          e.preventDefault()
          void salvar()
        }}
      >
        <input
          ref={inputRef}
          className="settings-title-input"
          value={draft}
          maxLength={40}
          disabled={saving}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (!saving) void salvar()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setEditing(false)
              setDraft(label)
            }
          }}
        />
      </form>
    )
  }

  return (
    <h2 className={`settings-title-editable ${className}`.trim()}>
      <span>{label}</span>
      <button
        type="button"
        className="settings-title-pencil"
        title="Renomear"
        aria-label={`Renomear ${defaultLabel}`}
        onClick={() => {
          setDraft(label)
          setEditing(true)
        }}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
          <path
            fill="currentColor"
            d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"
          />
        </svg>
      </button>
    </h2>
  )
}
