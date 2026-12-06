import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { api, getEmpresaId, getToken } from '../api'

type Cat = { id: string; nome: string; slug: string }
type Item = {
  id: string
  nome: string
  descricao: string
  ativo: boolean
  categoriaId: string
  precosJson: string
  fotoFile?: string | null
  fotoMime?: string | null
}
type Bairro = {
  id: string
  nome: string
  taxaCentavos: number
  tempoMin: number
  minimoCentavos: number
  ativo: boolean
}

type Precos = { P?: number; M?: number; G?: number }

function parsePrecos(json: string): Precos {
  try {
    return JSON.parse(json || '{}') as Precos
  } catch {
    return {}
  }
}

function reais(centavos?: number) {
  if (centavos == null) return ''
  return (centavos / 100).toFixed(2)
}

function toCentavos(v: string) {
  const n = Number(v.replace(',', '.'))
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 100)
}

function slugify(s: string) {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'))
    reader.readAsDataURL(file)
  })
}

async function uploadItemFoto(itemId: string, file: File) {
  const dataBase64 = await readFileAsBase64(file)
  return api<{ item: Item }>(`/api/itens/${itemId}/foto`, {
    method: 'POST',
    body: JSON.stringify({
      nome: file.name,
      mime: file.type || 'image/jpeg',
      dataBase64,
    }),
  })
}

