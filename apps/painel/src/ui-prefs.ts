/** Preferencias de UI do painel (localStorage + sync opcional na conta). */

export type ChatWallpaper = 'padrao' | 'claro' | 'escuro' | 'verde' | 'azul' | 'minimal'
export type SomTipo = 'beep' | 'soft' | 'pop' | 'custom'
export type UiDensity = 'compact' | 'comfortable'
export type UiFontScale = 'sm' | 'md' | 'lg'
export type InboxAbaPref = 'conversas' | 'atualizacoes' | 'comunidades'
export type InboxFiltroPref = 'todos' | 'humano' | 'bot' | 'naoLidas'
export type UiLocale = 'pt-BR' | 'en'

export type UiPrefs = {
  darkMode: boolean
  wallpaper: ChatWallpaper
  density: UiDensity
  fontScale: UiFontScale
  marcaCor: string
  locale: UiLocale
  somNotificacao: boolean
  somTipo: SomTipo
  somSoBackground: boolean
  silenciarConversaAberta: boolean
  dndAtivo: boolean
  dndInicio: string
  dndFim: string
  browserNotif: boolean
  enterEnvia: boolean
  atalhosTeclado: boolean
  audioAutoplay: boolean
  thumbAlta: boolean
  inboxAba: InboxAbaPref
  inboxFiltro: InboxFiltroPref
  confirmEncerrar: boolean
  confirmLimpar: boolean
  confirmTransferir: boolean
  /** Inbox: oculta histórico; sobram só as filas (espera/atendimento/fora de hora) */
  esconderConversasAntigas: boolean
  /** Inbox: lista em 3 seções (Em espera / Em atendimento / Fora de hora) */
  modoAtendente: boolean
}

const KEY = 'az_ui_prefs'
const SOUND_KEY = 'az_ui_notif_sound'
const PEDIDO_SOUND_KEY = 'az_pedido_alert_sound'
const MAX_SOUND_BYTES = 260_000
/** Áudio de pedido novo — um pouco maior (alerta da cozinha). */
const MAX_PEDIDO_SOUND_BYTES = 800_000

const DEFAULTS: UiPrefs = {
  darkMode: false,
  wallpaper: 'padrao',
  density: 'compact',
  fontScale: 'md',
  marcaCor: '#25d366',
  locale: 'pt-BR',
  somNotificacao: true,
  somTipo: 'beep',
  somSoBackground: false,
  silenciarConversaAberta: true,
  dndAtivo: false,
  dndInicio: '22:00',
  dndFim: '08:00',
  browserNotif: false,
  enterEnvia: false,
  atalhosTeclado: true,
  audioAutoplay: false,
  thumbAlta: true,
  inboxAba: 'conversas',
  inboxFiltro: 'todos',
  confirmEncerrar: false,
  confirmLimpar: true,
  confirmTransferir: true,
  esconderConversasAntigas: false,
  modoAtendente: false,
}

export const WALLPAPERS: { id: ChatWallpaper; label: string; hint: string }[] = [
  { id: 'padrao', label: 'Padrao', hint: 'Bege WhatsApp' },
  { id: 'claro', label: 'Claro', hint: 'Cinza limpo' },
  { id: 'escuro', label: 'Escuro', hint: 'Fundo escuro' },
  { id: 'verde', label: 'Verde', hint: 'Tom da marca' },
  { id: 'azul', label: 'Azul', hint: 'Tom suave' },
  { id: 'minimal', label: 'Minimal', hint: 'Sem textura' },
]

export const SOM_PRESETS: { id: Exclude<SomTipo, 'custom'>; label: string; hint: string }[] = [
  { id: 'beep', label: 'Beep', hint: 'Curto e seco' },
  { id: 'soft', label: 'Suave', hint: 'Tom mais baixo' },
  { id: 'pop', label: 'Pop', hint: 'Dois toques' },
]

let openInboxConversaId: string | null = null

export function setOpenInboxConversaId(id: string | null) {
  openInboxConversaId = id
}

function clampHex(v: unknown): string {
  const s = String(v || '').trim()
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : DEFAULTS.marcaCor
}

function hhmm(v: unknown, fallback: string) {
  const s = String(v || '')
  return /^\d{2}:\d{2}$/.test(s) ? s : fallback
}

