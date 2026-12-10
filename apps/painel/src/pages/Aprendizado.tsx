import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api'

type Destino = {
  automacaoId: string
  automacaoTitulo: string
  stepId: string
  stepTexto: string
  ramoId: string
  ramoRotulo: string
  label: string
}

type Saude = {
  dias: Array<{ data: string; falhas: number; resgates: number }>
  totais: { falhas: number; resgates: number }
  taxaResolucao: number | null
  topNaoEntendidas: Array<{ texto: string; n: number }>
}

type Sugestao = {
  id: number
  textoSugerido: string
  ocorrencias: number
  status: string
  destinoLabel: string | null
}

type Frase = {
  id: number
  texto: string
  origem: string
  usos: number
  destino: string
}

type Tab = 'saude' | 'sugestoes' | 'frases'

function destinoKey(d: Pick<Destino, 'automacaoId' | 'stepId' | 'ramoId'>) {
  return `${d.automacaoId}|${d.stepId}|${d.ramoId}`
}

function parseDestinoKey(key: string): { automacaoId: string; stepId: string; ramoId: string } | null {
  const [automacaoId, stepId, ramoId] = key.split('|')
  if (!automacaoId || !stepId || !ramoId) return null
  return { automacaoId, stepId, ramoId }
}

function pct(v: number | null) {
  if (v == null || Number.isNaN(v)) return '—'
  return `${Math.round(v * 100)}%`
}

