const EMPRESA_KEY = 'az_empresa'
/** Alinhado ao cookie/JWT (12h). */
const IDLE_MS = 12 * 60 * 60 * 1000

export type User = {
  id: string
  email: string
  nome: string
  perfil: 'super_admin' | 'dono' | 'atendente'
  empresaId: string | null
  hasFoto?: boolean
  fotoUrl?: string | null
  precisaAceite?: boolean
  aceiteTermosAt?: string | null
  aceiteBaileysAt?: string | null
}

export type PublicInfo = {
  companyName: string
  publicUrl: string | null
  supportWhatsapp: string | null
  supportTelegram: string | null
  supportHours: string
  priceLabel: string
  maxAtendentes: number
  maxNumeros: number
  baileysAviso: boolean
}

/** Usuário só em memória — não grava metadados no localStorage (XSS). */
let memUser: User | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null

function bumpIdle() {
  if (idleTimer) clearTimeout(idleTimer)
  if (!getUser()) return
  idleTimer = setTimeout(() => {
    logout()
    window.location.href = '/login'
  }, IDLE_MS)
}

if (typeof window !== 'undefined') {
  for (const ev of ['pointerdown', 'keydown', 'visibilitychange'] as const) {
    window.addEventListener(ev, () => {
      if (document.visibilityState === 'hidden') return
      bumpIdle()
    })
  }
  localStorage.removeItem('az_token')
  localStorage.removeItem('az_user')
}

export function setSession(user: User) {
  memUser = user
  if (user.empresaId) localStorage.setItem(EMPRESA_KEY, user.empresaId)
  window.dispatchEvent(new CustomEvent('az-user', { detail: user }))
  bumpIdle()
}

export function getUser(): User | null {
  return memUser
}

export function patchUser(patch: Partial<User>) {
  const u = getUser()
  if (!u) return null
  const next = { ...u, ...patch }
  memUser = next
  window.dispatchEvent(new CustomEvent('az-user', { detail: next }))
  return next
}

export function getEmpresaId() {
  return localStorage.getItem(EMPRESA_KEY)
}

export function setEmpresaId(id: string) {
  localStorage.setItem(EMPRESA_KEY, id)
  window.dispatchEvent(new CustomEvent('az-empresa', { detail: id }))
}

export function logout() {
  if (idleTimer) clearTimeout(idleTimer)
  memUser = null
  localStorage.removeItem(EMPRESA_KEY)
  localStorage.removeItem('az_token')
  localStorage.removeItem('az_user')
  void fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {})
}

export function isLoggedIn() {
  return Boolean(getUser())
}

/** Headers para fetch de blob/foto — auth via cookie httpOnly. */
export function authFetchHeaders(): Headers {
  const headers = new Headers()
  const empresaId = getEmpresaId()
  if (empresaId) headers.set('X-Empresa-Id', empresaId)
  return headers
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const empresaId = getEmpresaId()
  if (empresaId) headers.set('X-Empresa-Id', empresaId)

  const res = await fetch(path, { ...init, headers, credentials: 'include' })
  // /api/auth/me no login devolve 401 se não há cookie — não recarregar /login (loop no splash)
  const onLogin = window.location.pathname.startsWith('/login')
  const authProbe = path.includes('/api/auth/login') || path.includes('/api/auth/me')
  if (res.status === 401 && !authProbe && !onLogin) {
    logout()
    window.location.href = '/login'
    throw new Error('Não autenticado')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = (data as { error?: string; erro?: string }).error
      || (data as { erro?: string }).erro
      || `Erro ${res.status}`
    throw new Error(msg)
  }
  bumpIdle()
  return data as T
}

const SSE_EVENTS = [
  'inbox',
  'presence',
  'receipt',
  'wa',
  'hello',
  'ping',
  'suporte',
  'suporte_ticket',
  'suporte_typing',
] as const

/**
 * SSE: cookie httpOnly + empresaId na query (sem token na URL).
 * Reconecta com backoff se o servidor cair (restart). Multi-instância ainda
 * exige pub/sub compartilhado no backend — ver comentário em events.ts.
 */
export function openEvents(onEvent: (name: string, data: unknown) => void): () => void {
  const empresaId = getEmpresaId()
  if (!empresaId) return () => {}
  const q = new URLSearchParams({ empresaId })
  let es: EventSource | null = null
  let closed = false
  let delayMs = 1000
  let timer: ReturnType<typeof setTimeout> | null = null

  function bind(source: EventSource) {
    for (const name of SSE_EVENTS) {
      source.addEventListener(name, (ev) => {
        try {
          onEvent(name, JSON.parse((ev as MessageEvent).data || '{}'))
        } catch {
          onEvent(name, {})
        }
      })
    }
    source.onopen = () => {
      delayMs = 1000
    }
    source.onerror = () => {
      source.close()
      if (closed) return
      // Native EventSource também reconecta; fechamos e reabrimos com backoff
      // para recuperar após restart do processo Node.
      timer = setTimeout(connect, delayMs)
      delayMs = Math.min(delayMs * 2, 15_000)
    }
  }

  function connect() {
    if (closed) return
    es = new EventSource(`/api/events?${q}`)
    bind(es)
  }

  connect()
  return () => {
    closed = true
    if (timer) clearTimeout(timer)
    es?.close()
  }
}
