import { prisma } from './db.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendWhatsApp } from './whatsapp-client.js'
import { parseAnexos, readAnexoFile, stripAnexos } from './bloco-anexos.js'
import { isBaileysOpen, sendBaileysMedia } from './baileys/manager.js'

type BlockRow = { chave: string; tipo: string; payloadJson: string; fase: string }

const blockCache = new Map<string, { at: number; rows: BlockRow[] }>()
const TTL = 60_000

export function invalidateBlockCache(empresaId?: string) {
  if (!empresaId) blockCache.clear()
  else blockCache.delete(empresaId)
}

async function loadBlocks(empresaId: string): Promise<BlockRow[]> {
  const hit = blockCache.get(empresaId)
  if (hit && Date.now() - hit.at < TTL) return hit.rows
  const rows = await prisma.blocoAutomacao.findMany({
    where: { empresaId, ativo: true },
    orderBy: { ordem: 'asc' },
    select: { chave: true, tipo: true, payloadJson: true, fase: true },
  })
  blockCache.set(empresaId, { at: Date.now(), rows })
  return rows
}

export function applyPlaceholders(text: string, vars: Record<string, string>) {
  return text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? `{${k}}`)
}

function walkReplace(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === 'string') return applyPlaceholders(value, vars)
  if (Array.isArray(value)) return value.map((v) => walkReplace(v, vars))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = walkReplace(v, vars)
    }
    return out
  }
  return value
}

export async function sendBlock(
  tenant: TenantSnap,
  to: string,
  fase: string,
  chave: string,
  vars: Record<string, string> = {},
) {
  const rows = await loadBlocks(tenant.empresaId)
  const block = rows.find((r) => r.fase === fase && r.chave === chave)
  if (!block) throw new Error(`Bloco ausente: ${fase}/${chave}`)
  const parsed = JSON.parse(block.payloadJson) as Record<string, unknown>
  const anexos = parseAnexos(block.payloadJson)
  const payload = walkReplace(stripAnexos(parsed), {
    empresa: tenant.nome,
    ...vars,
  }) as Record<string, unknown>
  const result = await sendWhatsApp(tenant, to, payload)

  if (anexos.length && isBaileysOpen(tenant.empresaId)) {
    const blocoRow = await prisma.blocoAutomacao.findFirst({
      where: { empresaId: tenant.empresaId, fase, chave },
      select: { id: true },
    })
    if (blocoRow) {
      for (const a of anexos) {
        const buf = readAnexoFile(tenant.empresaId, blocoRow.id, a.file)
        if (!buf) continue
        try {
          await sendBaileysMedia(tenant.empresaId, to, {
            tipo: a.tipo,
            buffer: buf,
            mime: a.mime,
            nome: a.nome,
          })
        } catch (e) {
          console.error('[bloco] falha ao enviar anexo', a.nome, e)
        }
      }
    }
  }

  return result
}

/** Envia só se o bloco existir e estiver ativo. */
export async function trySendBlock(
  tenant: TenantSnap,
  to: string,
  fase: string,
  chave: string,
  vars: Record<string, string> = {},
): Promise<boolean> {
  const rows = await loadBlocks(tenant.empresaId)
  if (!rows.some((r) => r.fase === fase && r.chave === chave)) return false
  await sendBlock(tenant, to, fase, chave, vars)
  return true
}

export async function getConfig(empresaId: string) {
  return prisma.configuracao.findUnique({ where: { empresaId } })
}
