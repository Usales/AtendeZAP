import { FormEvent, PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { api, authFetchHeaders } from '../api'

type Cat = { id: string; nome: string; slug: string; ordem: number }

const CAT_GAP = 12 // .cat-sections gap

function reorderById<T extends { id: string }>(list: T[], fromId: string, toId: string): T[] {
  const from = list.findIndex((x) => x.id === fromId)
  const to = list.findIndex((x) => x.id === toId)
  if (from < 0 || to < 0 || from === to) return list
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

/** Deslocamento visual estilo iOS: abre espaço no destino sem reordenar o DOM. */
function shiftMap(ids: string[], from: number, to: number, size: number): Record<string, number> {
  const out: Record<string, number> = {}
  ids.forEach((id, i) => {
    if (i === from) out[id] = 0
    else if (from < to && i > from && i <= to) out[id] = -size
    else if (from > to && i >= to && i < from) out[id] = size
    else out[id] = 0
  })
  return out
}

function landingY(
  ids: string[],
  heights: Map<string, number>,
  baseTop: number,
  fromId: string,
  toId: string,
): number {
  const next = reorderById(ids.map((id) => ({ id })), fromId, toId).map((x) => x.id)
  const idx = next.indexOf(fromId)
  let y = baseTop
  for (let i = 0; i < idx; i++) {
    y += (heights.get(next[i]) || 0) + CAT_GAP
  }
  return y
}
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

type Precos = { U?: number; P?: number; M?: number; G?: number }

function parsePrecos(json: string): Precos {
  try {
    return JSON.parse(json || '{}') as Precos
  } catch {
    return {}
  }
}

/** Preço único do item (U) com fallback dos tamanhos antigos P/M/G. */
function precoValor(p: Precos): number | undefined {
  return p.U ?? p.G ?? p.M ?? p.P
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
      const res = await fetch(`/api/itens/${itemId}/foto`, {
        headers: authFetchHeaders(),
        credentials: 'include',
      })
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

const CATALOGO_DEFAULT = 'Catálogo'

function parseTextos(raw?: string | null): Record<string, unknown> {
  try {
    const p = JSON.parse(raw || '{}') as unknown
    return p && typeof p === 'object' ? (p as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function CardapioPage() {
  const [tab, setTab] = useState<'itens' | 'bairros'>('itens')
  const [categorias, setCategorias] = useState<Cat[]>([])
  const [itens, setItens] = useState<Item[]>([])
  const [bairros, setBairros] = useState<Bairro[]>([])
  const [busca, setBusca] = useState('')
  const [erro, setErro] = useState('')
  const [loading, setLoading] = useState(true)
  const [catalogoTitulo, setCatalogoTitulo] = useState(CATALOGO_DEFAULT)
  const [textos, setTextos] = useState<Record<string, unknown>>({})
  const [editTitulo, setEditTitulo] = useState(false)
  const [tituloDraft, setTituloDraft] = useState('')
  const [savingTitulo, setSavingTitulo] = useState(false)
  const tituloInputRef = useRef<HTMLInputElement>(null)
  const [showNewItem, setShowNewItem] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [dragCatId, setDragCatId] = useState<string | null>(null)
  const [dropOverId, setDropOverId] = useState<string | null>(null)
  const [floatPos, setFloatPos] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [floatFalling, setFloatFalling] = useState(false)
  const sectionRefs = useRef(new Map<string, HTMLElement>())
  const dragGrabRef = useRef({ x: 0, y: 0 })
  const dragCatIdRef = useRef<string | null>(null)
  const dropOverIdRef = useRef<string | null>(null)
  const layoutRef = useRef<{
    ids: string[]
    tops: Map<string, number>
    heights: Map<string, number>
    left: number
    baseTop: number
  } | null>(null)
  const catsRef = useRef<Cat[]>([])
  const fallTimerRef = useRef<number | null>(null)

  const [nome, setNome] = useState('')
  const [categoriaId, setCategoriaId] = useState('')
  const [valor, setValor] = useState('')
  const [desc, setDesc] = useState('')
  const [novaFoto, setNovaFoto] = useState<File | null>(null)
  const [novaFotoPreview, setNovaFotoPreview] = useState<string | null>(null)
  const novaFotoRef = useRef<HTMLInputElement>(null)

  const [catNome, setCatNome] = useState('')
  const [showNewCat, setShowNewCat] = useState(false)
  const [catMenuId, setCatMenuId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameNome, setRenameNome] = useState('')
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

  useEffect(() => {
    api<{ textosJson?: string }>('/api/config')
      .then((cfg) => {
        const t = parseTextos(cfg?.textosJson)
        setTextos(t)
        const nome = String(t.catalogoTitulo || '').trim() || CATALOGO_DEFAULT
        setCatalogoTitulo(nome)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!editTitulo) return
    tituloInputRef.current?.focus()
    tituloInputRef.current?.select()
  }, [editTitulo])

  async function salvarTituloCatalogo() {
    const nome = tituloDraft.trim() || CATALOGO_DEFAULT
    setSavingTitulo(true)
    setErro('')
    try {
      const next = { ...textos, catalogoTitulo: nome }
      const saved = await api<{ textosJson?: string }>('/api/config', {
        method: 'PUT',
        body: JSON.stringify({ textosJson: JSON.stringify(next) }),
      })
      const t = parseTextos(saved?.textosJson)
      setTextos(t)
      setCatalogoTitulo(nome)
      setEditTitulo(false)
      window.dispatchEvent(new CustomEvent('az-catalogo-titulo', { detail: nome }))
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao renomear')
    } finally {
      setSavingTitulo(false)
    }
  }

  useEffect(() => {
    if (!catMenuId) return
    function onDoc(e: MouseEvent) {
      const t = e.target as HTMLElement | null
      if (t?.closest('.cat-gear-wrap')) return
      setCatMenuId(null)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [catMenuId])

  const catsOrdenadas = useMemo(
    () => [...categorias].sort((a, b) => a.ordem - b.ordem || a.nome.localeCompare(b.nome, 'pt-BR')),
    [categorias],
  )
  catsRef.current = catsOrdenadas

  const dragShifts = useMemo(() => {
    if (!dragCatId || !dropOverId || !layoutRef.current) return {} as Record<string, number>
    const ids = layoutRef.current.ids
    const from = ids.indexOf(dragCatId)
    const to = ids.indexOf(dropOverId)
    if (from < 0 || to < 0 || from === to) return {}
    const size = (layoutRef.current.heights.get(dragCatId) || 0) + CAT_GAP
    return shiftMap(ids, from, to, size)
  }, [dragCatId, dropOverId])

  const itensPorCat = useMemo(() => {
    const q = busca.trim().toLowerCase()
    const map = new Map<string, Item[]>()
    for (const c of catsOrdenadas) map.set(c.id, [])
    for (const i of itens) {
      if (q && !i.nome.toLowerCase().includes(q) && !i.descricao.toLowerCase().includes(q)) continue
      const list = map.get(i.categoriaId)
      if (list) list.push(i)
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
    }
    return map
  }, [itens, busca, catsOrdenadas])

  const ativos = itens.filter((i) => i.ativo).length

  function toggleCollapsed(id: string) {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  async function persistCatOrder(next: Cat[]) {
    setCategorias(next.map((c, ordem) => ({ ...c, ordem })))
    try {
      await api('/api/categorias/reorder', {
        method: 'PATCH',
        body: JSON.stringify({ ids: next.map((c) => c.id) }),
      })
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao reordenar')
      await load()
    }
  }

  function clearDragUi() {
    dragCatIdRef.current = null
    dropOverIdRef.current = null
    layoutRef.current = null
    setFloatFalling(false)
    setFloatPos(null)
    setDropOverId(null)
    setDragCatId(null)
  }

  function hitCatId(clientY: number, skipId: string): string | null {
    const snap = layoutRef.current
    if (!snap) return null
    let bestId: string | null = null
    let bestDist = Infinity
    for (const id of snap.ids) {
      if (id === skipId) continue
      const top = snap.tops.get(id)
      const h = snap.heights.get(id)
      if (top == null || h == null) continue
      const mid = top + h / 2
      const dist = Math.abs(clientY - mid)
      if (dist < bestDist) {
        bestDist = dist
        bestId = id
      }
    }
    return bestId
  }

  function onCatPointerDown(e: PointerEvent<HTMLButtonElement>, id: string) {
    if (e.button !== 0 || floatFalling) return
    const section = sectionRefs.current.get(id)
    if (!section) return
    e.preventDefault()
    if (fallTimerRef.current) {
      window.clearTimeout(fallTimerRef.current)
      fallTimerRef.current = null
    }
    const tops = new Map<string, number>()
    const heights = new Map<string, number>()
    const ids = catsRef.current.map((c) => c.id)
    for (const cid of ids) {
      const el = sectionRefs.current.get(cid)
      if (!el) continue
      const r = el.getBoundingClientRect()
      tops.set(cid, r.top)
      heights.set(cid, r.height)
    }
    const rect = section.getBoundingClientRect()
    layoutRef.current = {
      ids,
      tops,
      heights,
      left: rect.left,
      baseTop: tops.get(ids[0]!) ?? rect.top,
    }
    dragGrabRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    dragCatIdRef.current = id
    setFloatFalling(false)
    setDragCatId(id)
    setDropOverId(null)
    dropOverIdRef.current = null
    setFloatPos({ x: rect.left, y: rect.top, w: rect.width, h: rect.height })
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  function onCatPointerMove(e: PointerEvent<HTMLButtonElement>) {
    if (!dragCatIdRef.current || floatFalling) return
    setFloatPos((prev) =>
      prev
        ? {
            ...prev,
            x: e.clientX - dragGrabRef.current.x,
            y: e.clientY - dragGrabRef.current.y,
          }
        : prev,
    )
    const over = hitCatId(e.clientY, dragCatIdRef.current)
    dropOverIdRef.current = over
    setDropOverId(over)
  }

  function onCatPointerUp() {
    if (floatFalling) return
    const id = dragCatIdRef.current
    const target = dropOverIdRef.current
    const snap = layoutRef.current
    if (!id || !snap) {
      clearDragUi()
      return
    }
    dragCatIdRef.current = null
    if (!target || target === id) {
      setFloatFalling(true)
      setFloatPos((prev) =>
        prev ? { ...prev, x: snap.left, y: snap.tops.get(id) ?? prev.y } : prev,
      )
      fallTimerRef.current = window.setTimeout(() => {
        fallTimerRef.current = null
        clearDragUi()
      }, 280)
      return
    }
    const next = reorderById(catsRef.current, id, target)
    if (next.every((c, i) => c.id === catsRef.current[i]?.id)) {
      clearDragUi()
      return
    }
    const y = landingY(snap.ids, snap.heights, snap.baseTop, id, target)
    setFloatFalling(true)
    setFloatPos((prev) => (prev ? { ...prev, x: snap.left, y } : prev))
    // mantém dropOverId/shifts até a queda terminar
    fallTimerRef.current = window.setTimeout(() => {
      fallTimerRef.current = null
      clearDragUi()
      void persistCatOrder(next)
    }, 300)
  }

  function setNovaFotoFile(file: File | null) {
    if (novaFotoPreview) URL.revokeObjectURL(novaFotoPreview)
    setNovaFoto(file)
    setNovaFotoPreview(file ? URL.createObjectURL(file) : null)
  }

  async function addItem(e: FormEvent) {
    e.preventDefault()
    setErro('')
    try {
      const created = await api<Item>('/api/itens', {
        method: 'POST',
        body: JSON.stringify({
          categoriaId,
          nome,
          descricao: desc,
          precosJson: JSON.stringify({ U: toCentavos(valor) }),
        }),
      })
      if (novaFoto) {
        await uploadItemFoto(created.id, novaFoto)
        setNovaFotoFile(null)
      }
      setNome('')
      setDesc('')
      setValor('')
      setShowNewItem(false)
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
  }

  async function addCategoria(e: FormEvent) {
    e.preventDefault()
    setErro('')
    const slug = slugify(catNome)
    if (!slug) {
      setErro('Informe um nome de categoria válido')
      return
    }
    try {
      const cat = await api<Cat>('/api/categorias', {
        method: 'POST',
        body: JSON.stringify({ nome: catNome.trim(), slug }),
      })
      setCatNome('')
      setShowNewCat(false)
      setCategoriaId(cat.id)
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function renameCategoria(c: Cat) {
    const nome = renameNome.trim()
    const slug = slugify(nome)
    if (!slug) {
      setErro('Informe um nome de categoria válido')
      return
    }
    setErro('')
    try {
      await api(`/api/categorias/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ nome, slug }),
      })
      setRenamingId(null)
      setRenameNome('')
      setCatMenuId(null)
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function deleteCategoria(c: Cat) {
    const n = itens.filter((i) => i.categoriaId === c.id).length
    const ok = window.confirm(
      n > 0
        ? `Excluir “${c.nome}” e os ${n} produto(s) dela?`
        : `Excluir a categoria “${c.nome}”?`,
    )
    if (!ok) return
    setErro('')
    setCatMenuId(null)
    try {
      await api(`/api/categorias/${c.id}`, { method: 'DELETE' })
      if (categoriaId === c.id) setCategoriaId('')
      if (renamingId === c.id) {
        setRenamingId(null)
        setRenameNome('')
      }
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function deleteItem(item: Item) {
    if (!window.confirm(`Excluir o produto “${item.nome}”?`)) return
    setErro('')
    try {
      await api(`/api/itens/${item.id}`, { method: 'DELETE' })
      if (editing === item.id) setEditing(null)
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function deleteBairro(b: Bairro) {
    if (!window.confirm(`Excluir o bairro “${b.nome}”?`)) return
    setErro('')
    try {
      await api(`/api/bairros/${b.id}`, { method: 'DELETE' })
      if (bairroEdit === b.id) {
        setBairroEdit(null)
        setBairroForm({ nome: '', taxa: '5.00', tempo: '40', minimo: '0' })
      }
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function saveBairro(e: FormEvent) {
    e.preventDefault()
    setErro('')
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
          {editTitulo ? (
            <form
              className="settings-title-form"
              onSubmit={(e) => {
                e.preventDefault()
                void salvarTituloCatalogo()
              }}
            >
              <input
                ref={tituloInputRef}
                className="settings-title-input"
                value={tituloDraft}
                maxLength={40}
                disabled={savingTitulo}
                onChange={(e) => setTituloDraft(e.target.value)}
                onBlur={() => {
                  if (!savingTitulo) void salvarTituloCatalogo()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setEditTitulo(false)
                    setTituloDraft(catalogoTitulo)
                  }
                }}
              />
            </form>
          ) : (
            <h2 className="settings-title-editable">
              <span>{catalogoTitulo}</span>
              <button
                type="button"
                className="settings-title-pencil"
                title="Renomear"
                aria-label="Renomear catálogo"
                onClick={() => {
                  setTituloDraft(catalogoTitulo)
                  setEditTitulo(true)
                }}
              >
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                  <path
                    fill="currentColor"
                    d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"
                  />
                </svg>
              </button>
            </h2>
          )}
          <p className="muted">
            {ativos} item(ns) ativos no bot · {bairros.filter((b) => b.ativo).length} bairro(s) de entrega
          </p>
        </div>
        <div className="settings-tabs">
          <button type="button" className={tab === 'itens' ? 'on' : ''} onClick={() => setTab('itens')}>
            Produtos
          </button>
          <button type="button" className={tab === 'bairros' ? 'on' : ''} onClick={() => setTab('bairros')}>
            Bairros
          </button>
        </div>
      </div>

      {erro && (
        <div className="settings-flash">
          <span className="error">{erro}</span>
        </div>
      )}

      {tab === 'itens' && (
        <>
          <div className="catalog-toolbar">
            <input
              className="catalog-search"
              placeholder="Buscar produto…"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
            />
            {showNewCat ? (
              <form className="menu-cat-new" onSubmit={addCategoria}>
                <input
                  value={catNome}
                  onChange={(e) => setCatNome(e.target.value)}
                  placeholder="Ex.: Bebidas"
                  autoFocus
                  required
                />
                <button type="submit" className="btn">Add</button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    setShowNewCat(false)
                    setCatNome('')
                  }}
                >
                  Cancelar
                </button>
              </form>
            ) : (
              <button type="button" className="btn" onClick={() => setShowNewCat(true)}>
                + Categoria
              </button>
            )}
          </div>

          {catsOrdenadas.length === 0 ? (
            <p className="menu-list-hint muted" style={{ padding: '0 1.35rem' }}>
              Crie uma categoria (+ Categoria) e depois um produto.
            </p>
          ) : (
            <div className={`cat-sections ${dragCatId ? 'is-reordering' : ''}`}>
              {catsOrdenadas.map((c) => {
                const catItens = itensPorCat.get(c.id) || []
                if (busca.trim() && catItens.length === 0) return null
                const isCollapsed = Boolean(collapsed[c.id])
                const isDragging = dragCatId === c.id
                const isDropOver = Boolean(dropOverId && dropOverId === c.id && !isDragging)
                const shiftY = dragShifts[c.id] || 0
                return (
                  <section
                    key={c.id}
                    ref={(el) => {
                      if (el) sectionRefs.current.set(c.id, el)
                      else sectionRefs.current.delete(c.id)
                    }}
                    className={[
                      'cat-section',
                      dragCatId ? 'is-shifting' : '',
                      isDragging ? 'is-placeholder' : '',
                      isDropOver ? 'is-drop-over' : '',
                    ].filter(Boolean).join(' ')}
                    style={dragCatId ? { transform: `translate3d(0, ${shiftY}px, 0)` } : undefined}
                  >
                    <header className="cat-section-head">
                      {renamingId === c.id ? (
                        <form
                          className="cat-rename-form"
                          onSubmit={(e) => {
                            e.preventDefault()
                            void renameCategoria(c)
                          }}
                        >
                          <input
                            value={renameNome}
                            onChange={(e) => setRenameNome(e.target.value)}
                            autoFocus
                            required
                            aria-label="Novo nome da categoria"
                          />
                          <button type="submit" className="btn">Salvar</button>
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => {
                              setRenamingId(null)
                              setRenameNome('')
                            }}
                          >
                            Cancelar
                          </button>
                        </form>
                      ) : (
                        <div className="cat-section-title">
                          <strong>{c.nome}</strong>
                          <span className="muted">{catItens.length} produto(s)</span>
                        </div>
                      )}
                      <button
                        type="button"
                        className="btn secondary cat-new-item"
                        onClick={() => {
                          const same = showNewItem && categoriaId === c.id
                          setCategoriaId(c.id)
                          setShowNewItem(!same)
                          if (!same) setCollapsed((prev) => ({ ...prev, [c.id]: false }))
                        }}
                      >
                        {showNewItem && categoriaId === c.id ? 'Fechar' : 'Novo produto'}
                      </button>
                      <div className="cat-gear-wrap">
                        <button
                          type="button"
                          className="cat-gear"
                          title="Opções da categoria"
                          aria-haspopup="menu"
                          aria-expanded={catMenuId === c.id}
                          onClick={() =>
                            setCatMenuId((cur) => (cur === c.id ? null : c.id))
                          }
                        >
                          <span className="cat-gear-icon" aria-hidden />
                        </button>
                        {catMenuId === c.id && (
                          <div className="cat-gear-menu" role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setRenamingId(c.id)
                                setRenameNome(c.nome)
                                setCatMenuId(null)
                              }}
                            >
                              Renomear
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="danger"
                              onClick={() => void deleteCategoria(c)}
                            >
                              Excluir
                            </button>
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="cat-collapse"
                        title={isCollapsed ? 'Expandir produtos' : 'Recolher produtos'}
                        onClick={() => toggleCollapsed(c.id)}
                      >
                        <span className={`cat-chevron ${isCollapsed ? 'closed' : ''}`} aria-hidden>
                          ▾
                        </span>
                      </button>
                      <button
                        type="button"
                        className="cat-drag"
                        title="Arrastar para reordenar"
                        onPointerDown={(e) => onCatPointerDown(e, c.id)}
                        onPointerMove={onCatPointerMove}
                        onPointerUp={onCatPointerUp}
                        onPointerCancel={onCatPointerUp}
                        aria-label="Reordenar categoria"
                      >
                        <span className="cat-drag-dots" aria-hidden />
                      </button>
                    </header>
                    {!isCollapsed && (
                      <div className="item-list cat-section-body">
                        {showNewItem && categoriaId === c.id && (
                          <form className="item-row item-compose-row" onSubmit={addItem}>
                            <button
                              type="button"
                              className="item-photo-btn sm"
                              title="Anexar foto"
                              onClick={() => novaFotoRef.current?.click()}
                            >
                              {novaFotoPreview ? (
                                <img src={novaFotoPreview} alt="" />
                              ) : (
                                <span className="item-photo-ph sm">Sem foto</span>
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
                            <div className="item-main">
                              <div className="item-editor">
                                <div className="settings-grid2">
                                  <label>
                                    Nome
                                    <input value={nome} onChange={(e) => setNome(e.target.value)} required autoFocus />
                                  </label>
                                  <label>
                                    Valor (R$)
                                    <input
                                      value={valor}
                                      onChange={(e) => setValor(e.target.value)}
                                      placeholder="0.00"
                                      required
                                    />
                                  </label>
                                  <label className="item-desc-span">
                                    Descrição
                                    <input value={desc} onChange={(e) => setDesc(e.target.value)} />
                                  </label>
                                </div>
                                <div className="row">
                                  <button className="btn" type="submit">Salvar</button>
                                  <button
                                    type="button"
                                    className="btn secondary"
                                    onClick={() => setShowNewItem(false)}
                                  >
                                    Cancelar
                                  </button>
                                </div>
                              </div>
                            </div>
                          </form>
                        )}
                        {catItens.length === 0 && !(showNewItem && categoriaId === c.id) ? (
                          <p className="menu-list-hint muted">Nenhum produto nesta categoria.</p>
                        ) : (
                          catItens.map((i) => {
                            const precos = parsePrecos(i.precosJson)
                            const open = editing === i.id
                            return (
                              <article key={i.id} className={`item-row ${i.ativo ? '' : 'off'}`}>
                                <ItemFoto
                                  itemId={i.id}
                                  hasFoto={Boolean(i.fotoFile)}
                                  size="sm"
                                  onUploaded={() => {
                                    load().catch((e) => setErro(e.message))
                                  }}
                                  onError={setErro}
                                />
                                <div className="item-main">
                                  <div className="item-title-row">
                                    <strong>{i.nome}</strong>
                                    <span className={`badge ${i.ativo ? '' : 'warn'}`}>
                                      {i.ativo ? 'no bot' : 'pausado'}
                                    </span>
                                  </div>
                                  {!open && (
                                    <div className="muted" style={{ fontSize: '0.85rem' }}>
                                      R$ {reais(precoValor(precos)) || '—'}
                                      {i.descricao ? ` · ${i.descricao}` : ''}
                                    </div>
                                  )}
                                  {open && (
                                    <ItemEditor
                                      item={i}
                                      categorias={catsOrdenadas}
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
                                  <button
                                    type="button"
                                    className="btn-ghost"
                                    onClick={() => setEditing(open ? null : i.id)}
                                  >
                                    {open ? 'Fechar' : 'Editar'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-ghost danger-text"
                                    onClick={() => deleteItem(i)}
                                  >
                                    Excluir
                                  </button>
                                </div>
                              </article>
                            )
                          })
                        )}
                      </div>
                    )}
                  </section>
                )
              })}
              {floatPos && dragCatId && (
                <div
                  className={`cat-float ${floatFalling ? 'is-falling' : ''}`}
                  style={{
                    width: floatPos.w,
                    height: floatPos.h,
                    transform: `translate3d(${floatPos.x}px, ${floatPos.y}px, 0)`,
                  }}
                >
                  <div className="cat-section-head">
                    <div className="cat-section-title">
                      <strong>{catsOrdenadas.find((c) => c.id === dragCatId)?.nome}</strong>
                      <span className="muted">{floatFalling ? 'soltando…' : 'movendo…'}</span>
                    </div>
                    <span className="cat-drag-dots" aria-hidden />
                  </div>
                </div>
              )}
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
                    <button type="button" className="btn-ghost danger-text" onClick={() => deleteBairro(b)}>
                      Excluir
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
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
  const [valor, setValor] = useState(reais(precoValor(precos0)) || '0')

  return (
    <div className="item-editor">
      <div className="settings-grid2">
        <label>
          Nome
          <input value={nome} onChange={(e) => setNome(e.target.value)} />
        </label>
        <label>
          Valor (R$)
          <input value={valor} onChange={(e) => setValor(e.target.value)} />
        </label>
        <label>
          Categoria
          <select value={categoriaId} onChange={(e) => setCategoriaId(e.target.value)}>
            {categorias.map((c) => (
              <option key={c.id} value={c.id}>{c.nome}</option>
            ))}
          </select>
        </label>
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
              precos: { U: toCentavos(valor) },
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
