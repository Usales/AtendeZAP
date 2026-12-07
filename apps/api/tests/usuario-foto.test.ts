import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  clearUsuarioFotos,
  deleteUsuarioFoto,
  readUsuarioFoto,
  saveUsuarioFoto,
  usuarioFotoAbs,
  usuarioFotoUrl,
} from '../src/usuario-foto.js'

const tinyPng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('usuario-foto', () => {
  it('salva, lê e apaga foto de perfil', () => {
    const userId = `test-${Date.now()}`
    const saved = saveUsuarioFoto(userId, 'x.png', 'image/png', tinyPng)
    assert.ok(saved.file.endsWith('.png'))
    assert.equal(usuarioFotoUrl(userId), `/api/usuarios/${userId}/foto`)
    const abs = usuarioFotoAbs(userId, saved.file)
    assert.equal(existsSync(abs), true)
    const buf = readUsuarioFoto(userId, saved.file)
    assert.ok(buf && buf.length > 0)
    deleteUsuarioFoto(userId, saved.file)
    assert.equal(existsSync(abs), false)
    clearUsuarioFotos(userId)
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../uploads/usuarios', userId)
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  })
})
