import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { api, getUser, setEmpresaId } from '../api'
import { Navigate, useNavigate } from 'react-router-dom'

/** Máscara visual: +00 (00) 00000-0000 (DDI + DDD + 8/9 dígitos) */
const PHONE_TEMPLATE = '+00 (00) 00000-0000'
const PHONE_MAX_DIGITS = 13
const FOTO_MAX_BYTES = 1_200_000

function onlyDigits(v: string, max = PHONE_MAX_DIGITS) {
  return v.replace(/\D/g, '').slice(0, max)
}

function formatPhoneMask(digits: string) {
  const d = onlyDigits(digits)
  let i = 0
  let out = ''
  for (const ch of PHONE_TEMPLATE) {
    if (ch === '0') {
      if (i >= d.length) break
      out += d[i++]
    } else {
      if (i === 0 && ch !== '+') continue
      if (i >= d.length) break
      out += ch
    }
  }
  if (d.length > 0 && !out.startsWith('+')) out = `+${out}`
  return out
}

function phoneGuideParts(digits: string) {
  const d = onlyDigits(digits)
  let i = 0
  return [...PHONE_TEMPLATE].map((ch) => {
    if (ch === '0') {
      if (i < d.length) {
        const lit = d[i++]
        return { ch: lit, lit: true }
      }
      return { ch: '0', lit: false }
    }
    return { ch, lit: i > 0 || ch === '+' }
  })
}

function PhoneMaskInput({
  value,
  onChange,
  id,
}: {
  value: string
  onChange: (digits: string) => void
  id?: string
}) {
  const digits = onlyDigits(value)
  const shown = formatPhoneMask(digits)
  const guide = phoneGuideParts(digits)
  return (
    <div className="phone-mask">
      <span className="phone-mask-guide" aria-hidden>
        {guide.map((p, idx) => (
          <span key={idx} className={p.lit ? 'lit' : 'dim'}>
            {p.ch}
          </span>
        ))}
      </span>
      <input
        id={id}
        className="phone-mask-input"
        inputMode="tel"
        autoComplete="tel"
        value={shown}
        placeholder=""
        onChange={(e) => onChange(onlyDigits(e.target.value))}
        aria-label="Telefone no formato +00 (00) 00000-0000"
      />
    </div>
  )
}

function FotoPick({
  value,
  onChange,
  onError,
}: {
  value: string
  onChange: (dataUrl: string) => void
  onError: (msg: string) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (ref.current) ref.current.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      onError('Selecione uma imagem')
      return
    }
    if (file.size > FOTO_MAX_BYTES) {
      onError('Foto deve ter no máximo 1,2 MB')
      return
    }
    const reader = new FileReader()
    reader.onload = () => onChange(String(reader.result || ''))
    reader.onerror = () => onError('Falha ao ler a foto')
    reader.readAsDataURL(file)
  }
  return (
    <div className="foto-pick">
      <button type="button" className="foto-pick-btn" onClick={() => ref.current?.click()}>
        {value ? <img src={value} alt="" /> : <span>Enviar foto</span>}
      </button>
      <div className="foto-pick-actions">
        <button type="button" className="btn secondary" onClick={() => ref.current?.click()}>
          {value ? 'Trocar foto' : 'Escolher arquivo'}
        </button>
        {value && (
          <button type="button" className="btn-ghost" onClick={() => onChange('')}>
            Remover
          </button>
        )}
      </div>
      <input ref={ref} type="file" accept="image/*" hidden onChange={onFile} />
    </div>
  )
}

type Usuario = { id: string; nome: string; email: string; perfil: string }

type Cliente = {
  id: string
  nome: string
  slug: string
  ativa: boolean
  fotoUrl: string | null
  telefone: string | null
  idade: number | null
  meioPagamento: string | null
  adesaoEm: string | null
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
  telefone: string
  idade: string
  meioPagamento: string
  adesaoEm: string
  empresaNome: string
  acessoNome: string
  acessoEmail: string
  acessoSenha: string
}

type CreateForm = {
  empresaNome: string
  telefone: string
  idade: string
  fotoUrl: string
  meioPagamento: string
  adesaoEm: string
  situacao: 'paga' | 'teste' | 'suspensa'
  cicloDiaIni: number
  cicloDiaFim: number
  pagoAte: string
  trialFim: string
  acessoNome: string
  acessoEmail: string
  acessoSenha: string
}

