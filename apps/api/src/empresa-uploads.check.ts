/**
 * ponytail: smoke — clearEmpresaUploads remove pasta e ignora path suspeito.
 * Rodar: npx tsx apps/api/src/empresa-uploads.check.ts
 */
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clearEmpresaUploads } from './empresa-uploads.js'

const uploadsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads')
const emp = '_check_empresa_uploads_'

try {
  const dir = resolve(uploadsRoot, emp, 'msgs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(resolve(dir, 'a.bin'), 'x')
  clearEmpresaUploads(emp)
  if (existsSync(resolve(uploadsRoot, emp))) throw new Error('pasta deveria sumir')
  clearEmpresaUploads('../evil')
  clearEmpresaUploads('')
  console.log('ok: clearEmpresaUploads')
} finally {
  if (existsSync(resolve(uploadsRoot, emp))) {
    rmSync(resolve(uploadsRoot, emp), { recursive: true, force: true })
  }
}
