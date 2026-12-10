// Instância única, importada por fsm.ts, automacao-runtime.ts e panel/routes.ts.
import { prisma } from '../db.js'
import { criarAprendizado } from './index.js'

export const aprendizado = criarAprendizado(prisma)
