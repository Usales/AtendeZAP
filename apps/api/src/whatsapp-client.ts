import { env } from './config.js'
import { prisma } from './db.js'
import { isBaileysOpen, sendBaileysText } from './baileys/manager.js'
import { isNonDmPeer } from './peer-identity.js'
import type { TenantSnap } from './tenant-cache.js'

export type SendResult = { id: string; dryRun?: boolean; blocked24h?: boolean }

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms))
}

function monthRef(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

async function bumpOutboundCount(empresaId: string) {
  const ref = monthRef()
  const conta = await prisma.whatsappConta.findUnique({ where: { empresaId } })
  if (!conta) return
  if (conta.msgsMesRef !== ref) {
    await prisma.whatsappConta.update({
      where: { empresaId },
      data: { msgsMesRef: ref, msgsEnviadasMes: 1 },
    })
    return
  }
  await prisma.whatsappConta.update({
    where: { empresaId },
    data: { msgsEnviadasMes: { increment: 1 } },
  })
}

/** Teto comercial (MSGS_MES_LIMITE_PADRAO); 0 = ilimitado. */
async function assertMsgsMesOk(empresaId: string) {
  const lim = env.msgsMesLimite
  if (!lim) return
  const conta = await prisma.whatsappConta.findUnique({ where: { empresaId } })
  if (!conta) return
  const ref = monthRef()
  const n = conta.msgsMesRef === ref ? conta.msgsEnviadasMes : 0
  if (n >= lim) {
    throw new Error(`Limite mensal de ${lim} mensagens atingido (plano)`)
  }
}

function extractText(payload: Record<string, unknown>): string | null {
  if (payload.type === 'text' && payload.text && typeof payload.text === 'object') {
    const t = payload.text as { body?: string }
    return t.body ?? null
  }
  if (payload.type === 'interactive' && payload.interactive && typeof payload.interactive === 'object') {
    const i = payload.interactive as { body?: { text?: string } }
    return i.body?.text ?? null
  }
  return null
}

const WINDOW_MS = 24 * 60 * 60 * 1000

export async function isWithin24hWindow(empresaId: string, telefone: string): Promise<boolean> {
  const conv = await prisma.conversas.findUnique({
    where: { empresaId_telefone: { empresaId, telefone } },
  })
  if (!conv?.ultimaMsgClienteAt) return false
  return Date.now() - conv.ultimaMsgClienteAt.getTime() < WINDOW_MS
}

function interactiveToPlain(payload: Record<string, unknown>): string {
  const text = extractText(payload)
  if (payload.type !== 'interactive') return text || ''
  const interactive = payload.interactive as {
    type?: string
    body?: { text?: string }
    action?: {
      buttons?: { reply?: { id: string; title: string } }[]
      sections?: { rows?: { id: string; title: string; description?: string }[] }[]
      button?: string
    }
  }
  const body = interactive.body?.text || text || ''
  if (interactive.type === 'button' && interactive.action?.buttons) {
    const lines = interactive.action.buttons.map((b, i) => `${i + 1}) ${b.reply?.title ?? ''}`)
    return `${body}\n\n${lines.join('\n')}\n\nResponda com o *número* da opção.`
  }
  if (interactive.type === 'list') {
    const rows = interactive.action?.sections?.flatMap((s) => s.rows ?? []) ?? []
    const lines = rows.map((r, i) => {
      const d = r.description ? ` — ${r.description}` : ''
      return `${i + 1}) ${r.title}${d}`
    })
    return `${body}\n\n${lines.join('\n')}\n\nResponda com o *número* da opção.`
  }
  return body
}

export async function sendWhatsApp(
  tenant: TenantSnap,
  to: string,
  payload: Record<string, unknown>,
  _opts?: { skipWindowCheck?: boolean },
): Promise<SendResult> {
  const { assertOutboundAllowed } = await import('./billing.js')
  await assertOutboundAllowed(tenant.empresaId)
  await assertMsgsMesOk(tenant.empresaId)
  const telefone = to.replace(/\D/g, '')
  if (isNonDmPeer(to) || isNonDmPeer(telefone)) {
    // silencioso: bot/fora de hora não devem cair em canal/grupo
    return { id: `skip.nondm.${Date.now()}`, dryRun: true }
  }
  {
    const { prisma } = await import('./db.js')
    const peer = await prisma.cliente.findFirst({
      where: {
        empresaId: tenant.empresaId,
        OR: [{ telefone }, { waLid: telefone }],
      },
      select: { tipoContato: true },
    })
    if (peer?.tipoContato === 'canal' || peer?.tipoContato === 'grupo') {
      return { id: `skip.nondm.${Date.now()}`, dryRun: true }
    }
  }
  // Preferência: sessão QR (Baileys) aberta
  if (isBaileysOpen(tenant.empresaId)) {
    if (payload.type === 'location' && payload.location && typeof payload.location === 'object') {
      const loc = payload.location as {
        latitude: number
        longitude: number
        name?: string
        address?: string
      }
      const { getSocket, resolveOutboundJid } = await import('./baileys/manager.js')
      const sock = getSocket(tenant.empresaId)
      if (!sock) throw new Error('WhatsApp desconectado')
      const { jid } = await resolveOutboundJid(tenant.empresaId, telefone)
      const sent = await sock.sendMessage(jid, {
        location: {
          degreesLatitude: loc.latitude,
          degreesLongitude: loc.longitude,
          name: loc.name,
          address: loc.address,
        },
      })
      const id = sent?.key?.id || `baileys.loc.${Date.now()}`
      await prisma.mensagem.create({
        data: {
          empresaId: tenant.empresaId,
          telefone,
          waMessageId: id,
          direcao: 'out',
          tipo: 'location',
          texto: loc.address || loc.name || 'localização',
          status: 'sent',
        },
      })
      await bumpOutboundCount(tenant.empresaId)
      return { id }
    }
  }

  const plain =
    payload.type === 'text' ? extractText(payload) || '' : interactiveToPlain(payload)

  if (isBaileysOpen(tenant.empresaId) && plain) {
    // Registrar choices se interactive
    if (payload.type === 'interactive') {
      const { setPendingChoices } = await import('./pending-choices.js')
      const interactive = payload.interactive as {
        type?: string
        action?: {
          buttons?: { reply?: { id: string; title: string } }[]
          sections?: { rows?: { id: string; title: string; description?: string }[] }[]
        }
      }
      let choices: { id: string; title: string; description?: string }[] = []
      if (interactive.type === 'button') {
        choices = (interactive.action?.buttons ?? []).map((b) => ({
          id: b.reply?.id ?? '',
          title: b.reply?.title ?? '',
        }))
      } else if (interactive.type === 'list') {
        choices = (interactive.action?.sections ?? []).flatMap((s) =>
          (s.rows ?? []).map((r) => ({ id: r.id, title: r.title, description: r.description })),
        )
      }
      if (choices.length) await setPendingChoices(tenant.empresaId, telefone, choices)
    }
    const r = await sendBaileysText(tenant.empresaId, telefone, plain)
    await bumpOutboundCount(tenant.empresaId)
    return r
  }

  if (env.dryRun) {
    const id = `wamid.dryrun.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
    await prisma.mensagem.create({
      data: {
        empresaId: tenant.empresaId,
        telefone,
        waMessageId: id,
        direcao: 'out',
        tipo: String(payload.type ?? 'unknown'),
        texto: plain || extractText(payload),
        status: 'sent',
        payloadJson: JSON.stringify(payload),
      },
    })
    await bumpOutboundCount(tenant.empresaId)
    return { id, dryRun: true }
  }

  if (!env.cloudApiEnabled) {
    throw new Error(
      'WhatsApp desconectado (Baileys) e Cloud API desligada. Conecte o QR ou defina CLOUD_API_ENABLED=1.',
    )
  }

  // Fallback Cloud API (opt-in via CLOUD_API_ENABLED)
  const body = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: telefone,
    ...payload,
  }
  const url = `https://graph.facebook.com/${env.graphVersion}/${tenant.phoneNumberId}/messages`
  let lastErr: unknown
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tenant.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      const data = (await res.json()) as {
        messages?: { id: string }[]
        error?: { message?: string; code?: number }
      }
      if (res.status === 429 || res.status >= 500) {
        await sleep(200 * 2 ** attempt)
        continue
      }
      if (!res.ok) throw new Error(data.error?.message ?? `HTTP ${res.status}`)
      const id = data.messages?.[0]?.id
      if (!id) throw new Error('Graph API sem message id')
      await prisma.mensagem.create({
        data: {
          empresaId: tenant.empresaId,
          telefone,
          waMessageId: id,
          direcao: 'out',
          tipo: String(payload.type ?? 'unknown'),
          texto: extractText(payload),
          status: 'sent',
          payloadJson: JSON.stringify(body),
        },
      })
      await bumpOutboundCount(tenant.empresaId)
      return { id }
    } catch (e) {
      lastErr = e
      await sleep(200 * 2 ** attempt)
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

export async function sendFromPanel(
  tenant: TenantSnap,
  to: string,
  texto: string,
  opts?: {
    panelUserId?: string | null
    quotedWaMessageId?: string | null
    replyToId?: string | null
    replyPreview?: { texto: string; direcao: string; remetente?: string } | null
  },
): Promise<SendResult & { queuedAlert?: boolean }> {
  const { assertOutboundAllowed } = await import('./billing.js')
  await assertOutboundAllowed(tenant.empresaId)
  await assertMsgsMesOk(tenant.empresaId)
  const telefone = to.replace(/\D/g, '')

  if (isBaileysOpen(tenant.empresaId)) {
    const r = await sendBaileysText(tenant.empresaId, telefone, texto, {
      panelUserId: opts?.panelUserId,
      quotedWaMessageId: opts?.quotedWaMessageId,
      replyToId: opts?.replyToId,
      replyPreview: opts?.replyPreview,
    })
    await bumpOutboundCount(tenant.empresaId)
    return r
  }

  const open = await isWithin24hWindow(tenant.empresaId, telefone)
  if (!open && !env.dryRun) {
    await prisma.conversas.updateMany({
      where: { empresaId: tenant.empresaId, telefone },
      data: { alertaJanela24h: true, pendentePainel: true },
    })
    await prisma.mensagem.create({
      data: {
        empresaId: tenant.empresaId,
        telefone,
        waMessageId: `wamid.panel.blocked.${Date.now()}`,
        direcao: 'out',
        tipo: 'blocked_24h',
        texto,
        status: 'failed',
        payloadJson: JSON.stringify({ reason: 'janela_24h_fechada' }),
      },
    })
    return { id: '', blocked24h: true, queuedAlert: true }
  }

  return sendWhatsApp(tenant, telefone, { type: 'text', text: { body: texto } })
}
