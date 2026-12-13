import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { getEmpresaId, getUser, logout, setEmpresaId, setSession, api, openEvents, patchUser, type User } from './api'
import { useEffect, useState, type ReactNode } from 'react'
import { LoginPage } from './pages/Login'
import { PedidosPage } from './pages/Pedidos'
import { WhatsAppPage } from './pages/WhatsApp'
import { ConfigPage } from './pages/Config'
import { CardapioPage } from './pages/Cardapio'
import { AutomacaoPage } from './pages/Automacao'
import { MontarAutomacaoPage } from './pages/MontarAutomacao'
import { EmpresasPage } from './pages/Empresas'
import { ClientesPage } from './pages/Clientes'
import { AprendizadoPage } from './pages/Aprendizado'
import { ConversasPage } from './pages/Conversas'
import { DashboardPage } from './pages/Dashboard'
import { CampanhasPage } from './pages/Campanhas'
import { MensalidadePage } from './pages/Mensalidade'
import { SuporteChatPage } from './pages/SuporteChat'
import { PreferenciasPage } from './pages/Preferencias'
import { AvatarImg, EditPerfilModal } from './EditPerfilModal'
import { AceiteModal } from './AceiteModal'
import {
  TermosPage,
  PrivacidadePage,
  DpaPage,
  AvisoWhatsappPage,
  SuportePage,
} from './pages/Legal'
import { applyUiPrefs, loadUiPrefs, normalizeUiPrefs, saveUiPrefs, type UiPrefs } from './ui-prefs'

type Counts = { unread: number }
type WaBrief = { status: string }

const RAIL_PIN_KEY = 'az_rail_pin'

function Icon({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path fill="currentColor" d={d} />
    </svg>
  )
}

