import { FormEvent, useEffect, useMemo, useState } from 'react'
import { api, getUser, setEmpresaId } from '../api'
import { Navigate, useNavigate } from 'react-router-dom'

type Usuario = { id: string; nome: string; email: string; perfil: string }

type Cliente = {
  id: string
  nome: string
  slug: string
  ativa: boolean
  fotoUrl: string | null
  situacaoBase: 'paga' | 'teste' | 'suspensa'
  situacao: 'paga' | 'teste' | 'suspensa' | 'devedor'
  podeComunicar: boolean
  motivoBloqueio: string | null
  cicloDiaIni: number
  cicloDiaFim: number
  pagoAte: string | null
  trialFim: string
  disponivelDe: string | null
  disponivelAte: string | null
  usuario: Usuario | null
}

type EditForm = {
  situacao: 'paga' | 'teste' | 'suspensa'
  cicloDiaIni: number
  cicloDiaFim: number
  pagoAte: string
  trialFim: string
  disponivelDe: string
  disponivelAte: string
  fotoUrl: string
}

const LABEL: Record<Cliente['situacao'], string> = {
  paga: 'paga',
  teste: 'teste 30 dias',
  suspensa: 'suspensa',
  devedor: 'devedor',
}

function badgeClass(s: Cliente['situacao']) {
  if (s === 'paga') return ''
  if (s === 'teste') return 'tag'
  if (s === 'suspensa') return 'warn'
  return 'danger'
}

function toInputDate(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10)
}

function iniciais(nome: string) {
  return nome
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('')
}

function formFrom(c: Cliente): EditForm {
  return {
    situacao: c.situacaoBase,
    cicloDiaIni: c.cicloDiaIni,
    cicloDiaFim: c.cicloDiaFim,
    pagoAte: toInputDate(c.pagoAte),
    trialFim: toInputDate(c.trialFim),
    disponivelDe: toInputDate(c.disponivelDe),
    disponivelAte: toInputDate(c.disponivelAte),
    fotoUrl: c.fotoUrl || '',
  }
}

