/**
 * ponytail: smoke check do copyAnexosDir (tmp dirs).
 * Rodar: npx tsx apps/api/src/bloco-anexos.check.ts
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyAnexosDir, clearBlocoAnexosDir } from './bloco-anexos.js'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')
const emp = '_check_clone_'
const fromId = 'src'
const toId = 'dst'
const file = 'a.bin'

try {
  mkdirSync(resolve(uploadsRoot, emp, fromId), { recursive: true })
  writeFileSync(resolve(uploadsRoot, emp, fromId, file), 'ok')
  copyAnexosDir(emp, fromId, toId)
  const dest = resolve(uploadsRoot, emp, toId, file)
  if (!existsSync(dest) || readFileSync(dest, 'utf8') !== 'ok') {
    throw new Error('copyAnexosDir falhou')
  }
  console.log('ok: copyAnexosDir')
} finally {
  clearBlocoAnexosDir(emp, fromId)
  clearBlocoAnexosDir(emp, toId)
  if (existsSync(resolve(uploadsRoot, emp))) rmSync(resolve(uploadsRoot, emp), { recursive: true, force: true })
}