const I = {
  inbox:
    'M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z',
  chart:
    'M3.5 18.5h2v-6h-2v6zm5 0h2V7h-2v11.5zm5 0h2v-9h-2v9zm5 0h2V4h-2v14.5z',
  megaphone:
    'M18 11V6.5L9.5 9H4v6h5.5L18 17.5V13a2 2 0 0 0 0-2zm-2 .9v.2l-6 1.7V9.2l6 1.7zM20 4h-1v16h1V4z',
  orders:
    'M19 3H5c-1.1 0-2 .9-2 2v14l4-2 4 2 4-2 4 2V5c0-1.1-.9-2-2-2zm-2 12H7v-2h10v2zm0-4H7V9h10v2z',
  wa: 'M12 2C6.5 2 2 6.5 2 12c0 1.9.5 3.6 1.4 5.1L2 22l5.1-1.3A9.9 9.9 0 0 0 12 22c5.5 0 10-4.5 10-10S17.5 2 12 2zm5.1 14.3c-.2.6-1.2 1.1-1.9 1.2-.5.1-1.1.2-3.6-.8-3.1-1.2-5.1-4.3-5.3-4.5-.2-.2-1.5-2-1.5-3.8s.9-2.7 1.3-3.1c.3-.3.7-.5 1-.5h.7c.2 0 .5 0 .7.6l1 2.4c.1.2 0 .5-.1.7l-.4.6c-.2.2-.4.4-.2.8.2.4.9 1.5 2 2.4 1.3 1.1 2.4 1.5 2.8 1.7.4.2.6.1.8-.1l.7-.8c.2-.2.4-.2.7-.1l2.1 1c.3.1.5.2.6.4.1.3.1 1.1-.2 1.7z',
  store:
    'M20 4H4v2l8 5 8-5V4zM4 8.5V20h16V8.5l-8 5-8-5z',
  menu:
    'M3 6h18v2H3V6zm0 5h18v2H3v-2zm0 5h18v2H3v-2z',
  gear: 'M19.1 12.9a7.5 7.5 0 0 0 .1-1.8l2-1.5-2-3.4-2.4.9a7.4 7.4 0 0 0-1.5-.9L14.8 2h-4l-.5 2.6c-.5.2-1 .5-1.5.9l-2.4-.9-2 3.4 2 1.5a7.5 7.5 0 0 0 0 1.8l-2 1.5 2 3.4 2.4-.9c.5.4 1 .7 1.5.9l.5 2.6h4l.5-2.6c.5-.2 1-.5 1.5-.9l2.4.9 2-3.4-2-1.5zM12 15.5A3.5 3.5 0 1 1 12 8a3.5 3.5 0 0 1 0 7.5z',
  robot:
    'M12 2a2 2 0 0 1 2 2v1h3a3 3 0 0 1 3 3v2h1a1 1 0 1 1 0 2h-1v2a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-2H3a1 1 0 1 1 0-2h1V8a3 3 0 0 1 3-3h3V4a2 2 0 0 1 2-2zm-3.2 8.2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zm6.4 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zM9 15.2h6a.8.8 0 0 1 0 1.6H9a.8.8 0 0 1 0-1.6z',
  building:
    'M12 7V3H2v18h20V7H12zM6 19H4v-2h2v2zm0-4H4v-2h2v2zm0-4H4V9h2v2zm0-4H4V5h2v2zm4 12H8v-2h2v2zm0-4H8v-2h2v2zm0-4H8V9h2v2zm0-4H8V5h2v2zm10 12h-8v-2h2v-2h-2v-2h2v-2h-2V9h8v10zm-2-8h-2v2h2v-2zm0 4h-2v2h2v-2z',
  users:
    'M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z',
  pin: 'M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z',
  bill: 'M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z',
  // headphones
  support:
    'M12 1a9 9 0 0 0-9 9v5a3 3 0 0 0 3 3h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H5v-1a7 7 0 0 1 14 0v1h-2a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h1a3 3 0 0 0 3-3v-5a9 9 0 0 0-9-9z',
  // lightbulb / aprendizado
  learn:
    'M9 21c0 .55.45 1 1 1h4c.55 0 1-.45 1-1v-1H9v1zm3-19C8.14 2 5 5.14 5 9c0 2.38 1.19 4.47 3 5.74V17c0 .55.45 1 1 1h6c.55 0 1-.45 1-1v-2.26c1.81-1.27 3-3.36 3-5.74 0-3.86-3.14-7-7-7z',
}

