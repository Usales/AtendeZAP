import { PrismaClient } from '@prisma/client'

export const prisma = new PrismaClient()

/** SQLite: WAL + busy_timeout reduzem "database is locked" sob Baileys + painel + campanhas. */
export async function hardenSqlite() {
  const url = process.env.DATABASE_URL || ''
  if (!url.startsWith('file:') && !url.includes('sqlite')) return
  try {
    await prisma.$executeRawUnsafe('PRAGMA journal_mode=WAL')
    await prisma.$executeRawUnsafe('PRAGMA busy_timeout=5000')
    await prisma.$executeRawUnsafe('PRAGMA synchronous=NORMAL')
  } catch (e) {
    console.warn('[db] pragma SQLite falhou', e)
  }
}
