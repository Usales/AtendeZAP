import { useEffect, useState } from 'react'
import { api } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'
import { UserAvatar } from '../EditPerfilModal'

type Dash = {
  abertas: number
  pendentes: number
  naoLidas: number
  foraHora: number
  msgsIn24h: number
  msgsOut24h: number
  pedidos24h: number
  tmaMinutos: number
  abandono: number
  porAtendente: {
    atendenteId: string | null
    nome: string
    fotoUrl?: string | null
    conversas: number
  }[]
  whatsapp: { status: string; phoneE164: string | null; msgsMes: number }
}

export function DashboardPage() {
  const [d, setD] = useState<Dash | null>(null)
  const [erro, setErro] = useState('')

  useEffect(() => {
    api<Dash>('/api/dashboard')
      .then(setD)
      .catch((e) => setErro(e.message))
    const t = setInterval(() => {
      api<Dash>('/api/dashboard').then(setD).catch(() => {})
    }, 15000)
    return () => clearInterval(t)
  }, [])

  if (!d) return <p className="muted" style={{ padding: '1.25rem' }}>{erro || 'Carregando…'}</p>

  const cards = [
    { label: 'Abertas (humano)', value: d.abertas },
    { label: 'Aguardando resposta', value: d.pendentes },
    { label: 'Não lidas', value: d.naoLidas },
    { label: 'Fora de hora', value: d.foraHora },
    { label: 'TMA (min, proxy)', value: d.tmaMinutos },
    { label: 'Abandono (fila)', value: d.abandono },
    { label: 'Msgs in 24h', value: d.msgsIn24h },
    { label: 'Msgs out 24h', value: d.msgsOut24h },
    { label: 'Pedidos 24h', value: d.pedidos24h },
  ]

  return (
    <div className="page-dash">
      <div className="topbar">
        <div>
          <EditableStoreTitle field="painelTitulo" defaultLabel="Painel" />
          <p className="muted">
            WhatsApp <strong>{d.whatsapp.status}</strong>
            {d.whatsapp.phoneE164 ? ` · +${d.whatsapp.phoneE164}` : ''} · {d.whatsapp.msgsMes} msgs/mês
          </p>
        </div>
      </div>
      <div className="grid3" style={{ padding: '0 1.25rem 1.25rem' }}>
        {cards.map((c) => (
          <div className="card" key={c.label}>
            <div className="muted">{c.label}</div>
            <h2 style={{ margin: '0.35rem 0 0' }}>{c.value}</h2>
          </div>
        ))}
      </div>
      <div className="card" style={{ margin: '0 1.25rem 1.25rem' }}>
        <h3 style={{ marginTop: 0 }}>Por atendente</h3>
        {d.porAtendente.length === 0 && <p className="muted">Nenhuma conversa humana aberta.</p>}
        <table className="table">
          <thead>
            <tr>
              <th>Atendente</th>
              <th>Conversas</th>
            </tr>
          </thead>
          <tbody>
            {d.porAtendente.map((p) => (
              <tr key={p.atendenteId || 'fila'}>
                <td>
                  <div className="dash-atendente">
                    <UserAvatar
                      userId={p.atendenteId}
                      nome={p.nome}
                      fotoUrl={p.fotoUrl}
                      hasFoto={Boolean(p.fotoUrl)}
                    />
                    <span>{p.nome}</span>
                  </div>
                </td>
                <td>{p.conversas}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
