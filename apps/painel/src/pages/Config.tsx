import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'
import { MapLocationPicker } from '../components/MapLocationPicker'
import {
  clearPedidoAlertSound,
  hasPedidoAlertSound,
  playPedidoAlert,
  setPedidoAlertSound,
} from '../ui-prefs'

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
  textosJson?: string
  msgForaHora?: string
  lat?: number | null
  lng?: number | null
}

export type StatusKey = 'novo' | 'preparo' | 'saiu' | 'pronto' | 'entregue' | 'cancelado'
export type StatusMsgs = Record<StatusKey, string>

export const STATUS_MSG_DEFAULT: StatusMsgs = {
  novo: 'Recebemos seu pedido e já vamos preparar!',
  preparo: 'Seu pedido entrou em preparo.',
  saiu: 'Seu pedido saiu para entrega!',
  pronto: 'Seu pedido está pronto para retirada!',
  entregue: 'Pedido entregue. Bom apetite!',
  cancelado: 'Seu pedido foi cancelado. Qualquer dúvida, digite *atendente*.',
}

export const STATUS_FIELDS: { key: StatusKey; label: string; hint: string }[] = [
  { key: 'novo', label: 'Recebido', hint: 'Quando o pedido entra no kanban' },
  { key: 'preparo', label: 'Em preparo', hint: 'Situação: preparando' },
  { key: 'saiu', label: 'Saiu para entrega', hint: 'Situação: a caminho' },
  { key: 'pronto', label: 'Pronto (retirada)', hint: 'Situação: aguardando retirada' },
  { key: 'entregue', label: 'Finalização (entregue)', hint: 'Mensagem de conclusão' },
  { key: 'cancelado', label: 'Cancelado', hint: 'Quando o pedido é cancelado' },
]

