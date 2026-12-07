import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'

type StepTipo = 'mensagem' | 'enquete' | 'digitando' | 'espera' | 'encerrar'

type Step = {
  id: string
  tipo: StepTipo
  texto: string
  opcoes: string[]
  delayMs: number
  digitando: boolean
}

type Automacao = {
  id: string
  titulo: string
  ativo: boolean
  fluxoJson: string
}

type Fluxo = { steps: Step[] }

const TOOLS: { tipo: StepTipo; label: string; hint: string }[] = [
  { tipo: 'mensagem', label: 'Mensagem', hint: 'Texto enviado ao cliente' },
  { tipo: 'enquete', label: 'Enquete', hint: 'Opções para o cliente escolher' },
  { tipo: 'digitando', label: 'Digitando…', hint: 'Mostra “digitando” no WhatsApp' },
  { tipo: 'espera', label: 'Espera', hint: 'Pausa humana antes do próximo passo' },
  { tipo: 'encerrar', label: 'Encerrar', hint: 'Finaliza a conversa automática' },
]

function uid() {
  return `s_${Math.random().toString(36).slice(2, 10)}`
}

function parseFluxo(raw: string): Fluxo {
  try {
    const p = JSON.parse(raw || '{}') as { steps?: Partial<Step>[] }
    const steps = Array.isArray(p.steps)
      ? p.steps.map((s) => ({
          id: String(s.id || uid()),
          tipo: (['mensagem', 'enquete', 'digitando', 'espera', 'encerrar'].includes(String(s.tipo))
            ? s.tipo
            : 'mensagem') as StepTipo,
          texto: String(s.texto ?? ''),
          opcoes: Array.isArray(s.opcoes) ? s.opcoes.map(String) : [],
          delayMs: Math.max(0, Number(s.delayMs) || 0),
          digitando: Boolean(s.digitando),
        }))
      : []
    return { steps }
  } catch {
    return { steps: [] }
  }
}

function defaultStep(tipo: StepTipo): Step {
  switch (tipo) {
    case 'mensagem':
      return { id: uid(), tipo, texto: 'Olá! Como posso ajudar?', opcoes: [], delayMs: 900, digitando: true }
    case 'enquete':
      return {
        id: uid(),
        tipo,
        texto: 'Escolha uma opção:',
        opcoes: ['Opção 1', 'Opção 2'],
        delayMs: 700,
        digitando: true,
      }
    case 'digitando':
      return { id: uid(), tipo, texto: '', opcoes: [], delayMs: 1600, digitando: true }
    case 'espera':
      return { id: uid(), tipo, texto: '', opcoes: [], delayMs: 2500, digitando: false }
    case 'encerrar':
      return { id: uid(), tipo, texto: 'Atendimento encerrado. Obrigado!', opcoes: [], delayMs: 400, digitando: false }
  }
}

