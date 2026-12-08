import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { HistorySyncType, historySyncSettled } from '../src/baileys/history-sync.js'

describe('history sync wait', () => {
  it('não encerra a espera no bootstrap', () => {
    assert.equal(historySyncSettled(HistorySyncType.INITIAL_BOOTSTRAP, 'complete'), false)
    assert.equal(historySyncSettled(HistorySyncType.RECENT, 'complete'), false)
    assert.equal(historySyncSettled(HistorySyncType.FULL, 'paused'), false)
    assert.equal(historySyncSettled(undefined, 'complete'), false)
    assert.equal(historySyncSettled(HistorySyncType.FULL, 'complete'), true)
  })
})
