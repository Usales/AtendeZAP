import { useEffect, useMemo, useState, type DragEvent } from 'react'
import { api, getToken, getEmpresaId } from '../api'

type BlocoAnexo = {
  id: string
  tipo: 'image' | 'video' | 'audio' | 'document'
  nome: string
  mime: string
  file: string
}

type Bloco = {
  id: string
  fase: string
  chave: string
  tipo: string
  payloadJson: string
  ativo: boolean
  ordem: number
}

const FASES = [
  { id: 'inicio', label: 'Início', hint: 'Saudação' },
  { id: 'intermediacao', label: 'Handoff', hint: 'Atendente' },
  { id: 'opcoes', label: 'Menus', hint: 'Opções' },
  { id: 'finalizacao', label: 'Pedido', hint: 'Confirmação' },
] as const

const CHAVE_LABEL: Record<string, string> = {
  saudacao: 'Saudação',
  aviso_humano: 'Aviso ao passar para humano',
  menu_principal: 'Menu principal',
  pedido_recebido: 'Pedido recebido',
}

const TIPO_LABEL: Record<string, string> = {
  text: 'Texto',
  list: 'Lista',
  button: 'Botões',
  location: 'Localização',
}

function labelChave(chave: string) {
  return CHAVE_LABEL[chave] || chave.replace(/_/g, ' ')
}

function extractBody(payloadJson: string): string {
  try {
    const p = JSON.parse(payloadJson) as {
      text?: { body?: string }
      interactive?: { body?: { text?: string }; action?: { buttons?: { reply?: { title?: string } }[]; sections?: { rows?: { title?: string }[] }[] } }
    }
    return p.text?.body || p.interactive?.body?.text || ''
  } catch {
    return ''
  }
}

function extractChoices(payloadJson: string): string[] {
  try {
    const p = JSON.parse(payloadJson) as {
      interactive?: {
        action?: {
          buttons?: { reply?: { title?: string } }[]
          sections?: { rows?: { title?: string }[] }[]
        }
      }
    }
    const buttons = p.interactive?.action?.buttons?.map((b) => b.reply?.title || '').filter(Boolean) || []
    const rows =
      p.interactive?.action?.sections?.flatMap((s) => s.rows?.map((r) => r.title || '') || []) || []
    return [...buttons, ...rows].filter(Boolean) as string[]
  } catch {
    return []
  }
}

function extractAnexos(payloadJson: string): BlocoAnexo[] {
  try {
    const p = JSON.parse(payloadJson) as { anexos?: BlocoAnexo[] }
    return Array.isArray(p.anexos) ? p.anexos : []
  } catch {
    return []
  }
}

function patchBody(payloadJson: string, body: string): string {
  try {
    const p = JSON.parse(payloadJson) as Record<string, unknown>
    if (p.type === 'text' && p.text && typeof p.text === 'object') {
      ;(p.text as { body: string }).body = body
      return JSON.stringify(p)
    }
    if (p.type === 'interactive' && p.interactive && typeof p.interactive === 'object') {
      const i = p.interactive as { body?: { text?: string } }
      i.body = { ...(i.body ?? {}), text: body }
      return JSON.stringify(p)
    }
  } catch {
    /* fallthrough */
  }
  const anexos = extractAnexos(payloadJson)
  return JSON.stringify({ type: 'text', text: { body }, anexos })
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'))
    reader.readAsDataURL(file)
  })
}

