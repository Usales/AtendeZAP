import { FormEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { api, getUser, setSession, type PublicInfo, type User } from '../api'

type IntroPhase = 'boot' | 'icon' | 'title' | 'rise' | 'done'

const LOGIN_FLOATS = [
  { text: 'Pedido #148 saiu para entrega', side: 'in', left: '5%', dur: '19s', delay: '0.1s', x: 22, mark: 'dot' as const },
  { text: 'Cardápio atualizado · 12 itens', side: 'out', left: '74%', dur: '23s', delay: '2.4s', x: -18 },
  { text: 'Cliente: obrigado!', side: 'in', left: '12%', dur: '17s', delay: '4.2s', x: 14, mark: 'ticks' as const },
  { text: 'Pix confirmado · R$ 48,90', side: 'out', left: '68%', dur: '21s', delay: '1.1s', x: -26 },
  { text: 'Mesa 7 pediu a conta', side: 'in', left: '8%', dur: '25s', delay: '6.5s', x: 30, mark: 'dot' as const },
  { text: 'Nova conversa · WhatsApp', side: 'out', left: '78%', dur: '18s', delay: '3.6s', x: -12 },
  { text: 'Estoque: Calabresa ok', side: 'in', left: '18%', dur: '22s', delay: '8.0s', x: 8 },
  { text: 'Entrega a caminho · 12 min', side: 'out', left: '62%', dur: '20s', delay: '5.3s', x: -22, mark: 'ticks' as const },
]

function envLabel() {
  const host = window.location.hostname
  if (host.includes('trycloudflare.com')) return 'Túnel temporário'
  if (host === 'localhost' || host === '127.0.0.1') return 'Local'
  return 'Servidor'
}

function LogoMark() {
  return (
    <div className="login-app-icon-stage" aria-hidden="true">
      <div className="login-app-icon">
        <svg className="login-logo" viewBox="0 0 80 80">
          <path
            className="login-logo-bubble"
            fill="#fff"
            d="M40 14c-14.4 0-26 10.5-26 23.4 0 7.8 3.9 14.7 10 19.2L20.5 68l10.2-5.1c2.9 0.9 6.1 1.4 9.3 1.4 14.4 0 26-10.5 26-23.4S54.4 14 40 14z"
          />
          <path
            className="login-logo-ticks"
            fill="none"
            stroke="#128c7e"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M29 38.5l7.4 7.4L52 30"
          />
        </svg>
      </div>
    </div>
  )
}

export function LoginPage() {
  const nav = useNavigate()
  const emailId = useId()
  const senhaId = useId()
  const errId = useId()
  const stageRef = useRef<HTMLElement>(null)
  const riseFromTop = useRef(0)
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [showSenha, setShowSenha] = useState(false)
  const [erro, setErro] = useState('')
  const [loading, setLoading] = useState(false)
  const [intro, setIntro] = useState<IntroPhase>('boot')
  const [health, setHealth] = useState<'ok' | 'down' | '…'>('…')
  const [info, setInfo] = useState<PublicInfo | null>(null)
  const [bootAuth, setBootAuth] = useState<'check' | 'in' | 'out'>(() =>
    getUser() ? 'in' : 'check',
  )

  useEffect(() => {
    fetch('/health', { credentials: 'include' })
      .then((r) => setHealth(r.ok ? 'ok' : 'down'))
      .catch(() => setHealth('down'))
    api<PublicInfo>('/api/public/info')
      .then(setInfo)
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (bootAuth !== 'check') return
    api<{ user: User }>('/api/auth/me')
      .then((r) => {
        if (r.user) {
          setSession(r.user)
          setBootAuth('in')
        } else {
          setBootAuth('out')
        }
      })
      .catch(() => setBootAuth('out'))
  }, [bootAuth])

  // Coreografia só depois de saber que não há sessão (senão o splash remonta a cada /api/auth/me)
  useEffect(() => {
    if (bootAuth !== 'out') return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      setIntro('done')
      return
    }

    const timers: number[] = []
    const start = requestAnimationFrame(() => setIntro('icon'))

    timers.push(
      window.setTimeout(() => setIntro('title'), 1550),
      window.setTimeout(() => {
        riseFromTop.current = stageRef.current?.getBoundingClientRect().top ?? 0
        setIntro('rise')
      }, 2400),
      window.setTimeout(() => setIntro((p) => (p === 'done' ? p : 'done')), 4500),
    )

    return () => {
      cancelAnimationFrame(start)
      timers.forEach(clearTimeout)
    }
  }, [bootAuth])

  useLayoutEffect(() => {
    if (intro !== 'rise') return
    const el = stageRef.current
    if (!el) {
      setIntro('done')
      return
    }

    const dy = riseFromTop.current - el.getBoundingClientRect().top
    el.style.transition = 'none'
    el.style.transform = `translate3d(0, ${dy}px, 0)`
    void el.offsetHeight
    el.style.transition = 'transform 0.9s cubic-bezier(0.22, 1, 0.36, 1)'
    el.style.transform = 'translate3d(0, 0, 0)'

    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      el.style.transition = ''
      el.style.transform = ''
      setIntro('done')
    }
    const onEnd = (e: TransitionEvent) => {
      if (e.target === el && e.propertyName === 'transform') finish()
    }
    el.addEventListener('transitionend', onEnd)
    const fallback = window.setTimeout(finish, 1000)
    return () => {
      el.removeEventListener('transitionend', onEnd)
      window.clearTimeout(fallback)
    }
  }, [intro])

  useEffect(() => {
    if (intro !== 'done') return
    const t = window.setTimeout(() => {
      document.getElementById(emailId)?.focus({ preventScroll: true })
    }, 420)
    return () => window.clearTimeout(t)
  }, [intro, emailId])

  if (bootAuth === 'check') return null
  if (bootAuth === 'in' || getUser()) return <Navigate to="/" replace />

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

  const ready = intro !== 'boot'

  return (
    <div className={`login-wrap ${ready ? 'is-ready' : ''}`} data-intro={intro}>
      <div className="login-canvas" aria-hidden="true">
        <div className="login-wa-pattern" />
        <div className="login-orb login-orb-a" />
        <div className="login-orb login-orb-b" />
        {LOGIN_FLOATS.map((b) => (
          <article
            key={b.text}
            className={`login-float login-float-${b.side}`}
            style={{
              left: b.left,
              ['--rise-dur' as string]: b.dur,
              ['--rise-delay' as string]: b.delay,
              ['--rise-x' as string]: b.x,
            }}
          >
            {b.mark === 'dot' ? <span className="login-float-dot" /> : null}
            {b.mark === 'ticks' ? (
              <span className="login-float-ticks" aria-hidden="true">
                ✓✓
              </span>
            ) : null}
            {b.text}
          </article>
        ))}
      </div>

      <main className="login-stage" ref={stageRef}>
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
