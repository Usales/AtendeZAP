// Uso (dentro de apps/api):
//   npx tsx --env-file=../../.env src/aprendizado/cli.ts job
import { PrismaClient } from '@prisma/client'
import { criarAprendizado } from './index.js'

async function main() {
  const prisma = new PrismaClient()
  if (process.argv[2] === 'job') {
    const r = await criarAprendizado(prisma).rodarJob()
    console.log('Job executado:', r)
  } else {
    console.log('Comandos: job')
  }
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