const LABEL: Record<Cliente['situacao'], string> = {
  paga: 'paga',
  teste: 'teste 30 dias',
  suspensa: 'suspensa',
  devedor: 'devedor',
}

const MEIO_LABEL: Record<string, string> = {
  pix: 'PIX',
  boleto: 'Boleto',
  cartao: 'Cartão',
  transferencia: 'Transferência',
  outro: 'Outro',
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

function todayInput() {
  return toInputDate(new Date().toISOString())
}

function iniciais(nome: string) {
  return nome
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('')
}

function emptyCreate(): CreateForm {
  const trial = new Date()
  trial.setDate(trial.getDate() + 30)
  return {
    empresaNome: '',
    telefone: '',
    idade: '',
    fotoUrl: '',
    meioPagamento: 'pix',
    adesaoEm: todayInput(),
    situacao: 'teste',
    cicloDiaIni: 1,
    cicloDiaFim: 5,
    pagoAte: toInputDate(trial.toISOString()),
    trialFim: toInputDate(trial.toISOString()),
    acessoNome: '',
    acessoEmail: '',
    acessoSenha: '',
  }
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
    telefone: c.telefone || '',
    idade: c.idade != null ? String(c.idade) : '',
    meioPagamento: c.meioPagamento || '',
    adesaoEm: toInputDate(c.adesaoEm),
    empresaNome: c.nome,
    acessoNome: c.usuario?.nome || '',
    acessoEmail: c.usuario?.email || '',
    acessoSenha: '',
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
  const [showSenha, setShowSenha] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [createForm, setCreateForm] = useState<CreateForm>(() => emptyCreate())
  const [createSenha, setCreateSenha] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Cliente | null>(null)
  const [deleteSenha, setDeleteSenha] = useState('')
  const [deleteShowSenha, setDeleteShowSenha] = useState(false)
  const [deleting, setDeleting] = useState(false)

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
        (c.telefone || '').includes(q) ||
        c.usuario?.id.toLowerCase().includes(q) ||
        c.usuario?.nome.toLowerCase().includes(q) ||
        c.usuario?.email.toLowerCase().includes(q),
    )
  }, [list, busca])

  function abrirEdicao(c: Cliente) {
    setEditId(c.id)
    setForm(formFrom(c))
    setShowSenha(false)
    setErro('')
    setMsg('')
  }

  function abrirCriar() {
    setCreateForm(emptyCreate())
    setCreateSenha(false)
    setShowCreate(true)
    setErro('')
    setMsg('')
  }

  function abrirDelete(c: Cliente) {
    setDeleteTarget(c)
    setDeleteSenha('')
    setDeleteShowSenha(false)
    setErro('')
    setMsg('')
  }

  async function onDeleteConfirm(e: FormEvent) {
    e.preventDefault()
    if (!deleteTarget) return
    setDeleting(true)
    setErro('')
    setMsg('')
    try {
      await api(`/api/clientes/${deleteTarget.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ senha: deleteSenha }),
      })
      setMsg(`Cliente “${deleteTarget.nome}” excluído.`)
      setDeleteTarget(null)
      setDeleteSenha('')
      if (editId === deleteTarget.id) {
        setEditId(null)
        setForm(null)
      }
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setDeleting(false)
    }
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setErro('')
    setMsg('')
    try {
      const created = await api<Cliente>('/api/clientes', {
        method: 'POST',
        body: JSON.stringify({
          empresaNome: createForm.empresaNome.trim(),
          telefone: onlyDigits(createForm.telefone) || null,
          idade: createForm.idade ? Number(createForm.idade) : null,
          fotoUrl: createForm.fotoUrl.trim() || null,
          meioPagamento: createForm.meioPagamento || null,
          adesaoEm: createForm.adesaoEm || null,
          situacao: createForm.situacao,
          cicloDiaIni: createForm.cicloDiaIni,
          cicloDiaFim: createForm.cicloDiaFim,
          pagoAte: createForm.pagoAte || null,
          trialFim: createForm.trialFim || null,
          acesso: {
            nome: createForm.acessoNome.trim(),
            email: createForm.acessoEmail.trim(),
            senha: createForm.acessoSenha,
          },
        }),
      })
      setShowCreate(false)
      setMsg(
        `Cliente criado. Empresa ${created.id}${created.usuario ? ` · usuário ${created.usuario.id}` : ''}`,
      )
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setSaving(false)
    }
  }

  async function onSave(e: FormEvent) {
    e.preventDefault()
    if (!editId || !form) return
    setSaving(true)
    setErro('')
    setMsg('')
    try {
      const acessoNome = form.acessoNome.trim()
      const acessoEmail = form.acessoEmail.trim()
      const acessoSenha = form.acessoSenha
      const temAcesso = Boolean(acessoNome || acessoEmail || acessoSenha)
      if (temAcesso) {
        if (!acessoNome) throw new Error('Informe o nome de perfil de acesso')
        if (!acessoEmail) throw new Error('Informe o e-mail de acesso')
      }

      await api(`/api/clientes/${editId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          nome: form.empresaNome.trim(),
          situacao: form.situacao,
          cicloDiaIni: form.cicloDiaIni,
          cicloDiaFim: form.cicloDiaFim,
          pagoAte: form.pagoAte || null,
          trialFim: form.trialFim || null,
          disponivelDe: form.disponivelDe || null,
          disponivelAte: form.disponivelAte || null,
          fotoUrl: form.fotoUrl || null,
          telefone: onlyDigits(form.telefone) || null,
          idade: form.idade ? Number(form.idade) : null,
          meioPagamento: form.meioPagamento || null,
          adesaoEm: form.adesaoEm || null,
          ...(temAcesso
            ? {
                acesso: {
                  nome: acessoNome,
                  email: acessoEmail,
                  ...(acessoSenha ? { senha: acessoSenha } : {}),
                },
              }
            : {}),
        }),
      })
      setMsg(temAcesso ? 'Cliente e acesso atualizados.' : 'Cliente atualizado.')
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
          <p className="muted">Cadastro, adesão, pagamento e acesso de cada tenant.</p>
        </div>
        <button type="button" className="btn" onClick={abrirCriar}>
          Novo cliente
        </button>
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
          placeholder="Buscar cliente, telefone, usuário ou id…"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
        />
      </div>

      {filtradas.length === 0 ? (
        <div className="empty-card settings-empty">
          <h3>Nenhum cliente</h3>
          <p className="muted">Crie o primeiro cliente pelo botão Novo cliente.</p>
          <button type="button" className="btn" onClick={abrirCriar}>
            Novo cliente
          </button>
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
                    {!c.usuario && <span className="badge warn">sem acesso</span>}
                  </div>
                  <div className="muted" style={{ fontSize: '0.85rem' }}>
                    {c.nome}
                    {c.telefone ? ` · ${c.telefone}` : ''}
                    {c.idade != null ? ` · ${c.idade} anos` : ''}
                    {c.meioPagamento ? ` · ${MEIO_LABEL[c.meioPagamento] || c.meioPagamento}` : ''}
                    {c.adesaoEm ? ` · adesão ${toInputDate(c.adesaoEm)}` : ''}
                  </div>
                  <div className="muted" style={{ fontSize: '0.78rem' }}>
                    empresa {c.id}
                    {c.usuario ? ` · usuário ${c.usuario.id}` : ''}
                    {c.usuario?.email ? ` · ${c.usuario.email}` : ''}
                  </div>

                  {editing && (
                    <form className="cliente-edit" onSubmit={onSave}>
                      <h4 className="cliente-edit-title">Identificação</h4>
                      <div className="settings-grid2">
                        <label>
                          Empresa
                          <input
                            value={form.empresaNome}
                            onChange={(e) => setForm({ ...form, empresaNome: e.target.value })}
                            required
                          />
                        </label>
                        <label>
                          Telefone
                          <PhoneMaskInput
                            value={form.telefone}
                            onChange={(digits) => setForm({ ...form, telefone: digits })}
                          />
                        </label>
                        <label>
                          Idade
                          <input
                            type="number"
                            min={1}
                            max={120}
                            value={form.idade}
                            onChange={(e) => setForm({ ...form, idade: e.target.value })}
                          />
                        </label>
                        <label>
                          Foto
                          <FotoPick
                            value={form.fotoUrl}
                            onChange={(v) => setForm({ ...form, fotoUrl: v })}
                            onError={setErro}
                          />
                        </label>
                        <label>
                          Meio de pagamento
                          <select
                            value={form.meioPagamento}
                            onChange={(e) => setForm({ ...form, meioPagamento: e.target.value })}
                          >
                            <option value="">—</option>
                            <option value="pix">PIX</option>
                            <option value="boleto">Boleto</option>
                            <option value="cartao">Cartão</option>
                            <option value="transferencia">Transferência</option>
                            <option value="outro">Outro</option>
                          </select>
                        </label>
                        <label>
                          Data de adesão
                          <input
                            type="date"
                            value={form.adesaoEm}
                            onChange={(e) => setForm({ ...form, adesaoEm: e.target.value })}
                          />
                        </label>
                        <label>
                          ID empresa
                          <input value={c.id} readOnly />
                        </label>
                        <label>
                          ID usuário
                          <input value={c.usuario?.id || '—'} readOnly />
                        </label>
                      </div>

                      <h4 className="cliente-edit-title">Acesso ao painel</h4>
                      <div className="settings-grid2">
                        <label>
                          Nome de perfil
                          <input
                            value={form.acessoNome}
                            onChange={(e) => setForm({ ...form, acessoNome: e.target.value })}
                            placeholder="Ex.: João Silva"
                            autoComplete="off"
                          />
                        </label>
                        <label>
                          E-mail de login
                          <input
                            type="email"
                            value={form.acessoEmail}
                            onChange={(e) => setForm({ ...form, acessoEmail: e.target.value })}
                            placeholder="dono@loja.com"
                            autoComplete="off"
                          />
                        </label>
                        <label>
                          Senha {c.usuario ? '(deixe em branco para manter)' : ''}
                          <span className="login-senha-row">
                            <input
                              type={showSenha ? 'text' : 'password'}
                              value={form.acessoSenha}
                              onChange={(e) => setForm({ ...form, acessoSenha: e.target.value })}
                              placeholder={c.usuario ? 'Nova senha (opcional)' : 'Mínimo 8 caracteres'}
                              autoComplete="new-password"
                              minLength={c.usuario ? undefined : 8}
                            />
                            <button
                              type="button"
                              className="login-eye"
                              onClick={() => setShowSenha((v) => !v)}
                              aria-pressed={showSenha}
                            >
                              {showSenha ? 'Ocultar' : 'Mostrar'}
                            </button>
                          </span>
                        </label>
                      </div>

                      <h4 className="cliente-edit-title">Situação cadastral</h4>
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
                      {c.usuario ? 'Editar' : 'Criar acesso'}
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
                    <button
                      type="button"
                      className="btn-ghost danger-text"
                      onClick={() => abrirDelete(c)}
                    >
                      Excluir
                    </button>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}

      {showCreate && (
        <div
          className="popsing-backdrop"
          onClick={() => !saving && setShowCreate(false)}
          role="presentation"
        >
          <div
            className="popsing cliente-create-pop"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cliente-create-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="cliente-create-title">Novo cliente</h3>
            <p className="muted" style={{ marginTop: -4, marginBottom: 12, fontSize: '0.88rem' }}>
              Cria a empresa (tenant), o dono de acesso e os dados de adesão.
            </p>
            <form onSubmit={onCreate}>
              <h4 className="cliente-edit-title">Empresa e pessoa</h4>
              <div className="settings-grid2">
                <label>
                  Nome da empresa
                  <input
                    value={createForm.empresaNome}
                    onChange={(e) => setCreateForm({ ...createForm, empresaNome: e.target.value })}
                    required
                    autoFocus
                  />
                </label>
                <label>
                  Nome do usuário
                  <input
                    value={createForm.acessoNome}
                    onChange={(e) => setCreateForm({ ...createForm, acessoNome: e.target.value })}
                    required
                  />
                </label>
                <label>
                  Idade
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={createForm.idade}
                    onChange={(e) => setCreateForm({ ...createForm, idade: e.target.value })}
                  />
                </label>
                <label>
                  Telefone / WhatsApp
                  <PhoneMaskInput
                    value={createForm.telefone}
                    onChange={(digits) => setCreateForm({ ...createForm, telefone: digits })}
                  />
                </label>
                <label>
                  Foto
                  <FotoPick
                    value={createForm.fotoUrl}
                    onChange={(v) => setCreateForm({ ...createForm, fotoUrl: v })}
                    onError={setErro}
                  />
                </label>
                <label>
                  Meio de pagamento
                  <select
                    value={createForm.meioPagamento}
                    onChange={(e) => setCreateForm({ ...createForm, meioPagamento: e.target.value })}
                  >
                    <option value="pix">PIX</option>
                    <option value="boleto">Boleto</option>
                    <option value="cartao">Cartão</option>
                    <option value="transferencia">Transferência</option>
                    <option value="outro">Outro</option>
                  </select>
                </label>
                <label>
                  Data de adesão
                  <input
                    type="date"
                    value={createForm.adesaoEm}
                    onChange={(e) => setCreateForm({ ...createForm, adesaoEm: e.target.value })}
                    required
                  />
                </label>
                <label>
                  Situação
                  <select
                    value={createForm.situacao}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        situacao: e.target.value as CreateForm['situacao'],
                      })
                    }
                  >
                    <option value="teste">teste 30 dias</option>
                    <option value="paga">paga</option>
                    <option value="suspensa">suspensa</option>
                  </select>
                </label>
              </div>

              <h4 className="cliente-edit-title">Acesso</h4>
              <div className="settings-grid2">
                <label>
                  E-mail de login
                  <input
                    type="email"
                    value={createForm.acessoEmail}
                    onChange={(e) => setCreateForm({ ...createForm, acessoEmail: e.target.value })}
                    required
                    autoComplete="off"
                  />
                </label>
                <label>
                  Senha
                  <span className="login-senha-row">
                    <input
                      type={createSenha ? 'text' : 'password'}
                      value={createForm.acessoSenha}
                      onChange={(e) => setCreateForm({ ...createForm, acessoSenha: e.target.value })}
                      required
                      minLength={8}
                      autoComplete="new-password"
                    />
                    <button
                      type="button"
                      className="login-eye"
                      onClick={() => setCreateSenha((v) => !v)}
                    >
                      {createSenha ? 'Ocultar' : 'Mostrar'}
                    </button>
                  </span>
                </label>
                <label>
                  Ciclo dia início
                  <input
                    type="number"
                    min={1}
                    max={28}
                    value={createForm.cicloDiaIni}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, cicloDiaIni: Number(e.target.value) || 1 })
                    }
                  />
                </label>
                <label>
                  Ciclo dia fim
                  <input
                    type="number"
                    min={1}
                    max={28}
                    value={createForm.cicloDiaFim}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, cicloDiaFim: Number(e.target.value) || 1 })
                    }
                  />
                </label>
                <label>
                  Pago até
                  <input
                    type="date"
                    value={createForm.pagoAte}
                    onChange={(e) => setCreateForm({ ...createForm, pagoAte: e.target.value })}
                  />
                </label>
                <label>
                  Fim do teste
                  <input
                    type="date"
                    value={createForm.trialFim}
                    onChange={(e) => setCreateForm({ ...createForm, trialFim: e.target.value })}
                  />
                </label>
              </div>

              <p className="field-hint">
                Os IDs da empresa e do usuário são gerados automaticamente após criar.
              </p>

              <div className="popsing-actions">
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={saving}
                  onClick={() => setShowCreate(false)}
                >
                  Cancelar
                </button>
                <button className="btn" type="submit" disabled={saving}>
                  {saving ? 'Criando…' : 'Criar cliente'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div
          className="popsing-backdrop"
          onClick={() => !deleting && setDeleteTarget(null)}
          role="presentation"
        >
          <div
            className="popsing"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cliente-delete-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="cliente-delete-title">Excluir cliente</h3>
            <p className="muted" style={{ marginTop: -4, fontSize: '0.88rem' }}>
              Isso remove permanentemente <strong>{deleteTarget.nome}</strong>
              {deleteTarget.usuario ? ` (usuário ${deleteTarget.usuario.nome})` : ''}, cardápio,
              conversas e conexão WhatsApp.
            </p>
            <form onSubmit={onDeleteConfirm}>
              <label className="popsing-field">
                Senha do super_admin
                <span className="login-senha-row">
                  <input
                    type={deleteShowSenha ? 'text' : 'password'}
                    value={deleteSenha}
                    onChange={(e) => setDeleteSenha(e.target.value)}
                    required
                    minLength={8}
                    autoFocus
                    autoComplete="current-password"
                    placeholder="Confirme com sua senha"
                  />
                  <button
                    type="button"
                    className="login-eye"
                    onClick={() => setDeleteShowSenha((v) => !v)}
                  >
                    {deleteShowSenha ? 'Ocultar' : 'Mostrar'}
                  </button>
                </span>
              </label>
              <div className="popsing-actions">
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={deleting}
                  onClick={() => setDeleteTarget(null)}
                >
                  Cancelar
                </button>
                <button className="btn danger-text" type="submit" disabled={deleting || deleteSenha.length < 8}>
                  {deleting ? 'Excluindo…' : 'Excluir definitivamente'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
