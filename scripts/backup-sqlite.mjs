/**
 * Snapshot consistente do SQLite (inclui WAL) via VACUUM INTO.
 * Uso: node scripts/backup-sqlite.mjs <src.db> <dest.db>
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'

const src = resolve(process.argv[2] || '')
const dest = resolve(process.argv[3] || '')
if (!src || !dest) {
  console.error('Uso: node scripts/backup-sqlite.mjs <src.db> <dest.db>')
  process.exit(2)
}
if (!existsSync(src)) {
  console.error('DB não encontrado:', src)
  process.exit(1)
}
if (existsSync(dest)) unlinkSync(dest)

const db = new DatabaseSync(src, { readOnly: true })
try {
  // Escape single quotes in path for SQL string literal
  const destSql = dest.replace(/'/g, "''")
  db.exec(`VACUUM INTO '${destSql}'`)
} finally {
  db.close()
}

const check = new DatabaseSync(dest, { readOnly: true })
try {
  const row = check.prepare('PRAGMA quick_check').get()
  const ok = row && Object.values(row)[0]
  if (ok !== 'ok') {
    console.error('Backup falhou integrity:', ok)
    process.exit(1)
  }
} finally {
  check.close()
}

console.log('VACUUM INTO ok:', dest)