function Shell({ children }: { children: ReactNode }) {
  const nav = useNavigate()
  const loc = useLocation()
  const [user, setUser] = useState<User | null>(() => getUser())
  const [empresas, setEmpresas] = useState<{ id: string; nome: string }[]>([])
  const [empresaId, setEmp] = useState(getEmpresaId() || '')
  const [counts, setCounts] = useState<Counts>({ unread: 0 })
  const [badgeAcked, setBadgeAcked] = useState(false)
  const [waDown, setWaDown] = useState(false)
  const [railHover, setRailHover] = useState(false)
  const [railPinned, setRailPinned] = useState(() => localStorage.getItem(RAIL_PIN_KEY) === '1')
  const [acctOpen, setAcctOpen] = useState(false)
  const [perfilOpen, setPerfilOpen] = useState(false)
  const [navLabels, setNavLabels] = useState({
    inboxTitulo: 'Inbox',
    painelTitulo: 'Painel',
    campanhasTitulo: 'Campanhas',
    pedidosTitulo: 'Pedidos',
    conexaoTitulo: 'Conexão',
    lojaTitulo: 'Loja',
    catalogoTitulo: 'Catálogo',
  })
  const isAppChat = loc.pathname === '/' || loc.pathname.startsWith('/conversas')
  const isSuporteChat = loc.pathname === '/suporte-chat'
  const isMontar = /^\/automacao\/[^/]+\/montar$/.test(loc.pathname)
  const railOpen = railPinned || railHover
  const empresaNome = empresas.find((e) => e.id === empresaId)?.nome

  useEffect(() => {
    function onUser(e: Event) {
      setUser((e as CustomEvent<User>).detail || getUser())
    }
    window.addEventListener('az-user', onUser)
    return () => window.removeEventListener('az-user', onUser)
  }, [])

  useEffect(() => {
    api<{ user: User }>('/api/auth/me')
      .then((r) => {
        if (!r.user) return
        setSession(r.user)
        setUser(r.user)
      })
      .catch(() => {})
    // merge preferencias da conta (se existirem) por cima do local
    api<{ prefs: Partial<UiPrefs> }>('/api/auth/me/prefs')
      .then((r) => {
        if (!r.prefs || !Object.keys(r.prefs).length) return
        const merged = normalizeUiPrefs({ ...loadUiPrefs(), ...r.prefs })
        saveUiPrefs(merged)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    api<{ id: string; nome: string }[]>('/api/empresas')
      .then((list) => {
        setEmpresas(list)
        if (!getEmpresaId() && list[0]) {
          setEmpresaId(list[0].id)
          setEmp(list[0].id)
        }
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    function onEmp(e: Event) {
      const id = (e as CustomEvent<string>).detail
      if (id) setEmp(id)
    }
    window.addEventListener('az-empresa', onEmp)
    return () => window.removeEventListener('az-empresa', onEmp)
  }, [])

  useEffect(() => {
    if (!empresaId) return
    api<{ textosJson?: string }>('/api/config')
      .then((cfg) => {
        try {
          const t = JSON.parse(cfg?.textosJson || '{}') as Record<string, string>
          setNavLabels({
            inboxTitulo: String(t.inboxTitulo || '').trim() || 'Inbox',
            painelTitulo: String(t.painelTitulo || '').trim() || 'Painel',
            campanhasTitulo: String(t.campanhasTitulo || '').trim() || 'Campanhas',
            pedidosTitulo: String(t.pedidosTitulo || '').trim() || 'Pedidos',
            conexaoTitulo: String(t.conexaoTitulo || '').trim() || 'Conexão',
            lojaTitulo: String(t.lojaTitulo || '').trim() || 'Loja',
            catalogoTitulo: String(t.catalogoTitulo || '').trim() || 'Catálogo',
          })
        } catch {
          /* mantém defaults */
        }
      })
      .catch(() => {})
  }, [empresaId])

  useEffect(() => {
    function onNavLabel(e: Event) {
      const d = (e as CustomEvent<{ field?: string; label?: string }>).detail
      if (!d?.field || !d.label) return
      setNavLabels((prev) => ({ ...prev, [d.field!]: d.label!.trim() || prev[d.field as keyof typeof prev] }))
    }
    function onCatalogo(e: Event) {
      const nome = String((e as CustomEvent<string>).detail || '').trim()
      setNavLabels((prev) => ({ ...prev, catalogoTitulo: nome || 'Catálogo' }))
    }
    window.addEventListener('az-nav-label', onNavLabel)
    window.addEventListener('az-catalogo-titulo', onCatalogo)
    return () => {
      window.removeEventListener('az-nav-label', onNavLabel)
      window.removeEventListener('az-catalogo-titulo', onCatalogo)
    }
  }, [])

  useEffect(() => {
    // entrou na Inbox → some o badge até chegar mensagem nova
    if (loc.pathname === '/') setBadgeAcked(true)
  }, [loc.pathname])

  useEffect(() => {
    async function loadCounts() {
      try {
        const [resumo, wa] = await Promise.all([
          api<{ unread: number }>('/api/conversas/resumo'),
          api<WaBrief>('/api/whatsapp'),
        ])
        setCounts({ unread: resumo.unread ?? 0 })
        // idle só conta se não houver sessão salva em retomada
        setWaDown(wa.status === 'close' || (wa.status === 'idle' && !(wa as { hasSavedSession?: boolean }).hasSavedSession))
      } catch {
        /* ignore */
      }
    }
    loadCounts()
    // fallback leve se SSE cair — não polla a lista inteira
    const t = setInterval(loadCounts, 60000)
    const unsub = openEvents((name, data) => {
      if (name === 'inbox') {
        const d = data as { dir?: string; naoLidas?: number }
        if (d.dir === 'in' && (d.naoLidas ?? 0) > 0) setBadgeAcked(false)
        loadCounts()
      }
      if (name === 'wa') {
        const d = data as { status?: string; hasSavedSession?: boolean }
        setWaDown(d.status === 'close' || (d.status === 'idle' && !d.hasSavedSession))
      }
    })
    return () => {
      clearInterval(t)
      unsub()
    }
  }, [empresaId])

  const inboxBadge = badgeAcked ? 0 : counts.unread

  function linkClass({ isActive }: { isActive: boolean }) {
    return `rail-link ${isActive ? 'active' : ''}`
  }

  function togglePin() {
    setRailPinned((v) => {
      const next = !v
      localStorage.setItem(RAIL_PIN_KEY, next ? '1' : '0')
      return next
    })
  }

  function trocarEmpresa(id: string) {
    if (isMontar) return
    setEmpresaId(id)
    setEmp(id)
    setAcctOpen(false)
  }

  const contaPanel = (
    <div className="acct-panel">
      <div className="acct-panel-head">
        <strong>Conta</strong>
        <button type="button" className="btn-icon-x" onClick={() => setAcctOpen(false)} aria-label="Fechar">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path
              fill="currentColor"
              d="M18.3 5.7a1 1 0 0 0-1.4 0L12 10.6 7.1 5.7a1 1 0 0 0-1.4 1.4l4.9 4.9-4.9 4.9a1 1 0 1 0 1.4 1.4l4.9-4.9 4.9 4.9a1 1 0 0 0 1.4-1.4L13.4 12l4.9-4.9a1 1 0 0 0 0-1.4z"
            />
          </svg>
        </button>
      </div>
      <div className="acct-panel-user">
        <button
          type="button"
          className="nav-avatar-btn"
          onClick={() => {
            setPerfilOpen(true)
            setAcctOpen(false)
          }}
          title="Editar Perfil"
        >
          <AvatarImg user={user} />
          <span className="nav-avatar-edit">Editar Perfil</span>
        </button>
        <div>
          <div>{user?.nome}</div>
          <small className="muted">{user?.perfil}</small>
        </div>
      </div>
      {empresas.length > 0 && (
        <label className="acct-field">
          Empresa
          <select value={empresaId} onChange={(e) => trocarEmpresa(e.target.value)} disabled={isMontar}>
            {empresas.map((e) => (
              <option key={e.id} value={e.id}>
                {e.nome}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        className="btn secondary"
        onClick={() => {
          logout()
          nav('/login')
        }}
      >
        Sair
      </button>
    </div>
  )

  return (
    <div
      className={`shell ${railOpen ? 'rail-expanded' : ''} ${railPinned ? 'rail-pinned' : ''} ${isAppChat ? 'shell-chat' : ''}`}
    >
      {waDown && (
        <div className="global-banner" role="alert">
          <span>WhatsApp desconectado</span>
          <button type="button" onClick={() => nav('/whatsapp')}>
            Reconectar
          </button>
        </div>
      )}

      <aside
        className="rail"
        onMouseEnter={() => setRailHover(true)}
        onMouseLeave={() => setRailHover(false)}
      >
        <div className="rail-brand" title="AtendeZap">
          <div className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="22" height="22">
              <path
                fill="currentColor"
                d="M16 4C8.3 4 2 9.7 2 16.8c0 4.3 2.2 8.1 5.6 10.5L5 28l5.4-2.7c1.7.6 3.6.9 5.6.9 7.7 0 14-5.7 14-12.8S23.7 4 16 4z"
              />
              <path
                fill="none"
                stroke="#fff"
                strokeWidth="2.3"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M11.2 16.4l3.1 3.1 6.5-7"
              />
            </svg>
          </div>
          <div className="brand-text">
            <strong>AtendeZap</strong>
            <span>Inbox</span>
          </div>
          <button
            type="button"
            className={`rail-pin ${railPinned ? 'on' : ''}`}
            title={railPinned ? 'Desafixar menu' : 'Fixar menu'}
            aria-pressed={railPinned}
            onClick={togglePin}
          >
            <Icon d={I.pin} size={16} />
          </button>
        </div>

        <nav className="rail-nav" aria-label="Principal">
          <NavLink
            to="/"
            end
            className={linkClass}
            title={navLabels.inboxTitulo}
            onClick={() => setBadgeAcked(true)}
          >
            <Icon d={I.inbox} />
            <span className="rail-label">{navLabels.inboxTitulo}</span>
            {inboxBadge > 0 && <span className="rail-badge">{inboxBadge > 99 ? '99+' : inboxBadge}</span>}
          </NavLink>
          <NavLink to="/dashboard" className={linkClass} title={navLabels.painelTitulo}>
            <Icon d={I.chart} />
            <span className="rail-label">{navLabels.painelTitulo}</span>
          </NavLink>
          <NavLink to="/campanhas" className={linkClass} title={navLabels.campanhasTitulo}>
            <Icon d={I.megaphone} />
            <span className="rail-label">{navLabels.campanhasTitulo}</span>
          </NavLink>
          <NavLink to="/pedidos" className={linkClass} title={navLabels.pedidosTitulo}>
            <Icon d={I.orders} />
            <span className="rail-label">{navLabels.pedidosTitulo}</span>
          </NavLink>
          <div className="rail-sep" />
          <div className="rail-section" aria-hidden="true">
            Negócio
          </div>
          <NavLink to="/whatsapp" className={linkClass} title={navLabels.conexaoTitulo}>
            <Icon d={I.wa} />
            <span className="rail-label">{navLabels.conexaoTitulo}</span>
          </NavLink>
          <NavLink to="/config" className={linkClass} title={navLabels.lojaTitulo}>
            <Icon d={I.store} />
            <span className="rail-label">{navLabels.lojaTitulo}</span>
          </NavLink>
          <NavLink to="/cardapio" className={linkClass} title={navLabels.catalogoTitulo}>
            <Icon d={I.menu} />
            <span className="rail-label">{navLabels.catalogoTitulo}</span>
          </NavLink>
          <NavLink to="/automacao" className={linkClass} title="Fluxos">
            <Icon d={I.robot} />
            <span className="rail-label">Fluxos</span>
          </NavLink>
          {user?.perfil !== 'atendente' && (
            <NavLink to="/mensalidade" className={linkClass} title="Mensalidade">
              <Icon d={I.bill} />
              <span className="rail-label">Mensalidade</span>
            </NavLink>
          )}
          <NavLink to="/suporte-chat" className={linkClass} title="Suporte">
            <Icon d={I.support} />
            <span className="rail-label">Suporte</span>
          </NavLink>
          <div className="rail-sep" />
          <div className="rail-section" aria-hidden="true">
            Sistema
          </div>
          <NavLink to="/preferencias" className={linkClass} title="Configuração">
            <Icon d={I.gear} />
            <span className="rail-label">Configuração</span>
          </NavLink>
          {user?.perfil === 'super_admin' && (
            <>
              <div className="rail-sep" />
              <NavLink to="/empresas" className={linkClass} title="Empresas">
                <Icon d={I.building} />
                <span className="rail-label">Empresas</span>
              </NavLink>
              <NavLink to="/clientes" className={linkClass} title="Clientes">
                <Icon d={I.users} />
                <span className="rail-label">Clientes</span>
              </NavLink>
            </>
          )}
          <NavLink to="/aprendizado" className={linkClass} title="Aprendizado">
            <Icon d={I.learn} />
            <span className="rail-label">Aprendizado</span>
          </NavLink>
        </nav>

        <div className="rail-foot">
          <button
            type="button"
            className="rail-user"
            onClick={() => setAcctOpen((v) => !v)}
            aria-expanded={acctOpen}
          >
            <AvatarImg user={user} />
            <span className="rail-user-meta">
              <span title={user?.nome || user?.email || ''}>{user?.nome || user?.email}</span>
              <small title={user?.email || ''}>{user?.perfil}</small>
            </span>
          </button>
          {acctOpen && <div className="acct-pop desktop-only">{contaPanel}</div>}
        </div>
      </aside>

      {acctOpen && (
        <div className="acct-drawer-backdrop mobile-only" onClick={() => setAcctOpen(false)}>
          <div className="acct-drawer" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            {contaPanel}
          </div>
        </div>
      )}

      <EditPerfilModal
        open={perfilOpen}
        onClose={() => {
          setPerfilOpen(false)
          setUser(getUser())
        }}
        empresaNome={empresaNome}
      />

      <AceiteModal
        open={Boolean(user?.precisaAceite)}
        onDone={() => setUser(getUser())}
      />

      {/* key remonta páginas ao trocar empresa — sem reload */}
      <main
        key={empresaId}
        className={
          isAppChat || isSuporteChat
            ? 'main appchat-main'
            : isMontar
              ? 'main montar-main'
              : 'main page-main'
        }
      >
        {children}
      </main>
    </div>
  )
}

function Private({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(Boolean(getUser()))
  const [ok, setOk] = useState(Boolean(getUser()))

  useEffect(() => {
    if (getUser()) {
      setReady(true)
      setOk(true)
      return
    }
    api<{ user: User }>('/api/auth/me')
      .then((r) => {
        if (r.user) {
          setSession(r.user)
          setOk(true)
        } else {
          setOk(false)
        }
      })
      .catch(() => setOk(false))
      .finally(() => setReady(true))
  }, [])

  if (!ready) return null
  if (!ok) return <Navigate to="/login" replace />
  return <Shell>{children}</Shell>
}

export function App() {
  useEffect(() => {
    applyUiPrefs()
  }, [])

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/termos" element={<TermosPage />} />
      <Route path="/privacidade" element={<PrivacidadePage />} />
      <Route path="/dpa" element={<DpaPage />} />
      <Route path="/aviso-whatsapp" element={<AvisoWhatsappPage />} />
      <Route path="/suporte" element={<SuportePage />} />
      <Route path="/" element={<Private><ConversasPage /></Private>} />
      <Route path="/fora-hora" element={<Private><Navigate to="/?fila=fora" replace /></Private>} />
      <Route path="/conversas" element={<Private><Navigate to="/" replace /></Private>} />
      <Route path="/dashboard" element={<Private><DashboardPage /></Private>} />
      <Route path="/campanhas" element={<Private><CampanhasPage /></Private>} />
      <Route path="/pedidos" element={<Private><PedidosPage /></Private>} />
      <Route path="/whatsapp" element={<Private><WhatsAppPage /></Private>} />
      <Route path="/config" element={<Private><ConfigPage /></Private>} />
      <Route path="/cardapio" element={<Private><CardapioPage /></Private>} />
      <Route path="/automacao" element={<Private><AutomacaoPage /></Private>} />
      <Route path="/automacao/:id/montar" element={<Private><MontarAutomacaoPage /></Private>} />
      <Route
        path="/mensalidade"
        element={
          <Private>
            {getUser()?.perfil === 'atendente' ? <Navigate to="/" replace /> : <MensalidadePage />}
          </Private>
        }
      />
      <Route path="/suporte-chat" element={<Private><SuporteChatPage /></Private>} />
      <Route path="/preferencias" element={<Private><PreferenciasPage /></Private>} />
      <Route path="/empresas" element={<Private><EmpresasPage /></Private>} />
      <Route path="/clientes" element={<Private><ClientesPage /></Private>} />
      <Route path="/aprendizado" element={<Private><AprendizadoPage /></Private>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
