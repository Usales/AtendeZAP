/**
 * Auth state Baileys com encrypt-at-rest (AES-GCM via secret-box).
 * API compatível com useMultiFileAuthState; arquivos no disco ficam cifrados.
 */
import { mkdir, readFile, writeFile, readdir, unlink, stat, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import {
  initAuthCreds,
  BufferJSON,
  type AuthenticationCreds,
  type SignalDataTypeMap,
  proto,
} from '@whiskeysockets/baileys'
import { isSealedBytes, openBytes, sealBytes } from '../secret-box.js'

async function readJson<T>(file: string): Promise<T | null> {
  try {
    const raw = await readFile(file)
    const plain = openBytes(raw)
    return JSON.parse(plain.toString('utf8'), BufferJSON.reviver) as T
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    if (err?.code === 'ENOENT') return null
    throw e
  }
}

async function writeJson(file: string, data: unknown) {
  const plain = Buffer.from(JSON.stringify(data, BufferJSON.replacer), 'utf8')
  const sealed = sealBytes(plain)
  const tmp = `${file}.tmp`
  await writeFile(tmp, sealed)
  try {
    await rename(tmp, file)
  } catch {
    await writeFile(file, sealed)
    try {
      await unlink(tmp)
    } catch {
      /* ignore */
    }
  }
}

/** Migra JSON plaintext legado → cifrado (uma vez). */
export async function migrateSessionDirToEncrypted(folder: string) {
  if (!existsSync(folder)) return { migrated: 0 }
  const names = await readdir(folder)
  let migrated = 0
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const path = join(folder, name)
    const st = await stat(path).catch(() => null)
    if (!st?.isFile()) continue
    const raw = await readFile(path)
    if (isSealedBytes(raw)) continue
    // valida JSON antes de cifrar
    JSON.parse(raw.toString('utf8'))
    await writeFile(path, sealBytes(raw))
    migrated++
  }
  return { migrated }
}

export async function useEncryptedAuthState(folder: string) {
  await mkdir(folder, { recursive: true })
  await migrateSessionDirToEncrypted(folder)

  const fixFileName = (file?: string) =>
    file?.replace(/\//g, '__')?.replace(/\\/g, '__')?.replace(/:/g, '-')

  const credsFile = join(folder, 'creds.json')
  let creds = (await readJson<AuthenticationCreds>(credsFile)) || initAuthCreds()

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const out: { [id: string]: SignalDataTypeMap[T] } = {}
          for (const id of ids) {
            const file = join(folder, `${fixFileName(`${type}-${id}`)}.json`)
            const data = await readJson<SignalDataTypeMap[T]>(file)
            if (data) {
              if (type === 'app-state-sync-key') {
                out[id] = proto.Message.AppStateSyncKeyData.fromObject(
                  data as object,
                ) as unknown as SignalDataTypeMap[T]
              } else {
                out[id] = data
              }
            }
          }
          return out
        },
        set: async (data: { [T in keyof SignalDataTypeMap]?: { [id: string]: SignalDataTypeMap[T] | null } }) => {
          for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
            const rows = data[category]
            if (!rows) continue
            for (const id of Object.keys(rows)) {
              const value = rows[id]
              const file = join(folder, `${fixFileName(`${category}-${id}`)}.json`)
              if (value) await writeJson(file, value)
              else {
                try {
                  await unlink(file)
                } catch {
                  /* ignore */
                }
              }
            }
          }
        },
      },
    },
    saveCreds: async () => {
      await writeJson(credsFile, creds)
    },
  }
}
