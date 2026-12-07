const TOKEN_KEY = 'az_token'
const USER_KEY = 'az_user'
const EMPRESA_KEY = 'az_empresa'
const IDLE_MS = 8 * 60 * 60 * 1000 // 8h sem interação → logout

export type User = {
  id: string
  email: string
  nome: string
  perfil: 'super_admin' | 'dono' | 'atendente'
  empresaId: string | null
  hasFoto?: boolean
  fotoUrl?: string | null
}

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
}

/** Token em memória/local só como fallback; preferência: cookie httpOnly. */
export function getToken() {
  return localStorage.getItem(TOKEN_KEY)
}

export function setSession(token: string, user: User) {
  // mantém token local só para fetches que ainda montam Authorization (ex.: blob de foto)
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(USER_KEY, JSON.stringify(user))
  if (user.empresaId) localStorage.setItem(EMPRESA_KEY, user.empresaId)
  bumpIdle()
}

export function getUser(): User | null {
  const raw = localStorage.getItem(USER_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as User
  } catch {
    return null
  }
}

export function patchUser(patch: Partial<User>) {
  const u = getUser()
  if (!u) return null
  const next = { ...u, ...patch }
  localStorage.setItem(USER_KEY, JSON.stringify(next))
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
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
  localStorage.removeItem(EMPRESA_KEY)
  void fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {})
}

export function isLoggedIn() {
  return Boolean(getUser())
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const token = getToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const empresaId = getEmpresaId()
  if (empresaId) headers.set('X-Empresa-Id', empresaId)

  const res = await fetch(path, { ...init, headers, credentials: 'include' })
  if (res.status === 401 && !path.includes('/api/auth/login')) {
    logout()
    window.location.href = '/login'
    throw new Error('Não autenticado')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as { error?: string }).error || `Erro ${res.status}`)
  bumpIdle()
  return data as T
}

/** SSE: cookie httpOnly cobre auth; empresaId na query. */
export function openEvents(onEvent: (name: string, data: unknown) => void): () => void {
  const empresaId = getEmpresaId()
  const token = getToken()
  if (!empresaId) return () => {}
  const q = new URLSearchParams({ empresaId })
  // fallback se cookie ainda não estiver disponível no EventSource
  if (token) q.set('token', token)
  const es = new EventSource(`/api/events?${q}`)
  for (const name of ['inbox', 'presence', 'receipt', 'wa', 'hello', 'ping']) {
    es.addEventListener(name, (ev) => {
      try {
        onEvent(name, JSON.parse((ev as MessageEvent).data || '{}'))
      } catch {
        onEvent(name, {})
      }
    })
  }
  es.onerror = () => {
    /* browser reconecta */
  }
  return () => es.close()
}
