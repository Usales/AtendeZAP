import { DisconnectReason } from '@whiskeysockets/baileys'
import type { WASocket } from '@whiskeysockets/baileys'
import { mkdirSync, rmSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prisma } from '../db.js'
import type { TenantSnap } from '../tenant-cache.js'
import { tenantByPhoneNumberId } from '../tenant-cache.js'
import { isLikelyLid } from '../peer-identity.js'
import { linkEpoch, sessions, type WaLinkStatus } from './session-state.js'

export type { WaLinkStatus }

export const sessionsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../sessions')

export function phoneJid(telefone: string) {
  const digits = telefone.replace(/\D/g, '')
  if (isLikelyLid(digits)) return `${digits}@lid`
  return `${digits}@s.whatsapp.net`
}

export function bumpEpoch(empresaId: string) {
  const next = (linkEpoch.get(empresaId) ?? 0) + 1
  linkEpoch.set(empresaId, next)
  return next
}

export function clearAuthFiles(empresaId: string) {
  const dir = resolve(sessionsRoot, empresaId)
  if (!existsSync(dir)) return
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch (e) {
    console.error('[baileys] falha ao limpar sessão', empresaId, e)
  }
}

export async function killSocket(empresaId: string, soft = false) {
  const current = sessions.get(empresaId)
  if (!current?.sock) return
  const sock = current.sock
  try {
    sock.ev.removeAllListeners('connection.update')
    sock.ev.removeAllListeners('creds.update')
    sock.ev.removeAllListeners('messages.upsert')
    sock.ev.removeAllListeners('messages.update')
    sock.ev.removeAllListeners('presence.update')
    sock.ev.removeAllListeners('lid-mapping.update')
    sock.ev.removeAllListeners('messaging-history.set')
    sock.ev.removeAllListeners('messaging-history.status')
    sock.ev.removeAllListeners('chats.upsert')
    sock.ev.removeAllListeners('contacts.upsert')
  } catch {
    /* ignore */
  }
  try {
    if (soft) sock.end(undefined)
    else await sock.logout()
  } catch {
    try {
      sock.end(undefined)
    } catch {
      /* ignore */
    }
  }
}

export function sessionDir(empresaId: string) {
  const dir = resolve(sessionsRoot, empresaId)
  mkdirSync(dir, { recursive: true })
  return dir
}

export type LinkStatusDto = {
  status: WaLinkStatus
  qrDataUrl: string | null
  phoneE164: string | null
  lastError: string | null
  /** Credenciais em disco mesmo se o socket ainda não subiu (pós-restart). */
  hasSavedSession?: boolean
}

function publicWaDisconnectHint(code?: number): string | undefined {
  if (code === DisconnectReason.loggedOut || code === DisconnectReason.forbidden) {
    return 'Sessão encerrada no celular. Clique em Gerar QR para parear de novo.'
  }
  if (code === DisconnectReason.connectionReplaced) {
    return 'WhatsApp abriu em outro lugar. Clique em Gerar QR para reconectar aqui.'
  }
  if (code === DisconnectReason.multideviceMismatch || code === DisconnectReason.badSession) {
    return 'Sessão inválida. Use Desconectar e depois Gerar QR.'
  }
  // restartRequired / connectionClosed / connectionLost / timedOut / etc. → silêncio
  return undefined
}

export function getLinkStatus(empresaId: string): LinkStatusDto {
  const s = sessions.get(empresaId)
  const hasSavedSession = existsSync(resolve(sessionsRoot, empresaId, 'creds.json'))
  if (s) {
    return {
      status: s.status,
      qrDataUrl: s.qrDataUrl ?? null,
      phoneE164: s.phoneE164 ?? null,
      lastError: s.lastError ?? null,
      hasSavedSession,
    }
  }
  // Pós-restart: creds no disco mas Map vazio — UI não deve mentir "Desconectado"
  return {
    status: hasSavedSession ? 'connecting' : 'idle',
    qrDataUrl: null,
    phoneE164: null,
    lastError: null,
    hasSavedSession,
  }
}

export function summarizeLinkStatuses() {
  const byStatus: Record<string, number> = {}
  for (const s of sessions.values()) {
    byStatus[s.status] = (byStatus[s.status] || 0) + 1
  }
  return {
    sessions: sessions.size,
    open: byStatus.open || 0,
    byStatus,
  }
}

export function getSocket(empresaId: string): WASocket | undefined {
  return sessions.get(empresaId)?.sock
}

export async function ensureTenantSnap(empresaId: string): Promise<TenantSnap> {
  const empresa = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } })
  let conta = await prisma.whatsappConta.findUnique({ where: { empresaId } })
  if (!conta) {
    const { sealSecret } = await import('../secret-box.js')
    conta = await prisma.whatsappConta.create({
      data: {
        empresaId,
        phoneNumberId: `baileys-${empresaId}`,
        accessToken: sealSecret('baileys'),
        appSecret: sealSecret('baileys'),
        verifyToken: `baileys-verify-${empresaId}`,
        wabaId: '',
      },
    })
    const { invalidateTenantCache, warmTenantCache } = await import('../tenant-cache.js')
    invalidateTenantCache()
    await warmTenantCache()
  }
  const snap = await tenantByPhoneNumberId(conta.phoneNumberId)
  if (snap) return snap
  const { openSecret } = await import('../secret-box.js')
  return {
    empresaId,
    nome: empresa.nome,
    slug: empresa.slug,
    phoneNumberId: conta.phoneNumberId,
    accessToken: openSecret(conta.accessToken),
    appSecret: openSecret(conta.appSecret),
    verifyToken: conta.verifyToken,
    wabaId: conta.wabaId,
  }
}

export function isBaileysOpen(empresaId: string) {
  return sessions.get(empresaId)?.status === 'open'
}

export { publicWaDisconnectHint }