export function ClientesPage() {
  const user = getUser()
  const nav = useNavigate()
  const [list, setList] = useState<Cliente[]>([])
  const [busca, setBusca] = useState('')
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [loading, setLoading] = useState(true)
  const [editId, setEditId] = useState<string | null>(null)
  const [form, setForm] = useState<EditForm | null>(null)
  const [saving, setSaving] = useState(false)

  async function load() {
    setList(await api<Cliente[]>('/api/clientes'))
  }

  useEffect(() => {
    if (user?.perfil !== 'super_admin') return
    setLoading(true)
    load()
      .catch((e) => setErro(e.message))
      .finally(() => setLoading(false))
  }, [user?.perfil])

  if (user?.perfil !== 'super_admin') return <Navigate to="/" replace />

  const filtradas = useMemo(() => {
    const q = busca.trim().toLowerCase()
    if (!q) return list
    return list.filter(
      (c) =>
        c.nome.toLowerCase().includes(q) ||
        c.slug.includes(q) ||
        c.id.toLowerCase().includes(q) ||
        c.usuario?.nome.toLowerCase().includes(q) ||
        c.usuario?.email.toLowerCase().includes(q),
    )
  }, [list, busca])

  function abrirEdicao(c: Cliente) {
    setEditId(c.id)
    setForm(formFrom(c))
    setErro('')
    setMsg('')
  }

  async function onSave(e: FormEvent) {
    e.preventDefault()
    if (!editId || !form) return
    setSaving(true)
    setErro('')
    setMsg('')
    try {
      await api(`/api/clientes/${editId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          situacao: form.situacao,
          cicloDiaIni: form.cicloDiaIni,
          cicloDiaFim: form.cicloDiaFim,
          pagoAte: form.pagoAte || null,
          trialFim: form.trialFim || null,
          disponivelDe: form.disponivelDe || null,
          disponivelAte: form.disponivelAte || null,
          fotoUrl: form.fotoUrl || null,
        }),
      })
      setMsg('Situação atualizada.')
      setEditId(null)
      setForm(null)
      await load()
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
          <div className="skel" style={{ height: 200, marginTop: 16 }} />
        </div>
      </div>
    )
  }

  return (
    <div className="settings-page">
      <div className="settings-top">
        <div>
          <h2>Clientes</h2>
          <p className="muted">Situação cadastral e comunicação de cada tenant (só super admin).</p>
        </div>
      </div>

      {(msg || erro) && (
        <div className="settings-flash">
          {msg && <span className="ok">{msg}</span>}
          {erro && <span className="error">{erro}</span>}
        </div>
      )}

      <div className="catalog-toolbar">
        <input
          className="catalog-search"
          placeholder="Buscar cliente, usuário ou id…"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
        />
      </div>

      {filtradas.length === 0 ? (
        <div className="empty-card settings-empty">
          <h3>Nenhum cliente</h3>
          <p className="muted">Crie empresas em Empresas para listá-las aqui.</p>
        </div>
      ) : (
        <div className="empresa-list">
          {filtradas.map((c) => {
            const editing = editId === c.id && form
            const nomeUser = c.usuario?.nome || 'Sem usuário'
            return (
              <article key={c.id} className={`empresa-row cliente-row ${c.podeComunicar ? '' : 'off'}`}>
                <div className="cliente-avatar" aria-hidden>
                  {c.fotoUrl ? (
                    <img src={c.fotoUrl} alt="" />
                  ) : (
                    <span>{iniciais(nomeUser || c.nome) || 'CL'}</span>
                  )}
                </div>
                <div className="empresa-main">
                  <div className="item-title-row">
                    <strong>{nomeUser}</strong>
                    <span className={`badge ${badgeClass(c.situacao)}`}>{LABEL[c.situacao]}</span>
                    {!c.podeComunicar && <span className="badge warn">sem comunicação</span>}
                  </div>
                  <div className="muted" style={{ fontSize: '0.85rem' }}>
                    {c.nome} · id {c.id}
                    {c.usuario?.email ? ` · ${c.usuario.email}` : ''}
                    {c.situacao === 'teste' ? ` · trial até ${toInputDate(c.trialFim)}` : ''}
                    {c.situacaoBase === 'paga'
                      ? ` · ciclo dia ${c.cicloDiaIni}–${c.cicloDiaFim}${c.pagoAte ? ` · pago até ${toInputDate(c.pagoAte)}` : ''}`
                      : ''}
                  </div>

                  {editing && (
                    <form className="cliente-edit" onSubmit={onSave}>
                      <div className="settings-grid2">
                        <label>
                          Situação
                          <select
                            value={form.situacao}
                            onChange={(e) =>
                              setForm({ ...form, situacao: e.target.value as EditForm['situacao'] })
                            }
                          >
                            <option value="paga">paga</option>
                            <option value="teste">teste 30 dias</option>
                            <option value="suspensa">suspensa</option>
                          </select>
                        </label>
                        <label>
                          Foto (URL)
                          <input
                            value={form.fotoUrl}
                            onChange={(e) => setForm({ ...form, fotoUrl: e.target.value })}
                            placeholder="https://…"
                          />
                        </label>
                        <label>
                          Ciclo dia início
                          <input
                            type="number"
                            min={1}
                            max={28}
                            value={form.cicloDiaIni}
                            onChange={(e) =>
                              setForm({ ...form, cicloDiaIni: Number(e.target.value) || 1 })
                            }
                          />
                        </label>
                        <label>
                          Ciclo dia fim
                          <input
                            type="number"
                            min={1}
                            max={28}
                            value={form.cicloDiaFim}
                            onChange={(e) =>
                              setForm({ ...form, cicloDiaFim: Number(e.target.value) || 1 })
                            }
                          />
                        </label>
                        <label>
                          Pago até
                          <input
                            type="date"
                            value={form.pagoAte}
                            onChange={(e) => setForm({ ...form, pagoAte: e.target.value })}
                          />
                        </label>
                        <label>
                          Fim do teste
                          <input
                            type="date"
                            value={form.trialFim}
                            onChange={(e) => setForm({ ...form, trialFim: e.target.value })}
                          />
                        </label>
                        <label>
                          Disponível de
                          <input
                            type="date"
                            value={form.disponivelDe}
                            onChange={(e) => setForm({ ...form, disponivelDe: e.target.value })}
                          />
                        </label>
                        <label>
                          Disponível até
                          <input
                            type="date"
                            value={form.disponivelAte}
                            onChange={(e) => setForm({ ...form, disponivelAte: e.target.value })}
                          />
                        </label>
                      </div>
                      <p className="field-hint">
                        Devedor nasce na virada sem pagamento. Fora de disponível/indisponível o painel
                        abre, mas a comunicação outbound fica bloqueada (receber continua ok).
                      </p>
                      <div className="empresa-actions" style={{ justifyContent: 'flex-start', marginTop: 8 }}>
                        <button className="btn" type="submit" disabled={saving}>
                          {saving ? 'Salvando…' : 'Salvar'}
                        </button>
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => {
                            setEditId(null)
                            setForm(null)
                          }}
                        >
                          Cancelar
                        </button>
                      </div>
                    </form>
                  )}
                </div>
                {!editing && (
                  <div className="empresa-actions">
                    <button type="button" className="btn" onClick={() => abrirEdicao(c)}>
                      Situação
                    </button>
                    <button
                      type="button"
                      className="btn secondary"
                      onClick={() => {
                        setEmpresaId(c.id)
                        nav('/')
                      }}
                    >
                      Abrir
                    </button>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