export function normalizeUiPrefs(raw: Partial<UiPrefs> | null | undefined): UiPrefs {
  const r = raw || {}
  const wallpaper = WALLPAPERS.some((w) => w.id === r.wallpaper)
    ? (r.wallpaper as ChatWallpaper)
    : DEFAULTS.wallpaper
  const somTipoOk =
    r.somTipo === 'beep' || r.somTipo === 'soft' || r.somTipo === 'pop' || r.somTipo === 'custom'
  let somTipo: SomTipo = somTipoOk ? (r.somTipo as SomTipo) : DEFAULTS.somTipo
  if (somTipo === 'custom' && typeof localStorage !== 'undefined' && !localStorage.getItem(SOUND_KEY)) {
    somTipo = 'beep'
  }
  return {
    darkMode: Boolean(r.darkMode),
    wallpaper,
    density: r.density === 'comfortable' ? 'comfortable' : 'compact',
    fontScale: r.fontScale === 'sm' || r.fontScale === 'lg' ? r.fontScale : 'md',
    marcaCor: clampHex(r.marcaCor),
    locale: r.locale === 'en' ? 'en' : 'pt-BR',
    somNotificacao: r.somNotificacao !== false,
    somTipo,
    somSoBackground: Boolean(r.somSoBackground),
    silenciarConversaAberta: r.silenciarConversaAberta !== false,
    dndAtivo: Boolean(r.dndAtivo),
    dndInicio: hhmm(r.dndInicio, DEFAULTS.dndInicio),
    dndFim: hhmm(r.dndFim, DEFAULTS.dndFim),
    browserNotif: Boolean(r.browserNotif),
    enterEnvia: Boolean(r.enterEnvia),
    atalhosTeclado: r.atalhosTeclado !== false,
    audioAutoplay: Boolean(r.audioAutoplay),
    thumbAlta: r.thumbAlta !== false,
    inboxAba:
      r.inboxAba === 'atualizacoes' || r.inboxAba === 'comunidades' ? r.inboxAba : 'conversas',
    inboxFiltro:
      r.inboxFiltro === 'humano' || r.inboxFiltro === 'bot' || r.inboxFiltro === 'naoLidas'
        ? r.inboxFiltro
        : 'todos',
    confirmEncerrar: Boolean(r.confirmEncerrar),
    confirmLimpar: r.confirmLimpar !== false,
    confirmTransferir: r.confirmTransferir !== false,
    esconderConversasAntigas: Boolean(r.esconderConversasAntigas),
    modoAtendente: Boolean(r.modoAtendente),
  }
}

export function loadUiPrefs(): UiPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<UiPrefs>
    if (!raw.density) {
      const d = localStorage.getItem('az_density')
      if (d === 'comfortable' || d === 'compact') raw.density = d
    }
    return normalizeUiPrefs(raw)
  } catch {
    return { ...DEFAULTS }
  }
}

export function saveUiPrefs(prefs: UiPrefs) {
  const next = normalizeUiPrefs(prefs)
  localStorage.setItem(KEY, JSON.stringify(next))
  localStorage.setItem('az_density', next.density)
  applyUiPrefs(next)
  window.dispatchEvent(new CustomEvent('az-ui-prefs', { detail: next }))
}

export function applyUiPrefs(prefs: UiPrefs = loadUiPrefs()) {
  const root = document.documentElement
  root.classList.toggle('theme-dark', prefs.darkMode)
  root.dataset.wallpaper = prefs.wallpaper
  root.dataset.density = prefs.density
  root.dataset.font = prefs.fontScale
  root.dataset.thumb = prefs.thumbAlta ? 'high' : 'low'
  root.lang = prefs.locale === 'en' ? 'en' : 'pt-BR'
  root.style.setProperty('--brand', prefs.marcaCor)
  root.style.setProperty('--brand-dark', shadeHex(prefs.marcaCor, -18))
  root.style.setProperty('--brand-soft', hexToRgba(prefs.marcaCor, 0.14))
  const font =
    prefs.fontScale === 'sm' ? '14px' : prefs.fontScale === 'lg' ? '17px' : '15.5px'
  root.style.setProperty('--ui-font-size', font)
}