export function parseTextos(raw?: string | null): Record<string, unknown> {
  try {
    const p = JSON.parse(raw || '{}') as unknown
    return p && typeof p === 'object' ? (p as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function parseStatusMsgs(textosJson?: string | null): StatusMsgs {
  const t = parseTextos(textosJson)
  const raw = t.pedidoStatusMsgs
  const src =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const out = { ...STATUS_MSG_DEFAULT }
  for (const { key } of STATUS_FIELDS) {
    const v = src[key]
    if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, 500)
  }
  return out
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
  const [statusMsgs, setStatusMsgs] = useState<StatusMsgs>(STATUS_MSG_DEFAULT)
  const [statusPop, setStatusPop] = useState(false)
  const [statusDraft, setStatusDraft] = useState<StatusMsgs>(STATUS_MSG_DEFAULT)
  const [statusSaving, setStatusSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [mapOpen, setMapOpen] = useState(false)
  const [temSomPedido, setTemSomPedido] = useState(() => hasPedidoAlertSound())
  const [somPedidoMsg, setSomPedidoMsg] = useState('')
  const [somPedidoErro, setSomPedidoErro] = useState('')
  const somPedidoRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setLoading(true)
    api<Config>('/api/config')
      .then((c) => {
        const h = parseHorarios(c.horariosJson)
        const sm = parseStatusMsgs(c.textosJson)
        setCfg(c)
        setHorarios(h)
        setStatusMsgs(sm)
        // mesma serialização do dirty — evita “não salvas” fantasma por JSON do servidor
        setBaseline(JSON.stringify({ ...c, horariosJson: JSON.stringify(h) }))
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

  function openStatusPop() {
    setStatusDraft({ ...statusMsgs })
    setStatusPop(true)
    setErro('')
  }

  async function saveStatusMsgs() {
    setStatusSaving(true)
    setErro('')
    try {
      // re-lê textos pra não sobrescrever lojaTitulo editado em paralelo
      const fresh = await api<{ textosJson?: string }>('/api/config')
      const base = parseTextos(fresh.textosJson)
      const cleaned: StatusMsgs = { ...STATUS_MSG_DEFAULT }
      for (const { key } of STATUS_FIELDS) {
        const v = statusDraft[key].trim()
        cleaned[key] = (v || STATUS_MSG_DEFAULT[key]).slice(0, 500)
      }
      const next = { ...base, pedidoStatusMsgs: cleaned }
      const saved = await api<Config>('/api/config', {
        method: 'PUT',
        body: JSON.stringify({ textosJson: JSON.stringify(next) }),
      })
      setStatusMsgs(cleaned)
      setCfg((c) => (c ? { ...c, textosJson: saved.textosJson } : c))
      setStatusPop(false)
      setMsg('Mensagens de status do pedido salvas.')
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao salvar mensagens')
    } finally {
      setStatusSaving(false)
    }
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
      const h = parseHorarios(saved.horariosJson)
      setCfg(saved)
      setHorarios(h)
      setBaseline(JSON.stringify({ ...saved, horariosJson: JSON.stringify(h) }))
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

  const hasPin =
    cfg.lat != null &&
    cfg.lng != null &&
    Number.isFinite(cfg.lat) &&
    Number.isFinite(cfg.lng)
  const mapsUrl = hasPin
    ? `https://www.google.com/maps?q=${cfg.lat},${cfg.lng}`
    : cfg.enderecoTexto.trim()
      ? `https://www.google.com/maps?q=${encodeURIComponent(cfg.enderecoTexto)}`
      : null

  return (
    <div className="settings-page">
      <div className="settings-top">
        <div>
          <EditableStoreTitle field="lojaTitulo" defaultLabel="Loja" />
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
          <header className="settings-card-head">
            <div>
              <h3>Canais de pedido</h3>
              <p>O que o bot oferece no menu.</p>
            </div>
            <button
              type="button"
              className="btn secondary settings-card-corner"
              onClick={openStatusPop}
              title="Mensagens enviadas ao mudar o status no kanban"
            >
              Msgs do pedido
            </button>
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
            <h3>Alerta de pedido novo</h3>
            <p className="muted" style={{ margin: '0.15rem 0 0', fontSize: '0.85rem' }}>
              Toca bem alto quando um pedido cai na coluna Novo. Pode enviar seu próprio áudio.
            </p>
          </header>
          <div className="pref-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            <input
              ref={somPedidoRef}
              type="file"
              accept="audio/*,.mp3,.wav,.ogg,.m4a"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0] || null
                e.target.value = ''
                if (!file) return
                setSomPedidoErro('')
                setSomPedidoMsg('')
                void setPedidoAlertSound(file)
                  .then(() => {
                    setTemSomPedido(true)
                    setSomPedidoMsg('Áudio salvo neste navegador.')
                    playPedidoAlert()
                  })
                  .catch((err) => {
                    setSomPedidoErro(err instanceof Error ? err.message : 'Falha no áudio')
                  })
              }}
            />
            <button
              type="button"
              className="btn secondary"
              onClick={() => somPedidoRef.current?.click()}
            >
              {temSomPedido ? 'Trocar áudio…' : 'Enviar áudio…'}
            </button>
            <button type="button" className="btn secondary" onClick={() => playPedidoAlert()}>
              Testar som
            </button>
            {temSomPedido && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  clearPedidoAlertSound()
                  setTemSomPedido(false)
                  setSomPedidoMsg('Áudio removido — volta o alerta padrão.')
                }}
              >
                Remover áudio
              </button>
            )}
          </div>
          <p className="muted" style={{ marginTop: '0.55rem', fontSize: '0.8rem' }}>
            {temSomPedido
              ? 'Usando áudio personalizado (salvo neste navegador).'
              : 'Sem arquivo: usa o alerta padrão (3 bipes altos).'}{' '}
            Formatos: mp3, wav, ogg, m4a · máx. ~800 KB.
          </p>
          {somPedidoMsg && <p className="ok" style={{ marginTop: '0.35rem' }}>{somPedidoMsg}</p>}
          {somPedidoErro && <p className="error" style={{ marginTop: '0.35rem' }}>{somPedidoErro}</p>}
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
          <div className="maps-row">
            <button type="button" className="btn secondary" onClick={() => setMapOpen(true)}>
              {hasPin ? 'Ajustar no mapa' : 'Definir no mapa'}
            </button>
            {mapsUrl && (
              <a className="maps-preview" href={mapsUrl} target="_blank" rel="noreferrer">
                Abrir no Google Maps ↗
              </a>
            )}
            {hasPin && (
              <span className="muted maps-coords">
                {Number(cfg.lat).toFixed(5)}, {Number(cfg.lng).toFixed(5)}
              </span>
            )}
          </div>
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
          <p className="muted" style={{ margin: '0.35rem 0 0.75rem', fontSize: '0.82rem' }}>
            Sem nenhum dia aberto, o horário comercial não restringe o bot. Marque os dias e horários
            em que a loja atende.
          </p>
          <label>
            Mensagem automática fora de horário
            <textarea
              rows={3}
              value={cfg.msgForaHora || ''}
              onChange={(e) => setCfg({ ...cfg, msgForaHora: e.target.value })}
              placeholder="Estamos fora do horário agora…"
            />
          </label>
          <p className="muted" style={{ margin: '0.35rem 0 0', fontSize: '0.82rem' }}>
            Deixe em branco para não enviar nada automaticamente.
          </p>
        </section>

        {(msg || erro) && (
          <div className="settings-flash">
            {msg && <span className="ok">{msg}</span>}
            {erro && <span className="error">{erro}</span>}
          </div>
        )}
      </form>

      {statusPop && (
        <div
          className="popsing-backdrop"
          role="presentation"
          onClick={() => !statusSaving && setStatusPop(false)}
        >
          <div
            className="popsing popsing-status-msgs"
            role="dialog"
            aria-modal="true"
            aria-label="Mensagens de status do pedido"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>Mensagens de status do pedido</h3>
            <p className="muted" style={{ marginTop: '-0.35rem', marginBottom: '0.85rem', fontSize: '0.85rem' }}>
              Enviadas no WhatsApp ao mover o card no kanban. Prefixo automático:{' '}
              <code>Pedido #N:</code>
            </p>
            {STATUS_FIELDS.map(({ key, label }) => (
              <label key={key} className="popsing-field">
                {label}
                <textarea
                  rows={2}
                  value={statusDraft[key]}
                  maxLength={500}
                  onChange={(e) => setStatusDraft({ ...statusDraft, [key]: e.target.value })}
                />
              </label>
            ))}
            <div className="popsing-actions">
              <button
                type="button"
                className="btn secondary"
                disabled={statusSaving}
                onClick={() => setStatusDraft({ ...STATUS_MSG_DEFAULT })}
              >
                Restaurar padrão
              </button>
              <button
                type="button"
                className="btn-ghost"
                disabled={statusSaving}
                onClick={() => setStatusPop(false)}
              >
                Cancelar
              </button>
              <button type="button" className="btn" disabled={statusSaving} onClick={() => void saveStatusMsgs()}>
                {statusSaving ? 'Salvando…' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}

      <MapLocationPicker
        open={mapOpen}
        initial={
          hasPin
            ? { lat: Number(cfg.lat), lng: Number(cfg.lng) }
            : null
        }
        addressHint={cfg.enderecoTexto}
        onClose={() => setMapOpen(false)}
        onConfirm={({ lat, lng, address }) => {
          setCfg({ ...cfg, lat, lng, enderecoTexto: address })
          setMapOpen(false)
        }}
      />
    </div>
  )
}
