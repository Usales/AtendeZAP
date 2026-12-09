import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'

type Pedido = {
  id: string
  numero: number
  status: string
  tipo: string
  pagamento: string | null
  totalCentavos: number
  enderecoTexto: string | null
  observacoes: string | null
  lidoEm: string | null
  createdAt: string
  cliente: { nome: string | null; telefone: string }
  itens: { nome: string; tamanho: string | null; quantidade: number; precoUnitCentavos: number }[]
}

const COLS: { key: string; title: string }[] = [
  { key: 'novo', title: 'Novo' },
  { key: 'preparo', title: 'Em preparo' },
  { key: 'saiu', title: 'Saiu / Pronto' },
  { key: 'entregue', title: 'Entregue' },
  { key: 'cancelado', title: 'Cancelado' },
]

function brl(c: number) {
  return (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function playBeep() {
  try {
    const ctx = new AudioContext()
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.connect(g)
    g.connect(ctx.destination)
    o.frequency.value = 880
    g.gain.value = 0.05
    o.start()
    setTimeout(() => {
      o.stop()
      ctx.close()
    }, 180)
  } catch {
    /* ignore */
  }
}

export function PedidosPage() {
  const [pedidos, setPedidos] = useState<Pedido[]>([])
  const [erro, setErro] = useState('')
  const [printId, setPrintId] = useState<string | null>(null)
  const known = useRef<Set<string>>(new Set())
  const primed = useRef(false)

  async function load(silent = false) {
    try {
      const list = await api<Pedido[]>('/api/pedidos')
      if (primed.current) {
        for (const p of list) {
          if (p.status === 'novo' && !known.current.has(p.id)) playBeep()
        }
      }
      known.current = new Set(list.map((p) => p.id))
      primed.current = true
      setPedidos(list)
      setErro('')
    } catch (e) {
      if (!silent) setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  useEffect(() => {
    load()
    const t = setInterval(() => load(true), 5000)
    return () => clearInterval(t)
  }, [])

  async function marcarLido(id: string) {
    const p = pedidos.find((x) => x.id === id)
    if (!p || p.lidoEm) return
    try {
      const updated = await api<{ id: string; lidoEm: string | null }>(`/api/pedidos/${id}/lido`, {
        method: 'PATCH',
        body: '{}',
      })
      setPedidos((prev) =>
        prev.map((x) => (x.id === id ? { ...x, lidoEm: updated.lidoEm } : x)),
      )
    } catch {
      /* ignore */
    }
  }

  async function setStatus(id: string, status: string) {
    await marcarLido(id)
    await api(`/api/pedidos/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    })
    await load(true)
  }

  async function excluir(p: Pedido) {
    if (!confirm(`Excluir o pedido #${p.numero}?`)) return
    try {
      await api(`/api/pedidos/${p.id}`, { method: 'DELETE' })
      await load(true)
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  const byStatus = useMemo(() => {
    const map: Record<string, Pedido[]> = {}
    for (const c of COLS) map[c.key] = []
    for (const p of pedidos) {
      const key = p.status === 'pronto' ? 'saiu' : p.status
      if (!map[key]) map[key] = []
      map[key].push(p)
    }
    return map
  }, [pedidos])

  const printing = pedidos.find((p) => p.id === printId)

  return (
    <div>
      <div className="topbar no-print">
        <div>
          <EditableStoreTitle field="pedidosTitulo" defaultLabel="Pedidos" />
          <p className="muted">Atualiza a cada 5s. Som em pedido novo. Ponto neon = não lido.</p>
        </div>
        <button className="btn secondary" type="button" onClick={() => load()}>
          Atualizar
        </button>
      </div>
      {erro && <p className="error no-print">{erro}</p>}

      <div className="kanban no-print">
        {COLS.map((col) => (
          <div className="col" key={col.key}>
            <h3>
              {col.title} <span className="badge">{byStatus[col.key]?.length ?? 0}</span>
            </h3>
            {(byStatus[col.key] ?? []).map((p) => {
              const unread = !p.lidoEm
              return (
                <div
                  className={`ticket${unread ? ' ticket-unread' : ''}`}
                  key={p.id}
                  onClick={() => void marcarLido(p.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') void marcarLido(p.id)
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <div className="ticket-head">
                    <strong>
                      #{p.numero} — {brl(p.totalCentavos)}
                    </strong>
                    {unread && (
                      <span
                        className="ticket-neon-dot"
                        title="Não lido — clique para marcar como lido"
                        aria-label="Pedido não lido"
                      />
                    )}
                  </div>
                  <div className="muted">
                    {p.cliente.nome || p.cliente.telefone} · {p.tipo}
                  </div>
                  <div className="muted">{p.itens.map((i) => `${i.quantidade}x ${i.nome}`).join(', ')}</div>
                  {p.observacoes && (
                    <div className="muted ticket-obs" title={p.observacoes}>
                      {p.observacoes.split('\n').slice(0, 3).join(' · ')}
                    </div>
                  )}
                  <div className="row" style={{ marginTop: 8 }} onClick={(e) => e.stopPropagation()}>
                    {col.key === 'novo' && (
                      <button className="btn" type="button" onClick={() => setStatus(p.id, 'preparo')}>
                        Preparar
                      </button>
                    )}
                    {col.key === 'preparo' && (
                      <button
                        className="btn"
                        type="button"
                        onClick={() => setStatus(p.id, p.tipo === 'entrega' ? 'saiu' : 'pronto')}
                      >
                        {p.tipo === 'entrega' ? 'Saiu' : 'Pronto'}
                      </button>
                    )}
                    {(col.key === 'saiu' || p.status === 'pronto') && (
                      <button className="btn" type="button" onClick={() => setStatus(p.id, 'entregue')}>
                        Entregue
                      </button>
                    )}
                    {p.status !== 'cancelado' && p.status !== 'entregue' && (
                      <button className="btn danger" type="button" onClick={() => setStatus(p.id, 'cancelado')}>
                        Cancelar
                      </button>
                    )}
                    <button
                      className="btn secondary"
                      type="button"
                      onClick={() => {
                        void marcarLido(p.id)
                        setPrintId(p.id)
                      }}
                    >
                      Imprimir
                    </button>
                    {(col.key === 'entregue' || col.key === 'cancelado') && (
                      <button
                        className="btn-ghost danger-text"
                        type="button"
                        title={`Excluir pedido #${p.numero}`}
                        aria-label={`Excluir pedido #${p.numero}`}
                        onClick={() => void excluir(p)}
                        style={{ padding: '6px 8px', lineHeight: 0 }}
                      >
                        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                          <path
                            fill="currentColor"
                            d="M9 3h6l1 2h4v2H4V5h4l1-2zm1 6h2v9h-2V9zm4 0h2v9h-2V9zM7 9h2v9H7V9zm-1 12h12a1 1 0 0 0 1-1V8H5v12a1 1 0 0 0 1 1z"
                          />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>

      {printing && (
        <div className="comanda card">
          <h3>Comanda #{printing.numero}</h3>
          <p>
            {new Date(printing.createdAt).toLocaleString('pt-BR')}
            <br />
            {printing.cliente.nome || 'Cliente'} — {printing.cliente.telefone}
            <br />
            {printing.tipo.toUpperCase()}
            {printing.enderecoTexto ? ` — ${printing.enderecoTexto}` : ''}
          </p>
          <ul>
            {printing.itens.map((i, idx) => (
              <li key={idx}>
                {i.quantidade}x {i.nome} {i.tamanho} — {brl(i.precoUnitCentavos * i.quantidade)}
              </li>
            ))}
          </ul>
          <p>
            <strong>Total {brl(printing.totalCentavos)}</strong>
            <br />
            Pagamento: {printing.pagamento || '-'}
            {printing.observacoes ? (
              <>
                <br />
                Obs: {printing.observacoes}
              </>
            ) : null}
          </p>
          <div className="row no-print">
            <button
              className="btn"
              type="button"
              onClick={() => {
                window.print()
              }}
            >
              Imprimir 80 mm
            </button>
            <button className="btn secondary" type="button" onClick={() => setPrintId(null)}>
              Fechar
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
