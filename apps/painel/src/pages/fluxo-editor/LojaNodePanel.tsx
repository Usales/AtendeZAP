import { type ReactNode, useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api'
import { MapLocationPicker } from '../../components/MapLocationPicker'
import { parseTextos } from '../Config'
import {
  defaultLojaTemplate,
  extractLojaTemplate,
  lojaGatilhoKey,
  lojaVars,
  previewLojaReply,
} from './loja-respostas'
import { ensureLojaRamos, type IntentRamo, type Step } from './types'

type LojaCfg = {
  lojaAberta: boolean
  lojaPausada: boolean
  lojaLotada: boolean
  entregaAtiva: boolean
  retiradaAtiva: boolean
  tempoEsperaMin: number
  chavePix: string
  enderecoTexto: string
  siteCardapioUrl: string
  horariosJson?: string
  msgForaHora?: string | null
  textosJson?: string | null
  lat?: number | null
  lng?: number | null
}

function statusOf(c: LojaCfg): 'aberta' | 'pausada' | 'fechada' {
  if (!c.lojaAberta) return 'fechada'
  if (c.lojaPausada) return 'pausada'
  return 'aberta'
}

function withStatus(c: LojaCfg, mode: 'aberta' | 'pausada' | 'fechada'): LojaCfg {
  return {
    ...c,
    lojaAberta: mode !== 'fechada',
    lojaPausada: mode === 'pausada',
  }
}

function frasesOf(ramos: IntentRamo[], campoId: string): string {
  return (ramos.find((r) => r.id === campoId || r.rotulo === campoId)?.frases ?? []).join('\n')
}

function patchFrases(ramos: IntentRamo[], campoId: string, raw: string): IntentRamo[] {
  const frases = raw
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  return ensureLojaRamos(ramos).map((r) => (r.id === campoId ? { ...r, frases } : r))
}

function patchRespostaTpl(display: string, cfg: LojaCfg, campo: string): string {
  const key = lojaGatilhoKey(campo, cfg)
  const tpl = extractLojaTemplate(display, lojaVars(cfg))
  // não trim no meio — só descarta template vazio / igual ao default
  const cleaned = tpl.replace(/^\s+$/, '')
  if (!cleaned.trim() || cleaned === defaultLojaTemplate(key)) return ''
  return cleaned
}

/** Canvas do fluxo engole teclas se o evento subir; inputs precisam parar aqui. */
function stopBoardKeys(e: KeyboardEvent) {
  e.stopPropagation()
}

function Campo({
  title,
  campoId,
  resposta,
  ramos,
  onChange,
  onResposta,
  children,
}: {
  title: string
  campoId: string
  resposta: string
  ramos: IntentRamo[]
  onChange: (next: IntentRamo[]) => void
  onResposta: (texto: string) => void
  children?: ReactNode
}) {
  // ponytail: rascunho no focus — extract/apply a cada tecla comia Espaço e Ctrl+*
  const [draft, setDraft] = useState<string | null>(null)
  const [frasesDraft, setFrasesDraft] = useState<string | null>(null)
  const shown = draft ?? resposta
  const frasesShown = frasesDraft ?? frasesOf(ramos, campoId)
  const rows = Math.min(8, Math.max(2, shown.split('\n').length))
  return (
    <section className="n8n-loja-campo">
      <h4 className="n8n-loja-campo-title">{title}</h4>
      <textarea
        className="n8n-loja-resposta"
        rows={rows}
        aria-label={`Resposta — ${title}`}
        value={shown}
        onKeyDown={stopBoardKeys}
        onFocus={() => setDraft(resposta)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft != null) onResposta(draft)
          setDraft(null)
        }}
      />
      {children}
      <hr className="n8n-loja-sep" />
      <label className="n8n-loja-gatilho">
        Dicionário de perguntas
        <textarea
          rows={2}
          placeholder="Uma pergunta/frase por linha"
          value={frasesShown}
          onKeyDown={stopBoardKeys}
          onFocus={() => setFrasesDraft(frasesOf(ramos, campoId))}
          onChange={(e) => setFrasesDraft(e.target.value)}
          onBlur={() => {
            if (frasesDraft != null) onChange(patchFrases(ramos, campoId, frasesDraft))
            setFrasesDraft(null)
          }}
        />
      </label>
    </section>
  )
}