export function AprendizadoPage() {
  const [tab, setTab] = useState<Tab>('sugestoes')
  const [erro, setErro] = useState('')
  const [ok, setOk] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<number | string | null>(null)

  const [saude, setSaude] = useState<Saude | null>(null)
  const [sugestoes, setSugestoes] = useState<Sugestao[]>([])
  const [frases, setFrases] = useState<Frase[]>([])
  const [destinos, setDestinos] = useState<Destino[]>([])

  const [destinoPorSug, setDestinoPorSug] = useState<Record<number, string>>({})
  const [textoPorSug, setTextoPorSug] = useState<Record<number, string>>({})

  const [novaDestino, setNovaDestino] = useState('')
  const [novasFrases, setNovasFrases] = useState('')

  const carregar = useCallback(async () => {
    setErro('')
    setLoading(true)
    try {
      const [s, sug, fr, dest] = await Promise.all([
        api<Saude>('/api/aprendizado/saude'),
        api<Sugestao[]>('/api/aprendizado/sugestoes?status=pendente'),
        api<Frase[]>('/api/aprendizado/frases'),
        api<Destino[]>('/api/aprendizado/destinos'),
      ])
      setSaude(s)
      setSugestoes(sug)
      setFrases(fr)
      setDestinos(dest)
      setTextoPorSug((prev) => {
        const next = { ...prev }
        for (const row of sug) {
          if (next[row.id] == null) next[row.id] = row.textoSugerido
        }
        return next
      })
      setNovaDestino((cur) => (cur || !dest.length ? cur : destinoKey(dest[0])))
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao carregar')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void carregar()
  }, [carregar])

  const destinosOpts = useMemo(
    () =>
      destinos.map((d) => (
        <option key={destinoKey(d)} value={destinoKey(d)}>
          {d.label}
        </option>
      )),
    [destinos],
  )

  async function aprovar(id: number) {
    const key = destinoPorSug[id]
    const parsed = key ? parseDestinoKey(key) : null
    if (!parsed) {
      setErro('Escolha o destino (ramo) antes de aprovar.')
      return
    }
    setBusy(id)
    setErro('')
    setOk('')
    try {
      await api(`/api/aprendizado/sugestoes/${id}/aprovar`, {
        method: 'POST',
        body: JSON.stringify({
          ...parsed,
          texto: (textoPorSug[id] ?? '').trim() || undefined,
        }),
      })
      setOk('Sugestão aprovada.')
      await carregar()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao aprovar')
    } finally {
      setBusy(null)
    }
  }

  async function rejeitar(id: number) {
    setBusy(id)
    setErro('')
    setOk('')
    try {
      await api(`/api/aprendizado/sugestoes/${id}/rejeitar`, { method: 'POST', body: '{}' })
      setOk('Sugestão rejeitada.')
      await carregar()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao rejeitar')
    } finally {
      setBusy(null)
    }
  }

  async function desativar(id: number) {
    if (!confirm('Desativar esta frase aprendida?')) return
    setBusy(id)
    setErro('')
    setOk('')
    try {
      await api(`/api/aprendizado/frases/${id}/desativar`, { method: 'POST', body: '{}' })
      setOk('Frase desativada.')
      await carregar()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao desativar')
    } finally {
      setBusy(null)
    }
  }

  async function importar(e: FormEvent) {
    e.preventDefault()
    const parsed = parseDestinoKey(novaDestino)
    if (!parsed) {
      setErro('Escolha um destino válido.')
      return
    }
    const linhas = novasFrases
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    if (!linhas.length) {
      setErro('Cole ao menos uma frase.')
      return
    }
    setBusy('import')
    setErro('')
    setOk('')
    try {
      const res = await api<{ ok: boolean; importadas: number }>('/api/aprendizado/frases', {
        method: 'POST',
        body: JSON.stringify({ ...parsed, frases: linhas }),
      })
      setOk(`${res.importadas} frase(s) importada(s).`)
      setNovasFrases('')
      await carregar()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Falha ao importar')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="settings-page">
      <div className="settings-top">
        <div>
          <h2>Aprendizado</h2>
          <p className="muted">
            Frases que o robô aprende a reconhecer quando a intenção falha. Revise sugestões e
            gerencie o que já está ativo.
          </p>
        </div>
        <div className="settings-top-actions">
          <button type="button" className="btn secondary" onClick={() => void carregar()} disabled={loading}>
            Atualizar
          </button>
        </div>
      </div>

      {(erro || ok) && (
        <div className="settings-flash">
          {erro && <span className="error">{erro}</span>}
          {ok && !erro && <span className="ok">{ok}</span>}
        </div>
      )}

      <div className="catalog-toolbar">
        <div className="settings-tabs" role="tablist">
          <button type="button" className={tab === 'sugestoes' ? 'on' : ''} onClick={() => setTab('sugestoes')}>
            Sugestões
            {sugestoes.length > 0 && <span className="tab-count">{sugestoes.length}</span>}
          </button>
          <button type="button" className={tab === 'frases' ? 'on' : ''} onClick={() => setTab('frases')}>
            Frases
            {frases.length > 0 && <span className="tab-count">{frases.length}</span>}
          </button>
          <button type="button" className={tab === 'saude' ? 'on' : ''} onClick={() => setTab('saude')}>
            Saúde
          </button>
        </div>
      </div>

      {loading && !saude && <p className="muted settings-empty">Carregando…</p>}

      {tab === 'saude' && saude && (
        <div className="settings-stack">
          <div className="grid3" style={{ padding: 0 }}>
            <div className="card">
              <div className="muted">Falhas (28d)</div>
              <h2 style={{ margin: '0.35rem 0 0' }}>{saude.totais.falhas}</h2>
            </div>
            <div className="card">
              <div className="muted">Resgates</div>
              <h2 style={{ margin: '0.35rem 0 0' }}>{saude.totais.resgates}</h2>
            </div>
            <div className="card">
              <div className="muted">Taxa de resolução</div>
              <h2 style={{ margin: '0.35rem 0 0' }}>{pct(saude.taxaResolucao)}</h2>
            </div>
          </div>

          <section className="settings-card">
            <header>
              <h3>Mensagens mais frequentes sem match</h3>
            </header>
            {saude.topNaoEntendidas.length === 0 ? (
              <p className="muted">Nenhuma mensagem não entendida nos últimos 14 dias.</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Texto</th>
                    <th>Vezes</th>
                  </tr>
                </thead>
                <tbody>
                  {saude.topNaoEntendidas.map((r) => (
                    <tr key={r.texto}>
                      <td>{r.texto}</td>
                      <td>{r.n}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}

      {tab === 'sugestoes' && (
        <div className="settings-stack">
          <section className="settings-card">
            <header>
              <h3>Fila de revisão</h3>
              <p>
                Escolha o ramo de intenção e aprove ou rejeite. Leia a frase antes de aprovar —
                nomes de pessoa não são mascarados automaticamente.
              </p>
            </header>
            {destinos.length === 0 && (
              <p className="muted">
                Nenhum ramo de intenção nos fluxos. Crie um passo de intenção em Automação para poder
                aprovar sugestões.
              </p>
            )}
            {sugestoes.length === 0 ? (
              <p className="muted">Nenhuma sugestão pendente.</p>
            ) : (
              <div className="aprend-sug-list">
                {sugestoes.map((s) => (
                  <article key={s.id} className="aprend-sug-item">
                    <label>
                      Frase
                      <input
                        value={textoPorSug[s.id] ?? s.textoSugerido}
                        onChange={(e) =>
                          setTextoPorSug((prev) => ({ ...prev, [s.id]: e.target.value }))
                        }
                      />
                    </label>
                    <div className="aprend-sug-meta">
                      <span className="badge">{s.ocorrencias}x</span>
                      <label>
                        Destino
                        <select
                          value={destinoPorSug[s.id] ?? ''}
                          onChange={(e) =>
                            setDestinoPorSug((prev) => ({ ...prev, [s.id]: e.target.value }))
                          }
                        >
                          <option value="">Escolher ramo…</option>
                          {destinosOpts}
                        </select>
                      </label>
                    </div>
                    <div className="row aprend-sug-actions">
                      <button
                        type="button"
                        className="btn"
                        disabled={busy === s.id || destinos.length === 0}
                        onClick={() => void aprovar(s.id)}
                      >
                        Aprovar
                      </button>
                      <button
                        type="button"
                        className="btn secondary"
                        disabled={busy === s.id}
                        onClick={() => void rejeitar(s.id)}
                      >
                        Rejeitar
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'frases' && (
        <div className="settings-stack">
          <section className="settings-card">
            <header>
              <h3>Adicionar frases</h3>
              <p>
                Uma frase por linha. Mínimo 4 letras. Telefone, CPF, e-mail e endereço são
                recusados automaticamente.
              </p>
            </header>
            <form className="aprend-form" onSubmit={(e) => void importar(e)}>
              <label>
                Destino
                <select
                  value={novaDestino}
                  onChange={(e) => setNovaDestino(e.target.value)}
                  disabled={destinos.length === 0}
                >
                  {destinos.length === 0 && <option value="">Sem destinos</option>}
                  {destinosOpts}
                </select>
              </label>
              <label>
                Frases
                <textarea
                  rows={6}
                  value={novasFrases}
                  onChange={(e) => setNovasFrases(e.target.value)}
                  placeholder={'quero pizza\nmanda o cardápio'}
                />
              </label>
              <div className="row">
                <button type="submit" className="btn" disabled={busy === 'import' || destinos.length === 0}>
                  Importar
                </button>
              </div>
            </form>
          </section>

          <section className="settings-card">
            <header>
              <h3>Frases ativas</h3>
              <p>Frases que o robô já usa para casar intenção.</p>
            </header>
            {frases.length === 0 ? (
              <p className="muted">Nenhuma frase aprendida ativa.</p>
            ) : (
              <div className="aprend-frase-list">
                {frases.map((f) => (
                  <article key={f.id} className="aprend-frase-item">
                    <div className="aprend-frase-body">
                      <strong>{f.texto}</strong>
                      <span className="muted">{f.destino}</span>
                      <span className="muted">
                        {f.origem} · {f.usos} uso{f.usos === 1 ? '' : 's'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn secondary"
                      disabled={busy === f.id}
                      onClick={() => void desativar(f.id)}
                    >
                      Desativar
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
