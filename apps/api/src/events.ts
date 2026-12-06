import type { FastifyReply } from 'fastify'

type SseClient = { empresaId: string; reply: FastifyReply; userId?: string }

const clients = new Set<SseClient>()

export function subscribeSse(empresaId: string, reply: FastifyReply, userId?: string) {
  const client: SseClient = { empresaId, reply, userId }
  clients.add(client)
  return () => {
    clients.delete(client)
  }
}

export function publishEmpresa(empresaId: string, event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const c of clients) {
    if (c.empresaId !== empresaId) continue
    try {
      c.reply.raw.write(payload)
    } catch {
      clients.delete(c)
    }
  }
}

export async function audit(
  empresaId: string,
  userId: string | null | undefined,
  acao: string,
  detalhe = '',
) {
  try {
    const { prisma } = await import('./db.js')
    await prisma.auditoria.create({
      data: { empresaId, userId: userId || null, acao, detalhe: detalhe.slice(0, 500) },
    })
  } catch {
    /* ignore */
  }
}