function ToolIcon({ tipo }: { tipo: StepTipo }) {
  const common = { viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': true as const }
  if (tipo === 'mensagem') {
    return (
      <svg {...common}>
        <path
          fill="currentColor"
          d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.2L4 17.2V4h16v12z"
        />
      </svg>
    )
  }
  if (tipo === 'enquete') {
    return (
      <svg {...common}>
        <path
          fill="currentColor"
          d="M4 6h2v12H4V6zm5 6h2v6H9v-6zm5-4h2v10h-2V8zm5-3h2v13h-2V5z"
        />
      </svg>
    )
  }
  if (tipo === 'digitando') {
    return (
      <svg {...common}>
        <path
          fill="currentColor"
          d="M12 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"
        />
      </svg>
    )
  }
  if (tipo === 'espera') {
    return (
      <svg {...common}>
        <path
          fill="currentColor"
          d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 11H7v-2h4V6h2v7z"
        />
      </svg>
    )
  }
  return (
    <svg {...common}>
      <path fill="currentColor" d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z" />
    </svg>
  )
}

export function MontarAutomacaoPage() {
  const { id } = useParams<{ id: string }>()
  const nav = useNavigate()
  const [auto, setAuto] = useState<Automacao | null>(null)
  const [steps, setSteps] = useState<Step[]>([])
  const [sel, setSel] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const t = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(t)
  }, [])

  useEffect(() => {
    if (!id) return
    setLoading(true)
    api<Automacao[]>(`/api/automacoes`)
      .then((list) => {
        const found = list.find((a) => a.id === id)
        if (!found) throw new Error('Automação não encontrada')
        setAuto(found)
        const fluxo = parseFluxo(found.fluxoJson)
        setSteps(fluxo.steps)
        setSel(fluxo.steps[0]?.id ?? null)
      })
      .catch((e) => setErro(e instanceof Error ? e.message : 'Erro'))
      .finally(() => setLoading(false))
  }, [id])

  const selected = useMemo(() => steps.find((s) => s.id === sel) ?? null, [steps, sel])

  function addStep(tipo: StepTipo) {
    const step = defaultStep(tipo)
    setSteps((prev) => [...prev, step])
    setSel(step.id)
    setMsg('')
  }

  function patchStep(stepId: string, patch: Partial<Step>) {
    setSteps((prev) => prev.map((s) => (s.id === stepId ? { ...s, ...patch } : s)))
  }

  function removeStep(stepId: string) {
    setSteps((prev) => {
      const next = prev.filter((s) => s.id !== stepId)
      if (sel === stepId) setSel(next[next.length - 1]?.id ?? null)
      return next
    })
  }

  function moveStep(stepId: string, dir: -1 | 1) {
    setSteps((prev) => {
      const i = prev.findIndex((s) => s.id === stepId)
      if (i < 0) return prev
      const j = i + dir
      if (j < 0 || j >= prev.length) return prev
      const copy = [...prev]
      const tmp = copy[i]!
      copy[i] = copy[j]!
      copy[j] = tmp
      return copy
    })
  }

  async function salvar() {
    if (!auto) return
    setSaving(true)
    setErro('')
    setMsg('')
    try {
      const updated = await api<Automacao>(`/api/automacoes/${auto.id}`, {
        method: 'PUT',
        body: JSON.stringify({ fluxoJson: JSON.stringify({ steps }) }),
      })
      setAuto(updated)
      setMsg('Automação salva.')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setSaving(false)
    }
  }

  if (!id) return <Navigate to="/automacao" replace />

  return (
    <div className={`montar-wrap ${ready ? 'is-ready' : ''}`}>
      <div className="montar-canvas-bg" aria-hidden>
        <div className="login-wa-pattern" />
        <div className="login-orb login-orb-a" />
        <div className="login-orb login-orb-b" />
      </div>

      <header className="montar-top">
        <button type="button" className="btn-ghost montar-back" onClick={() => nav('/automacao')}>
          ← Voltar
        </button>
        <div className="montar-top-title">
          <strong>{auto?.titulo || 'Automação'}</strong>
          <span className="muted">Montar conversa automática</span>
        </div>
        <div className="montar-top-actions">
          {(msg || erro) && (
            <span className={erro ? 'error' : 'ok'} style={{ fontSize: '0.85rem' }}>
              {erro || msg}
            </span>
          )}
          <Link to="/automacao" className="btn secondary">
            Fechar
          </Link>
          <button type="button" className="btn" disabled={saving || loading} onClick={() => void salvar()}>
            {saving ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </header>

      {loading ? (
        <div className="montar-loading muted">Carregando…</div>
      ) : (
        <div className="montar-body">
          <aside className="montar-rail" aria-label="Blocos da automação">
            <p className="montar-rail-label">Adicionar</p>
            {TOOLS.map((t) => (
              <button
                key={t.tipo}
                type="button"
                className="montar-tool"
                title={t.hint}
                onClick={() => addStep(t.tipo)}
              >
                <span className="montar-tool-ico">
                  <ToolIcon tipo={t.tipo} />
                </span>
                <span className="montar-tool-txt">
                  <strong>{t.label}</strong>
                  <small>{t.hint}</small>
                </span>
              </button>
            ))}
          </aside>

          <section className="montar-stage" aria-label="Fluxo da conversa">
            <div className="montar-phone">
              <div className="montar-phone-head">Prévia da conversa</div>
              <div className="montar-phone-scroll">
                {steps.length === 0 ? (
                  <div className="montar-empty">
                    <p>
                      Monte a automação pela barra à esquerda.
                      <br />
                      Mensagens, enquetes, digitando… e espera humana.
                    </p>
                  </div>
                ) : (
                  steps.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`montar-bubble-wrap ${sel === s.id ? 'on' : ''}`}
                      onClick={() => setSel(s.id)}
                    >
                      <span className="montar-step-idx">{idx + 1}</span>
                      {s.tipo === 'digitando' ? (
                        <div className="montar-bubble typing">
                          <span />
                          <span />
                          <span />
                        </div>
                      ) : s.tipo === 'espera' ? (
                        <div className="montar-wait">
                          Espera {Math.round(s.delayMs / 100) / 10}s
                        </div>
                      ) : (
                        <div className={`montar-bubble ${s.tipo === 'encerrar' ? 'end' : ''}`}>
                          <div>{s.texto || '…'}</div>
                          {s.tipo === 'enquete' && s.opcoes.length > 0 && (
                            <div className="montar-poll">
                              {s.opcoes.map((o) => (
                                <div key={o} className="montar-poll-opt">
                                  {o}
                                </div>
                              ))}
                            </div>
                          )}
                          {s.digitando && s.tipo !== 'encerrar' && (
                            <div className="montar-meta">com digitando… · {s.delayMs}ms</div>
                          )}
                          {!s.digitando && s.delayMs > 0 && (
                            <div className="montar-meta">delay {s.delayMs}ms</div>
                          )}
                        </div>
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>
          </section>

          <aside className="montar-props" aria-label="Propriedades do passo">
            {!selected ? (
              <div className="montar-props-empty muted">
                Selecione um passo na prévia ou adicione um bloco.
              </div>
            ) : (
              <>
                <header className="montar-props-head">
                  <strong>{TOOLS.find((t) => t.tipo === selected.tipo)?.label || selected.tipo}</strong>
                  <div className="row" style={{ gap: 4 }}>
                    <button type="button" className="btn-ghost" title="Subir" onClick={() => moveStep(selected.id, -1)}>
                      ↑
                    </button>
                    <button type="button" className="btn-ghost" title="Descer" onClick={() => moveStep(selected.id, 1)}>
                      ↓
                    </button>
                    <button
                      type="button"
                      className="btn-ghost danger-text"
                      onClick={() => removeStep(selected.id)}
                    >
                      Remover
                    </button>
                  </div>
                </header>

                {(selected.tipo === 'mensagem' ||
                  selected.tipo === 'enquete' ||
                  selected.tipo === 'encerrar') && (
                  <label className="auto-field">
                    Texto
                    <textarea
                      rows={4}
                      value={selected.texto}
                      onChange={(e) => patchStep(selected.id, { texto: e.target.value })}
                    />
                  </label>
                )}

                {selected.tipo === 'enquete' && (
                  <label className="auto-field">
                    Opções (uma por linha)
                    <textarea
                      rows={4}
                      value={selected.opcoes.join('\n')}
                      onChange={(e) =>
                        patchStep(selected.id, {
                          opcoes: e.target.value
                            .split('\n')
                            .map((x) => x.trim())
                            .filter(Boolean)
                            .slice(0, 10),
                        })
                      }
                    />
                  </label>
                )}

                <label className="auto-field">
                  Tempo de resposta (ms)
                  <input
                    type="number"
                    min={0}
                    max={60000}
                    step={100}
                    value={selected.delayMs}
                    onChange={(e) => patchStep(selected.id, { delayMs: Number(e.target.value) || 0 })}
                  />
                </label>

                {(selected.tipo === 'mensagem' || selected.tipo === 'enquete') && (
                  <label className="auto-ativo-row" style={{ marginTop: 4 }}>
                    <label className="switch" title="Mostrar digitando…">
                      <input
                        type="checkbox"
                        checked={selected.digitando}
                        onChange={(e) => patchStep(selected.id, { digitando: e.target.checked })}
                      />
                      <span />
                    </label>
                    <span>Mostrar “digitando…” antes de enviar</span>
                  </label>
                )}
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}
