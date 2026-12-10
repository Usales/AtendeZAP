import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'
import {
  clearPedidoAlertSound,
  hasPedidoAlertSound,
  isPedidoAlertEnabled,
  playPedidoAlert,
  setPedidoAlertEnabled,
  setPedidoAlertSound,
} from '../ui-prefs'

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

const STATUS_LABEL: Record<string, string> = {
  novo: 'Recebido',
  preparo: 'Em preparo',
  saiu: 'Saiu para entrega',
  pronto: 'Pronto para retirada',
  entregue: 'Entregue',
  cancelado: 'Cancelado',
}

function brl(c: number) {
  return (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function tipoLabel(tipo: string) {
  if (tipo === 'entrega') return 'Entrega'
  if (tipo === 'retirada') return 'Retirada'
  return tipo
}

/** Notinha térmica estilo iFood (80 mm). */
function Notinha({
  p,
  variant = 'detail',
}: {
  p: Pedido
  variant?: 'compact' | 'detail' | 'print'
}) {
  const compact = variant === 'compact'
  const print = variant === 'print' || variant === 'detail'
  const when = new Date(p.createdAt).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

  return (
    <div className={`notinha notinha-${variant}`}>
      <div className="notinha-brand">PEDIDO</div>
      <div className="notinha-num">#{p.numero}</div>
      {print && <div className="notinha-meta">{when}</div>}
      <div className="notinha-dash" aria-hidden />

      <div className="notinha-block">
        <div className="notinha-k">Cliente</div>
        <div className="notinha-v">{p.cliente.nome || 'Sem nome'}</div>
        {print && <div className="notinha-sub">{p.cliente.telefone}</div>}
      </div>

      <div className="notinha-block">
        <div className="notinha-k">{tipoLabel(p.tipo)}</div>
        {p.enderecoTexto ? <div className="notinha-v">{p.enderecoTexto}</div> : null}
        <div className="notinha-sub">{STATUS_LABEL[p.status] || p.status}</div>
      </div>

      <div className="notinha-dash" aria-hidden />

      <ul className="notinha-itens">
        {p.itens.map((i, idx) => (
          <li key={idx}>
            <div className="notinha-item-row">
              <span className="notinha-item-main">
                <strong>{i.quantidade}x</strong> {i.nome}
              </span>
              {print && (
                <span className="notinha-item-price">{brl(i.precoUnitCentavos * i.quantidade)}</span>
              )}
            </div>
            {i.tamanho ? <div className="notinha-item-sub">{i.tamanho}</div> : null}
          </li>
        ))}
      </ul>

      {p.observacoes && (
        <>
          <div className="notinha-dash" aria-hidden />
          <div className="notinha-block">
            <div className="notinha-k">Observações</div>
            <div className={`notinha-v${compact ? ' notinha-clamp' : ''}`}>{p.observacoes}</div>
          </div>
        </>
      )}

      <div className="notinha-dash" aria-hidden />
      <div className="notinha-total">
        <span>Total</span>
        <strong>{brl(p.totalCentavos)}</strong>
      </div>
      {print && <div className="notinha-pay">Pagamento: {p.pagamento || '—'}</div>}
      {variant === 'print' && <div className="notinha-foot">*** fim do pedido ***</div>}
    </div>
  )
}

export function PedidosPage() {
  const [pedidos, setPedidos] = useState<Pedido[]>([])
  const [erro, setErro] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [printId, setPrintId] = useState<string | null>(null)
  const known = useRef<Set<string>>(new Set())
  const primed = useRef(false)
  const somFileRef = useRef<HTMLInputElement>(null)
  const [somOn, setSomOn] = useState(() => isPedidoAlertEnabled())
  const [temSomCustom, setTemSomCustom] = useState(() => hasPedidoAlertSound())
  const [somMsg, setSomMsg] = useState('')

  async function load(silent = false) {
    try {
      const list = await api<Pedido[]>('/api/pedidos')
      if (primed.current) {
        for (const p of list) {
          if (p.status === 'novo' && !known.current.has(p.id)) playPedidoAlert()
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

  useEffect(() => {
    if (!openId && !printId) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setPrintId(null)
        setOpenId(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openId, printId])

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

  async function openPedido(id: string) {
    setPrintId(null)
    setOpenId(id)
    await marcarLido(id)
  }

  async function openPrintPreview(id: string) {
    setOpenId(null)
    setPrintId(id)
    await marcarLido(id)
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
      if (openId === p.id) setOpenId(null)
      if (printId === p.id) setPrintId(null)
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

  const open = pedidos.find((p) => p.id === openId) ?? null
  const printing = pedidos.find((p) => p.id === printId) ?? null
  const openCol = open
    ? open.status === 'pronto'
      ? 'saiu'
      : open.status
    : null

  return (
    <div>
      <div className="topbar no-print">
        <div>
          <EditableStoreTitle field="pedidosTitulo" defaultLabel="Pedidos" />
          <p className="muted">Atualiza a cada 5s. Clique no card para abrir. Imprimir mostra o preview.</p>
        </div>
        <div className="topbar-actions">
          <div className="pedido-som-bar" title="Alerta de pedido novo">
            <input
              ref={somFileRef}
              type="file"
              accept="audio/*,.mp3,.wav,.ogg,.m4a"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0] || null
                e.target.value = ''
                if (!file) return
                void setPedidoAlertSound(file)
                  .then(async () => {
                    setTemSomCustom(true)
                    setSomOn(true)
                    setPedidoAlertEnabled(true)
                    setSomMsg('Áudio salvo — tocando…')
                    await playPedidoAlert({ force: true })
                    setSomMsg('Áudio salvo e testado.')
                  })
                  .catch((err) => {
                    setSomMsg(err instanceof Error ? err.message : 'Falha no áudio')
                  })
              }}
            />
            <button
              type="button"
              className={`btn secondary${somOn ? '' : ' pedido-som-off'}`}
              aria-pressed={somOn}
              onClick={() => {
                const next = !somOn
                setPedidoAlertEnabled(next)
                setSomOn(next)
                setSomMsg(next ? 'Som ligado.' : 'Som desligado.')
              }}
            >
              {somOn ? 'Som ligado' : 'Som mudo'}
            </button>
            <button
              type="button"
              className="btn secondary"
              onClick={() => {
                setSomMsg('Tocando…')
                void playPedidoAlert({ force: true })
                  .then(() => setSomMsg(''))
                  .catch((err) => {
                    setSomMsg(err instanceof Error ? err.message : 'Falha ao testar')
                  })
              }}
            >
              Testar
            </button>
            <button
              type="button"
              className="btn secondary"
              onClick={() => somFileRef.current?.click()}
            >
              {temSomCustom ? 'Trocar som…' : 'Áudio…'}
            </button>
            {temSomCustom && (
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  clearPedidoAlertSound()
                  setTemSomCustom(false)
                  setSomMsg('Som padrão restaurado.')
                  playPedidoAlert({ force: true })
                }}
              >
                Restaurar
              </button>
            )}
          </div>
          <button className="btn secondary" type="button" onClick={() => load()}>
            Atualizar
          </button>
        </div>
      </div>
      {somMsg && <p className="muted no-print" style={{ margin: '0 0 0.5rem', padding: '0 1.35rem' }}>{somMsg}</p>}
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
                  className={`ticket ticket-notinha${unread ? ' ticket-unread' : ''}`}
                  key={p.id}
                  onClick={() => void openPedido(p.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') void openPedido(p.id)
                  }}
                  role="button"
                  tabIndex={0}
                >
                  {unread && (
                    <span
                      className="ticket-neon-dot ticket-neon-float"
                      title="Não lido"
                      aria-label="Pedido não lido"
                    />
                  )}
                  <Notinha p={p} variant="compact" />
                  <div className="ticket-actions" onClick={(e) => e.stopPropagation()}>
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
                      className="btn secondary ticket-print"
                      type="button"
                      title="Preview de impressão"
                      aria-label={`Imprimir pedido #${p.numero}`}
                      onClick={() => void openPrintPreview(p.id)}
                    >
                      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                        <path
                          fill="currentColor"
                          d="M18 3H6a1 1 0 0 0-1 1v4h2V5h10v3h2V4a1 1 0 0 0-1-1zm1 7H5a3 3 0 0 0-3 3v4a1 1 0 0 0 1 1h3v3a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-3h3a1 1 0 0 0 1-1v-4a3 3 0 0 0-3-3zM16 19H8v-4h8v4zm3-6a1 1 0 1 1 0-2 1 1 0 0 1 0 2z"
                        />
                      </svg>
                    </button>
                    {(col.key === 'entregue' || col.key === 'cancelado') && (
                      <button
                        className="btn-ghost danger-text ticket-print"
                        type="button"
                        title={`Excluir pedido #${p.numero}`}
                        aria-label={`Excluir pedido #${p.numero}`}
                        onClick={() => void excluir(p)}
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

      {open && (
        <div
          className="notinha-backdrop no-print"
          onClick={() => setOpenId(null)}
          role="presentation"
        >
          <div
            className="notinha-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Pedido #${open.numero}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="notinha-sheet">
              <Notinha p={open} variant="detail" />
            </div>
            <div className="notinha-modal-actions">
              {openCol === 'novo' && (
                <button className="btn" type="button" onClick={() => void setStatus(open.id, 'preparo')}>
                  Preparar
                </button>
              )}
              {openCol === 'preparo' && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => void setStatus(open.id, open.tipo === 'entrega' ? 'saiu' : 'pronto')}
                >
                  {open.tipo === 'entrega' ? 'Saiu' : 'Pronto'}
                </button>
              )}
              {(openCol === 'saiu' || open.status === 'pronto') && (
                <button className="btn" type="button" onClick={() => void setStatus(open.id, 'entregue')}>
                  Entregue
                </button>
              )}
              {open.status !== 'cancelado' && open.status !== 'entregue' && (
                <button className="btn danger" type="button" onClick={() => void setStatus(open.id, 'cancelado')}>
                  Cancelar
                </button>
              )}
              <button className="btn secondary" type="button" onClick={() => void openPrintPreview(open.id)}>
                Imprimir
              </button>
              <button className="btn secondary" type="button" onClick={() => setOpenId(null)}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {printing && (
        <div
          className="notinha-backdrop notinha-preview-backdrop no-print"
          onClick={() => setPrintId(null)}
          role="presentation"
        >
          <div
            className="notinha-preview-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Preview impressão pedido #${printing.numero}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="notinha-preview-head">
              <strong>Preview da impressão</strong>
              <span className="muted">Bobina 80 mm · igual à notinha impressa</span>
            </div>
            <div className="notinha-preview-stage">
              <div className="notinha-roll">
                <Notinha p={printing} variant="print" />
              </div>
            </div>
            <div className="notinha-modal-actions">
              <button
                className="btn"
                type="button"
                onClick={() => {
                  window.print()
                }}
              >
                Confirmar impressão
              </button>
              <button className="btn secondary" type="button" onClick={() => setPrintId(null)}>
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {printing && (
        <div className="notinha-print-only" aria-hidden>
          <Notinha p={printing} variant="print" />
        </div>
      )}
    </div>
  )
}
