import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, patchUser } from './api'

export function AceiteModal({ open, onDone }: { open: boolean; onDone: () => void }) {
  const [termos, setTermos] = useState(false)
  const [baileys, setBaileys] = useState(false)
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState('')

  if (!open) return null

  async function confirmar() {
    setBusy(true)
    setErro('')
    try {
      await api('/api/auth/me/aceite', {
        method: 'POST',
        body: JSON.stringify({ termos: true, baileys: true }),
      })
      patchUser({ precisaAceite: false, aceiteTermosAt: new Date().toISOString(), aceiteBaileysAt: new Date().toISOString() })
      onDone()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao registrar aceite')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="popsing-backdrop perfil-backdrop" role="presentation">
      <div className="popsing perfil-modal" role="dialog" aria-modal="true" aria-label="Aceite obrigatório">
        <h3 style={{ marginTop: 0 }}>Antes de continuar</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Para usar o painel em produção gerenciada, confirme os termos e o aviso técnico do WhatsApp.
        </p>
        <label className="popsing-check">
          <input type="checkbox" checked={termos} onChange={(e) => setTermos(e.target.checked)} />
          <span>
            Li e aceito os{' '}
            <Link to="/termos" target="_blank" rel="noreferrer">
              Termos de Uso
            </Link>{' '}
            e a{' '}
            <Link to="/privacidade" target="_blank" rel="noreferrer">
              Política de Privacidade
            </Link>
            .
          </span>
        </label>
        <label className="popsing-check">
          <input type="checkbox" checked={baileys} onChange={(e) => setBaileys(e.target.checked)} />
          <span>
            Entendo que a conexão WhatsApp usa protocolo <strong>não oficial (Baileys)</strong>, com risco de
            limitação ou banimento do número pela Meta. Li o{' '}
            <Link to="/aviso-whatsapp" target="_blank" rel="noreferrer">
              aviso
            </Link>
            .
          </span>
        </label>
        {erro && <p className="erro">{erro}</p>}
        <div className="popsing-actions">
          <button
            type="button"
            className="btn"
            disabled={busy || !termos || !baileys}
            onClick={() => void confirmar()}
          >
            {busy ? 'Salvando…' : 'Concordo e continuar'}
          </button>
        </div>
      </div>
    </div>
  )
}
