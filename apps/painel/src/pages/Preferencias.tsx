import { type ReactNode, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { t } from '../i18n'
import {
  applyUiPrefs,
  clearCustomNotifSound,
  clearPedidoAlertSound,
  hasCustomNotifSound,
  hasPedidoAlertSound,
  isPedidoAlertEnabled,
  loadUiPrefs,
  normalizeUiPrefs,
  playNotifBeep,
  playPedidoAlert,
  prefsForSync,
  requestBrowserNotifPermission,
  saveUiPrefs,
  setCustomNotifSound,
  setPedidoAlertEnabled,
  setPedidoAlertSound,
  SOM_PRESETS,
  WALLPAPERS,
  type ChatWallpaper,
  type SomTipo,
  type UiPrefs,
} from '../ui-prefs'

function PrefRow({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="pref-row">
      <span>
        <strong>{title}</strong>
        {hint ? <small className="muted">{hint}</small> : null}
      </span>
      <div className="pref-row-control">{children}</div>
    </div>
  )
}

function PrefSwitch({
  title,
  hint,
  checked,
  onChange,
}: {
  title: string
  hint?: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <PrefRow title={title} hint={hint}>
      <label className="switch" title={checked ? 'On' : 'Off'}>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span />
      </label>
    </PrefRow>
  )
}

function PrefSeg({ children }: { children: ReactNode }) {
  return (
    <div className="pref-seg" role="group">
      {children}
    </div>
  )
}

function PrefStack({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="pref-stack">
      <div className="pref-stack-head">
        <strong>{title}</strong>
        {hint ? <p className="muted">{hint}</p> : null}
      </div>
      {children}
    </div>
  )
}

const PEDIDO_NOTIF_DEFAULT = '62995227774'

function digitsPhone(raw: string) {
  return raw.replace(/\D/g, '').slice(0, 15)
}

function formatPhoneInput(digits: string) {
  const d = digitsPhone(digits)
  if (d.length <= 2) return d
  if (d.length <= 7) return `${d.slice(0, 2)} ${d.slice(2)}`
  return `${d.slice(0, 2)} ${d.slice(2, 7)}-${d.slice(7)}`
}

export function PreferenciasPage() {
  const [prefs, setPrefs] = useState<UiPrefs>(() => loadUiPrefs())
  const [temCustom, setTemCustom] = useState(() => hasCustomNotifSound())
  const [temSomPedido, setTemSomPedido] = useState(() => hasPedidoAlertSound())
  const [somPedidoOn, setSomPedidoOn] = useState(() => isPedidoAlertEnabled())
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [syncBusy, setSyncBusy] = useState(false)
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  )
  const [pedidoNotifWa, setPedidoNotifWa] = useState(PEDIDO_NOTIF_DEFAULT)
  const [pedidoNotifSaving, setPedidoNotifSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const somPedidoRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    applyUiPrefs(prefs)
  }, [prefs])

  useEffect(() => {
    let alive = true
    api<{ textosJson?: string }>('/api/config')
      .then((c) => {
        if (!alive) return
        try {
          const t = JSON.parse(c.textosJson || '{}') as Record<string, unknown>
          const v = typeof t.pedidoNotifWa === 'string' ? digitsPhone(t.pedidoNotifWa) : ''
          setPedidoNotifWa(v || PEDIDO_NOTIF_DEFAULT)
        } catch {
          setPedidoNotifWa(PEDIDO_NOTIF_DEFAULT)
        }
      })
      .catch(() => {
        /* config pode falhar p/ atendente — mantém default */
      })
    return () => {
      alive = false
    }
  }, [])

  async function salvarPedidoNotifWa() {
    setPedidoNotifSaving(true)
    setErro('')
    try {
      const digits = digitsPhone(pedidoNotifWa) || PEDIDO_NOTIF_DEFAULT
      const fresh = await api<{ textosJson?: string }>('/api/config')
      let base: Record<string, unknown> = {}
      try {
        const p = JSON.parse(fresh.textosJson || '{}') as unknown
        if (p && typeof p === 'object') base = p as Record<string, unknown>
      } catch {
        base = {}
      }
      await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify({
          textosJson: JSON.stringify({ ...base, pedidoNotifWa: digits }),
        }),
      })
      setPedidoNotifWa(digits)
      setMsg('Número de alerta de pedido salvo.')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao salvar número')
    } finally {
      setPedidoNotifSaving(false)
    }
  }

  function patch(partial: Partial<UiPrefs>) {
    const next = normalizeUiPrefs({ ...prefs, ...partial })
    setPrefs(next)
    saveUiPrefs(next)
    setErro('')
    setMsg(t('savedLocal', next.locale))
  }

  async function onPickSound(file: File | null) {
    if (!file) return
    setErro('')
    try {
      await setCustomNotifSound(file)
      setTemCustom(true)
      patch({ somTipo: 'custom', somNotificacao: true })
      playNotifBeep()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao carregar audio')
    }
  }

  async function syncPush() {
    setSyncBusy(true)
    setErro('')
    try {
      await api('/api/auth/me/prefs', {
        method: 'PUT',
        body: JSON.stringify({ prefs: prefsForSync(prefs) }),
      })
      setMsg(t('syncedPush', prefs.locale))
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao sincronizar')
    } finally {
      setSyncBusy(false)
    }
  }

  async function syncPull() {
    setSyncBusy(true)
    setErro('')
    try {
      const res = await api<{ prefs: Partial<UiPrefs> }>('/api/auth/me/prefs')
      const next = normalizeUiPrefs({ ...prefs, ...res.prefs })
      setPrefs(next)
      saveUiPrefs(next)
      setMsg(t('syncedPull', next.locale))
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao baixar')
    } finally {
      setSyncBusy(false)
    }
  }

  return (
    <div className="settings-page">
      <div className="settings-top">
        <div>
          <h2>{t('settingsTitle', prefs.locale)}</h2>
          <p className="muted">{t('settingsSub', prefs.locale)}</p>
        </div>
      </div>

      {msg && (
        <div className="settings-flash">
          <span className="ok">{msg}</span>
        </div>
      )}
      {erro && (
        <div className="settings-flash">
          <span className="danger-text">{erro}</span>
        </div>
      )}

      <section className="settings-card pref-card">
        <header>
          <h3>{t('appearance', prefs.locale)}</h3>
          <p className="muted">{t('appearanceHint', prefs.locale)}</p>
        </header>

        <PrefSwitch
          title={t('darkMode', prefs.locale)}
          hint={t('darkModeHint', prefs.locale)}
          checked={prefs.darkMode}
          onChange={(v) => patch({ darkMode: v })}
        />

        <PrefRow title={t('density', prefs.locale)}>
          <PrefSeg>
            <button
              type="button"
              className={prefs.density === 'compact' ? 'on' : ''}
              onClick={() => patch({ density: 'compact' })}
            >
              {t('densityCompact', prefs.locale)}
            </button>
            <button
              type="button"
              className={prefs.density === 'comfortable' ? 'on' : ''}
              onClick={() => patch({ density: 'comfortable' })}
            >
              {t('densityComfortable', prefs.locale)}
            </button>
          </PrefSeg>
        </PrefRow>

        <PrefRow title={t('fontSize', prefs.locale)}>
          <PrefSeg>
            {([
              ['sm', 'A−'],
              ['md', 'A'],
              ['lg', 'A+'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={prefs.fontScale === id ? 'on' : ''}
                onClick={() => patch({ fontScale: id })}
              >
                {label}
              </button>
            ))}
          </PrefSeg>
        </PrefRow>

        <PrefRow title={t('brandColor', prefs.locale)} hint={t('brandColorHint', prefs.locale)}>
          <div className="pref-color">
            <input
              type="color"
              value={prefs.marcaCor}
              onChange={(e) => patch({ marcaCor: e.target.value })}
              aria-label={t('brandColor', prefs.locale)}
            />
            <code>{prefs.marcaCor}</code>
            <button type="button" className="btn ghost" onClick={() => patch({ marcaCor: '#25d366' })}>
              Reset
            </button>
          </div>
        </PrefRow>

        <PrefRow title={t('language', prefs.locale)}>
          <PrefSeg>
            <button
              type="button"
              className={prefs.locale === 'pt-BR' ? 'on' : ''}
              onClick={() => patch({ locale: 'pt-BR' })}
            >
              pt-BR
            </button>
            <button
              type="button"
              className={prefs.locale === 'en' ? 'on' : ''}
              onClick={() => patch({ locale: 'en' })}
            >
              en
            </button>
          </PrefSeg>
        </PrefRow>

        <PrefStack title={t('atmosphere', prefs.locale)}>
          <div className="pref-wallpaper-grid">
            {WALLPAPERS.map((w) => (
              <button
                key={w.id}
                type="button"
                className={`pref-wallpaper ${prefs.wallpaper === w.id ? 'on' : ''} wall-${w.id}`}
                onClick={() => patch({ wallpaper: w.id as ChatWallpaper })}
              >
                <span className="pref-wallpaper-swatch" aria-hidden />
                <span>
                  <strong>{w.label}</strong>
                  <small>{w.hint}</small>
                </span>
              </button>
            ))}
          </div>
        </PrefStack>
      </section>

      <section className="settings-card pref-card">
        <header>
          <h3>{t('sounds', prefs.locale)}</h3>
        </header>

        <PrefSwitch
          title={t('notifSound', prefs.locale)}
          checked={prefs.somNotificacao}
          onChange={(v) => patch({ somNotificacao: v })}
        />
        <PrefSwitch
          title={t('soundBgOnly', prefs.locale)}
          checked={prefs.somSoBackground}
          onChange={(v) => patch({ somSoBackground: v })}
        />
        <PrefSwitch
          title={t('muteOpenChat', prefs.locale)}
          checked={prefs.silenciarConversaAberta}
          onChange={(v) => patch({ silenciarConversaAberta: v })}
        />
        <PrefSwitch
          title={t('dnd', prefs.locale)}
          hint={t('dndHint', prefs.locale)}
          checked={prefs.dndAtivo}
          onChange={(v) => patch({ dndAtivo: v })}
        />
        {prefs.dndAtivo && (
          <div className="pref-inline-grid">
            <label>
              {prefs.locale === 'en' ? 'From' : 'Inicio'}
              <input
                type="time"
                value={prefs.dndInicio}
                onChange={(e) => patch({ dndInicio: e.target.value })}
              />
            </label>
            <label>
              {prefs.locale === 'en' ? 'To' : 'Fim'}
              <input
                type="time"
                value={prefs.dndFim}
                onChange={(e) => patch({ dndFim: e.target.value })}
              />
            </label>
          </div>
        )}

        <PrefStack title={prefs.locale === 'en' ? 'Choose sound' : 'Escolher som'}>
          <div className="pref-wallpaper-grid">
            {SOM_PRESETS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`pref-wallpaper ${prefs.somTipo === s.id ? 'on' : ''}`}
                disabled={!prefs.somNotificacao}
                onClick={() => {
                  patch({ somTipo: s.id })
                  setTimeout(() => playNotifBeep(), 0)
                }}
              >
                <span className="pref-sound-ico" aria-hidden>
                  ♪
                </span>
                <span>
                  <strong>{s.label}</strong>
                  <small>{s.hint}</small>
                </span>
              </button>
            ))}
            <button
              type="button"
              className={`pref-wallpaper ${prefs.somTipo === 'custom' ? 'on' : ''}`}
              disabled={!prefs.somNotificacao || !temCustom}
              onClick={() => {
                if (!temCustom) return
                patch({ somTipo: 'custom' })
                setTimeout(() => playNotifBeep(), 0)
              }}
            >
              <span className="pref-sound-ico" aria-hidden>
                ♫
              </span>
              <span>
                <strong>{prefs.locale === 'en' ? 'My file' : 'Meu arquivo'}</strong>
                <small>{temCustom ? 'OK' : '—'}</small>
              </span>
            </button>
          </div>
          <div className="pref-actions">
            <input
              ref={fileRef}
              type="file"
              accept="audio/*,.mp3,.wav,.ogg,.m4a"
              hidden
              onChange={(e) => {
                void onPickSound(e.target.files?.[0] || null)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className="btn secondary"
              disabled={!prefs.somNotificacao}
              onClick={() => fileRef.current?.click()}
            >
              {prefs.locale === 'en' ? 'Upload audio…' : 'Carregar audio…'}
            </button>
            <button
              type="button"
              className="btn secondary"
              disabled={!prefs.somNotificacao}
              onClick={() => playNotifBeep()}
            >
              {prefs.locale === 'en' ? 'Test sound' : 'Testar som'}
            </button>
            {temCustom && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  clearCustomNotifSound()
                  setTemCustom(false)
                  patch({ somTipo: prefs.somTipo === 'custom' ? 'beep' : (prefs.somTipo as SomTipo) })
                }}
              >
                {prefs.locale === 'en' ? 'Remove file' : 'Remover arquivo'}
              </button>
            )}
          </div>
        </PrefStack>
      </section>

      <section className="settings-card pref-card">
        <header>
          <h3>Alerta de pedido novo</h3>
          <p className="muted">
            Toca bem alto quando um pedido cai na coluna Novo. Independente do som da Inbox.
          </p>
        </header>
        <PrefStack
          title="WhatsApp do dono (Don Salerno)"
          hint="Quando cair um pedido, a loja manda “Caiu um pedido!” neste número. Só vale para Don Salerno."
        >
          <label>
            Número com DDD
            <input
              inputMode="tel"
              autoComplete="tel"
              placeholder="62 99522-7774"
              value={formatPhoneInput(pedidoNotifWa)}
              onChange={(e) => setPedidoNotifWa(digitsPhone(e.target.value))}
            />
          </label>
          <div className="pref-actions">
            <button
              type="button"
              className="btn"
              disabled={pedidoNotifSaving || digitsPhone(pedidoNotifWa).length < 10}
              onClick={() => void salvarPedidoNotifWa()}
            >
              {pedidoNotifSaving ? 'Salvando…' : 'Salvar número'}
            </button>
          </div>
        </PrefStack>
        <PrefSwitch
          title="Som de pedido novo"
          hint="Também disponível no topbar de Pedidos."
          checked={somPedidoOn}
          onChange={(v) => {
            setPedidoAlertEnabled(v)
            setSomPedidoOn(v)
            setMsg(v ? 'Som de pedido ligado.' : 'Som de pedido desligado.')
          }}
        />
        <div className="pref-actions">
          <input
            ref={somPedidoRef}
            type="file"
            accept="audio/*,.mp3,.wav,.ogg,.m4a"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0] || null
              e.target.value = ''
              if (!file) return
              setErro('')
              void setPedidoAlertSound(file)
                .then(async () => {
                  setTemSomPedido(true)
                  setPedidoAlertEnabled(true)
                  setSomPedidoOn(true)
                  setMsg('Áudio de pedido salvo — tocando…')
                  await playPedidoAlert({ force: true })
                  setMsg('Áudio de pedido salvo e testado.')
                })
                .catch((err) => {
                  setErro(err instanceof Error ? err.message : 'Falha no áudio')
                })
            }}
          />
          <button type="button" className="btn secondary" onClick={() => somPedidoRef.current?.click()}>
            {temSomPedido ? 'Trocar áudio…' : 'Enviar áudio…'}
          </button>
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              setErro('')
              void playPedidoAlert({ force: true }).catch((err) => {
                setErro(err instanceof Error ? err.message : 'Falha ao testar')
              })
            }}
          >
            Testar som
          </button>
          {temSomPedido && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                clearPedidoAlertSound()
                setTemSomPedido(false)
                setMsg('Áudio de pedido removido — volta o alerta padrão.')
              }}
            >
              Remover áudio
            </button>
          )}
        </div>
        <p className="muted" style={{ marginTop: '0.55rem', fontSize: '0.8rem' }}>
          {temSomPedido
            ? 'Usando áudio personalizado (salvo neste navegador).'
            : 'Sem arquivo: usa o alerta padrão (3 bipes altos).'}{' '}
          Formatos: mp3, wav, ogg, m4a · máx. ~800 KB. Não toca se “Não perturbe” estiver ativo.
        </p>
      </section>

      <section className="settings-card pref-card">
        <header>
          <h3>{t('browserNotif', prefs.locale)}</h3>
          <p className="muted">{t('browserNotifHint', prefs.locale)}</p>
        </header>
        <PrefSwitch
          title={t('browserNotif', prefs.locale)}
          hint={`${prefs.locale === 'en' ? 'Permission' : 'Permissao'}: ${notifPerm}`}
          checked={prefs.browserNotif}
          onChange={(v) => patch({ browserNotif: v })}
        />
        <div className="pref-actions">
          <button
            type="button"
            className="btn secondary"
            onClick={async () => {
              const p = await requestBrowserNotifPermission()
              setNotifPerm(p)
              if (p === 'granted') {
                patch({ browserNotif: true })
                playNotifBeep({ title: 'AtendeZap', body: 'Maria Silva: Oi, tudo bem?' })
              }
            }}
          >
            {t('requestPermission', prefs.locale)}
          </button>
        </div>
      </section>

      <section className="settings-card pref-card">
        <header>
          <h3>{t('keyboard', prefs.locale)}</h3>
        </header>
        <PrefSwitch
          title={t('enterSend', prefs.locale)}
          checked={prefs.enterEnvia}
          onChange={(v) => patch({ enterEnvia: v })}
        />
        <PrefSwitch
          title={t('shortcuts', prefs.locale)}
          checked={prefs.atalhosTeclado}
          onChange={(v) => patch({ atalhosTeclado: v })}
        />
      </section>

      <section className="settings-card pref-card">
        <header>
          <h3>{t('media', prefs.locale)}</h3>
        </header>
        <PrefSwitch
          title={t('audioAutoplay', prefs.locale)}
          checked={prefs.audioAutoplay}
          onChange={(v) => patch({ audioAutoplay: v })}
        />
        <PrefSwitch
          title={t('thumbHigh', prefs.locale)}
          checked={prefs.thumbAlta}
          onChange={(v) => patch({ thumbAlta: v })}
        />
      </section>

      <section className="settings-card pref-card">
        <header>
          <h3>{t('inbox', prefs.locale)}</h3>
        </header>
        <PrefRow title={t('inboxTab', prefs.locale)}>
          <select
            className="pref-select"
            value={prefs.inboxAba}
            onChange={(e) => patch({ inboxAba: e.target.value as UiPrefs['inboxAba'] })}
          >
            <option value="conversas">Conversas</option>
            <option value="atualizacoes">Atualizacoes</option>
            <option value="comunidades">Comunidades / Grupos</option>
          </select>
        </PrefRow>
        <PrefRow title={t('inboxFilter', prefs.locale)}>
          <select
            className="pref-select"
            value={prefs.inboxFiltro}
            onChange={(e) => patch({ inboxFiltro: e.target.value as UiPrefs['inboxFiltro'] })}
          >
            <option value="todos">Todos</option>
            <option value="humano">Humano</option>
            <option value="bot">Bot</option>
            <option value="naoLidas">Nao lidas</option>
          </select>
        </PrefRow>
      </section>

      <section className="settings-card pref-card">
        <header>
          <h3>{t('confirms', prefs.locale)}</h3>
        </header>
        <PrefSwitch
          title={t('confirmClose', prefs.locale)}
          checked={prefs.confirmEncerrar}
          onChange={(v) => patch({ confirmEncerrar: v })}
        />
        <PrefSwitch
          title={t('confirmClear', prefs.locale)}
          checked={prefs.confirmLimpar}
          onChange={(v) => patch({ confirmLimpar: v })}
        />
      </section>

      <section className="settings-card pref-card pref-card-last">
        <header>
          <h3>{t('sync', prefs.locale)}</h3>
          <p className="muted">{t('syncHint', prefs.locale)}</p>
        </header>
        <div className="pref-actions">
          <button type="button" className="btn" disabled={syncBusy} onClick={() => void syncPush()}>
            {t('syncPush', prefs.locale)}
          </button>
          <button
            type="button"
            className="btn secondary"
            disabled={syncBusy}
            onClick={() => void syncPull()}
          >
            {t('syncPull', prefs.locale)}
          </button>
        </div>
      </section>
    </div>
  )
}
