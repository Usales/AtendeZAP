import type { FastifyReply } from 'fastify'

type SseClient = { empresaId: string; reply: FastifyReply; userId?: string; perfil?: string }

// ponytail: pub/sub só em memória deste processo.
// Teto: restart zera clientes (browser reconecta); multi-instância não compartilha eventos.
// Upgrade: Redis pub/sub (ou NATS) + sticky SSE ou broadcast entre workers.
const clients = new Set<SseClient>()

export function subscribeSse(
  empresaId: string,
  reply: FastifyReply,
  userId?: string,
  perfil?: string,
) {
  const client: SseClient = { empresaId, reply, userId, perfil }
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

/** Só super_admin (inbox de tickets multi-empresa). */
export function publishSuporteOps(event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const c of clients) {
    if (c.perfil !== 'super_admin') continue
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
