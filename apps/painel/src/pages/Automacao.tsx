import { useEffect, useMemo, useState, type DragEvent, type FormEvent } from 'react'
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
  { id: 'inicio', label: 'Início', hint: 'Primeira mensagem que o cliente recebe' },
  { id: 'intermediacao', label: 'Handoff', hint: 'Quando passa para um atendente humano' },
  { id: 'opcoes', label: 'Menus', hint: 'Opções e menus que o cliente escolhe' },
  { id: 'finalizacao', label: 'Pedido', hint: 'Confirmação e encerramento do pedido' },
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
  const [busy, setBusy] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [newTitulo, setNewTitulo] = useState('')
  const [newBody, setNewBody] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)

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

  async function instalarPadrao() {
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      const res = await api<{ created: number; blocos: Bloco[] }>('/api/blocos/instalar-padrao', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setBlocos(res.blocos)
      setMsg(
        res.created > 0
          ? `${res.created} fluxo(s) padrão instalado(s).`
          : 'Fluxos padrão já estavam instalados.',
      )
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function criarBloco(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      const created = await api<Bloco>('/api/blocos', {
        method: 'POST',
        body: JSON.stringify({
          fase: faseAtiva,
          titulo: newTitulo.trim(),
          body: newBody.trim() || '…',
          tipo: 'text',
        }),
      })
      setShowNew(false)
      setNewTitulo('')
      setNewBody('')
      setMsg(`Bloco “${labelChave(created.chave)}” criado.`)
      await load()
      setOpenId(created.id)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function toggleAtivo(bloco: Bloco) {
    setErro('')
    try {
      await api(`/api/blocos/${bloco.id}`, {
        method: 'PUT',
        body: JSON.stringify({ ativo: !bloco.ativo }),
      })
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  async function deleteBloco(bloco: Bloco) {
    if (!window.confirm(`Excluir o bloco “${labelChave(bloco.chave)}”?`)) return
    setErro('')
    try {
      await api(`/api/blocos/${bloco.id}`, { method: 'DELETE' })
      if (openId === bloco.id) setOpenId(null)
      setMsg('Bloco excluído.')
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
  const totalBlocos = blocos.length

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
          <p className="muted">Mensagens e anexos que o WhatsApp envia em cada etapa do atendimento.</p>
        </div>
        <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
          {totalBlocos === 0 && (
            <button type="button" className="btn" disabled={busy} onClick={() => void instalarPadrao()}>
              {busy ? 'Instalando…' : 'Instalar fluxos padrão'}
            </button>
          )}
          <button
            type="button"
            className="btn secondary"
            disabled={busy}
            onClick={() => setShowNew((v) => !v)}
          >
            {showNew ? 'Fechar' : 'Novo bloco'}
          </button>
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

      {showNew && (
        <form className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }} onSubmit={criarBloco}>
          <header><h3>Novo bloco — {FASES.find((f) => f.id === faseAtiva)?.label}</h3></header>
          <div className="settings-grid2">
            <label>
              Título
              <input
                value={newTitulo}
                onChange={(e) => setNewTitulo(e.target.value)}
                placeholder="Ex.: Aviso de promoção"
                required
                autoFocus
              />
            </label>
            <label>
              Mensagem
              <input
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                placeholder="Texto que o cliente recebe"
              />
            </label>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn" type="submit" disabled={busy || !newTitulo.trim()}>
              Criar
            </button>
            <button type="button" className="btn-ghost" onClick={() => setShowNew(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      <div className="auto-list">
        {items.length === 0 ? (
          <div className="empty-card settings-empty">
            <h3>Nenhum bloco nesta fase</h3>
            <p className="muted">
              Instale os fluxos padrão ou crie um bloco de texto para o cliente receber nesta etapa.
            </p>
            <div className="row" style={{ justifyContent: 'center', gap: '0.5rem', marginTop: 8 }}>
              <button type="button" className="btn" disabled={busy} onClick={() => void instalarPadrao()}>
                Instalar fluxos padrão
              </button>
              <button type="button" className="btn secondary" onClick={() => setShowNew(true)}>
                Novo bloco
              </button>
            </div>
          </div>
        ) : (
          items.map((b) => (
            <BlocoEditor
              key={b.id}
              bloco={b}
              forceOpen={openId === b.id}
              onSave={save}
              onChanged={load}
              onError={setErro}
              onMsg={setMsg}
              onToggleAtivo={() => void toggleAtivo(b)}
              onDelete={() => void deleteBloco(b)}
            />
          ))
        )}
      </div>
    </div>
  )
}

function BlocoEditor({
  bloco,
  forceOpen,
  onSave,
  onChanged,
  onError,
  onMsg,
  onToggleAtivo,
  onDelete,
}: {
  bloco: Bloco
  forceOpen?: boolean
  onSave: (b: Bloco, body: string) => Promise<void>
  onChanged: () => Promise<void>
  onError: (s: string) => void
  onMsg: (s: string) => void
  onToggleAtivo: () => void
  onDelete: () => void
}) {
  const [open, setOpen] = useState(Boolean(forceOpen))
  const [body, setBody] = useState(extractBody(bloco.payloadJson))
  const [anexos, setAnexos] = useState(() => extractAnexos(bloco.payloadJson))
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [localMsg, setLocalMsg] = useState('')
  const choices = extractChoices(bloco.payloadJson)

  useEffect(() => {
    if (forceOpen) setOpen(true)
  }, [forceOpen])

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
    <article className={`auto-card ${dirty ? 'dirty' : ''} ${open ? 'open' : ''} ${bloco.ativo ? '' : 'off'}`}>
      <div className="auto-card-toggle-row">
        <button type="button" className="auto-card-toggle" onClick={() => setOpen((v) => !v)}>
          <div>
            <strong>{labelChave(bloco.chave)}</strong>
            <span className="muted">
              {TIPO_LABEL[bloco.tipo] || bloco.tipo} · {anexos.length} anexo(s)
              {!bloco.ativo ? ' · pausado' : ''}
            </span>
          </div>
          <span className="auto-chevron">{open ? '▾' : '▸'}</span>
        </button>
        <label className="switch" title={bloco.ativo ? 'Ativo no bot' : 'Pausado'}>
          <input type="checkbox" checked={bloco.ativo} onChange={onToggleAtivo} />
          <span />
        </label>
        <button type="button" className="btn-ghost danger-text" onClick={onDelete}>
          Excluir
        </button>
      </div>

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
