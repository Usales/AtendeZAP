import { prisma } from './db.js'
import { publishEmpresa } from './events.js'

export type PreviewDir = 'in' | 'out' | 'system'

export async function touchPreview(
  empresaId: string,
  telefone: string,
  opts: {
    preview: string
    dir: PreviewDir
    status?: string | null
    bumpUnread?: boolean
    clearUnread?: boolean
    pendente?: boolean
  },
) {
  const digits = telefone.replace(/\D/g, '')
  const conv = await prisma.conversas.findFirst({
    where: { empresaId, OR: [{ telefone: digits }, { cliente: { waLid: digits } }] },
  })
  if (!conv) return null

  const inboundAt = opts.dir === 'in' ? { ultimaMsgClienteAt: new Date() } : {}
  const updated = opts.bumpUnread
    ? await prisma.conversas.update({
        where: { id: conv.id },
        data: {
          ultimaPreview: opts.preview.slice(0, 160),
          ultimaPreviewAt: new Date(),
          ultimaPreviewDir: opts.dir,
          ultimaPreviewStatus: opts.status ?? null,
          naoLidas: { increment: 1 },
          pendentePainel: opts.pendente ?? true,
          escondidaPainel: false,
          ...inboundAt,
        },
      })
    : await prisma.conversas.update({
        where: { id: conv.id },
        data: {
          ultimaPreview: opts.preview.slice(0, 160),
          ultimaPreviewAt: new Date(),
          ultimaPreviewDir: opts.dir,
          ultimaPreviewStatus: opts.status ?? null,
          ...(opts.clearUnread ? { naoLidas: 0 } : {}),
          ...(opts.pendente != null ? { pendentePainel: opts.pendente } : {}),
          ...inboundAt,
        },
      })

  publishEmpresa(empresaId, 'inbox', {
    conversaId: updated.id,
    telefone: updated.telefone,
    preview: updated.ultimaPreview,
    previewAt: updated.ultimaPreviewAt,
    dir: updated.ultimaPreviewDir,
    status: updated.ultimaPreviewStatus,
    naoLidas: updated.naoLidas,
  })
  return updated
}

export function parseTags(tagsJson: string | null | undefined): string[] {
  try {
    const v = JSON.parse(tagsJson || '[]')
    return Array.isArray(v) ? v.filter((t) => typeof t === 'string').slice(0, 12) : []
  } catch {
    return []
  }
}
