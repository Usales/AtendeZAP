import { useEffect, useMemo, useState, type DragEvent, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, authFetchHeaders, getEmpresaId, getUser } from '../api'
import {
  MSG_ENCERRAR_DEFAULT,
  parseMsgEncerrar,
  parseStatusMsgs,
  parseTextos,
  STATUS_FIELDS,
  STATUS_MSG_DEFAULT,
  type StatusMsgs,
} from './Config'
import { AtalhosPanel } from './AtalhosPanel'

type BlocoAnexo = {
  id: string
  tipo: 'image' | 'video' | 'audio' | 'document'
  nome: string
  mime: string
  file: string
}

type Bloco = {
  id: string
  fase: string
  chave: string
  tipo: string
  payloadJson: string
  ativo: boolean
  ordem: number
}

type AutomacaoItem = {
  id: string
  titulo: string
  ativo: boolean
  ordem: number
  fluxoJson: string
}

const FASES = [
  { id: 'inicio', label: 'Início', hint: 'Saudação e resposta quando o cliente manda mídia' },
  { id: 'intermediacao', label: 'Handoff', hint: 'Quando passa para um atendente humano' },
  { id: 'opcoes', label: 'Menus', hint: 'Opções e menus que o cliente escolhe' },
  { id: 'finalizacao', label: 'Pedido', hint: 'Confirmação automática ao fechar o pedido no bot' },
] as const

const STATUS_TAB = {
  id: 'status_pedido',
  label: 'Status Pedido',
  hint: 'Msgs enviadas no WhatsApp ao mover o card no kanban (recebido → finalização). Prefixo automático: Pedido #N:',
} as const

const ENCERRAR_TAB = {
  id: 'encerramento',
  label: 'Encerramento',
  hint: 'Msgs ao Encerrar/Devolver na Inbox e quando a loja está fora do horário comercial.',
} as const

const MSG_FORA_HORA_DEFAULT =
  'Estamos fora do horário agora. Assim que abrirmos, retornamos! Digite *menu*.'

const AUTO_TAB = {
  id: 'automacoes',
  label: 'Automações',
  hint: 'Regras e fluxos nomeados que você monta para a empresa.',
} as const

const ATALHOS_TAB = {
  id: 'atalhos',
  label: 'Atalhos',
  hint: 'Respostas rápidas da barra na Inbox (chips Encerrar, Saudação curta, Aguarde…).',
} as const

type AbaFluxo =
  | (typeof FASES)[number]['id']
  | typeof STATUS_TAB.id
  | typeof ENCERRAR_TAB.id
  | typeof AUTO_TAB.id
  | typeof ATALHOS_TAB.id

function IconRobo({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a2 2 0 0 1 2 2v1h3a3 3 0 0 1 3 3v2h1a1 1 0 1 1 0 2h-1v2a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-2H3a1 1 0 1 1 0-2h1V8a3 3 0 0 1 3-3h3V4a2 2 0 0 1 2-2zm-3 8a1.25 1.25 0 1 0 0 2.5A1.25 1.25 0 0 0 9 10zm6 0a1.25 1.25 0 1 0 0 2.5A1.25 1.25 0 0 0 15 10zm-6.5 5h7a.75.75 0 0 1 0 1.5h-7a.75.75 0 0 1 0-1.5z"
      />
    </svg>
  )
}

const CHAVE_LABEL: Record<string, string> = {
  saudacao: 'Saudação',
  resposta_midia: 'Resposta a mídia',
  aviso_humano: 'Aviso ao passar para humano',
  menu_principal: 'Menu principal',
  pedido_recebido: 'Pedido recebido',
}

const TIPO_LABEL: Record<string, string> = {
  text: 'Texto',
  list: 'Lista',
  button: 'Botões',
  location: 'Localização',
}

function labelChave(chave: string) {
  return CHAVE_LABEL[chave] || chave.replace(/_/g, ' ')
}

function extractBody(payloadJson: string): string {
  try {
    const p = JSON.parse(payloadJson) as {
      text?: { body?: string }
      interactive?: { body?: { text?: string }; action?: { buttons?: { reply?: { title?: string } }[]; sections?: { rows?: { title?: string }[] }[] } }
    }
    return p.text?.body || p.interactive?.body?.text || ''
  } catch {
    return ''
  }
}

function extractChoices(payloadJson: string): string[] {
  try {
    const p = JSON.parse(payloadJson) as {
      interactive?: {
        action?: {
          buttons?: { reply?: { title?: string } }[]
          sections?: { rows?: { title?: string }[] }[]
        }
      }
    }
    const buttons = p.interactive?.action?.buttons?.map((b) => b.reply?.title || '').filter(Boolean) || []
    const rows =
      p.interactive?.action?.sections?.flatMap((s) => s.rows?.map((r) => r.title || '') || []) || []
    return [...buttons, ...rows].filter(Boolean) as string[]
  } catch {
    return []
  }
}

function extractAnexos(payloadJson: string): BlocoAnexo[] {
  try {
    const p = JSON.parse(payloadJson) as { anexos?: BlocoAnexo[] }
    return Array.isArray(p.anexos) ? p.anexos : []
  } catch {
    return []
  }
}

