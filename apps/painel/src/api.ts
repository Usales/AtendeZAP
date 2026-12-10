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
  // limpa JWT legado no localStorage (sessão agora é cookie httpOnly)
  localStorage.removeItem('az_token')
}

export function setSession(user: User) {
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
  localStorage.removeItem(USER_KEY)
  localStorage.removeItem(EMPRESA_KEY)
  localStorage.removeItem('az_token')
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
  if (res.status === 401 && !path.includes('/api/auth/login')) {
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

/** SSE: cookie httpOnly + empresaId na query (sem token na URL). */
export function openEvents(onEvent: (name: string, data: unknown) => void): () => void {
  const empresaId = getEmpresaId()
  if (!empresaId) return () => {}
  const q = new URLSearchParams({ empresaId })
  // same-origin (ou proxy Vite) envia cookie httpOnly automaticamente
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
