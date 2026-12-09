import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { t } from '../i18n'
import {
  applyUiPrefs,
  clearCustomNotifSound,
  hasCustomNotifSound,
  loadUiPrefs,
  normalizeUiPrefs,
  playNotifBeep,
  prefsForSync,
  requestBrowserNotifPermission,
  saveUiPrefs,
  setCustomNotifSound,
  SOM_PRESETS,
  WALLPAPERS,
  type ChatWallpaper,
  type SomTipo,
  type UiPrefs,
} from '../ui-prefs'

function RowSwitch({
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
    <label className="pref-row">
      <span>
        <strong>{title}</strong>
        {hint ? <small className="muted">{hint}</small> : null}
      </span>
      <label className="switch" title={checked ? 'On' : 'Off'}>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span />
      </label>
    </label>
  )
}

export function PreferenciasPage() {
  const [prefs, setPrefs] = useState<UiPrefs>(() => loadUiPrefs())
  const [temCustom, setTemCustom] = useState(() => hasCustomNotifSound())
  const [msg, setMsg] = useState('')
  const [erro, setErro] = useState('')
  const [syncBusy, setSyncBusy] = useState(false)
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  )
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    applyUiPrefs(prefs)
  }, [prefs])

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

      <section className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }}>
        <header>
          <h3>{t('appearance', prefs.locale)}</h3>
          <p className="muted">{t('appearanceHint', prefs.locale)}</p>
        </header>

        <RowSwitch
          title={t('darkMode', prefs.locale)}
          hint={t('darkModeHint', prefs.locale)}
          checked={prefs.darkMode}
          onChange={(v) => patch({ darkMode: v })}
        />

        <div className="pref-block">
          <strong>{t('density', prefs.locale)}</strong>
          <div className="pref-seg" role="group">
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
          </div>
        </div>

        <div className="pref-block">
          <strong>{t('fontSize', prefs.locale)}</strong>
          <div className="pref-seg" role="group">
            {([
              ['sm', 'A-'],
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
          </div>
        </div>

        <div className="pref-block">
          <strong>{t('brandColor', prefs.locale)}</strong>
          <p className="muted" style={{ margin: '0.2rem 0 0.55rem', fontSize: '0.85rem' }}>
            {t('brandColorHint', prefs.locale)}
          </p>
          <div className="row" style={{ gap: '0.65rem', alignItems: 'center' }}>
            <input
              type="color"
              value={prefs.marcaCor}
              onChange={(e) => patch({ marcaCor: e.target.value })}
              aria-label={t('brandColor', prefs.locale)}
              style={{ width: 48, height: 36, padding: 0, border: '1px solid var(--line)' }}
            />
            <code>{prefs.marcaCor}</code>
            <button
              type="button"
              className="btn ghost"
              onClick={() => patch({ marcaCor: '#25d366' })}
            >
              Reset
            </button>
          </div>
        </div>

        <div className="pref-block">
          <strong>{t('atmosphere', prefs.locale)}</strong>
          <div className="pref-wallpaper-grid" style={{ marginTop: '0.55rem' }}>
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
        </div>

        <div className="pref-block">
          <strong>{t('language', prefs.locale)}</strong>
          <div className="pref-seg" role="group" style={{ marginTop: '0.45rem' }}>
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
          </div>
        </div>
      </section>

      <section className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }}>
        <header>
          <h3>{t('sounds', prefs.locale)}</h3>
        </header>

        <RowSwitch
          title={t('notifSound', prefs.locale)}
          checked={prefs.somNotificacao}
          onChange={(v) => patch({ somNotificacao: v })}
        />
        <RowSwitch
          title={t('soundBgOnly', prefs.locale)}
          checked={prefs.somSoBackground}
          onChange={(v) => patch({ somSoBackground: v })}
        />
        <RowSwitch
          title={t('muteOpenChat', prefs.locale)}
          checked={prefs.silenciarConversaAberta}
          onChange={(v) => patch({ silenciarConversaAberta: v })}
        />

        <div className="pref-block">
          <RowSwitch
            title={t('dnd', prefs.locale)}
            hint={t('dndHint', prefs.locale)}
            checked={prefs.dndAtivo}
            onChange={(v) => patch({ dndAtivo: v })}
          />
          {prefs.dndAtivo && (
            <div className="camp-loc-grid" style={{ marginTop: '0.35rem' }}>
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
        </div>

        <div className="pref-block">
          <strong>{prefs.locale === 'en' ? 'Choose sound' : 'Escolher som'}</strong>
          <div className="pref-wallpaper-grid" style={{ marginTop: '0.55rem' }}>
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
          <div className="row" style={{ marginTop: '0.85rem', gap: '0.5rem', flexWrap: 'wrap' }}>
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
        </div>
      </section>

      <section className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }}>
        <header>
          <h3>{t('browserNotif', prefs.locale)}</h3>
          <p className="muted">{t('browserNotifHint', prefs.locale)}</p>
        </header>
        <RowSwitch
          title={t('browserNotif', prefs.locale)}
          hint={`${prefs.locale === 'en' ? 'Permission' : 'Permissao'}: ${notifPerm}`}
          checked={prefs.browserNotif}
          onChange={(v) => patch({ browserNotif: v })}
        />
        <div className="row" style={{ gap: '0.5rem', marginTop: '0.35rem' }}>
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

      <section className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }}>
        <header>
          <h3>{t('keyboard', prefs.locale)}</h3>
        </header>
        <RowSwitch
          title={t('enterSend', prefs.locale)}
          checked={prefs.enterEnvia}
          onChange={(v) => patch({ enterEnvia: v })}
        />
        <RowSwitch
          title={t('shortcuts', prefs.locale)}
          checked={prefs.atalhosTeclado}
          onChange={(v) => patch({ atalhosTeclado: v })}
        />
      </section>

      <section className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }}>
        <header>
          <h3>{t('media', prefs.locale)}</h3>
        </header>
        <RowSwitch
          title={t('audioAutoplay', prefs.locale)}
          checked={prefs.audioAutoplay}
          onChange={(v) => patch({ audioAutoplay: v })}
        />
        <RowSwitch
          title={t('thumbHigh', prefs.locale)}
          checked={prefs.thumbAlta}
          onChange={(v) => patch({ thumbAlta: v })}
        />
      </section>

      <section className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }}>
        <header>
          <h3>{t('inbox', prefs.locale)}</h3>
        </header>
        <div className="pref-block">
          <strong>{t('inboxTab', prefs.locale)}</strong>
          <select
            value={prefs.inboxAba}
            onChange={(e) =>
              patch({ inboxAba: e.target.value as UiPrefs['inboxAba'] })
            }
            style={{ marginTop: '0.35rem' }}
          >
            <option value="conversas">Conversas</option>
            <option value="atualizacoes">Atualizacoes</option>
            <option value="comunidades">Comunidades / Grupos</option>
          </select>
        </div>
        <div className="pref-block">
          <strong>{t('inboxFilter', prefs.locale)}</strong>
          <select
            value={prefs.inboxFiltro}
            onChange={(e) =>
              patch({ inboxFiltro: e.target.value as UiPrefs['inboxFiltro'] })
            }
            style={{ marginTop: '0.35rem' }}
          >
            <option value="todos">Todos</option>
            <option value="humano">Humano</option>
            <option value="bot">Bot</option>
            <option value="naoLidas">Nao lidas</option>
          </select>
        </div>
      </section>

      <section className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }}>
        <header>
          <h3>{t('confirms', prefs.locale)}</h3>
        </header>
        <RowSwitch
          title={t('confirmClose', prefs.locale)}
          checked={prefs.confirmEncerrar}
          onChange={(v) => patch({ confirmEncerrar: v })}
        />
        <RowSwitch
          title={t('confirmClear', prefs.locale)}
          checked={prefs.confirmLimpar}
          onChange={(v) => patch({ confirmLimpar: v })}
        />
        <RowSwitch
          title={t('confirmTransfer', prefs.locale)}
          checked={prefs.confirmTransferir}
          onChange={(v) => patch({ confirmTransferir: v })}
        />
      </section>

      <section className="settings-card" style={{ margin: '0 1.35rem 1.25rem' }}>
        <header>
          <h3>{t('sync', prefs.locale)}</h3>
          <p className="muted">{t('syncHint', prefs.locale)}</p>
        </header>
        <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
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
