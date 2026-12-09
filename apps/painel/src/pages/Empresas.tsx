import { FormEvent, useEffect, useMemo, useState } from 'react'
import { api, getUser, setEmpresaId } from '../api'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { UserAvatar } from '../EditPerfilModal'

type Empresa = {
  id: string
  nome: string
  slug: string
  ativa: boolean
  plano: string
  usuarios?: number
  conversasAbertas?: number
  waStatus?: string
  waPhone?: string | null
  fotoUrl?: string | null
  usuario?: {
    id: string
    nome: string
    hasFoto?: boolean
    fotoUrl?: string | null
  } | null
}

function iniciais(nome: string) {
  return nome
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('')
}

function slugify(s: string) {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

export function EmpresasPage() {
  const user = getUser()
  const nav = useNavigate()
  const [list, setList] = useState<Empresa[]>([])
  const [nome, setNome] = useState('')
  const [slug, setSlug] = useState('')
  const [slugTouched, setSlugTouched] = useState(false)
  const [busca, setBusca] = useState('')
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [loading, setLoading] = useState(true)
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)

  async function load() {
    setList(await api<Empresa[]>('/api/empresas'))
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
    return list.filter((e) => e.nome.toLowerCase().includes(q) || e.slug.includes(q))
  }, [list, busca])

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    setErro('')
    setMsg('')
    const s = slug || slugify(nome)
    if (!s) {
      setErro('Informe um nome válido')
      return
    }
    try {
      const empresa = await api<Empresa>('/api/empresas', {
        method: 'POST',
        body: JSON.stringify({ nome, slug: s }),
      })
      setNome('')
      setSlug('')
      setSlugTouched(false)
      setCreatedId(empresa.id)
      setShowForm(false)
      setMsg('Empresa criada.')
      setEmpresaId(empresa.id)
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function toggleAtiva(e: Empresa) {
    setErro('')
    setMsg('')
    if (e.ativa) {
      const ok = window.confirm(
        `Desativar “${e.nome}”?\n\n` +
          'Isso só suspende o plano/comunicação. Automações, clientes, pedidos, catálogo e conversas permanecem salvos. Dá para reativar a qualquer momento.',
      )
      if (!ok) return
    }
    try {
      await api(`/api/empresas/${e.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ ativa: !e.ativa }),
      })
      setMsg(e.ativa ? `“${e.nome}” desativada — dados preservados.` : `“${e.nome}” reativada.`)
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao alterar status')
    }
  }

  function abrirEmpresa(id: string) {
    setEmpresaId(id)
    nav('/')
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
          <h2>Empresas</h2>
          <p className="muted">Cada cliente é um tenant com inbox e WhatsApp próprios.</p>
        </div>
        <button type="button" className="btn" onClick={() => setShowForm(true)}>
          Nova empresa
        </button>
      </div>

      {(msg || erro) && (
        <div className="settings-flash">
          {msg && <span className="ok">{msg}</span>}
          {erro && <span className="error">{erro}</span>}
        </div>
      )}

      {createdId && (
        <div className="onboard-card">
          <h3>Próximos passos</h3>
          <ol>
            <li>
              <Link to="/whatsapp" onClick={() => setEmpresaId(createdId)}>Conectar WhatsApp</Link>
            </li>
            <li>
              <Link to="/config" onClick={() => setEmpresaId(createdId)}>Configurar loja</Link>
            </li>
            <li>
              <Link to="/cardapio" onClick={() => setEmpresaId(createdId)}>Montar cardápio</Link>
            </li>
          </ol>
          <button type="button" className="btn" onClick={() => abrirEmpresa(createdId)}>
            Abrir inbox desta empresa
          </button>
        </div>
      )}

      {showForm && (
        <div
          className="popsing-backdrop"
          role="presentation"
          onClick={() => setShowForm(false)}
        >
          <form
            className="popsing"
            role="dialog"
            aria-modal="true"
            aria-label="Nova empresa"
            onClick={(e) => e.stopPropagation()}
            onSubmit={onCreate}
          >
            <div className="perfil-modal-head">
              <h3>Nova empresa</h3>
              <button
                type="button"
                className="btn-icon-x"
                aria-label="Fechar"
                onClick={() => setShowForm(false)}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M18.3 5.7a1 1 0 0 0-1.4 0L12 10.6 7.1 5.7a1 1 0 0 0-1.4 1.4l4.9 4.9-4.9 4.9a1 1 0 1 0 1.4 1.4l4.9-4.9 4.9 4.9a1 1 0 0 0 1.4-1.4L13.4 12l4.9-4.9a1 1 0 0 0 0-1.4z"
                  />
                </svg>
              </button>
            </div>
            <label className="popsing-field">
              Nome
              <input
                value={nome}
                onChange={(e) => {
                  setNome(e.target.value)
                  if (!slugTouched) setSlug(slugify(e.target.value))
                }}
                required
                placeholder="Ex.: Don Salerno"
                autoFocus
              />
            </label>
            <label className="popsing-field">
              Identificador
              <input
                value={slug}
                onChange={(e) => {
                  setSlugTouched(true)
                  setSlug(slugify(e.target.value))
                }}
                required
              />
              <span className="field-hint">Gerado automaticamente a partir do nome</span>
            </label>
            <div className="popsing-actions">
              <button className="btn" type="submit">
                Criar empresa
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="catalog-toolbar">
        <input
          className="catalog-search"
          placeholder="Buscar empresa…"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
        />
      </div>

      {filtradas.length === 0 ? (
        <div className="empty-card settings-empty">
          <h3>Nenhuma empresa ainda</h3>
          <p className="muted">Crie a primeira para começar o onboarding comercial.</p>
          <button type="button" className="btn" onClick={() => setShowForm(true)}>Nova empresa</button>
        </div>
      ) : (
        <div className="empresa-list">
          {filtradas.map((e) => (
            <article key={e.id} className={`empresa-row empresa-row-ava ${e.ativa ? '' : 'off'}`}>
              <div className="cliente-avatar" aria-hidden>
                {e.usuario?.hasFoto ? (
                  <UserAvatar
                    userId={e.usuario.id}
                    nome={e.usuario.nome || e.nome}
                    fotoUrl={e.usuario.fotoUrl}
                    hasFoto
                  />
                ) : e.fotoUrl ? (
                  <img src={e.fotoUrl} alt="" />
                ) : (
                  <span>{iniciais(e.usuario?.nome || e.nome) || 'EM'}</span>
                )}
              </div>
              <div className="empresa-main">
                <div className="item-title-row">
                  <strong>{e.nome}</strong>
                  <span className={`badge ${e.ativa ? '' : 'warn'}`}>{e.ativa ? 'ativa' : 'inativa'}</span>
                  <span className="badge">{e.plano}</span>
                </div>
                <div className="muted" style={{ fontSize: '0.85rem' }}>
                  {e.slug} · {e.usuarios ?? 0} usuário(s) · {e.conversasAbertas ?? 0} conversa(s)
                  {e.waStatus ? ` · WA ${e.waStatus}` : ''}
                  {e.waPhone ? ` · +${e.waPhone}` : ''}
                </div>
              </div>
              <div className="empresa-actions">
                <button type="button" className="btn" onClick={() => abrirEmpresa(e.id)}>
                  Abrir
                </button>
                <Link className="btn secondary" to="/whatsapp" onClick={() => setEmpresaId(e.id)}>
                  WhatsApp
                </Link>
                <Link className="btn secondary" to="/config" onClick={() => setEmpresaId(e.id)}>
                  Loja
                </Link>
                <button type="button" className="btn-ghost" onClick={() => toggleAtiva(e)}>
                  {e.ativa ? 'Desativar' : 'Ativar'}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
