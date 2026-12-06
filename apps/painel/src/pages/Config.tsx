import { FormEvent, useEffect, useMemo, useState } from 'react'
import { api } from '../api'

type Config = {
  lojaAberta: boolean
  lojaPausada: boolean
  lojaLotada: boolean
  entregaAtiva: boolean
  retiradaAtiva: boolean
  tempoEsperaMin: number
  chavePix: string
  enderecoTexto: string
  siteCardapioUrl: string
  horariosJson: string
  msgForaHora?: string
  lat?: number | null
  lng?: number | null
}

type DiaKey = 'dom' | 'seg' | 'ter' | 'qua' | 'qui' | 'sex' | 'sab'
type HorariosMap = Record<DiaKey, [string, string][]>

const DIAS: { key: DiaKey; label: string }[] = [
  { key: 'seg', label: 'Seg' },
  { key: 'ter', label: 'Ter' },
  { key: 'qua', label: 'Qua' },
  { key: 'qui', label: 'Qui' },
  { key: 'sex', label: 'Sex' },
  { key: 'sab', label: 'Sáb' },
  { key: 'dom', label: 'Dom' },
]

const EMPTY: HorariosMap = {
  dom: [],
  seg: [['18:00', '23:00']],
  ter: [],
  qua: [['18:00', '23:00']],
  qui: [['18:00', '23:00']],
  sex: [['18:00', '23:00']],
  sab: [['18:00', '23:00']],
}

function parseHorarios(json: string): HorariosMap {
  try {
    const raw = JSON.parse(json || '{}') as Record<string, unknown>
    if (typeof raw.abre === 'string' && typeof raw.fecha === 'string') {
      const fechado = Array.isArray(raw.fechado) ? (raw.fechado as string[]) : []
      const map = { ...EMPTY }
      for (const d of DIAS) {
        const closed =
          fechado.includes(d.key) ||
          (fechado.includes('terca') && d.key === 'ter') ||
          (fechado.includes('terça') && d.key === 'ter')
        map[d.key] = closed ? [] : [[raw.abre as string, raw.fecha as string]]
      }
      return map
    }
    const out = { ...EMPTY }
    for (const d of DIAS) {
      const slots = raw[d.key]
      out[d.key] = Array.isArray(slots)
        ? (slots as [string, string][]).filter((s) => s?.[0] && s?.[1])
        : []
    }
    return out
  } catch {
    return { ...EMPTY }
  }
}

function previewHorarios(map: HorariosMap): string {
  return DIAS.map((d) => {
    const s = map[d.key]
    if (!s.length) return `${d.label}: fechado`
    return `${d.label}: ${s.map(([a, b]) => `${a}–${b}`).join(', ')}`
  }).join(' · ')
}