function AnexoThumb({ blocoId, anexo }: { blocoId: string; anexo: BlocoAnexo }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let objectUrl = ''
    let cancelled = false
    ;(async () => {
      const headers = new Headers()
      const token = getToken()
      const empresaId = getEmpresaId()
      if (token) headers.set('Authorization', `Bearer ${token}`)
      if (empresaId) headers.set('X-Empresa-Id', empresaId)
      const res = await fetch(`/api/blocos/${blocoId}/anexos/${anexo.id}/file`, {
        headers,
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
  }, [blocoId, anexo.id])
  if (!url) return <span className="badge">{anexo.tipo}</span>
  return <img src={url} alt={anexo.nome} className="anexo-thumb" />
}

export function AutomacaoPage() {
  const [blocos, setBlocos] = useState<Bloco[]>([])
  const [faseAtiva, setFaseAtiva] = useState<string>('inicio')
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [loading, setLoading] = useState(true)

  async function load() {
    setBlocos(await api<Bloco[]>('/api/blocos'))
  }

  useEffect(() => {
    setLoading(true)
    load()
      .catch((e) => setErro(e.message))
      .finally(() => setLoading(false))
  }, [])

  async function save(bloco: Bloco, body: string) {
    setMsg('')
    setErro('')
    try {
      await api(`/api/blocos/${bloco.id}`, {
        method: 'PUT',
        body: JSON.stringify({ payloadJson: patchBody(bloco.payloadJson, body) }),
      })
      setMsg(`${labelChave(bloco.chave)} salvo.`)
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  const porFase = useMemo(() => {
    const map = new Map<string, Bloco[]>()
    for (const f of FASES) map.set(f.id, [])
    for (const b of blocos) {
      const list = map.get(b.fase) ?? []
      list.push(b)
      map.set(b.fase, list)
    }
    return map
  }, [blocos])

  const items = porFase.get(faseAtiva) ?? []

  if (loading) {
    return (
      <div className="settings-page">
        <div className="settings-skel">
          <div className="skel line w40" style={{ height: 28 }} />
          <div className="skel" style={{ height: 280, marginTop: 16 }} />
        </div>
      </div>
    )
  }

  return (
    <div className="settings-page auto-page">
      <div className="settings-top">
        <div>
          <h2>Fluxos do bot</h2>
          <p className="muted">Mensagens e anexos que o WhatsApp envia em cada etapa.</p>
        </div>
      </div>

      <div className="settings-tabs auto-fase-tabs">
        {FASES.map((f) => (
          <button
            key={f.id}
            type="button"
            className={faseAtiva === f.id ? 'on' : ''}
            onClick={() => setFaseAtiva(f.id)}
          >
            {f.label}
            <span className="tab-count">{porFase.get(f.id)?.length ?? 0}</span>
          </button>
        ))}
      </div>

      {(msg || erro) && (
        <div className="settings-flash">
          {msg && <span className="ok">{msg}</span>}
          {erro && <span className="error">{erro}</span>}
        </div>
      )}

      <div className="auto-fase-hint muted">
        {FASES.find((f) => f.id === faseAtiva)?.hint}
      </div>

      <div className="auto-list">
        {items.length === 0 ? (
          <div className="empty-card settings-empty">
            <h3>Nenhum bloco nesta fase</h3>
            <p className="muted">Os blocos vêm do seed da empresa.</p>
          </div>
        ) : (
          items.map((b) => (
            <BlocoEditor
              key={b.id}
              bloco={b}
              onSave={save}
              onChanged={load}
              onError={setErro}
              onMsg={setMsg}
            />
          ))
        )}
      </div>
    </div>
  )
}

function BlocoEditor({
  bloco,
  onSave,
  onChanged,
  onError,
  onMsg,
}: {
  bloco: Bloco
  onSave: (b: Bloco, body: string) => Promise<void>
  onChanged: () => Promise<void>
  onError: (s: string) => void
  onMsg: (s: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState(extractBody(bloco.payloadJson))
  const [anexos, setAnexos] = useState(() => extractAnexos(bloco.payloadJson))
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [localMsg, setLocalMsg] = useState('')
  const choices = extractChoices(bloco.payloadJson)

  useEffect(() => {
    setBody(extractBody(bloco.payloadJson))
    setAnexos(extractAnexos(bloco.payloadJson))
    setDirty(false)
  }, [bloco.payloadJson])

  async function addFiles(files: FileList | null) {
    if (!files?.length) return
    setBusy(true)
    onError('')
    try {
      for (const file of Array.from(files)) {
        const dataBase64 = await readFileAsBase64(file)
        const res = await api<{ anexo: BlocoAnexo }>(`/api/blocos/${bloco.id}/anexos`, {
          method: 'POST',
          body: JSON.stringify({
            nome: file.name,
            mime: file.type || 'application/octet-stream',
            dataBase64,
          }),
        })
        setAnexos((prev) => [...prev, res.anexo])
      }
      setLocalMsg('Anexo adicionado.')
      onMsg('Anexo(s) adicionados.')
      await onChanged()
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Falha ao anexar')
    } finally {
      setBusy(false)
    }
  }

  async function removeAnexo(anexoId: string) {
    setBusy(true)
    try {
      await api(`/api/blocos/${bloco.id}/anexos/${anexoId}`, { method: 'DELETE' })
      setAnexos((prev) => prev.filter((a) => a.id !== anexoId))
      setLocalMsg('Anexo removido.')
      await onChanged()
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Falha ao remover')
    } finally {
      setBusy(false)
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    void addFiles(e.dataTransfer.files)
  }

  return (
    <article className={`auto-card ${dirty ? 'dirty' : ''} ${open ? 'open' : ''}`}>
      <button type="button" className="auto-card-toggle" onClick={() => setOpen((v) => !v)}>
        <div>
          <strong>{labelChave(bloco.chave)}</strong>
          <span className="muted">{TIPO_LABEL[bloco.tipo] || bloco.tipo} · {anexos.length} anexo(s)</span>
        </div>
        <span className="auto-chevron">{open ? '▾' : '▸'}</span>
      </button>

      {open && (
        <div className="auto-card-body">
          <div className="auto-split">
            <div>
              <label className="auto-field">
                Mensagem
                <textarea
                  rows={5}
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value)
                    setDirty(true)
                  }}
                />
              </label>

              {choices.length > 0 && (
                <div className="auto-choices">
                  <span className="muted">Opções do cliente</span>
                  <div className="row">
                    {choices.map((c) => (
                      <span key={c} className="chip">{c}</span>
                    ))}
                  </div>
                </div>
              )}

              <div
                className="anexo-drop"
                onDragOver={(e) => e.preventDefault()}
                onDrop={onDrop}
              >
                <div className="anexo-head">
                  <span>Anexos ({anexos.length})</span>
                  <label className={`anexo-add ${busy ? 'busy' : ''}`}>
                    {busy ? '…' : 'Enviar arquivo'}
                    <input
                      type="file"
                      accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.txt"
                      multiple
                      hidden
                      disabled={busy}
                      onChange={(e) => {
                        void addFiles(e.target.files)
                        e.target.value = ''
                      }}
                    />
                  </label>
                </div>
                <p className="muted" style={{ fontSize: '0.78rem', margin: '0.35rem 0 0' }}>
                  Arraste arquivos aqui ou use o botão.
                </p>
                {anexos.length > 0 && (
                  <ul className="anexo-list">
                    {anexos.map((a) => (
                      <li key={a.id}>
                        {a.tipo === 'image' ? (
                          <AnexoThumb blocoId={bloco.id} anexo={a} />
                        ) : (
                          <span className="badge">{a.tipo}</span>
                        )}
                        <span className="anexo-name" title={a.nome}>{a.nome}</span>
                        <button type="button" className="btn-ghost" disabled={busy} onClick={() => removeAnexo(a.id)}>
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {localMsg && <p className="ok" style={{ fontSize: '0.85rem' }}>{localMsg}</p>}

              <footer className="auto-card-foot">
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !dirty}
                  onClick={() =>
                    onSave(bloco, body).then(() => {
                      setDirty(false)
                      setLocalMsg('Salvo.')
                    })
                  }
                >
                  Salvar mensagem
                </button>
                {dirty && <span className="dirty-pill">Não salvo</span>}
              </footer>
            </div>

            <aside className="wa-preview" aria-label="Preview">
              <div className="wa-preview-head">Como o cliente vê</div>
              <div className="wa-preview-body">
                <div className="wa-bubble">
                  <div>{body || '…'}</div>
                  {choices.length > 0 && (
                    <div className="wa-choices">
                      {choices.map((c) => (
                        <div key={c} className="wa-choice">{c}</div>
                      ))}
                    </div>
                  )}
                  {anexos.length > 0 && (
                    <div className="muted" style={{ fontSize: '0.75rem', marginTop: 6 }}>
                      + {anexos.length} anexo(s)
                    </div>
                  )}
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
    </article>
  )
}