function shadeHex(hex: string, pct: number) {
  const n = parseInt(hex.slice(1), 16)
  const r = Math.min(255, Math.max(0, ((n >> 16) & 255) + Math.round((255 * pct) / 100)))
  const g = Math.min(255, Math.max(0, ((n >> 8) & 255) + Math.round((255 * pct) / 100)))
  const b = Math.min(255, Math.max(0, (n & 255) + Math.round((255 * pct) / 100)))
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

function hexToRgba(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

export function hasCustomNotifSound() {
  return Boolean(localStorage.getItem(SOUND_KEY))
}

export function clearCustomNotifSound() {
  localStorage.removeItem(SOUND_KEY)
}

export async function setCustomNotifSound(file: File): Promise<void> {
  if (!file.type.startsWith('audio/')) throw new Error('Envie um arquivo de audio (mp3, wav, ogg…)')
  if (file.size > MAX_SOUND_BYTES) {
    throw new Error('Arquivo grande demais (max. ~250 KB). Comprima ou use um trecho curto.')
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = () => reject(new Error('Falha ao ler o arquivo'))
    r.readAsDataURL(file)
  })
  if (!dataUrl.startsWith('data:audio/')) throw new Error('Audio invalido')
  localStorage.setItem(SOUND_KEY, dataUrl)
}

export function prefsForSync(prefs: UiPrefs = loadUiPrefs()): UiPrefs {
  const p = normalizeUiPrefs(prefs)
  return { ...p, somTipo: p.somTipo === 'custom' ? 'beep' : p.somTipo }
}

export function isDndNow(prefs: UiPrefs = loadUiPrefs()): boolean {
  if (!prefs.dndAtivo) return false
  const [sh, sm] = prefs.dndInicio.split(':').map(Number)
  const [eh, em] = prefs.dndFim.split(':').map(Number)
  const now = new Date()
  const cur = now.getHours() * 60 + now.getMinutes()
  const start = (sh || 0) * 60 + (sm || 0)
  const end = (eh || 0) * 60 + (em || 0)
  if (start === end) return true
  if (start < end) return cur >= start && cur < end
  return cur >= start || cur < end
}

function playOsc(kind: 'beep' | 'soft' | 'pop') {
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  const ctx = new Ctx()
  const now = ctx.currentTime
  const tone = (freq: number, start: number, dur: number, gain = 0.04) => {
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.connect(g)
    g.connect(ctx.destination)
    o.frequency.value = freq
    g.gain.value = gain
    o.start(now + start)
    o.stop(now + start + dur)
  }
  if (kind === 'soft') {
    tone(660, 0, 0.12, 0.028)
    return
  }
  if (kind === 'pop') {
    tone(980, 0, 0.05, 0.035)
    tone(720, 0.09, 0.07, 0.03)
    return
  }
  tone(880, 0, 0.08, 0.04)
}

export type NotifCtx = {
  conversaId?: string | null
  title?: string
  body?: string
}

export function playNotifBeep(ctx: NotifCtx = {}) {
  const prefs = loadUiPrefs()
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
  const sameOpen =
    Boolean(ctx.conversaId) &&
    prefs.silenciarConversaAberta &&
    ctx.conversaId === openInboxConversaId

  if (prefs.browserNotif && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    if (hidden || !sameOpen) {
      try {
        const n = new Notification(ctx.title || 'AtendeZap', {
          body: ctx.body || 'Nova mensagem',
          silent: true,
          tag: ctx.conversaId || 'inbox',
        })
        setTimeout(() => n.close(), 6000)
      } catch {
        /* ignore */
      }
    }
  }

  if (!prefs.somNotificacao) return
  if (isDndNow(prefs)) return
  if (prefs.somSoBackground && !hidden) return
  if (sameOpen && !hidden) return

  try {
    if (prefs.somTipo === 'custom') {
      const src = localStorage.getItem(SOUND_KEY)
      if (src) {
        const audio = new Audio(src)
        audio.volume = 0.7
        void audio.play().catch(() => playOsc('beep'))
        return
      }
    }
    playOsc(prefs.somTipo === 'soft' || prefs.somTipo === 'pop' ? prefs.somTipo : 'beep')
  } catch {
    /* ignore */
  }
}

export async function requestBrowserNotifPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported'
  if (Notification.permission === 'granted') return 'granted'
  if (Notification.permission === 'denied') return 'denied'
  return Notification.requestPermission()
}

export function hasPedidoAlertSound() {
  return Boolean(localStorage.getItem(PEDIDO_SOUND_KEY))
}

export function clearPedidoAlertSound() {
  localStorage.removeItem(PEDIDO_SOUND_KEY)
}

export async function setPedidoAlertSound(file: File): Promise<void> {
  if (!file.type.startsWith('audio/')) throw new Error('Envie um arquivo de áudio (mp3, wav, ogg…)')
  if (file.size > MAX_PEDIDO_SOUND_BYTES) {
    throw new Error('Arquivo grande demais (máx. ~800 KB). Use um trecho curto e alto.')
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = () => reject(new Error('Falha ao ler o arquivo'))
    r.readAsDataURL(file)
  })
  if (!dataUrl.startsWith('data:audio/')) throw new Error('Áudio inválido')
  localStorage.setItem(PEDIDO_SOUND_KEY, dataUrl)
}

function playLoudFallback() {
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  const ctx = new Ctx()
  const now = ctx.currentTime
  const blast = (freq: number, start: number, dur: number) => {
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.type = 'square'
    o.connect(g)
    g.connect(ctx.destination)
    o.frequency.value = freq
    g.gain.setValueAtTime(0.0001, now + start)
    g.gain.exponentialRampToValueAtTime(0.55, now + start + 0.02)
    g.gain.exponentialRampToValueAtTime(0.0001, now + start + dur)
    o.start(now + start)
    o.stop(now + start + dur + 0.02)
  }
  // Três rajadas altas — difícil de ignorar na cozinha
  blast(980, 0, 0.22)
  blast(980, 0.32, 0.22)
  blast(1200, 0.64, 0.28)
  setTimeout(() => {
    void ctx.close()
  }, 1200)
}

/** Alerta alto quando cai pedido novo no kanban. */
export function playPedidoAlert() {
  const prefs = loadUiPrefs()
  if (isDndNow(prefs)) return
  try {
    const src = localStorage.getItem(PEDIDO_SOUND_KEY)
    if (src) {
      const audio = new Audio(src)
      audio.volume = 1
      void audio.play().catch(() => playLoudFallback())
      return
    }
    playLoudFallback()
  } catch {
    /* ignore */
  }
}