function patchBody(payloadJson: string, body: string): string {
  try {
    const p = JSON.parse(payloadJson) as Record<string, unknown>
    if (p.type === 'text' && p.text && typeof p.text === 'object') {
      ;(p.text as { body: string }).body = body
      return JSON.stringify(p)
    }
    if (p.type === 'interactive' && p.interactive && typeof p.interactive === 'object') {
      const i = p.interactive as { body?: { text?: string } }
      i.body = { ...(i.body ?? {}), text: body }
      return JSON.stringify(p)
    }
  } catch {
    /* fallthrough */
  }
  const anexos = extractAnexos(payloadJson)
  return JSON.stringify({ type: 'text', text: { body }, anexos })
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'))
    reader.readAsDataURL(file)
  })
}

function AnexoThumb({ blocoId, anexo }: { blocoId: string; anexo: BlocoAnexo }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let objectUrl = ''
    let cancelled = false
    ;(async () => {
      const res = await fetch(`/api/blocos/${blocoId}/anexos/${anexo.id}/file`, {
        headers: authFetchHeaders(),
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
  }, [blocoId, anexo.id])
  if (!url) return <span className="badge">{anexo.tipo}</span>
  return <img src={url} alt={anexo.nome} className="anexo-thumb" />
}

export function AutomacaoPage() {
  const nav = useNavigate()
  const [blocos, setBlocos] = useState<Bloco[]>([])
  const [automacoes, setAutomacoes] = useState<AutomacaoItem[]>([])
  const [faseAtiva, setFaseAtiva] = useState<AbaFluxo>('inicio')
  const [statusMsgs, setStatusMsgs] = useState<StatusMsgs>(STATUS_MSG_DEFAULT)
  const [statusSaving, setStatusSaving] = useState(false)
  const [statusOpenKey, setStatusOpenKey] = useState<string | null>(null)
  const [msgEncerrar, setMsgEncerrar] = useState(MSG_ENCERRAR_DEFAULT)
  const [encerrarSaving, setEncerrarSaving] = useState(false)
  const [msgForaHora, setMsgForaHora] = useState(MSG_FORA_HORA_DEFAULT)
  const [foraHoraSaving, setForaHoraSaving] = useState(false)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [newTitulo, setNewTitulo] = useState('')
  const [newBody, setNewBody] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [showNewAuto, setShowNewAuto] = useState(false)
  const [newAutoTitulo, setNewAutoTitulo] = useState('')
  const [newAutoAtivo, setNewAutoAtivo] = useState(true)
  const [editAutoId, setEditAutoId] = useState<string | null>(null)
  const [empresasFonte, setEmpresasFonte] = useState<{ id: string; nome: string }[]>([])
  const [fonteEmpresaId, setFonteEmpresaId] = useState('')
  const [fonteAutos, setFonteAutos] = useState<{ id: string; titulo: string; ativo: boolean }[]>([])
  const [fonteAutoId, setFonteAutoId] = useState('')
  const [atalhosCount, setAtalhosCount] = useState(0)
  const isSuper = getUser()?.perfil === 'super_admin'
  const isStatusTab = faseAtiva === STATUS_TAB.id
  const isEncerrarTab = faseAtiva === ENCERRAR_TAB.id
  const isAutoTab = faseAtiva === AUTO_TAB.id
  const isAtalhosTab = faseAtiva === ATALHOS_TAB.id
  const isBlocoTab = !isStatusTab && !isEncerrarTab && !isAutoTab && !isAtalhosTab

  async function load() {
    const [b, a, cfg, at] = await Promise.all([
      api<Bloco[]>('/api/blocos'),
      api<AutomacaoItem[]>('/api/automacoes'),
      api<{ textosJson?: string; msgForaHora?: string | null }>('/api/config'),
      api<{ id: string }[]>('/api/atalhos').catch(() => [] as { id: string }[]),
    ])
    setBlocos(b)
    setAutomacoes(a)
    setStatusMsgs(parseStatusMsgs(cfg.textosJson))
    setMsgEncerrar(parseMsgEncerrar(cfg.textosJson))
    setMsgForaHora((cfg.msgForaHora || '').trim() || MSG_FORA_HORA_DEFAULT)
    setAtalhosCount(at.length)
  }

  useEffect(() => {
    setLoading(true)
    load()
      .catch((e) => setErro(e.message))
      .finally(() => setLoading(false))
  }, [])

  async function saveStatusMsgs(next: StatusMsgs) {
    setStatusSaving(true)
    setErro('')
    setMsg('')
    try {
      const fresh = await api<{ textosJson?: string }>('/api/config')
      const base = parseTextos(fresh.textosJson)
      const cleaned: StatusMsgs = { ...STATUS_MSG_DEFAULT }
      for (const { key } of STATUS_FIELDS) {
        const v = next[key].trim()
        cleaned[key] = (v || STATUS_MSG_DEFAULT[key]).slice(0, 500)
      }
      await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify({ textosJson: JSON.stringify({ ...base, pedidoStatusMsgs: cleaned }) }),
      })
      setStatusMsgs(cleaned)
      setMsg('Mensagem de status salva.')
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao salvar mensagens de status')
      throw err
    } finally {
      setStatusSaving(false)
    }
  }

  async function restoreStatusDefaults() {
    await saveStatusMsgs({ ...STATUS_MSG_DEFAULT })
    setMsg('Mensagens de status restauradas ao padrão.')
  }

  async function saveMsgEncerrar(text: string) {
    setEncerrarSaving(true)
    setErro('')
    setMsg('')
    try {
      const fresh = await api<{ textosJson?: string }>('/api/config')
      const base = parseTextos(fresh.textosJson)
      const cleaned = (text.trim() || MSG_ENCERRAR_DEFAULT).slice(0, 500)
      await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify({
          textosJson: JSON.stringify({ ...base, msgEncerrarAtendimento: cleaned }),
        }),
      })
      setMsgEncerrar(cleaned)
      setMsg('Mensagem de encerramento salva.')
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao salvar encerramento')
      throw err
    } finally {
      setEncerrarSaving(false)
    }
  }

  async function saveMsgForaHora(text: string) {
    setForaHoraSaving(true)
    setErro('')
    setMsg('')
    try {
      const cleaned = text.trim().slice(0, 500)
      await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify({ msgForaHora: cleaned }),
      })
      setMsgForaHora(cleaned || MSG_FORA_HORA_DEFAULT)
      setMsg(cleaned ? 'Mensagem fora de horário salva.' : 'Fora de horário: sem envio automático.')
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao salvar fora de horário')
      throw err
    } finally {
      setForaHoraSaving(false)
    }
  }

  useEffect(() => {
    if (!isSuper || !showNewAuto) return
    const atual = getEmpresaId() || ''
    api<{ id: string; nome: string }[]>('/api/empresas')
      .then((list) => {
        const outras = list.filter((e) => e.id !== atual)
        setEmpresasFonte(outras)
        if (!outras.some((e) => e.id === fonteEmpresaId)) {
          setFonteEmpresaId(outras[0]?.id || '')
          setFonteAutoId('')
        }
      })
      .catch(() => setEmpresasFonte([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- só ao abrir form / perfil
  }, [isSuper, showNewAuto])

  useEffect(() => {
    if (!isSuper || !fonteEmpresaId) {
      setFonteAutos([])
      setFonteAutoId('')
      return
    }
    let cancelled = false
    api<{ id: string; titulo: string; ativo: boolean }[]>(`/api/empresas/${fonteEmpresaId}/automacoes`)
      .then((list) => {
        if (cancelled) return
        setFonteAutos(list)
        setFonteAutoId((prev) => (list.some((a) => a.id === prev) ? prev : list[0]?.id || ''))
      })
      .catch(() => {
        if (!cancelled) {
          setFonteAutos([])
          setFonteAutoId('')
        }
      })
    return () => {
      cancelled = true
    }
  }, [isSuper, fonteEmpresaId])

  async function save(bloco: Bloco, body: string) {
    setMsg('')
    setErro('')
    try {
      await api(`/api/blocos/${bloco.id}`, {
        method: 'PUT',
        body: JSON.stringify({ payloadJson: patchBody(bloco.payloadJson, body) }),
      })
      setMsg(`${labelChave(bloco.chave)} salvo.`)
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  async function instalarPadrao() {
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      const res = await api<{ created: number; blocos: Bloco[] }>('/api/blocos/instalar-padrao', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setBlocos(res.blocos)
      setMsg(
        res.created > 0
          ? `${res.created} fluxo(s) padrão instalado(s).`
          : 'Fluxos padrão já estavam instalados.',
      )
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function criarBloco(e: FormEvent) {
    e.preventDefault()
    if (!isBlocoTab) return
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      const created = await api<Bloco>('/api/blocos', {
        method: 'POST',
        body: JSON.stringify({
          fase: faseAtiva,
          titulo: newTitulo.trim(),
          body: newBody.trim() || '…',
          tipo: 'text',
        }),
      })
      setShowNew(false)
      setNewTitulo('')
      setNewBody('')
      setMsg(`Bloco “${labelChave(created.chave)}” criado.`)
      await load()
      setOpenId(created.id)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function toggleAtivo(bloco: Bloco) {
    setErro('')
    try {
      await api(`/api/blocos/${bloco.id}`, {
        method: 'PUT',
        body: JSON.stringify({ ativo: !bloco.ativo }),
      })
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  async function deleteBloco(bloco: Bloco) {
    if (!window.confirm(`Excluir o bloco “${labelChave(bloco.chave)}”?`)) return
    setErro('')
    try {
      await api(`/api/blocos/${bloco.id}`, { method: 'DELETE' })
      if (openId === bloco.id) setOpenId(null)
      setMsg('Bloco excluído.')
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  async function criarAutomacao(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      const created = await api<AutomacaoItem>('/api/automacoes', {
        method: 'POST',
        body: JSON.stringify({
          titulo: newAutoTitulo.trim(),
          ativo: newAutoAtivo,
        }),
      })
      setShowNewAuto(false)
      setNewAutoTitulo('')
      setNewAutoAtivo(true)
      setMsg(`Automação “${created.titulo}” criada.`)
      await load()
      setEditAutoId(created.id)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function salvarAutomacao(item: AutomacaoItem, patch: Partial<AutomacaoItem>) {
    setErro('')
    try {
      await api(`/api/automacoes/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      })
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  async function deleteAutomacao(item: AutomacaoItem) {
    if (!window.confirm(`Excluir a automação “${item.titulo}”?`)) return
    setErro('')
    try {
      await api(`/api/automacoes/${item.id}`, { method: 'DELETE' })
      if (editAutoId === item.id) setEditAutoId(null)
      setMsg('Automação excluída.')
      await load()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    }
  }

  const podeClonar = (() => {
    const p = getUser()?.perfil
    return p === 'super_admin' || p === 'dono'
  })()

  async function clonarAutomacao(item: AutomacaoItem) {
    if (!podeClonar) return
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      const created = await api<AutomacaoItem>(`/api/automacoes/${item.id}/clonar`, {
        method: 'POST',
        body: '{}',
      })
      setMsg(`Automação “${created.titulo}” clonada (pausada).`)
      await load()
      setEditAutoId(created.id)
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  async function clonarDeCliente() {
    if (!isSuper || !fonteEmpresaId || !fonteAutoId) return
    setBusy(true)
    setErro('')
    setMsg('')
    try {
      const created = await api<AutomacaoItem>('/api/automacoes/clonar-de', {
        method: 'POST',
        body: JSON.stringify({
          fonteEmpresaId,
          fonteAutomacaoId: fonteAutoId,
          titulo: newAutoTitulo.trim() || undefined,
          ativo: newAutoAtivo,
        }),
      })
      setShowNewAuto(false)
      setNewAutoTitulo('')
      setNewAutoAtivo(true)
      setMsg(`Automação “${created.titulo}” clonada do cliente.`)
      await load()
      setEditAutoId(created.id)
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro')
    } finally {
      setBusy(false)
    }
  }

  const porFase = useMemo(() => {
    const map = new Map<string, Bloco[]>()
    for (const f of FASES) map.set(f.id, [])
    for (const b of blocos) {
      const list = map.get(b.fase) ?? []
      list.push(b)
      map.set(b.fase, list)
    }
    return map
  }, [blocos])

  const items = porFase.get(faseAtiva) ?? []
  const totalBlocos = blocos.length

  if (loading) {
    return (
      <div className="settings-page">
        <div className="settings-skel">
          <div className="skel line w40" style={{ height: 28 }} />
          <div className="skel" style={{ height: 280, marginTop: 16 }} />
        </div>
      </div>
    )
  }

  return (
    <div className="settings-page auto-page">
      <div className="settings-top">
        <div>
          <h2>{isAutoTab ? 'Automações' : isAtalhosTab ? 'Atalhos' : 'Fluxos do bot'}</h2>
          <p className="muted">
            {isAutoTab
              ? AUTO_TAB.hint
              : isAtalhosTab
                ? ATALHOS_TAB.hint
                : 'Mensagens e anexos que o WhatsApp envia em cada etapa do atendimento.'}
          </p>
        </div>
        <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
          {isBlocoTab && totalBlocos === 0 && (
            <button type="button" className="btn" disabled={busy} onClick={() => void instalarPadrao()}>
              {busy ? 'Instalando…' : 'Instalar fluxos padrão'}
            </button>
          )}
          {isBlocoTab && (
            <button
              type="button"
              className="btn secondary"
              disabled={busy}
              onClick={() => setShowNew((v) => !v)}
            >
              {showNew ? 'Fechar' : 'Novo bloco'}
            </button>
          )}
          {isStatusTab && (
            <button
              type="button"
              className="btn secondary"
              disabled={statusSaving}
              onClick={() => void restoreStatusDefaults()}
            >
              Restaurar padrão
            </button>
          )}
          {isAutoTab && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setShowNewAuto((v) => !v)}
            >
              {showNewAuto ? 'Fechar' : 'Criar automação'}
            </button>
          )}
        </div>
      </div>

      <div className="settings-tabs auto-fase-tabs">
        {FASES.map((f) => (
          <button
            key={f.id}
            type="button"
            className={faseAtiva === f.id ? 'on' : ''}
            onClick={() => {
              setFaseAtiva(f.id)
              setShowNew(false)
              setShowNewAuto(false)
            }}
          >
            {f.label}
            <span className="tab-count">{porFase.get(f.id)?.length ?? 0}</span>
          </button>
        ))}
        <button
          type="button"
          className={isStatusTab ? 'on' : ''}
          onClick={() => {
            setFaseAtiva(STATUS_TAB.id)
            setShowNew(false)
            setShowNewAuto(false)
            setStatusOpenKey(null)
          }}
        >
          {STATUS_TAB.label}
          <span className="tab-count">{STATUS_FIELDS.length}</span>
        </button>
        <button
          type="button"
          className={isEncerrarTab ? 'on' : ''}
          onClick={() => {
            setFaseAtiva(ENCERRAR_TAB.id)
            setShowNew(false)
            setShowNewAuto(false)
          }}
        >
          {ENCERRAR_TAB.label}
        </button>
        <button
          type="button"
          className={isAtalhosTab ? 'on' : ''}
          onClick={() => {
            setFaseAtiva(ATALHOS_TAB.id)
            setShowNew(false)
            setShowNewAuto(false)
          }}
        >
          {ATALHOS_TAB.label}
          <span className="tab-count">{atalhosCount}</span>
        </button>
        <button
          type="button"
          className={`auto-tab-robo ${isAutoTab ? 'on' : ''}`}
          onClick={() => {
            setFaseAtiva(AUTO_TAB.id)
            setShowNew(false)
            setShowNewAuto(false)
          }}
        >
          <IconRobo />
          <span>{AUTO_TAB.label}</span>
          <span className="tab-count">{automacoes.length}</span>
        </button>
      </div>

      {(msg || erro) && !isAtalhosTab && (
        <div className="settings-flash">
          {msg && <span className="ok">{msg}</span>}
          {erro && <span className="error">{erro}</span>}
        </div>
      )}

      {!isAutoTab && !isAtalhosTab && (
        <div className="auto-fase-hint muted">
          {isStatusTab
            ? STATUS_TAB.hint
            : isEncerrarTab
              ? ENCERRAR_TAB.hint
              : FASES.find((f) => f.id === faseAtiva)?.hint}
        </div>
      )}

      {isAtalhosTab ? (
        <AtalhosPanel onCount={setAtalhosCount} />
      ) : isEncerrarTab ? (
        <div className="auto-list">
          <StatusMsgEditor
            statusKey="encerrar"
            label="Encerrar / Devolver atendimento"
            hint="Inbox → cliente no WhatsApp"
            subtitle="Texto · atendimento humano"
            value={msgEncerrar}
            defaultText={MSG_ENCERRAR_DEFAULT}
            previewPrefix=""
            forceOpen
            busy={encerrarSaving}
            onSave={async (text) => {
              await saveMsgEncerrar(text)
            }}
          />
          <StatusMsgEditor
            statusKey="fora_hora"
            label="Fora de horário comercial"
            hint="WhatsApp automático quando a loja está fechada/pausada/fora da grade"
            subtitle="Texto · bot"
            value={msgForaHora}
            defaultText={MSG_FORA_HORA_DEFAULT}
            previewPrefix=""
            forceOpen
            busy={foraHoraSaving}
            onSave={async (text) => {
              await saveMsgForaHora(text)
            }}
          />
        </div>
      ) : isStatusTab ? (
        <div className="auto-list">
          {STATUS_FIELDS.map(({ key, label, hint }) => (
            <StatusMsgEditor
              key={key}
              statusKey={key}
              label={label}
              hint={hint}
              value={statusMsgs[key]}
              forceOpen={statusOpenKey === key}
              busy={statusSaving}
              onSave={async (text) => {
                await saveStatusMsgs({ ...statusMsgs, [key]: text })
                setStatusOpenKey(key)
              }}
            />
          ))}
        </div>
      ) : isAutoTab ? (
        <>
          {showNewAuto && (
            <form className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }} onSubmit={criarAutomacao}>
              <header>
                <h3>Nova automação</h3>
              </header>
              <div className="settings-grid2">
                <label>
                  Título
                  <input
                    value={newAutoTitulo}
                    onChange={(e) => setNewAutoTitulo(e.target.value)}
                    placeholder="Ex.: Boas-vindas VIP"
                    required
                    autoFocus
                  />
                </label>
                <label className="auto-ativo-field">
                  Ativo
                  <span className="auto-ativo-row">
                    <label className="switch" title={newAutoAtivo ? 'Ativa' : 'Pausada'}>
                      <input
                        type="checkbox"
                        checked={newAutoAtivo}
                        onChange={(e) => setNewAutoAtivo(e.target.checked)}
                      />
                      <span />
                    </label>
                    <span className="muted">{newAutoAtivo ? 'Ligada' : 'Pausada'}</span>
                  </span>
                </label>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn" type="submit" disabled={busy || !newAutoTitulo.trim()}>
                  Criar
                </button>
                <button type="button" className="btn-ghost" onClick={() => setShowNewAuto(false)}>
                  Cancelar
                </button>
              </div>

              {isSuper && (
                <div style={{ marginTop: '1rem', paddingTop: '0.85rem', borderTop: '1px solid var(--line)' }}>
                  <h4 style={{ margin: '0 0 0.55rem' }}>Clonar de um cliente</h4>
                  <p className="muted" style={{ marginTop: 0 }}>
                    Copia o fluxo (e anexos) de outra empresa para a empresa atual.
                  </p>
                  <div className="settings-grid2">
                    <label>
                      Cliente fonte
                      <select
                        value={fonteEmpresaId}
                        onChange={(e) => setFonteEmpresaId(e.target.value)}
                        disabled={busy || empresasFonte.length === 0}
                      >
                        {empresasFonte.length === 0 && <option value="">Nenhum outro cliente</option>}
                        {empresasFonte.map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.nome}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Automação
                      <select
                        value={fonteAutoId}
                        onChange={(e) => setFonteAutoId(e.target.value)}
                        disabled={busy || fonteAutos.length === 0}
                      >
                        {fonteAutos.length === 0 && <option value="">Sem automações nesse cliente</option>}
                        {fonteAutos.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.titulo}
                            {!a.ativo ? ' (pausada)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn secondary"
                      disabled={busy || !fonteEmpresaId || !fonteAutoId}
                      onClick={() => void clonarDeCliente()}
                    >
                      Clonar para empresa atual
                    </button>
                  </div>
                </div>
              )}
            </form>
          )}

          <div className="auto-list">
            {automacoes.length === 0 ? (
              <div className="empty-card settings-empty">
                <h3>Nenhuma automação</h3>
                <p className="muted">Crie uma automação para montar fluxos personalizados.</p>
                <div className="empty-actions">
                  <button type="button" className="btn" disabled={busy} onClick={() => setShowNewAuto(true)}>
                    Criar automação
                  </button>
                </div>
              </div>
            ) : (
              automacoes.map((a) => (
                <AutomacaoCard
                  key={a.id}
                  item={a}
                  editing={editAutoId === a.id}
                  canClone={podeClonar}
                  cloneBusy={busy}
                  onEdit={() => setEditAutoId((id) => (id === a.id ? null : a.id))}
                  onToggleAtivo={() => void salvarAutomacao(a, { ativo: !a.ativo })}
                  onSaveTitulo={(titulo) => void salvarAutomacao(a, { titulo })}
                  onClone={() => void clonarAutomacao(a)}
                  onDelete={() => void deleteAutomacao(a)}
                  onMontar={() => nav(`/automacao/${a.id}/montar`)}
                />
              ))
            )}
          </div>
        </>
      ) : (
        <>
          {showNew && (
            <form className="settings-card" style={{ margin: '0 1.35rem 0.85rem' }} onSubmit={criarBloco}>
              <header><h3>Novo bloco — {FASES.find((f) => f.id === faseAtiva)?.label}</h3></header>
              <div className="settings-grid2">
                <label>
                  Título
                  <input
                    value={newTitulo}
                    onChange={(e) => setNewTitulo(e.target.value)}
                    placeholder="Ex.: Aviso de promoção"
                    required
                    autoFocus
                  />
                </label>
                <label>
                  Mensagem
                  <input
                    value={newBody}
                    onChange={(e) => setNewBody(e.target.value)}
                    placeholder="Texto que o cliente recebe"
                  />
                </label>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn" type="submit" disabled={busy || !newTitulo.trim()}>
                  Criar
                </button>
                <button type="button" className="btn-ghost" onClick={() => setShowNew(false)}>
                  Cancelar
                </button>
              </div>
            </form>
          )}

          <div className="auto-list">
            {items.length === 0 ? (
              <div className="empty-card settings-empty">
                <h3>Nenhum bloco nesta fase</h3>
                <p className="muted">
                  Instale os fluxos padrão ou crie um bloco de texto para o cliente receber nesta etapa.
                </p>
                <div className="empty-actions">
                  <button type="button" className="btn" disabled={busy} onClick={() => void instalarPadrao()}>
                    Instalar fluxos padrão
                  </button>
                  <button type="button" className="btn secondary" onClick={() => setShowNew(true)}>
                    Novo bloco
                  </button>
                </div>
              </div>
            ) : (
              items.map((b) => (
                <BlocoEditor
                  key={b.id}
                  bloco={b}
                  forceOpen={openId === b.id}
                  onSave={save}
                  onChanged={load}
                  onError={setErro}
                  onMsg={setMsg}
                  onToggleAtivo={() => void toggleAtivo(b)}
                  onDelete={() => void deleteBloco(b)}
                />
              ))
            )}
          </div>
        </>
      )}
    </div>
  )
}

function AutomacaoCard({
  item,
  editing,
  canClone,
  cloneBusy,
  onEdit,
  onToggleAtivo,
  onSaveTitulo,
  onClone,
  onDelete,
  onMontar,
}: {
  item: AutomacaoItem
  editing: boolean
  canClone?: boolean
  cloneBusy?: boolean
  onEdit: () => void
  onToggleAtivo: () => void
  onSaveTitulo: (titulo: string) => void
  onClone?: () => void
  onDelete: () => void
  onMontar: () => void
}) {
  const [titulo, setTitulo] = useState(item.titulo)
  const dirty = titulo.trim() !== item.titulo

  useEffect(() => {
    setTitulo(item.titulo)
  }, [item.titulo])

  return (
    <article className={`auto-card ${editing ? 'open' : ''} ${item.ativo ? '' : 'off'}`}>
      <div className="auto-card-toggle-row">
        <button type="button" className="auto-card-toggle" onClick={onEdit}>
          <div>
            <strong>{item.titulo}</strong>
            <span className="muted">
              Automação
              {!item.ativo ? ' · pausada' : ''}
            </span>
          </div>
        </button>
        <div className="auto-card-aside">
          <label className="switch" title={item.ativo ? 'Ativa' : 'Pausada'}>
            <input type="checkbox" checked={item.ativo} onChange={onToggleAtivo} />
            <span />
          </label>
          <button
            type="button"
            className={`auto-chevron-btn ${editing ? 'open' : ''}`}
            aria-label={editing ? 'Recolher' : 'Expandir'}
            onClick={onEdit}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
              <path
                fill="currentColor"
                d="M6.2 3.2a1 1 0 0 1 1.4 0l4.2 4.2a1 1 0 0 1 0 1.4L7.6 12.8a1 1 0 1 1-1.4-1.4L9.6 8 6.2 4.6a1 1 0 0 1 0-1.4z"
              />
            </svg>
          </button>
        </div>
      </div>

      {editing && (
        <div className="auto-card-body">
          <label className="auto-field">
            Título
            <input
              value={titulo}
              onChange={(e) => setTitulo(e.target.value)}
              placeholder="Nome da automação"
            />
          </label>
          <footer className="auto-card-foot" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              disabled={!dirty || !titulo.trim()}
              onClick={() => onSaveTitulo(titulo.trim())}
            >
              Salvar título
            </button>
            <button type="button" className="btn secondary" onClick={onMontar}>
              Montar Automação
            </button>
            {canClone && onClone && (
              <button type="button" className="btn secondary" disabled={cloneBusy} onClick={onClone}>
                Clonar
              </button>
            )}
            <button type="button" className="btn-ghost danger-text" onClick={onDelete}>
              Excluir
            </button>
          </footer>
        </div>
      )}
    </article>
  )
}

function StatusMsgEditor({
  statusKey,
  label,
  hint,
  value,
  forceOpen,
  busy,
  onSave,
  subtitle,
  defaultText,
  previewPrefix = 'Pedido #1: ',
}: {
  statusKey: string
  label: string
  hint: string
  value: string
  forceOpen?: boolean
  busy?: boolean
  onSave: (text: string) => Promise<void>
  subtitle?: string
  defaultText?: string
  previewPrefix?: string
}) {
  const [open, setOpen] = useState(Boolean(forceOpen))
  const [body, setBody] = useState(value)
  const [dirty, setDirty] = useState(false)
  const [localMsg, setLocalMsg] = useState('')
  const fallback =
    defaultText ?? STATUS_MSG_DEFAULT[statusKey as keyof StatusMsgs] ?? ''

  useEffect(() => {
    if (forceOpen) setOpen(true)
  }, [forceOpen])

  useEffect(() => {
    setBody(value)
    setDirty(false)
  }, [value])

  return (
    <article className={`auto-card ${dirty ? 'dirty' : ''} ${open ? 'open' : ''}`}>
      <div className="auto-card-toggle-row">
        <button type="button" className="auto-card-toggle" onClick={() => setOpen((v) => !v)}>
          <div>
            <strong>{label}</strong>
            <span className="muted">
              {subtitle || 'Texto · kanban'} · {hint}
            </span>
          </div>
        </button>
        <div className="auto-card-aside">
          <button
            type="button"
            className={`auto-chevron-btn ${open ? 'open' : ''}`}
            aria-label={open ? 'Recolher' : 'Expandir'}
            onClick={() => setOpen((v) => !v)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
              <path
                fill="currentColor"
                d="M6.2 3.2a1 1 0 0 1 1.4 0l4.2 4.2a1 1 0 0 1 0 1.4L7.6 12.8a1 1 0 1 1-1.4-1.4L9.6 8 6.2 4.6a1 1 0 0 1 0-1.4z"
              />
            </svg>
          </button>
        </div>
      </div>

      {open && (
        <div className="auto-card-body">
          <div className="auto-split">
            <div>
              <label className="auto-field">
                Mensagem
                <textarea
                  rows={5}
                  maxLength={500}
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value)
                    setDirty(true)
                    setLocalMsg('')
                  }}
                />
              </label>
              {localMsg && <p className="ok" style={{ fontSize: '0.85rem' }}>{localMsg}</p>}
              <footer className="auto-card-foot">
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !dirty}
                  onClick={() =>
                    void onSave(body).then(() => {
                      setDirty(false)
                      setLocalMsg('Salvo.')
                    })
                  }
                >
                  Salvar mensagem
                </button>
                {dirty && <span className="dirty-pill">Não salvo</span>}
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={busy || !fallback}
                  onClick={() => {
                    setBody(fallback)
                    setDirty(fallback !== value)
                    setLocalMsg('')
                  }}
                >
                  Padrão
                </button>
              </footer>
            </div>
            <aside className="wa-preview" aria-label="Preview">
              <div className="wa-preview-head">Como o cliente vê</div>
              <div className="wa-preview-body">
                <div className="wa-bubble">
                  <div>
                    {previewPrefix ? <strong>{previewPrefix}</strong> : null}
                    {body || '…'}
                  </div>
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
    </article>
  )
}

function BlocoEditor({
  bloco,
  forceOpen,
  onSave,
  onChanged,
  onError,
  onMsg,
  onToggleAtivo,
  onDelete,
}: {
  bloco: Bloco
  forceOpen?: boolean
  onSave: (b: Bloco, body: string) => Promise<void>
  onChanged: () => Promise<void>
  onError: (s: string) => void
  onMsg: (s: string) => void
  onToggleAtivo: () => void
  onDelete: () => void
}) {
  const [open, setOpen] = useState(Boolean(forceOpen))
  const [body, setBody] = useState(extractBody(bloco.payloadJson))
  const [anexos, setAnexos] = useState(() => extractAnexos(bloco.payloadJson))
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [localMsg, setLocalMsg] = useState('')
  const choices = extractChoices(bloco.payloadJson)

  useEffect(() => {
    if (forceOpen) setOpen(true)
  }, [forceOpen])

  useEffect(() => {
    setBody(extractBody(bloco.payloadJson))
    setAnexos(extractAnexos(bloco.payloadJson))
    setDirty(false)
  }, [bloco.payloadJson])

  async function addFiles(files: FileList | null) {
    if (!files?.length) return
    setBusy(true)
    onError('')
    try {
      for (const file of Array.from(files)) {
        const dataBase64 = await readFileAsBase64(file)
        const res = await api<{ anexo: BlocoAnexo }>(`/api/blocos/${bloco.id}/anexos`, {
          method: 'POST',
          body: JSON.stringify({
            nome: file.name,
            mime: file.type || 'application/octet-stream',
            dataBase64,
          }),
        })
        setAnexos((prev) => [...prev, res.anexo])
      }
      setLocalMsg('Anexo adicionado.')
      onMsg('Anexo(s) adicionados.')
      await onChanged()
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Falha ao anexar')
    } finally {
      setBusy(false)
    }
  }

  async function removeAnexo(anexoId: string) {
    setBusy(true)
    try {
      await api(`/api/blocos/${bloco.id}/anexos/${anexoId}`, { method: 'DELETE' })
      setAnexos((prev) => prev.filter((a) => a.id !== anexoId))
      setLocalMsg('Anexo removido.')
      await onChanged()
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Falha ao remover')
    } finally {
      setBusy(false)
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    void addFiles(e.dataTransfer.files)
  }

  return (
    <article className={`auto-card ${dirty ? 'dirty' : ''} ${open ? 'open' : ''} ${bloco.ativo ? '' : 'off'}`}>
      <div className="auto-card-toggle-row">
        <button type="button" className="auto-card-toggle" onClick={() => setOpen((v) => !v)}>
          <div>
            <strong>{labelChave(bloco.chave)}</strong>
            <span className="muted">
              {TIPO_LABEL[bloco.tipo] || bloco.tipo} · {anexos.length} anexo(s)
              {!bloco.ativo ? ' · pausado' : ''}
            </span>
          </div>
        </button>
        <div className="auto-card-aside">
          <label className="switch" title={bloco.ativo ? 'Ativo no bot' : 'Pausado'}>
            <input type="checkbox" checked={bloco.ativo} onChange={onToggleAtivo} />
            <span />
          </label>
          <button
            type="button"
            className={`auto-chevron-btn ${open ? 'open' : ''}`}
            aria-label={open ? 'Recolher' : 'Expandir'}
            onClick={() => setOpen((v) => !v)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
              <path
                fill="currentColor"
                d="M6.2 3.2a1 1 0 0 1 1.4 0l4.2 4.2a1 1 0 0 1 0 1.4L7.6 12.8a1 1 0 1 1-1.4-1.4L9.6 8 6.2 4.6a1 1 0 0 1 0-1.4z"
              />
            </svg>
          </button>
        </div>
      </div>

      {open && (
        <div className="auto-card-body">
          <div className="auto-split">
            <div>
              <label className="auto-field">
                Mensagem
                <textarea
                  rows={5}
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value)
                    setDirty(true)
                  }}
                />
              </label>

              {choices.length > 0 && (
                <div className="auto-choices">
                  <span className="muted">Opções do cliente</span>
                  <div className="row">
                    {choices.map((c) => (
                      <span key={c} className="chip">{c}</span>
                    ))}
                  </div>
                </div>
              )}

              <div
                className="anexo-drop"
                onDragOver={(e) => e.preventDefault()}
                onDrop={onDrop}
              >
                <div className="anexo-head">
                  <span>Anexos ({anexos.length})</span>
                  <label className={`anexo-add ${busy ? 'busy' : ''}`}>
                    {busy ? '…' : 'Enviar arquivo'}
                    <input
                      type="file"
                      accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.txt"
                      multiple
                      hidden
                      disabled={busy}
                      onChange={(e) => {
                        void addFiles(e.target.files)
                        e.target.value = ''
                      }}
                    />
                  </label>
                </div>
                <p className="muted" style={{ fontSize: '0.78rem', margin: '0.35rem 0 0' }}>
                  Arraste arquivos aqui ou use o botão.
                </p>
                {anexos.length > 0 && (
                  <ul className="anexo-list">
                    {anexos.map((a) => (
                      <li key={a.id}>
                        {a.tipo === 'image' ? (
                          <AnexoThumb blocoId={bloco.id} anexo={a} />
                        ) : (
                          <span className="badge">{a.tipo}</span>
                        )}
                        <span className="anexo-name" title={a.nome}>{a.nome}</span>
                        <button type="button" className="btn-ghost" disabled={busy} onClick={() => removeAnexo(a.id)}>
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {localMsg && <p className="ok" style={{ fontSize: '0.85rem' }}>{localMsg}</p>}

              <footer className="auto-card-foot">
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !dirty}
                  onClick={() =>
                    onSave(bloco, body).then(() => {
                      setDirty(false)
                      setLocalMsg('Salvo.')
                    })
                  }
                >
                  Salvar mensagem
                </button>
                {dirty && <span className="dirty-pill">Não salvo</span>}
                <button type="button" className="btn-ghost danger-text" onClick={onDelete}>
                  Excluir
                </button>
              </footer>
            </div>

            <aside className="wa-preview" aria-label="Preview">
              <div className="wa-preview-head">Como o cliente vê</div>
              <div className="wa-preview-body">
                <div className="wa-bubble">
                  <div>{body || '…'}</div>
                  {choices.length > 0 && (
                    <div className="wa-choices">
                      {choices.map((c) => (
                        <div key={c} className="wa-choice">{c}</div>
                      ))}
                    </div>
                  )}
                  {anexos.length > 0 && (
                    <div className="muted" style={{ fontSize: '0.75rem', marginTop: 6 }}>
                      + {anexos.length} anexo(s)
                    </div>
                  )}
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
    </article>
  )
}
