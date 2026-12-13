import { useEffect, useState } from 'react'
import { api } from '../api'

type Mensalidade = {
  empresaNome: string
  situacao: 'paga' | 'teste' | 'suspensa' | 'devedor'
  situacaoBase: 'paga' | 'teste' | 'suspensa'
  podeComunicar: boolean
  motivoBloqueio: string | null
  trialFim: string
  pagoAte: string | null
  cicloDiaIni: number
  cicloDiaFim: number
  vencimento: string
  diasRestantes: number
  horasRestantes: number
  percentualRestante: number
  periodoLabel: string
  priceLabel: string
  pixCopiaCola: string | null
  pixBeneficiario: string | null
  pixQrUrl: string | null
  supportWhatsapp: string | null
  supportHours: string
}

const SIT_LABEL: Record<Mensalidade['situacao'], string> = {
  teste: 'Período de teste',
  paga: 'Conta paga',
  suspensa: 'Conta suspensa',
  devedor: 'Pagamento em atraso',
}

function fmtDate(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function tempoTexto(dias: number, horas: number) {
  if (dias <= 0 && horas <= 0) return 'Expirado'
  if (dias >= 2) return `${dias} dias restantes`
  if (dias === 1) return horas > 24 ? '1 dia restante' : `${Math.max(horas, 1)}h restantes`
  if (horas >= 1) return `${horas}h restantes`
  return 'Menos de 1h'
}

export function MensalidadePage() {
  const [data, setData] = useState<Mensalidade | null>(null)
  const [erro, setErro] = useState('')
  const [copiado, setCopiado] = useState(false)

  useEffect(() => {
    api<Mensalidade>('/api/mensalidade')
      .then(setData)
      .catch((e) => setErro(e instanceof Error ? e.message : 'Erro'))
    const t = setInterval(() => {
      api<Mensalidade>('/api/mensalidade').then(setData).catch(() => {})
    }, 60_000)
    return () => clearInterval(t)
  }, [])

  async function copiarPix() {
    if (!data?.pixCopiaCola) return
    try {
      await navigator.clipboard.writeText(data.pixCopiaCola)
      setCopiado(true)
      setTimeout(() => setCopiado(false), 2000)
    } catch {
      setErro('Não foi possível copiar. Selecione o código manualmente.')
    }
  }

  if (!data) {
    return (
      <div className="settings-page">
        <p className="muted" style={{ padding: '1.25rem' }}>
          {erro || 'Carregando…'}
        </p>
      </div>
    )
  }

  const pct = Math.min(100, Math.max(0, data.percentualRestante))
  const urg =
    data.situacao === 'devedor' || data.situacao === 'suspensa'
      ? 'danger'
      : data.diasRestantes <= 3
        ? 'warn'
        : 'ok'

  return (
    <div className="settings-page">
      <div className="settings-top">
        <div>
          <h2>Mensalidade</h2>
          <p className="muted">Tempo livre, vencimento e status da conta {data.empresaNome}.</p>
        </div>
      </div>

      {erro && (
        <div className="settings-flash">
          <span className="error">{erro}</span>
        </div>
      )}

      <div className="card" style={{ margin: '0 1.35rem 1rem' }}>
        <div className="item-title-row" style={{ marginBottom: '0.65rem' }}>
          <strong>{SIT_LABEL[data.situacao]}</strong>
          <span className={`badge ${urg === 'danger' ? 'danger' : urg === 'warn' ? 'warn' : ''}`}>
            {data.periodoLabel}
          </span>
          {!data.podeComunicar && <span className="badge warn">sem comunicação</span>}
        </div>

        <div className="mensal-hero">
          <div className={`mensal-tempo ${urg}`}>
            {tempoTexto(data.diasRestantes, data.horasRestantes)}
          </div>
          <p className="muted" style={{ margin: '0.35rem 0 0.85rem' }}>
            {data.situacaoBase === 'teste'
              ? 'Tempo restante do período gratuito / teste.'
              : data.pagoAte
                ? 'Tempo restante até o próximo vencimento.'
                : 'Status da cobertura atual.'}
          </p>
          <div className="mensal-bar" aria-hidden>
            <div className={`mensal-bar-fill ${urg}`} style={{ width: `${pct}%` }} />
          </div>
        </div>

        <dl className="mensal-dl">
          <div>
            <dt>Vencimento</dt>
            <dd>{fmtDate(data.vencimento)}</dd>
          </div>
          <div>
            <dt>Fim do teste</dt>
            <dd>{fmtDate(data.trialFim)}</dd>
          </div>
          <div>
            <dt>Pago até</dt>
            <dd>{data.pagoAte ? fmtDate(data.pagoAte) : '—'}</dd>
          </div>
          <div>
            <dt>Ciclo de cobrança</dt>
            <dd>
              dias {data.cicloDiaIni}–{data.cicloDiaFim} de cada mês
            </dd>
          </div>
          <div>
            <dt>Plano</dt>
            <dd>{data.priceLabel}</dd>
          </div>
        </dl>

        {data.motivoBloqueio && (
          <p className="error" style={{ marginBottom: 0 }}>
            {data.motivoBloqueio}
          </p>
        )}
      </div>

      <div className="card" style={{ margin: '0 1.35rem 1.35rem' }}>
        <h3 style={{ marginTop: 0 }}>Como renovar</h3>
        {data.pixCopiaCola && data.pixQrUrl ? (
          <>
            <p className="muted">
              O pagamento é <strong>mensal</strong> por este Pix para{' '}
              <strong>{data.pixBeneficiario || 'o beneficiário cadastrado'}</strong>. Dúvidas ou envio
              de comprovante: abra <strong>Suporte</strong> no menu e fale direto com o operador no
              chat — dá para anexar o comprovante.
              {data.supportHours ? ` Atendimento: ${data.supportHours}.` : ''} Quando confirmarmos, a
              data “pago até” é atualizada e o tempo livre/cobertura volta a aparecer aqui.
            </p>
            <div className="mensal-pix">
              <div className="mensal-pix-qr">
                <img src={data.pixQrUrl} alt="QR Code Pix da mensalidade" width={220} height={220} />
              </div>
              <div className="mensal-pix-copy">
                <label>
                  Pix copia e cola
                  <textarea
                    readOnly
                    rows={4}
                    value={data.pixCopiaCola}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </label>
                <div className="row" style={{ marginTop: 8, flexWrap: 'wrap', gap: 8 }}>
                  <button type="button" className="btn" onClick={() => void copiarPix()}>
                    {copiado ? 'Copiado!' : 'Copiar código Pix'}
                  </button>
                  <a className="btn secondary" href="/suporte-chat">
                    Abrir Suporte
                  </a>
                </div>
              </div>
            </div>
          </>
        ) : (
          <p className="muted">
            O Pix da mensalidade fica disponível para o <strong>dono</strong> da conta. Em caso de
            dúvida, peça ao dono ou abra o <a href="/suporte-chat">Suporte</a>.
            {data.supportHours ? ` Atendimento: ${data.supportHours}.` : ''}
          </p>
        )}
      </div>
    </div>
  )
}
