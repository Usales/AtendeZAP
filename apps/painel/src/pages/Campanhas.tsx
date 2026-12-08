import { FormEvent, useEffect, useState } from 'react'
import { api } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'

type Campanha = {
  id: string
  titulo: string
  corpo: string
  status: string
  enviados: number
  falhas: number
  createdAt: string
}

export function CampanhasPage() {
  const [list, setList] = useState<Campanha[]>([])
  const [titulo, setTitulo] = useState('')
  const [corpo, setCorpo] = useState('')
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    setList(await api<Campanha[]>('/api/campanhas'))
  }

  useEffect(() => {
    load().catch((e) => setErro(e.message))
  }, [])

  async function criar(e: FormEvent) {
    e.preventDefault()
    setErro('')
    setMsg('')
    try {
      await api('/api/campanhas', {
        method: 'POST',
        body: JSON.stringify({ titulo, corpo }),
      })
      setTitulo('')
      setCorpo('')
      setMsg('Campanha criada (rascunho).')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    }
  }

  async function enviar(id: string) {
    if (!confirm('Enviar para clientes com aceitaPromo=true (máx 80)?')) return
    setBusy(true)
    setErro('')
    try {
      const r = await api<Campanha>(`/api/campanhas/${id}/enviar`, { method: 'POST', body: '{}' })
      setMsg(`Enviado: ${r.enviados} · Falhas: ${r.falhas}`)
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function excluir(c: Campanha) {
    if (!confirm(`Excluir a campanha “${c.titulo}”?`)) return
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      await api(`/api/campanhas/${c.id}`, { method: 'DELETE' })
      setMsg('Campanha excluída.')
      await load()
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="topbar">
        <div>
          <EditableStoreTitle field="campanhasTitulo" defaultLabel="Campanhas" />
          <p className="muted">Broadcast para quem aceitou promo. Templates Meta oficiais na próxima fase.</p>
        </div>
      </div>
      <form className="card" style={{ margin: '0 1.25rem 1rem' }} onSubmit={criar}>
        <label>
          Título
          <input value={titulo} onChange={(e) => setTitulo(e.target.value)} required />
        </label>
        <label>
          Mensagem
          <textarea rows={4} value={corpo} onChange={(e) => setCorpo(e.target.value)} required />
        </label>
        {msg && <p className="ok">{msg}</p>}
        {erro && <p className="error">{erro}</p>}
        <button className="btn" type="submit">
          Criar rascunho
        </button>
      </form>
      <div className="card" style={{ margin: '0 1.25rem 1.25rem' }}>
        <table className="table">
          <thead>
            <tr>
              <th>Título</th>
              <th>Status</th>
              <th>Envios</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id}>
                <td>
                  <strong>{c.titulo}</strong>
                  <div className="muted" style={{ fontSize: '0.8rem' }}>
                    {c.corpo.slice(0, 80)}
                  </div>
                </td>
                <td>{c.status}</td>
                <td>
                  {c.enviados}/{c.falhas} falhas
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {c.status === 'rascunho' && (
                    <button type="button" className="btn" disabled={busy} onClick={() => enviar(c.id)}>
                      Enviar
                    </button>
                  )}{' '}
                  <button
                    type="button"
                    className="btn-ghost danger-text"
                    disabled={busy}
                    onClick={() => excluir(c)}
                  >
                    Excluir
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