/** Editor embutido — config /api/config + frases-gatilho no step.ramos. */
export function LojaNodePanel({
  step,
  onPatch,
}: {
  step: Step
  onPatch: (patch: Partial<Step>) => void
}) {
  const [cfg, setCfg] = useState<LojaCfg | null>(null)
  const [baseline, setBaseline] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [mapOpen, setMapOpen] = useState(false)

  const ramos = useMemo(() => ensureLojaRamos(step.ramos), [step.ramos])

  useEffect(() => {
    let alive = true
    setLoading(true)
    api<LojaCfg>('/api/config')
      .then((c) => {
        if (!alive) return
        setCfg(c)
        setBaseline(JSON.stringify(c))
      })
      .catch((e) => alive && setErro(e instanceof Error ? e.message : 'Erro ao carregar'))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [])

  const dirty = useMemo(() => (cfg ? JSON.stringify(cfg) !== baseline : false), [cfg, baseline])
  const mode = cfg ? statusOf(cfg) : 'aberta'
  const hasPin =
    cfg != null &&
    cfg.lat != null &&
    cfg.lng != null &&
    Number.isFinite(cfg.lat) &&
    Number.isFinite(cfg.lng)
  const mapsUrl =
    hasPin && cfg ? `https://www.google.com/maps?q=${cfg.lat},${cfg.lng}` : null

  async function save() {
    if (!cfg) return
    setSaving(true)
    setErro('')
    setMsg('')
    try {
      const saved = await api<LojaCfg>('/api/config', {
        method: 'PUT',
        body: JSON.stringify(cfg),
      })
      setCfg(saved)
      setBaseline(JSON.stringify(saved))
      setMsg('Salvo — igual na tela Loja.')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setSaving(false)
    }
  }

  function setRamos(next: IntentRamo[]) {
    onPatch({ ramos: next })
  }

  function patchResposta(campo: string, display: string) {
    setCfg((c) => {
      if (!c) return c
      const key = lojaGatilhoKey(campo, c)
      const tpl = patchRespostaTpl(display, c, campo)
      const base = parseTextos(c.textosJson)
      const prev =
        base.lojaGatilhos && typeof base.lojaGatilhos === 'object'
          ? { ...(base.lojaGatilhos as Record<string, string>) }
          : {}
      if (!tpl) delete prev[key]
      else prev[key] = tpl
      return { ...c, textosJson: JSON.stringify({ ...base, lojaGatilhos: prev }) }
    })
  }

  if (loading) return <p className="muted n8n-loja-hint">Carregando loja…</p>
  if (!cfg) return <p className="muted n8n-loja-hint">{erro || 'Sem configuração'}</p>

  const reply = (id: string) => previewLojaReply(id, cfg)

  return (
    <div className="n8n-loja">
      <p className="n8n-loja-hint">
        Gatilho universal: ligue este nó ao WhatsApp. Se a frase do cliente bater, a automação
        responde com o dado da <Link to="/config">Loja</Link> (sem sair do fluxo).
      </p>

      <Campo title="Status" campoId="status" resposta={reply('status')} ramos={ramos} onChange={setRamos} onResposta={(t) => patchResposta('status', t)}>
        <div className="n8n-loja-status" role="radiogroup" aria-label="Status da loja">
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
              aria-checked={mode === id}
              className={`n8n-loja-pill ${mode === id ? 'on' : ''}`}
              onClick={() => setCfg(withStatus(cfg, id))}
            >
              {label}
            </button>
          ))}
        </div>
      </Campo>

      <Campo title="Horário" campoId="horario" resposta={reply('horario')} ramos={ramos} onChange={setRamos} onResposta={(t) => patchResposta('horario', t)}>
        <p className="n8n-loja-readonly">
          Horários vêm da tela Loja. Edite em <Link to="/config">/config</Link>.
        </p>
      </Campo>

      <Campo title="Lotada" campoId="lotada" resposta={reply('lotada')} ramos={ramos} onChange={setRamos} onResposta={(t) => patchResposta('lotada', t)}>
        <p className="n8n-loja-readonly">
          A caixa só escolhe o texto (sim/não). O gatilho sempre responde.
        </p>
        <label className="n8n-check">
          <input
            type="checkbox"
            checked={cfg.lojaLotada}
            disabled={mode === 'fechada'}
            onChange={(e) => setCfg({ ...cfg, lojaLotada: e.target.checked })}
          />
          <span>Lotada</span>
        </label>
      </Campo>

      <Campo title="Entrega" campoId="entrega" resposta={reply('entrega')} ramos={ramos} onChange={setRamos} onResposta={(t) => patchResposta('entrega', t)}>
        <p className="n8n-loja-readonly">
          A caixa só escolhe o texto (sim/não). O gatilho sempre responde.
        </p>
        <label className="n8n-check">
          <input
            type="checkbox"
            checked={cfg.entregaAtiva}
            onChange={(e) => setCfg({ ...cfg, entregaAtiva: e.target.checked })}
          />
          <span>Entrega</span>
        </label>
      </Campo>

      <Campo title="Retirada" campoId="retirada" resposta={reply('retirada')} ramos={ramos} onChange={setRamos} onResposta={(t) => patchResposta('retirada', t)}>
        <p className="n8n-loja-readonly">
          A caixa só escolhe o texto (sim/não). O gatilho sempre responde.
        </p>
        <label className="n8n-check">
          <input
            type="checkbox"
            checked={cfg.retiradaAtiva}
            onChange={(e) => setCfg({ ...cfg, retiradaAtiva: e.target.checked })}
          />
          <span>Retirada</span>
        </label>
      </Campo>

      <Campo title="Espera" campoId="espera" resposta={reply('espera')} ramos={ramos} onChange={setRamos} onResposta={(t) => patchResposta('espera', t)}>
        <label>
          Espera (min)
          <input
            type="number"
            min={5}
            value={cfg.tempoEsperaMin}
            onChange={(e) => setCfg({ ...cfg, tempoEsperaMin: Number(e.target.value) || 5 })}
          />
        </label>
      </Campo>

      <Campo title="Chave Pix" campoId="pix" resposta={reply('pix')} ramos={ramos} onChange={setRamos} onResposta={(t) => patchResposta('pix', t)}>
        <label>
          Chave Pix
          <input
            value={cfg.chavePix}
            placeholder="CPF, e-mail ou chave"
            onChange={(e) => setCfg({ ...cfg, chavePix: e.target.value })}
          />
        </label>
      </Campo>

      <Campo title="Endereço" campoId="endereco" resposta={reply('endereco')} ramos={ramos} onChange={setRamos} onResposta={(t) => patchResposta('endereco', t)}>
        <label>
          Endereço
          <input
            value={cfg.enderecoTexto}
            onChange={(e) => setCfg({ ...cfg, enderecoTexto: e.target.value })}
          />
        </label>
        <label className="n8n-check">
          <input
            type="checkbox"
            checked={Boolean(step.enviarLocalizacao)}
            onChange={(e) => onPatch({ enviarLocalizacao: e.target.checked })}
          />
          <span>Adicionar localização</span>
        </label>
        {step.enviarLocalizacao && (
          <>
            <div className="maps-row n8n-loja-maps">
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
            {!hasPin && (
              <p className="n8n-loja-readonly">
                Sem pin no mapa o WhatsApp só manda o texto. Defina no mapa e clique em Salvar loja.
              </p>
            )}
            {hasPin && (
              <p className="n8n-loja-readonly">
                Com pin salvo, o endereço manda o texto + a localização no WhatsApp.
              </p>
            )}
          </>
        )}
        <MapLocationPicker
          open={mapOpen}
          initial={hasPin ? { lat: Number(cfg.lat), lng: Number(cfg.lng) } : null}
          addressHint={cfg.enderecoTexto}
          onClose={() => setMapOpen(false)}
          onConfirm={({ lat, lng, address }) => {
            setCfg({ ...cfg, lat, lng, enderecoTexto: address })
            setMapOpen(false)
          }}
        />
      </Campo>

      <Campo
        title="Link do cardápio"
        campoId="cardapio"
        resposta={reply('cardapio')}
        ramos={ramos}
        onChange={setRamos}
        onResposta={(t) => patchResposta('cardapio', t)}
      >
        <label>
          Link do cardápio
          <input
            value={cfg.siteCardapioUrl}
            placeholder="https://…"
            onChange={(e) => setCfg({ ...cfg, siteCardapioUrl: e.target.value })}
          />
        </label>
      </Campo>

      <Campo
        title="Msg fora do horário"
        campoId="fora_hora"
        resposta={reply('fora_hora')}
        ramos={ramos}
        onChange={setRamos}
        onResposta={(t) => patchResposta('fora_hora', t)}
      >
        <label>
          Msg fora do horário
          <textarea
            rows={2}
            value={cfg.msgForaHora ?? ''}
            onChange={(e) => setCfg({ ...cfg, msgForaHora: e.target.value })}
          />
        </label>
      </Campo>

      <div className="n8n-loja-actions">
        <button type="button" className="btn" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? 'Salvando…' : 'Salvar loja'}
        </button>
        {dirty && <span className="n8n-loja-dirty">Não salvo</span>}
      </div>
      {msg && <p className="n8n-loja-ok">{msg}</p>}
      {erro && <p className="n8n-loja-err">{erro}</p>}
    </div>
  )
}