function ItemFoto({
  itemId,
  hasFoto,
  size = 'sm',
  onUploaded,
  onError,
}: {
  itemId: string
  hasFoto: boolean
  size?: 'sm' | 'lg'
  onUploaded: () => void
  onError: (msg: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let objectUrl = ''
    let cancelled = false
    if (!hasFoto) {
      setUrl(null)
      return
    }
    ;(async () => {
      const headers = new Headers()
      const token = getToken()
      const empresaId = getEmpresaId()
      if (token) headers.set('Authorization', `Bearer ${token}`)
      if (empresaId) headers.set('X-Empresa-Id', empresaId)
      const res = await fetch(`/api/itens/${itemId}/foto`, { headers, credentials: 'include' })
      if (!res.ok || cancelled) return
      const blob = await res.blob()
      objectUrl = URL.createObjectURL(blob)
      if (!cancelled) setUrl(objectUrl)
    })().catch(() => {})
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [itemId, hasFoto])

  async function onPick(files: FileList | null) {
    const file = files?.[0]
    if (!file) return
    if (!file.type.startsWith('image/')) {
      onError('Selecione uma imagem')
      return
    }
    setBusy(true)
    try {
      await uploadItemFoto(itemId, file)
      onUploaded()
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Falha no upload')
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <button
      type="button"
      className={`item-photo-btn ${size === 'sm' ? 'sm' : ''} ${busy ? 'busy' : ''}`}
      title={hasFoto ? 'Trocar foto' : 'Anexar foto'}
      onClick={() => inputRef.current?.click()}
      disabled={busy}
    >
      {url ? (
        <img src={url} alt="" />
      ) : (
        <span className={`item-photo-ph ${size === 'sm' ? 'sm' : ''}`}>
          {busy ? '…' : 'Sem foto'}
        </span>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => onPick(e.target.files)}
      />
    </button>
  )
}

export function CardapioPage() {
  const [tab, setTab] = useState<'itens' | 'bairros' | 'categorias'>('itens')
  const [categorias, setCategorias] = useState<Cat[]>([])
  const [itens, setItens] = useState<Item[]>([])
  const [bairros, setBairros] = useState<Bairro[]>([])
  const [busca, setBusca] = useState('')
  const [filtroCat, setFiltroCat] = useState('')
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [loading, setLoading] = useState(true)
  const [showNewItem, setShowNewItem] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)

  const [nome, setNome] = useState('')
  const [categoriaId, setCategoriaId] = useState('')
  const [precoP, setPrecoP] = useState('')
  const [precoM, setPrecoM] = useState('')
  const [precoG, setPrecoG] = useState('69.90')
  const [desc, setDesc] = useState('')
  const [novaFoto, setNovaFoto] = useState<File | null>(null)
  const [novaFotoPreview, setNovaFotoPreview] = useState<string | null>(null)
  const novaFotoRef = useRef<HTMLInputElement>(null)

  const [catNome, setCatNome] = useState('')
  const [bairroForm, setBairroForm] = useState({
    nome: '',
    taxa: '5.00',
    tempo: '40',
    minimo: '0',
  })
  const [bairroEdit, setBairroEdit] = useState<string | null>(null)

  async function load() {
    const data = await api<{ categorias: Cat[]; itens: Item[]; bairros: Bairro[] }>('/api/cardapio')
    setCategorias(data.categorias)
    setItens(data.itens)
    setBairros(data.bairros)
    if (!categoriaId && data.categorias[0]) setCategoriaId(data.categorias[0].id)
  }

  useEffect(() => {
    setLoading(true)
    load()
      .catch((e) => setErro(e.message))
      .finally(() => setLoading(false))
  }, [])

  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase()
    return itens
      .filter((i) => (!filtroCat || i.categoriaId === filtroCat))
      .filter((i) => !q || i.nome.toLowerCase().includes(q) || i.descricao.toLowerCase().includes(q))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
  }, [itens, busca, filtroCat])

  const ativos = itens.filter((i) => i.ativo).length

  function setNovaFotoFile(file: File | null) {
    if (novaFotoPreview) URL.revokeObjectURL(novaFotoPreview)
    setNovaFoto(file)
    setNovaFotoPreview(file ? URL.createObjectURL(file) : null)
  }

  async function addItem(e: FormEvent) {
    e.preventDefault()
    setMsg('')
    setErro('')
    try {
      const created = await api<Item>('/api/itens', {
        method: 'POST',
        body: JSON.stringify({
          categoriaId,
          nome,
          descricao: desc,
          precosJson: JSON.stringify({
            ...(precoP ? { P: toCentavos(precoP) } : {}),
            ...(precoM ? { M: toCentavos(precoM) } : {}),
            G: toCentavos(precoG),
          }),
        }),
      })
      if (novaFoto) {
        await uploadItemFoto(created.id, novaFoto)
        setNovaFotoFile(null)
      }
      setNome('')
      setDesc('')
      setPrecoP('')
      setPrecoM('')
      setShowNewItem(false)
      setMsg('Item adicionado ao cardápio.')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function saveItem(item: Item, patch: Partial<Item> & { precos?: Precos }) {
    const body: Record<string, unknown> = {}
    if (patch.nome != null) body.nome = patch.nome
    if (patch.descricao != null) body.descricao = patch.descricao
    if (patch.ativo != null) body.ativo = patch.ativo
    if (patch.categoriaId != null) body.categoriaId = patch.categoriaId
    if (patch.precos) body.precosJson = JSON.stringify(patch.precos)
    await api(`/api/itens/${item.id}`, { method: 'PATCH', body: JSON.stringify(body) })
    await load()
    setEditing(null)
    setMsg('Item atualizado.')
  }

  async function addCategoria(e: FormEvent) {
    e.preventDefault()
    const slug = slugify(catNome)
    if (!slug) return
    try {
      await api('/api/categorias', {
        method: 'POST',
        body: JSON.stringify({ nome: catNome, slug }),
      })
      setCatNome('')
      setMsg('Categoria criada.')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function saveBairro(e: FormEvent) {
    e.preventDefault()
    try {
      if (bairroEdit) {
        await api(`/api/bairros/${bairroEdit}`, {
          method: 'PATCH',
          body: JSON.stringify({
            nome: bairroForm.nome,
            taxaCentavos: toCentavos(bairroForm.taxa),
            tempoMin: Number(bairroForm.tempo),
            minimoCentavos: toCentavos(bairroForm.minimo),
          }),
        })
        setMsg('Bairro atualizado.')
      } else {
        await api('/api/bairros', {
          method: 'POST',
          body: JSON.stringify({
            nome: bairroForm.nome,
            taxaCentavos: toCentavos(bairroForm.taxa),
            tempoMin: Number(bairroForm.tempo),
            minimoCentavos: toCentavos(bairroForm.minimo),
          }),
        })
        setMsg('Bairro criado.')
      }
      setBairroForm({ nome: '', taxa: '5.00', tempo: '40', minimo: '0' })
      setBairroEdit(null)
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  if (loading) {
    return (
      <div className="settings-page">
        <div className="settings-skel">
          <div className="skel line w40" style={{ height: 28 }} />
          <div className="skel" style={{ height: 240, marginTop: 16 }} />
        </div>
      </div>
    )
  }

  return (
    <div className="settings-page">
      <div className="settings-top">
        <div>
          <h2>Cardápio</h2>
          <p className="muted">
            {ativos} item(ns) ativos no bot · {bairros.filter((b) => b.ativo).length} bairro(s) de entrega
          </p>
        </div>
        <div className="settings-tabs">
          <button type="button" className={tab === 'itens' ? 'on' : ''} onClick={() => setTab('itens')}>
            Itens
          </button>
          <button type="button" className={tab === 'bairros' ? 'on' : ''} onClick={() => setTab('bairros')}>
            Bairros
          </button>
          <button type="button" className={tab === 'categorias' ? 'on' : ''} onClick={() => setTab('categorias')}>
            Categorias
          </button>
        </div>
      </div>

      {(msg || erro) && (
        <div className="settings-flash">
          {msg && <span className="ok">{msg}</span>}
          {erro && <span className="error">{erro}</span>}
        </div>
      )}

      {tab === 'itens' && (
        <>
          <div className="catalog-toolbar">
            <input
              className="catalog-search"
              placeholder="Buscar item…"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
            />
            <select value={filtroCat} onChange={(e) => setFiltroCat(e.target.value)}>
              <option value="">Todas categorias</option>
              {categorias.map((c) => (
                <option key={c.id} value={c.id}>{c.nome}</option>
              ))}
            </select>
            <button type="button" className="btn" onClick={() => setShowNewItem((v) => !v)}>
              {showNewItem ? 'Fechar' : 'Novo item'}
            </button>
          </div>

          {showNewItem && (
            <form className="settings-card" onSubmit={addItem}>
              <header><h3>Novo item</h3></header>
              <div className="item-compose">
                <button
                  type="button"
                  className="item-photo-btn"
                  title="Anexar foto"
                  onClick={() => novaFotoRef.current?.click()}
                >
                  {novaFotoPreview ? (
                    <img src={novaFotoPreview} alt="" />
                  ) : (
                    <span className="item-photo-ph">Sem foto</span>
                  )}
                  <input
                    ref={novaFotoRef}
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null
                      if (f && !f.type.startsWith('image/')) {
                        setErro('Selecione uma imagem')
                        return
                      }
                      setNovaFotoFile(f)
                    }}
                  />
                </button>
                <div className="settings-grid2">
                  <label>
                    Nome
                    <input value={nome} onChange={(e) => setNome(e.target.value)} required />
                  </label>
                  <label>
                    Categoria
                    <select value={categoriaId} onChange={(e) => setCategoriaId(e.target.value)} required>
                      {categorias.map((c) => (
                        <option key={c.id} value={c.id}>{c.nome}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Preço P (R$)
                    <input value={precoP} onChange={(e) => setPrecoP(e.target.value)} placeholder="opcional" />
                  </label>
                  <label>
                    Preço M (R$)
                    <input value={precoM} onChange={(e) => setPrecoM(e.target.value)} placeholder="opcional" />
                  </label>
                  <label>
                    Preço G (R$)
                    <input value={precoG} onChange={(e) => setPrecoG(e.target.value)} required />
                  </label>
                  <label>
                    Descrição
                    <input value={desc} onChange={(e) => setDesc(e.target.value)} />
                  </label>
                </div>
              </div>
              <button className="btn" type="submit">Adicionar ao cardápio</button>
            </form>
          )}

          {filtrados.length === 0 ? (
            <div className="empty-card settings-empty">
              <h3>Nenhum item aqui</h3>
              <p className="muted">Crie o primeiro item para o bot oferecer no WhatsApp.</p>
              <button type="button" className="btn" onClick={() => setShowNewItem(true)}>Novo item</button>
            </div>
          ) : (
            <div className="item-list">
              {filtrados.map((i) => {
                const precos = parsePrecos(i.precosJson)
                const cat = categorias.find((c) => c.id === i.categoriaId)?.nome || '—'
                const open = editing === i.id
                return (
                  <article key={i.id} className={`item-row ${i.ativo ? '' : 'off'}`}>
                    <ItemFoto
                      itemId={i.id}
                      hasFoto={Boolean(i.fotoFile)}
                      size="sm"
                      onUploaded={() => {
                        setMsg('Foto atualizada.')
                        load().catch((e) => setErro(e.message))
                      }}
                      onError={setErro}
                    />
                    <div className="item-main">
                      <div className="item-title-row">
                        <strong>{i.nome}</strong>
                        <span className={`badge ${i.ativo ? '' : 'warn'}`}>{i.ativo ? 'no bot' : 'pausado'}</span>
                        <span className="muted">{cat}</span>
                      </div>
                      {!open && (
                        <div className="muted" style={{ fontSize: '0.85rem' }}>
                          {precos.P != null && `P R$ ${reais(precos.P)} · `}
                          {precos.M != null && `M R$ ${reais(precos.M)} · `}
                          G R$ {reais(precos.G)}
                          {i.descricao ? ` · ${i.descricao}` : ''}
                        </div>
                      )}
                      {open && (
                        <ItemEditor
                          item={i}
                          categorias={categorias}
                          onCancel={() => setEditing(null)}
                          onSave={(patch) => saveItem(i, patch)}
                        />
                      )}
                    </div>
                    <div className="item-actions">
                      <label className="switch" title={i.ativo ? 'No bot' : 'Acabou'}>
                        <input
                          type="checkbox"
                          checked={i.ativo}
                          onChange={() => saveItem(i, { ativo: !i.ativo })}
                        />
                        <span />
                      </label>
                      <button type="button" className="btn-ghost" onClick={() => setEditing(open ? null : i.id)}>
                        {open ? 'Fechar' : 'Editar'}
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </>
      )}

      {tab === 'bairros' && (
        <div className="settings-stack">
          <form className="settings-card" onSubmit={saveBairro}>
            <header>
              <h3>{bairroEdit ? 'Editar bairro' : 'Novo bairro'}</h3>
            </header>
            <div className="settings-grid2">
              <label>
                Nome
                <input
                  value={bairroForm.nome}
                  onChange={(e) => setBairroForm({ ...bairroForm, nome: e.target.value })}
                  required
                />
              </label>
              <label>
                Taxa (R$)
                <input value={bairroForm.taxa} onChange={(e) => setBairroForm({ ...bairroForm, taxa: e.target.value })} />
              </label>
              <label>
                Tempo (min)
                <input value={bairroForm.tempo} onChange={(e) => setBairroForm({ ...bairroForm, tempo: e.target.value })} />
              </label>
              <label>
                Pedido mínimo (R$)
                <input value={bairroForm.minimo} onChange={(e) => setBairroForm({ ...bairroForm, minimo: e.target.value })} />
              </label>
            </div>
            <div className="row">
              <button className="btn" type="submit">{bairroEdit ? 'Salvar' : 'Adicionar'}</button>
              {bairroEdit && (
                <button
                  type="button"
                  className="btn secondary"
                  onClick={() => {
                    setBairroEdit(null)
                    setBairroForm({ nome: '', taxa: '5.00', tempo: '40', minimo: '0' })
                  }}
                >
                  Cancelar
                </button>
              )}
            </div>
          </form>

          {bairros.length === 0 ? (
            <div className="empty-card settings-empty">
              <h3>Nenhum bairro</h3>
              <p className="muted">Cadastre bairros para o bot calcular taxa de entrega.</p>
            </div>
          ) : (
            <div className="item-list">
              {bairros.map((b) => (
                <article key={b.id} className={`item-row ${b.ativo ? '' : 'off'}`}>
                  <div className="item-main">
                    <strong>{b.nome}</strong>
                    <div className="muted" style={{ fontSize: '0.85rem' }}>
                      Taxa R$ {reais(b.taxaCentavos)} · {b.tempoMin} min · mín. R$ {reais(b.minimoCentavos)}
                    </div>
                  </div>
                  <div className="item-actions">
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={b.ativo}
                        onChange={() =>
                          api(`/api/bairros/${b.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ ativo: !b.ativo }),
                          }).then(load)
                        }
                      />
                      <span />
                    </label>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => {
                        setBairroEdit(b.id)
                        setBairroForm({
                          nome: b.nome,
                          taxa: reais(b.taxaCentavos),
                          tempo: String(b.tempoMin),
                          minimo: reais(b.minimoCentavos),
                        })
                      }}
                    >
                      Editar
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'categorias' && (
        <div className="settings-stack">
          <form className="settings-card" onSubmit={addCategoria}>
            <header><h3>Nova categoria</h3></header>
            <label>
              Nome
              <input value={catNome} onChange={(e) => setCatNome(e.target.value)} required placeholder="Ex.: Pizzas" />
            </label>
            <p className="muted" style={{ fontSize: '0.8rem' }}>Slug: {slugify(catNome) || '—'}</p>
            <button className="btn" type="submit">Criar categoria</button>
          </form>
          <div className="item-list">
            {categorias.map((c) => (
              <article key={c.id} className="item-row">
                <div className="item-main">
                  <strong>{c.nome}</strong>
                  <div className="muted" style={{ fontSize: '0.85rem' }}>
                    {itens.filter((i) => i.categoriaId === c.id).length} item(ns) · {c.slug}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function ItemEditor({
  item,
  categorias,
  onSave,
  onCancel,
}: {
  item: Item
  categorias: Cat[]
  onSave: (p: Partial<Item> & { precos?: Precos }) => Promise<void>
  onCancel: () => void
}) {
  const precos0 = parsePrecos(item.precosJson)
  const [nome, setNome] = useState(item.nome)
  const [descricao, setDescricao] = useState(item.descricao)
  const [categoriaId, setCategoriaId] = useState(item.categoriaId)
  const [p, setP] = useState(reais(precos0.P))
  const [m, setM] = useState(reais(precos0.M))
  const [g, setG] = useState(reais(precos0.G) || '0')

  return (
    <div className="item-editor">
      <div className="settings-grid2">
        <label>
          Nome
          <input value={nome} onChange={(e) => setNome(e.target.value)} />
        </label>
        <label>
          Categoria
          <select value={categoriaId} onChange={(e) => setCategoriaId(e.target.value)}>
            {categorias.map((c) => (
              <option key={c.id} value={c.id}>{c.nome}</option>
            ))}
          </select>
        </label>
        <label>P <input value={p} onChange={(e) => setP(e.target.value)} /></label>
        <label>M <input value={m} onChange={(e) => setM(e.target.value)} /></label>
        <label>G <input value={g} onChange={(e) => setG(e.target.value)} /></label>
        <label>
          Descrição
          <input value={descricao} onChange={(e) => setDescricao(e.target.value)} />
        </label>
      </div>
      <div className="row">
        <button
          type="button"
          className="btn"
          onClick={() =>
            onSave({
              nome,
              descricao,
              categoriaId,
              precos: {
                ...(p ? { P: toCentavos(p) } : {}),
                ...(m ? { M: toCentavos(m) } : {}),
                G: toCentavos(g),
              },
            })
          }
        >
          Salvar
        </button>
        <button type="button" className="btn secondary" onClick={onCancel}>Cancelar</button>
      </div>
    </div>
  )
}
