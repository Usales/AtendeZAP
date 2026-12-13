import { useEffect, useState } from 'react'
import { api } from '../api'
import { EditableStoreTitle } from '../components/EditableStoreTitle'

type WaStatus = {
  modo: string
  status: 'idle' | 'connecting' | 'qr' | 'open' | 'close'
  qrDataUrl: string | null
  phoneE164: string | null
  lastError: string | null
  hasSavedSession?: boolean
  msgsEnviadasMes: number
  msgsMesRef: string
  msgsMesLimite?: number | null
  aviso: string
}

const STATUS_LABEL: Record<string, string> = {
  idle: 'Desconectado',
  connecting: 'Conectando…',
  qr: 'Escaneie o QR',
  open: 'Conectado',
  close: 'Desconectado',
}

export function WhatsAppPage() {
  const [wa, setWa] = useState<WaStatus | null>(null)
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    const data = await api<WaStatus>('/api/whatsapp')
    setWa(data)
  }

  useEffect(() => {
    load().catch((e) => setErro(e.message))
    const t = setInterval(() => {
      load().catch(() => {})
    }, 2500)
    return () => clearInterval(t)
  }, [])

  async function conectar() {
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      const link = await api<WaStatus>('/api/whatsapp/conectar', {
        method: 'POST',
        body: JSON.stringify({ force: true }),
      })
      setWa({ ...(wa ?? link), ...link })
      if (link.status === 'qr' && link.qrDataUrl) {
        setMsg('QR gerado. No celular: WhatsApp → Aparelhos conectados → Conectar um aparelho.')
      } else if (link.status === 'open') {
        setMsg('Sessão reabriu sem QR (credenciais ainda válidas). Use Desconectar se quiser trocar o celular.')
      } else {
        setMsg('Aguardando QR… se não aparecer em alguns segundos, clique de novo.')
      }
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao conectar')
    } finally {
      setBusy(false)
    }
  }

  async function desconectar() {
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      await api('/api/whatsapp/desconectar', { method: 'POST', body: '{}' })
      setMsg('Desconectado. Sessão apagada — clique em Gerar QR para parear de novo.')
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao desconectar')
    } finally {
      setBusy(false)
    }
  }

  const showQr = Boolean(wa?.qrDataUrl && (wa.status === 'qr' || wa.status === 'connecting'))

  return (
    <div>
      <div className="topbar">
        <div>
          <EditableStoreTitle field="conexaoTitulo" defaultLabel="Conexão" />
          <p className="muted">
            O cliente só escaneia o QR com o celular — sem criar app na Meta. Ideal para vender para mais
            empresas.
          </p>
        </div>
      </div>

      <div className="grid2">
        <div className="card" style={{ textAlign: 'center' }}>
          <p>
            Status:{' '}
            <strong className={wa?.status === 'open' ? 'ok' : ''}>
              {STATUS_LABEL[wa?.status ?? 'idle']}
            </strong>
          </p>
          {wa?.phoneE164 && wa.status === 'open' && (
            <p className="muted">Número: +{wa.phoneE164}</p>
          )}

          {showQr ? (
            <img
              src={wa!.qrDataUrl!}
              alt="QR Code WhatsApp"
              width={280}
              height={280}
              style={{ borderRadius: 12, border: '1px solid var(--line)' }}
            />
          ) : wa?.status === 'open' ? (
            <p className="ok">Pronto. O bot já atende por este número.</p>
          ) : wa?.status === 'connecting' ? (
            <p className="muted">Gerando QR…</p>
          ) : (
            <p className="muted">Clique em Gerar QR para parear um celular.</p>
          )}

          <div className="row" style={{ justifyContent: 'center', marginTop: 16, flexWrap: 'wrap' }}>
            {wa?.status === 'open' ? (
              <>
                <button className="btn danger" type="button" disabled={busy} onClick={desconectar}>
                  Desconectar
                </button>
                <button className="btn secondary" type="button" disabled={busy} onClick={conectar}>
                  {busy ? 'Gerando…' : 'Novo QR / Trocar celular'}
                </button>
              </>
            ) : (
              <button className="btn" type="button" disabled={busy} onClick={conectar}>
                {busy ? 'Gerando…' : 'Gerar QR / Conectar'}
              </button>
            )}
            {wa?.status === 'qr' && (
              <button className="btn secondary" type="button" disabled={busy} onClick={conectar}>
                Atualizar QR
              </button>
            )}
          </div>
          {msg && <p className="ok">{msg}</p>}
          {erro && <p className="error">{erro}</p>}
          {wa?.lastError &&
            wa.status !== 'open' &&
            wa.status !== 'qr' &&
            wa.status !== 'connecting' &&
            // Baileys/técnico: nunca mostrar (conflict, restart required, Stream Errored…)
            !/stream errored|connection (terminated|closed|lost)|restart required|conflict|boom/i.test(
              wa.lastError,
            ) && <p className="muted">{wa.lastError}</p>}
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Como o cliente (sua pizzaria) faz</h3>
          <ol className="muted">
            <li>
              No painel, clica em <strong>Gerar QR</strong>
            </li>
            <li>
              No celular: WhatsApp → <strong>Aparelhos conectados</strong> → Conectar um aparelho
            </li>
            <li>Escaneia o QR desta tela</li>
            <li>Pronto — pedidos e menu passam a responder nesse número</li>
          </ol>
          <p className="muted">
            Se o celular ficar preso em “conectando”, use <strong>Desconectar</strong> ou{' '}
            <strong>Novo QR</strong> aqui e tente de novo (limpa a sessão antiga).
          </p>
          <p className="muted">{wa?.aviso}</p>
          <p className="muted">
            Mensagens enviadas no mês: <strong>{wa?.msgsEnviadasMes ?? 0}</strong>
            {wa?.msgsMesLimite ? ` / ${wa.msgsMesLimite}` : ''}
            {wa?.msgsMesRef ? ` (${wa.msgsMesRef})` : ''}
            {!wa?.msgsMesLimite ? ' — sem teto (MSGS_MES_LIMITE_PADRAO)' : ''}
          </p>
          {wa?.hasSavedSession && wa.status !== 'open' && (
            <p className="muted">Sessão salva no disco — retomando após restart…</p>
          )}
        </div>
      </div>
    </div>
  )
}
