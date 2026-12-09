import { PrismaClient } from '@prisma/client'
const p = new PrismaClient()
const rows = await p.mensagem.findMany({
  where: { waMessageId: 'ACF4B691A717B17F891BF761108DABB7' },
  select: { id: true, tipo: true, texto: true, payloadJson: true, createdAt: true, telefone: true },
})
console.log('by waId', JSON.stringify(rows, null, 2))
const recent = await p.mensagem.findMany({
  where: {
    OR: [{ tipo: 'audio' }, { texto: 'audio.ogg' }, { texto: 'Áudio' }, { texto: 'Audio' }],
  },
  orderBy: { createdAt: 'desc' },
  take: 8,
  select: { id: true, tipo: true, texto: true, payloadJson: true, createdAt: true },
})
console.log('recent', JSON.stringify(recent, null, 2))
await p.$disconnect()
