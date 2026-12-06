import { PrismaClient } from '@prisma/client'

const p = new PrismaClient()
const rows = await p.empresa.findMany()
for (const e of rows) {
  if (!e.trialFim) {
    const t = new Date(e.createdAt)
    t.setUTCDate(t.getUTCDate() + 30)
    await p.empresa.update({
      where: { id: e.id },
      data: { trialFim: t, pagoAte: e.pagoAte || t },
    })
    console.log('backfill', e.slug, t.toISOString().slice(0, 10))
  }
}
await p.$disconnect()
