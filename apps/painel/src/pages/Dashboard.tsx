import { useEffect, useState } from 'react'
import { api, authFetchHeaders, getUser } from '../api'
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

async function baixarRelatorioAtendente(atendenteId: string) {
  const res = await fetch(`/api/dashboard/atendentes/${atendenteId}/relatorio?dias=30`, {
    credentials: 'include',
    headers: authFetchHeaders(),
  })
  if (res.status === 401) {
    window.location.href = '/login'
    throw new Error('Não autenticado')
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(data.error || `Erro ${res.status}`)
  }
  const blob = await res.blob()
  const cd = res.headers.get('Content-Disposition') || ''
  const m = /filename="([^"]+)"/.exec(cd)
  const filename = m?.[1] || `relatorio_${atendenteId}.txt`
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export function DashboardPage() {
  const [d, setD] = useState<Dash | null>(null)
  const [erro, setErro] = useState('')
  const [baixando, setBaixando] = useState<string | null>(null)
  const me = getUser()
  const podeBaixarTodos = me?.perfil === 'dono' || me?.perfil === 'super_admin'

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
              <th>Relatório</th>
            </tr>
          </thead>
          <tbody>
            {d.porAtendente.map((p) => {
              const pode =
                Boolean(p.atendenteId) &&
                (podeBaixarTodos || me?.id === p.atendenteId)
              return (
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
                  <td>
                    {pode ? (
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={baixando === p.atendenteId}
                        onClick={async () => {
                          if (!p.atendenteId) return
                          setBaixando(p.atendenteId)
                          try {
                            await baixarRelatorioAtendente(p.atendenteId)
                          } catch (e) {
                            setErro(e instanceof Error ? e.message : 'Falha no download')
                          } finally {
                            setBaixando(null)
                          }
                        }}
                      >
                        {baixando === p.atendenteId ? 'Gerando…' : 'Baixar (30d)'}
                      </button>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {erro && <p className="muted" style={{ color: 'var(--danger, #c44)', marginTop: '0.75rem' }}>{erro}</p>}
      </div>
    </div>
  )
}