function looksLikeUrl(s: string) {
  if (!s.trim()) return true
  try {
    const u = new URL(s)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

export function ConfigPage() {
  const [cfg, setCfg] = useState<Config | null>(null)
  const [baseline, setBaseline] = useState('')
  const [horarios, setHorarios] = useState<HorariosMap>(EMPTY)
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setLoading(true)
    api<Config>('/api/config')
      .then((c) => {
        setCfg(c)
        setHorarios(parseHorarios(c.horariosJson))
        setBaseline(JSON.stringify({ ...c, horariosJson: c.horariosJson }))
      })
      .catch((e) => setErro(e.message))
      .finally(() => setLoading(false))
  }, [])

  const dirty = useMemo(() => {
    if (!cfg) return false
    const next = { ...cfg, horariosJson: JSON.stringify(horarios) }
    return JSON.stringify(next) !== baseline
  }, [cfg, horarios, baseline])

  const statusMode = !cfg
    ? 'aberta'
    : !cfg.lojaAberta
      ? 'fechada'
      : cfg.lojaPausada
        ? 'pausada'
        : 'aberta'

  function setStatus(mode: 'aberta' | 'pausada' | 'fechada') {
    if (!cfg) return
    setCfg({
      ...cfg,
      lojaAberta: mode !== 'fechada',
      lojaPausada: mode === 'pausada',
    })
  }

  async function onSave(e?: FormEvent) {
    e?.preventDefault()
    if (!cfg) return
    if (!looksLikeUrl(cfg.siteCardapioUrl)) {
      setErro('Link do Catálogo inválido (use https://…)')
      return
    }
    setSaving(true)
    setMsg('')
    setErro('')
    try {
      const payload = { ...cfg, horariosJson: JSON.stringify(horarios) }
      const saved = await api<Config>('/api/config', { method: 'PUT', body: JSON.stringify(payload) })
      setCfg(saved)
      setHorarios(parseHorarios(saved.horariosJson))
      setBaseline(JSON.stringify({ ...saved, horariosJson: saved.horariosJson }))
      setMsg('Loja atualizada.')
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="settings-page">
        <div className="settings-skel">
          <div className="skel line w40" style={{ height: 28 }} />
          <div className="skel" style={{ height: 160, marginTop: 16 }} />
          <div className="skel" style={{ height: 200, marginTop: 16 }} />
        </div>
      </div>
    )
  }

  if (!cfg) return <p className="muted" style={{ padding: '1.25rem' }}>{erro || 'Sem configuração'}</p>

  const mapsUrl = cfg.enderecoTexto.trim()
    ? `https://www.google.com/maps?q=${encodeURIComponent(cfg.enderecoTexto)}`
    : null

  return (
    <div className="settings-page">
      <div className="settings-top">
        <div>
          <h2>Loja</h2>
          <p className="muted">Status, canais, pagamento e horário comercial.</p>
        </div>
        <div className="settings-top-actions">
          {dirty && <span className="dirty-pill">Alterações não salvas</span>}
          <button className="btn" type="button" disabled={!dirty || saving} onClick={() => onSave()}>
            {saving ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </div>

      <form className="settings-stack" onSubmit={onSave}>
        <section className="settings-card">
          <header>
            <h3>Status da loja</h3>
            <p>Um estado principal — evita Aberta + Pausada ao mesmo tempo.</p>
          </header>
          <div className="status-pills" role="radiogroup" aria-label="Status">
            {(
              [
                ['aberta', 'Aberta'],
                ['pausada', 'Pausada'],
                ['fechada', 'Fechada'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={statusMode === id}
                className={`status-pill ${statusMode === id ? 'on' : ''}`}
                onClick={() => setStatus(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={cfg.lojaLotada}
              onChange={(e) => setCfg({ ...cfg, lojaLotada: e.target.checked })}
              disabled={statusMode === 'fechada'}
            />
            <span>
              <strong>Lotada</strong>
              <small>Aviso extra quando estiver aberta/pausada</small>
            </span>
          </label>
        </section>

        <section className="settings-card">
          <header>
            <h3>Canais de pedido</h3>
            <p>O que o bot oferece no menu.</p>
          </header>
          <div className="toggle-grid">
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={cfg.entregaAtiva}
                onChange={(e) => setCfg({ ...cfg, entregaAtiva: e.target.checked })}
              />
              <span>
                <strong>Entrega</strong>
                <small>Delivery por bairro</small>
              </span>
            </label>
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={cfg.retiradaAtiva}
                onChange={(e) => setCfg({ ...cfg, retiradaAtiva: e.target.checked })}
              />
              <span>
                <strong>Retirada</strong>
                <small>Cliente busca no local</small>
              </span>
            </label>
          </div>
          <label>
            Tempo médio de espera (min)
            <input
              type="number"
              min={5}
              value={cfg.tempoEsperaMin}
              onChange={(e) => setCfg({ ...cfg, tempoEsperaMin: Number(e.target.value) })}
            />
          </label>
        </section>

        <section className="settings-card">
          <header>
            <h3>Pagamento e endereço</h3>
          </header>
          <div className="settings-grid2">
            <label>
              Chave Pix
              <input
                value={cfg.chavePix}
                onChange={(e) => setCfg({ ...cfg, chavePix: e.target.value })}
                placeholder="CPF, e-mail ou chave aleatória"
              />
              {cfg.chavePix.trim().length > 0 && cfg.chavePix.trim().length < 8 && (
                <span className="field-hint warn">Chave parece curta demais</span>
              )}
            </label>
            <label>
              Link do Catálogo
              <input
                value={cfg.siteCardapioUrl}
                onChange={(e) => setCfg({ ...cfg, siteCardapioUrl: e.target.value })}
                placeholder="https://…"
              />
              {!looksLikeUrl(cfg.siteCardapioUrl) && (
                <span className="field-hint warn">URL inválida</span>
              )}
            </label>
          </div>
          <label>
            Endereço da loja
            <input
              value={cfg.enderecoTexto}
              onChange={(e) => setCfg({ ...cfg, enderecoTexto: e.target.value })}
              placeholder="Rua, número, bairro, cidade"
            />
          </label>
          {mapsUrl && (
            <a className="maps-preview" href={mapsUrl} target="_blank" rel="noreferrer">
              Abrir no Google Maps ↗
            </a>
          )}
        </section>

        <section className="settings-card">
          <header>
            <h3>Horário comercial</h3>
            <p>Usado na fila “Fora de hora” e na mensagem automática.</p>
          </header>
          <div className="horario-grid">
            {DIAS.map((d) => {
              const slot = horarios[d.key][0]
              const aberto = Boolean(slot)
              return (
                <div key={d.key} className={`horario-row ${aberto ? '' : 'off'}`}>
                  <label className="toggle-row compact">
                    <input
                      type="checkbox"
                      checked={aberto}
                      onChange={(e) => {
                        setHorarios((h) => ({
                          ...h,
                          [d.key]: e.target.checked ? [['18:00', '23:00']] : [],
                        }))
                      }}
                    />
                    <strong>{d.label}</strong>
                  </label>
                  {aberto && slot && (
                    <div className="horario-times">
                      <input
                        type="time"
                        value={slot[0]}
                        onChange={(e) =>
                          setHorarios((h) => ({
                            ...h,
                            [d.key]: [[e.target.value, slot[1]]],
                          }))
                        }
                      />
                      <span>até</span>
                      <input
                        type="time"
                        value={slot[1]}
                        onChange={(e) =>
                          setHorarios((h) => ({
                            ...h,
                            [d.key]: [[slot[0], e.target.value]],
                          }))
                        }
                      />
                    </div>
                  )}
                  {!aberto && <span className="muted">Fechado</span>}
                </div>
              )
            })}
          </div>
          <div className="horario-preview">{previewHorarios(horarios)}</div>
          <label>
            Mensagem automática fora de horário
            <textarea
              rows={3}
              value={cfg.msgForaHora || ''}
              onChange={(e) => setCfg({ ...cfg, msgForaHora: e.target.value })}
              placeholder="Estamos fora do horário agora…"
            />
          </label>
        </section>

        {(msg || erro) && (
          <div className="settings-flash">
            {msg && <span className="ok">{msg}</span>}
            {erro && <span className="error">{erro}</span>}
          </div>
        )}
      </form>

      {dirty && (
        <div className="sticky-save">
          <span>Há alterações não salvas</span>
          <button className="btn" type="button" disabled={saving} onClick={() => onSave()}>
            {saving ? 'Salvando…' : 'Salvar loja'}
          </button>
        </div>
      )}
    </div>
  )
}
