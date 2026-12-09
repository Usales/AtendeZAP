import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'
import { WaFormattedText } from '../components/WaFormattedText'

/** Envolve a seleção do textarea com marcação WA (*bold* _i_ ~s~ ```mono```). */
function wrapWaFormat(
  el: HTMLTextAreaElement | null,
  value: string,
  setValue: (v: string) => void,
  left: string,
  right: string,
) {
  if (!el) return
  const start = el.selectionStart
  const end = el.selectionEnd
  const selected = value.slice(start, end)
  const inner = selected || ''
  const next = value.slice(0, start) + left + inner + right + value.slice(end)
  setValue(next)
  const cursor = start + left.length
  const selEnd = cursor + inner.length
  requestAnimationFrame(() => {
    el.focus()
    el.setSelectionRange(cursor, selEnd)
  })
}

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

const CAMP_INTERVALO_MIN = 8
const CAMP_INTERVALO_DEFAULT = 15

/** value -1 = preset "Hoje" (min 0, max 1 dia). */
const FAIXAS_INATIVIDADE: { value: number; label: string; sugestaoSec: number }[] = [
  { value: -1, label: 'Hoje (ativos nas últimas 24h)', sugestaoSec: 10 },
  { value: 7, label: 'Inativo há mais de 7 dias', sugestaoSec: 12 },
  { value: 30, label: 'Inativo há mais de 1 mês', sugestaoSec: 15 },
  { value: 90, label: 'Inativo há mais de 3 meses', sugestaoSec: 20 },
  { value: 180, label: 'Inativo há mais de 6 meses', sugestaoSec: 25 },
  { value: 365, label: 'Inativo há mais de 1 ano', sugestaoSec: 35 },
]

const FAIXAS_ATE: { value: number; label: string }[] = [
  { value: 0, label: 'Sem limite superior' },
  { value: 1, label: 'Até 1 dia (hoje)' },
  { value: 90, label: 'Até 3 meses de inatividade' },
  { value: 180, label: 'Até 6 meses de inatividade' },
  { value: 365, label: 'Até 1 ano de inatividade' },
  { value: 730, label: 'Até 2 anos de inatividade' },
]

