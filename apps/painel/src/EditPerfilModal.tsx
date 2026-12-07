import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { api, getToken, getUser, patchUser, type User } from './api'

const CROP = 280
const OUT = 512

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'))
    reader.readAsDataURL(file)
  })
}

function exportCrop(
  img: HTMLImageElement,
  zoom: number,
  offset: { x: number; y: number },
): string {
  const canvas = document.createElement('canvas')
  canvas.width = OUT
  canvas.height = OUT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas indisponível')
  const scale = Math.max(CROP / img.naturalWidth, CROP / img.naturalHeight) * zoom
  const drawW = img.naturalWidth * scale
  const drawH = img.naturalHeight * scale
  const dx = (CROP - drawW) / 2 + offset.x
  const dy = (CROP - drawH) / 2 + offset.y
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, OUT, OUT)
  ctx.save()
  ctx.beginPath()
  ctx.arc(OUT / 2, OUT / 2, OUT / 2, 0, Math.PI * 2)
  ctx.closePath()
  ctx.clip()
  const s = OUT / CROP
  ctx.drawImage(img, dx * s, dy * s, drawW * s, drawH * s)
  ctx.restore()
  return canvas.toDataURL('image/jpeg', 0.9)
}

function AvatarImg({ user, className }: { user: User | null; className?: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const iniciais = (user?.nome || 'A')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('')

  useEffect(() => {
    let objectUrl = ''
    let cancelled = false
    if (!user?.hasFoto || !user.id) {
      setUrl(null)
      return
    }
    ;(async () => {
      const headers = new Headers()
      const token = getToken()
      if (token) headers.set('Authorization', `Bearer ${token}`)
      const res = await fetch(user.fotoUrl || `/api/usuarios/${user.id}/foto`, {
        headers,
        credentials: 'include',
      })
      if (!res.ok || cancelled) return
      const blob = await res.blob()
      objectUrl = URL.createObjectURL(blob)
      if (!cancelled) setUrl(objectUrl)
    })().catch(() => {})
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [user?.id, user?.hasFoto, user?.fotoUrl])

  if (url) return <img className={className || 'nav-avatar'} src={url} alt="" />
  return <span className={className || 'nav-avatar'}>{iniciais || 'AZ'}</span>
}

export function UserAvatar({
  userId,
  nome,
  fotoUrl,
  hasFoto,
  className,
}: {
  userId?: string | null
  nome?: string | null
  fotoUrl?: string | null
  hasFoto?: boolean
  className?: string
}) {
  const [url, setUrl] = useState<string | null>(null)
  const iniciais = (nome || 'A')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('')

  useEffect(() => {
    let objectUrl = ''
    let cancelled = false
    if (!hasFoto || !userId) {
      setUrl(null)
      return
    }
    ;(async () => {
      const headers = new Headers()
      const token = getToken()
      if (token) headers.set('Authorization', `Bearer ${token}`)
      const res = await fetch(fotoUrl || `/api/usuarios/${userId}/foto`, {
        headers,
        credentials: 'include',
      })
      if (!res.ok || cancelled) return
      const blob = await res.blob()
      objectUrl = URL.createObjectURL(blob)
      if (!cancelled) setUrl(objectUrl)
    })().catch(() => {})
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [userId, hasFoto, fotoUrl])

  if (url) return <img className={className || 'nav-avatar'} src={url} alt="" />
  return <span className={className || 'nav-avatar'}>{iniciais || 'AZ'}</span>
}

export function EditPerfilModal({
  open,
  onClose,
  empresaNome,
}: {
  open: boolean
  onClose: () => void
  empresaNome?: string
}) {
  const user = getUser()
  const inputRef = useRef<HTMLInputElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState('')
  const [ok, setOk] = useState('')
  const [senhaAtual, setSenhaAtual] = useState('')
  const [senhaNova, setSenhaNova] = useState('')
  const [hasFoto, setHasFoto] = useState(Boolean(user?.hasFoto))
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!open) return
    setErro('')
    setOk('')
    setSenhaAtual('')
    setSenhaNova('')
    setSrc(null)
    setZoom(1)
    setOffset({ x: 0, y: 0 })
    setHasFoto(Boolean(getUser()?.hasFoto))
  }, [open])

  if (!open || !user) return null

  async function onPick(files: FileList | null) {
    const file = files?.[0]
    if (!file) return
    setErro('')
    setOk('')
    try {
      const data = await readFileAsDataUrl(file)
      const img = new Image()
      img.onload = () => {
        imgRef.current = img
        setSrc(data)
        setZoom(1)
        setOffset({ x: 0, y: 0 })
      }
      img.src = data
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao ler imagem')
    }
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (!src) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    setOffset({
      x: drag.current.ox + (e.clientX - drag.current.x),
      y: drag.current.oy + (e.clientY - drag.current.y),
    })
  }

  function onPointerUp() {
    drag.current = null
  }

  async function salvarFoto() {
    if (!imgRef.current || !src) return
    setBusy(true)
    setErro('')
    setOk('')
    try {
      const dataBase64 = exportCrop(imgRef.current, zoom, offset)
      const res = await api<{ hasFoto: boolean; fotoUrl: string }>('/api/auth/me/foto', {
        method: 'POST',
        body: JSON.stringify({
          nome: 'perfil.jpg',
          mime: 'image/jpeg',
          dataBase64,
        }),
      })
      patchUser({ hasFoto: true, fotoUrl: res.fotoUrl })
      setHasFoto(true)
      setSrc(null)
      setTick((n) => n + 1)
      setOk('Foto atualizada')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao salvar foto')
    } finally {
      setBusy(false)
    }
  }

  async function removerFoto() {
    setBusy(true)
    setErro('')
    setOk('')
    try {
      await api('/api/auth/me/foto', { method: 'DELETE' })
      patchUser({ hasFoto: false, fotoUrl: null })
      setHasFoto(false)
      setSrc(null)
      setTick((n) => n + 1)
      setOk('Foto removida')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao remover foto')
    } finally {
      setBusy(false)
    }
  }

  async function salvarSenha() {
    setBusy(true)
    setErro('')
    setOk('')
    try {
      await api('/api/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({ senhaAtual, senhaNova }),
      })
      setSenhaAtual('')
      setSenhaNova('')
      setOk('Senha alterada')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao alterar senha')
    } finally {
      setBusy(false)
    }
  }

  const scale = src && imgRef.current
    ? Math.max(CROP / imgRef.current.naturalWidth, CROP / imgRef.current.naturalHeight) * zoom
    : 1
  const drawW = imgRef.current ? imgRef.current.naturalWidth * scale : 0
  const drawH = imgRef.current ? imgRef.current.naturalHeight * scale : 0

  return (
    <div className="popsing-backdrop perfil-backdrop" onClick={onClose} role="presentation">
      <div
        className="popsing perfil-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Editar perfil"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="perfil-modal-head">
          <h3>Editar perfil</h3>
          <button type="button" className="btn-icon-x" onClick={onClose} aria-label="Fechar">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path
                fill="currentColor"
                d="M18.3 5.7a1 1 0 0 0-1.4 0L12 10.6 7.1 5.7a1 1 0 0 0-1.4 1.4l4.9 4.9-4.9 4.9a1 1 0 1 0 1.4 1.4l4.9-4.9 4.9 4.9a1 1 0 0 0 1.4-1.4L13.4 12l4.9-4.9a1 1 0 0 0 0-1.4z"
              />
            </svg>
          </button>
        </div>

        <div className="perfil-foto-block">
          {!src ? (
            <div className="perfil-foto-preview">
              <AvatarImg key={tick} user={{ ...user, hasFoto }} className="nav-avatar perfil-avatar-lg" />
            </div>
          ) : (
            <div
              className="perfil-crop"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <img
                src={src}
                alt=""
                draggable={false}
                style={{
                  width: drawW,
                  height: drawH,
                  transform: `translate(${(CROP - drawW) / 2 + offset.x}px, ${(CROP - drawH) / 2 + offset.y}px)`,
                }}
              />
              <div className="perfil-crop-mask" aria-hidden />
            </div>
          )}
          <div className="perfil-foto-actions">
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => onPick(e.target.files)}
            />
            <button type="button" className="btn secondary" disabled={busy} onClick={() => inputRef.current?.click()}>
              {src || hasFoto ? 'Trocar foto' : 'Escolher foto'}
            </button>
            {src && (
              <>
                <label className="perfil-zoom">
                  Zoom
                  <input
                    type="range"
                    min={1}
                    max={3}
                    step={0.05}
                    value={zoom}
                    onChange={(e) => setZoom(Number(e.target.value))}
                  />
                </label>
                <button type="button" className="btn" disabled={busy} onClick={() => void salvarFoto()}>
                  Aplicar foto
                </button>
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => setSrc(null)}>
                  Cancelar corte
                </button>
              </>
            )}
            {!src && hasFoto && (
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => void removerFoto()}>
                Remover foto
              </button>
            )}
          </div>
        </div>

        <label className="popsing-field">
          Nome
          <input value={user.nome} readOnly />
        </label>
        <label className="popsing-field">
          E-mail
          <input value={user.email} readOnly />
        </label>
        <label className="popsing-field">
          Empresa
          <input value={empresaNome || '—'} readOnly />
        </label>
        <label className="popsing-field">
          Telefone
          <input value="Não disponível" readOnly title="Telefone não pode ser alterado" />
        </label>
        <label className="popsing-field">
          CPF
          <input value="Não disponível" readOnly title="CPF não pode ser alterado" />
        </label>
        <label className="popsing-field">
          Perfil
          <input value={user.perfil} readOnly />
        </label>

        <div className="perfil-senha">
          <strong>Alterar senha</strong>
          <label className="popsing-field">
            Senha atual
            <input
              type="password"
              autoComplete="current-password"
              value={senhaAtual}
              onChange={(e) => setSenhaAtual(e.target.value)}
            />
          </label>
          <label className="popsing-field">
            Nova senha
            <input
              type="password"
              autoComplete="new-password"
              value={senhaNova}
              onChange={(e) => setSenhaNova(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn secondary"
            disabled={busy || !senhaAtual || !senhaNova}
            onClick={() => void salvarSenha()}
          >
            Salvar senha
          </button>
        </div>

        {erro && <p className="erro" style={{ marginTop: '0.75rem' }}>{erro}</p>}
        {ok && <p className="muted" style={{ marginTop: '0.75rem', color: 'var(--brand-dark)' }}>{ok}</p>}
      </div>
    </div>
  )
}

export { AvatarImg }
