import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'

type Campanha = {
  id: string
  titulo: string
  corpo: string
  status: string
  enviados: number
  falhas: number
  createdAt: string
  filtroJson?: string
}

type LocDraft = {
  lat: string
  lng: string
  name: string
  address: string
}

type AnexoDraft = {
  nome: string
  mime: string
  dataUrl: string
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = () => reject(new Error('Falha ao ler arquivo'))
    r.readAsDataURL(file)
  })
}

function parseFiltro(raw?: string) {
  try {
    return JSON.parse(raw || '{}') as {
      anexo?: { nome?: string; mime?: string }
      localizacao?: { lat?: number; lng?: number; name?: string; address?: string }
    }
  } catch {
    return {}
  }
}

export function CampanhasPage() {
  const [list, setList] = useState<Campanha[]>([])
  const [titulo, setTitulo] = useState('')
  const [corpo, setCorpo] = useState('')
  const [anexo, setAnexo] = useState<AnexoDraft | null>(null)
  const [loc, setLoc] = useState<LocDraft>({ lat: '', lng: '', name: '', address: '' })
  const [usarLoc, setUsarLoc] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const locOk = useMemo(() => {
    if (!usarLoc) return false
    const lat = Number(loc.lat)
    const lng = Number(loc.lng)
    return Number.isFinite(lat) && Number.isFinite(lng)
  }, [usarLoc, loc.lat, loc.lng])

  async function load() {
    setList(await api<Campanha[]>('/api/campanhas'))
  }

  useEffect(() => {
    load().catch((e) => setErro(e.message))
  }, [])

  async function onPickFile(file: File | null) {
    if (!file) return
    setErro('')
    if (file.size > 10 * 1024 * 1024) {
      setErro('Arquivo máximo 10MB')
      return
    }
    try {
      const dataUrl = await fileToDataUrl(file)
      setAnexo({ nome: file.name, mime: file.type || 'application/octet-stream', dataUrl })
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao anexar')
    }
  }

  function pegarMinhaLocalizacao() {
    setErro('')
    if (!navigator.geolocation) {
      setErro('Geolocalização não disponível neste navegador')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUsarLoc(true)
        setLoc((prev) => ({
          ...prev,
          lat: String(pos.coords.latitude),
          lng: String(pos.coords.longitude),
        }))
      },
      () => setErro('Não foi possível obter a localização (permissão negada?)'),
      { enableHighAccuracy: true, timeout: 12_000 },
    )
  }

  async function criar(e: FormEvent) {
    e.preventDefault()
    setErro('')
    setMsg('')
    if (!corpo.trim() && !anexo && !locOk) {
      setErro('Informe mensagem, anexo ou localização')
      return
    }
    try {
      await api('/api/campanhas', {
        method: 'POST',
        body: JSON.stringify({
          titulo,
          corpo: corpo.trim(),
          anexo: anexo
            ? { nome: anexo.nome, mime: anexo.mime, dataBase64: anexo.dataUrl }
            : undefined,
          localizacao: locOk
            ? {
                lat: Number(loc.lat),
                lng: Number(loc.lng),
                name: loc.name.trim() || undefined,
                address: loc.address.trim() || undefined,
              }
            : undefined,
        }),
      })
      setTitulo('')
      setCorpo('')
      setAnexo(null)
      setUsarLoc(false)
      setLoc({ lat: '', lng: '', name: '', address: '' })
      setMsg('Campanha criada (rascunho).')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function enviar(id: string) {
    if (!confirm('Enviar para clientes com aceitaPromo=true (máx 80)?')) return
    setBusy(true)
    setErro('')
    try {
      const r = await api<Campanha>(`/api/campanhas/${id}/enviar`, { method: 'POST', body: '{}' })
      setMsg(`Enviado: ${r.enviados} · Falhas: ${r.falhas}`)
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function excluir(c: Campanha) {
    if (!confirm(`Excluir a campanha “${c.titulo}”?`)) return
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      await api(`/api/campanhas/${c.id}`, { method: 'DELETE' })
      setMsg('Campanha excluída.')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  const podePreview = Boolean(titulo.trim() || corpo.trim() || anexo || locOk)

  return (
    <div>
      <div className="topbar">
        <div>
          <EditableStoreTitle field="campanhasTitulo" defaultLabel="Campanhas" />
          <p className="muted">Broadcast para quem aceitou promo. Templates Meta oficiais na próxima fase.</p>
        </div>
      </div>
      <form className="card" style={{ margin: '0 1.25rem 1rem' }} onSubmit={criar}>
        <label>
          Título
          <input value={titulo} onChange={(e) => setTitulo(e.target.value)} required />
        </label>
        <label>
          Mensagem
          <textarea
            rows={4}
            value={corpo}
            onChange={(e) => setCorpo(e.target.value)}
            placeholder="Texto da mensagem (opcional se houver anexo ou localização)"
          />
        </label>

        <div className="camp-attach">
          <div className="camp-attach-head">
            <strong>Anexo</strong>
            <span className="muted">Qualquer tipo · máx. 10MB</span>
          </div>
          <input
            ref={fileRef}
            type="file"
            hidden
            onChange={(e) => {
              void onPickFile(e.target.files?.[0] || null)
              e.target.value = ''
            }}
          />
          <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn secondary" onClick={() => fileRef.current?.click()}>
              {anexo ? 'Trocar arquivo…' : 'Anexar arquivo…'}
            </button>
            {anexo && (
              <button type="button" className="btn ghost" onClick={() => setAnexo(null)}>
                Remover anexo
              </button>
            )}
          </div>
          {anexo && (
            <div className="camp-anexo-chip">
              {anexo.mime.startsWith('image/') ? (
                <img src={anexo.dataUrl} alt="" className="anexo-thumb" />
              ) : (
                <span className="camp-anexo-ico" aria-hidden>
                  📄
                </span>
              )}
              <div className="camp-anexo-meta">
                <strong className="anexo-name">{anexo.nome}</strong>
                <small className="muted">{anexo.mime}</small>
              </div>
            </div>
          )}
        </div>

        <div className="camp-attach">
          <label className="pref-row" style={{ border: 0, padding: '0.35rem 0' }}>
            <span>
              <strong>Localização</strong>
              <small className="muted">Pin no mapa, como no WhatsApp</small>
            </span>
            <label className="switch" title={usarLoc ? 'Ativo' : 'Inativo'}>
              <input
                type="checkbox"
                checked={usarLoc}
                onChange={(e) => setUsarLoc(e.target.checked)}
              />
              <span />
            </label>
          </label>
          {usarLoc && (
            <div className="camp-loc-grid">
              <label>
                Latitude
                <input
                  value={loc.lat}
                  onChange={(e) => setLoc((p) => ({ ...p, lat: e.target.value }))}
                  placeholder="-23.5505"
                  required={usarLoc}
                />
              </label>
              <label>
                Longitude
                <input
                  value={loc.lng}
                  onChange={(e) => setLoc((p) => ({ ...p, lng: e.target.value }))}
                  placeholder="-46.6333"
                  required={usarLoc}
                />
              </label>
              <label>
                Nome do lugar
                <input
                  value={loc.name}
                  onChange={(e) => setLoc((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Ex.: Nossa loja"
                />
              </label>
              <label>
                Endereço
                <input
                  value={loc.address}
                  onChange={(e) => setLoc((p) => ({ ...p, address: e.target.value }))}
                  placeholder="Rua, número, bairro…"
                />
              </label>
              <button type="button" className="btn secondary" onClick={pegarMinhaLocalizacao}>
                Usar minha localização
              </button>
            </div>
          )}
        </div>

        {msg && <p className="ok">{msg}</p>}
        {erro && <p className="error">{erro}</p>}
        <div className="camp-actions">
          <button className="btn" type="submit">
            Criar rascunho
          </button>
          <button
            type="button"
            className="btn secondary"
            disabled={!podePreview}
            title={!podePreview ? 'Preencha título, mensagem, anexo ou localização' : 'Ver como o cliente recebe'}
            onClick={() => setPreviewOpen(true)}
          >
            Preview
          </button>
        </div>
      </form>

      <div className="card" style={{ margin: '0 1.25rem 1.25rem' }}>
        <table className="table">
          <thead>
            <tr>
              <th>Título</th>
              <th>Status</th>
              <th>Envios</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((c) => {
              const f = parseFiltro(c.filtroJson)
              return (
                <tr key={c.id}>
                  <td>
                    <strong>{c.titulo}</strong>
                    <div className="muted" style={{ fontSize: '0.8rem' }}>
                      {(c.corpo || '—').slice(0, 80)}
                      {f.anexo?.nome ? ` · 📎 ${f.anexo.nome}` : ''}
                      {f.localizacao ? ' · 📍 localização' : ''}
                    </div>
                  </td>
                  <td>{c.status}</td>
                  <td>
                    {c.enviados}/{c.falhas} falhas
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {c.status === 'rascunho' && (
                      <button type="button" className="btn" disabled={busy} onClick={() => enviar(c.id)}>
                        Enviar
                      </button>
                    )}{' '}
                    <button
                      type="button"
                      className="btn-ghost danger-text"
                      disabled={busy}
                      onClick={() => excluir(c)}
                    >
                      Excluir
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {previewOpen && (
        <div
          className="camp-preview-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Preview da mensagem"
          onClick={() => setPreviewOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setPreviewOpen(false)
          }}
        >
          <div className="camp-preview-modal" onClick={(e) => e.stopPropagation()}>
            <header className="camp-preview-head">
              <div>
                <h3>Preview</h3>
                <p className="muted">Como a mensagem aparece para quem recebe</p>
              </div>
              <button type="button" className="btn ghost" onClick={() => setPreviewOpen(false)}>
                Fechar
              </button>
            </header>
            <div className="wa-preview camp-wa-preview" aria-label="Simulação WhatsApp">
              <div className="wa-preview-head">{titulo.trim() || 'Sua empresa'}</div>
              <div className="wa-preview-body">
                {anexo && (
                  <div className="wa-bubble camp-prev-bubble">
                    {anexo.mime.startsWith('image/') ? (
                      <img src={anexo.dataUrl} alt={anexo.nome} className="camp-prev-img" />
                    ) : anexo.mime.startsWith('video/') ? (
                      <div className="camp-prev-file">🎬 {anexo.nome}</div>
                    ) : anexo.mime.startsWith('audio/') ? (
                      <div className="camp-prev-file">🎵 {anexo.nome}</div>
                    ) : (
                      <div className="camp-prev-file">📄 {anexo.nome}</div>
                    )}
                    {corpo.trim() && !anexo.mime.startsWith('audio/') && (
                      <div className="camp-prev-caption">{corpo.trim()}</div>
                    )}
                  </div>
                )}
                {corpo.trim() && (!anexo || anexo.mime.startsWith('audio/')) && (
                  <div className="wa-bubble camp-prev-bubble">{corpo.trim()}</div>
                )}
                {locOk && (
                  <div className="wa-bubble camp-prev-bubble camp-prev-loc">
                    <div className="camp-prev-map" aria-hidden>
                      <span>📍</span>
                      <small>
                        {Number(loc.lat).toFixed(5)}, {Number(loc.lng).toFixed(5)}
                      </small>
                    </div>
                    <strong>{loc.name.trim() || 'Localização'}</strong>
                    {loc.address.trim() && <div className="muted">{loc.address.trim()}</div>}
                  </div>
                )}
                {!corpo.trim() && !anexo && !locOk && (
                  <div className="wa-bubble camp-prev-bubble muted">Nada para exibir ainda.</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