function parseFiltro(raw?: string) {
  try {
    return JSON.parse(raw || '{}') as {
      anexo?: { nome?: string; mime?: string }
      localizacao?: { lat?: number; lng?: number; name?: string; address?: string }
      envio?: {
        intervaloSec?: number
        inatividadeMinDias?: number
        inatividadeMaxDias?: number | null
        somenteAceitaPromo?: boolean
      }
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
  const [intervaloSec, setIntervaloSec] = useState(10)
  const [inatividadeMinDias, setInatividadeMinDias] = useState(0)
  const [inatividadeMaxDias, setInatividadeMaxDias] = useState(1)
  const [somenteAceitaPromo, setSomenteAceitaPromo] = useState(false)

  const faixaSelectValue =
    inatividadeMinDias === 0 && inatividadeMaxDias === 1 ? -1 : inatividadeMinDias
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const corpoRef = useRef<HTMLTextAreaElement>(null)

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

  const temEnvioAtivo = list.some((c) => c.status === 'enviando')
  useEffect(() => {
    if (!temEnvioAtivo) return
    const t = setInterval(() => {
      load().catch(() => {})
    }, 4000)
    return () => clearInterval(t)
  }, [temEnvioAtivo])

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
      const gap = Math.max(CAMP_INTERVALO_MIN, Math.round(intervaloSec) || CAMP_INTERVALO_DEFAULT)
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
          envio: {
            intervaloSec: gap,
            inatividadeMinDias: Math.max(0, inatividadeMinDias),
            inatividadeMaxDias: inatividadeMaxDias > 0 ? inatividadeMaxDias : null,
            somenteAceitaPromo,
          },
        }),
      })
      setTitulo('')
      setCorpo('')
      setAnexo(null)
      setUsarLoc(false)
      setLoc({ lat: '', lng: '', name: '', address: '' })
      setInatividadeMinDias(0)
      setInatividadeMaxDias(1)
      setIntervaloSec(10)
      setSomenteAceitaPromo(false)
      setMsg('Campanha criada (rascunho).')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function enviar(id: string) {
    const camp = list.find((c) => c.id === id)
    const f = parseFiltro(camp?.filtroJson)
    const gap = f.envio?.intervaloSec ?? CAMP_INTERVALO_DEFAULT
    const minD = f.envio?.inatividadeMinDias ?? 0
    const maxD = f.envio?.inatividadeMaxDias
    const faixaTxt =
      minD === 0 && maxD === 1
        ? 'ativos hoje (≤24h)'
        : maxD
          ? `inativo ${minD}–${maxD} dia(s)`
          : `inativo ≥ ${minD || 0} dia(s)`
    if (
      !confirm(
        `Enviar 1 número por vez (intervalo ${gap}s, mín. ${CAMP_INTERVALO_MIN}s)?\n` +
          `Filtro: ${faixaTxt}. Máx. 200 destinatários.`,
      )
    ) {
      return
    }
    setBusy(true)
    setErro('')
    try {
      const r = await api<Campanha & { fila?: number; message?: string }>(
        `/api/campanhas/${id}/enviar`,
        { method: 'POST', body: '{}' },
      )
      setMsg(r.message || `Fila iniciada · ${r.fila ?? '?'} destino(s)`)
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
        </div>
      </div>
      <form className="card" style={{ margin: '0 1.25rem 1rem' }} onSubmit={criar}>
        <label>
          Título
          <input value={titulo} onChange={(e) => setTitulo(e.target.value)} required />
        </label>
        <label className="camp-msg-label">
          Mensagem
          <div className="camp-msg-editor">
            <textarea
              ref={corpoRef}
              rows={4}
              value={corpo}
              onChange={(e) => setCorpo(e.target.value)}
              placeholder="Texto da mensagem (opcional se houver anexo ou localização)"
            />
            <div className="camp-msg-toolbar" role="toolbar" aria-label="Formatação WhatsApp">
              <button
                type="button"
                className="camp-fmt-btn"
                title="Negrito (*texto*) — selecione e clique"
                aria-label="Negrito"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => wrapWaFormat(corpoRef.current, corpo, setCorpo, '*', '*')}
              >
                <strong>B</strong>
              </button>
              <button
                type="button"
                className="camp-fmt-btn"
                title="Itálico (_texto_) — selecione e clique"
                aria-label="Itálico"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => wrapWaFormat(corpoRef.current, corpo, setCorpo, '_', '_')}
              >
                <em>I</em>
              </button>
              <button
                type="button"
                className="camp-fmt-btn"
                title="Riscado (~texto~) — selecione e clique"
                aria-label="Riscado"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => wrapWaFormat(corpoRef.current, corpo, setCorpo, '~', '~')}
              >
                <span className="camp-fmt-strike">S</span>
              </button>
              <button
                type="button"
                className="camp-fmt-btn"
                title="Monoespaçado (```texto```) — selecione e clique"
                aria-label="Monoespaçado"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => wrapWaFormat(corpoRef.current, corpo, setCorpo, '```', '```')}
              >
                <code>{'</>'}</code>
              </button>
              <span className="camp-fmt-hint muted">Selecione o texto e clique no ícone</span>
            </div>
          </div>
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

        <div className="camp-envio card-inset">
          <strong>Envio seguro (anti-ban)</strong>
          <p className="muted" style={{ margin: '0.25rem 0 0.65rem', fontSize: '0.85rem' }}>
            Um número por vez, com intervalo mínimo de {CAMP_INTERVALO_MIN}s. Faixas usam a última
            conversa do contato.
          </p>
          <div className="camp-envio-grid">
            <label>
              Público (inatividade)
              <select
                value={faixaSelectValue}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (v === -1) {
                    setInatividadeMinDias(0)
                    setInatividadeMaxDias(1)
                    setIntervaloSec(10)
                    return
                  }
                  setInatividadeMinDias(v)
                  if (inatividadeMaxDias === 1) setInatividadeMaxDias(0)
                  const sug = FAIXAS_INATIVIDADE.find((f) => f.value === v)?.sugestaoSec
                  if (sug) setIntervaloSec(Math.max(CAMP_INTERVALO_MIN, sug))
                }}
              >
                {FAIXAS_INATIVIDADE.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Até (teto da faixa)
              <select
                value={inatividadeMaxDias}
                onChange={(e) => setInatividadeMaxDias(Number(e.target.value))}
              >
                {FAIXAS_ATE.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Intervalo entre envios (segundos)
              <input
                type="number"
                min={CAMP_INTERVALO_MIN}
                max={300}
                step={1}
                value={intervaloSec}
                onChange={(e) =>
                  setIntervaloSec(Math.max(CAMP_INTERVALO_MIN, Number(e.target.value) || CAMP_INTERVALO_MIN))
                }
              />
              <small className="muted">Mínimo {CAMP_INTERVALO_MIN}s · sugerido sobe em faixas mais antigas</small>
            </label>
          </div>
          <label className="pref-row camp-promo-row" style={{ border: 0, padding: '0.55rem 0 0', marginTop: '0.35rem' }}>
            <span>
              <strong>Só quem aceita promo</strong>
              <small className="muted">
                {somenteAceitaPromo
                  ? 'Ligado: só contatos marcados como aceitam promo (opt-in).'
                  : 'Desligado: todos com conversa na faixa escolhida.'}
              </small>
            </span>
            <div
              className="camp-switch-wrap"
              title={
                'Desligado = quem já conversou com a loja, na faixa de inatividade. ' +
                'Ligado = só quem tem opt-in de promo. Quase ninguém nasce com opt-in marcado.'
              }
            >
              <span className="camp-switch-tip" aria-hidden="true">
                {somenteAceitaPromo ? 'Só opt-in' : 'Todos na faixa'}
              </span>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={somenteAceitaPromo}
                  onChange={(e) => setSomenteAceitaPromo(e.target.checked)}
                />
                <span />
              </label>
            </div>
          </label>
        </div>

        <div className="camp-attach camp-attach--loc">
          <label className="pref-row camp-promo-row" style={{ border: 0, padding: '0.35rem 0' }}>
            <span>
              <strong>Localização</strong>
              <small className="muted">Pin no mapa, como no WhatsApp</small>
            </span>
            <div className="camp-switch-wrap camp-switch-wrap--solo">
              <label className="switch" title={usarLoc ? 'Ativo' : 'Inativo'}>
                <input
                  type="checkbox"
                  checked={usarLoc}
                  onChange={(e) => setUsarLoc(e.target.checked)}
                />
                <span />
              </label>
            </div>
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
              const gap = f.envio?.intervaloSec ?? CAMP_INTERVALO_DEFAULT
              const minD = f.envio?.inatividadeMinDias ?? 0
              const maxD = f.envio?.inatividadeMaxDias
              return (
                <tr key={c.id}>
                  <td>
                    <strong>{c.titulo}</strong>
                    <div className="muted" style={{ fontSize: '0.8rem' }}>
                      {(c.corpo || '—').slice(0, 80)}
                      {f.anexo?.nome ? ` · 📎 ${f.anexo.nome}` : ''}
                      {f.localizacao ? ' · 📍 localização' : ''}
                    </div>
                    <div className="muted" style={{ fontSize: '0.75rem' }}>
                      ⏱ {gap}s entre envios ·{' '}
                      {minD === 0 && maxD === 1
                        ? 'ativos hoje'
                        : `inativo ≥ ${minD}d${maxD ? ` · até ${maxD}d` : ''}`}
                      {f.envio?.somenteAceitaPromo ? ' · só aceitaPromo' : ''}
                    </div>
                  </td>
                  <td>{c.status === 'enviando' ? `enviando… ${c.enviados}` : c.status}</td>
                  <td>
                    {c.enviados}✅ / {c.falhas}❌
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
                      disabled={busy || c.status === 'enviando'}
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
              <div className="wa-preview-head">
                <WaFormattedText text={titulo.trim() || 'Sua empresa'} />
              </div>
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
                      <div className="camp-prev-caption">
                        <WaFormattedText text={corpo.trim()} />
                      </div>
                    )}
                  </div>
                )}
                {corpo.trim() && (!anexo || anexo.mime.startsWith('audio/')) && (
                  <div className="wa-bubble camp-prev-bubble">
                    <WaFormattedText text={corpo.trim()} />
                  </div>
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
