import { FormEvent, useEffect, useId, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { api, getUser, setSession, type PublicInfo, type User } from '../api'

function envLabel() {
  const host = window.location.hostname
  if (host.includes('trycloudflare.com')) return 'Túnel temporário'
  if (host === 'localhost' || host === '127.0.0.1') return 'Local'
  return 'Servidor'
}

function LogoMark() {
  return (
    <svg className="login-logo" viewBox="0 0 80 80" aria-hidden="true">
      <defs>
        <linearGradient id="azg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#34d399" />
          <stop offset="100%" stopColor="#128c7e" />
        </linearGradient>
      </defs>
      <path
        className="login-logo-bubble"
        fill="url(#azg)"
        d="M40 8c-17.7 0-32 13.2-32 29.5 0 9.8 4.9 18.5 12.6 24.2L16 72l12.4-6.3c3.6 1.1 7.5 1.7 11.6 1.7 17.7 0 32-13.2 32-29.5S57.7 8 40 8z"
      />
      <path
        className="login-logo-ticks"
        fill="none"
        stroke="#fff"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M28 39.5l7.2 7.2L52.5 30"
      />
    </svg>
  )
}

export function LoginPage() {
  const nav = useNavigate()
  const emailId = useId()
  const senhaId = useId()
  const errId = useId()
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [showSenha, setShowSenha] = useState(false)
  const [erro, setErro] = useState('')
  const [loading, setLoading] = useState(false)
  const [ready, setReady] = useState(false)
  const [health, setHealth] = useState<'ok' | 'down' | '…'>('…')
  const [info, setInfo] = useState<PublicInfo | null>(null)

  useEffect(() => {
    const t = requestAnimationFrame(() => setReady(true))
    fetch('/health', { credentials: 'include' })
      .then((r) => setHealth(r.ok ? 'ok' : 'down'))
      .catch(() => setHealth('down'))
    api<PublicInfo>('/api/public/info')
      .then(setInfo)
      .catch(() => {})
    return () => cancelAnimationFrame(t)
  }, [])

  if (getUser()) return <Navigate to="/" replace />

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    setErro('')
    try {
      if (senha.length < 8) {
        throw new Error('A senha deve ter pelo menos 8 caracteres')
      }
      const res = await api<{ user: User }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), senha }),
      })
      setSession(res.user)
      nav('/')
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Falha no login')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={`login-wrap ${ready ? 'is-ready' : ''}`}>
      <div className="login-canvas" aria-hidden="true">
        <div className="login-wa-pattern" />
        <div className="login-orb login-orb-a" />
        <div className="login-orb login-orb-b" />
        <article className="login-float login-float-1">
          <span className="login-float-dot" />
          Pedido #148 saiu para entrega
        </article>
        <article className="login-float login-float-2">
          Cardápio atualizado · 12 itens
        </article>
        <article className="login-float login-float-3">
          <span className="login-float-ticks" aria-hidden="true">
            ✓✓
          </span>
          Cliente: obrigado!
        </article>
      </div>

      <main className="login-stage">
        <header className="login-brand">
          <LogoMark />
          <h1 className="login-title">AtendeZap</h1>
          <p className="login-tagline">Pedidos, cardápio e conversas — no mesmo lugar.</p>
        </header>

        <form className="login-card" onSubmit={onSubmit} noValidate>
          <label className="login-field" htmlFor={emailId}>
            <span>E-mail</span>
            <input
              id={emailId}
              type="email"
              name="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              enterKeyHint="next"
              required
              aria-invalid={Boolean(erro)}
              aria-describedby={erro ? errId : undefined}
              placeholder="voce@suaempresa.com"
              autoFocus
            />
          </label>

          <label className="login-field" htmlFor={senhaId}>
            <span>Senha</span>
            <span className="login-senha-row">
              <input
                id={senhaId}
                type={showSenha ? 'text' : 'password'}
                name="password"
                value={senha}
                onChange={(e) => setSenha(e.target.value)}
                autoComplete="current-password"
                enterKeyHint="go"
                required
                minLength={8}
                aria-invalid={Boolean(erro)}
                aria-describedby={erro ? errId : undefined}
                placeholder="••••••••"
              />
              <button
                type="button"
                className="login-eye"
                onClick={() => setShowSenha((v) => !v)}
                aria-pressed={showSenha}
                aria-label={showSenha ? 'Ocultar senha' : 'Mostrar senha'}
              >
                {showSenha ? 'Ocultar' : 'Mostrar'}
              </button>
            </span>
          </label>

          {erro && (
            <p id={errId} className="login-error" role="alert">
              {erro}
            </p>
          )}

          <button className="login-submit" type="submit" disabled={loading}>
            <span className="login-submit-label">{loading ? 'Entrando…' : 'Entrar'}</span>
          </button>

          <p className="login-hint">Primeiro acesso? Peça o e-mail ao administrador.</p>
          <p className="login-legal">
            <Link to="/termos">Termos</Link>
            {' · '}
            <Link to="/privacidade">Privacidade</Link>
            {' · '}
            <Link to="/aviso-whatsapp">Aviso WhatsApp</Link>
            {' · '}
            <Link to="/suporte">Suporte</Link>
          </p>
          {info?.supportWhatsapp && (
            <p className="login-hint">
              Suporte: WhatsApp {info.supportWhatsapp}
              {info.supportHours ? ` · ${info.supportHours}` : ''}
            </p>
          )}
        </form>

        <footer className="login-foot">
          <span className={`login-status ${health === 'ok' ? 'ok' : health === 'down' ? 'bad' : ''}`}>
            <i />
            {health === '…' ? 'Conectando' : health === 'ok' ? 'Online' : 'Offline'}
          </span>
          <span className="login-status muted">{envLabel()}</span>
        </footer>
      </main>
    </div>
  )
}
