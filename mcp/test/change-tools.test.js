// undo_last_change of a change to the workout in progress: what the phone made of it, as it is now.
import { describe, test, expect, beforeEach } from 'vitest'
import { undoLastChange } from '../src/change-tools.js'
import { _resetWriteWindow } from '../src/write-core.js'

const env = { OPENGYM_URL: 'http://127.0.0.1:1', OPENGYM_TOKEN: 'tok.x' }
const undo = body => undoLastChange.handler({ confirm: true, idempotency_key: 'undo-key-1' }, { env, fetchImpl: async url =>
  new Response(JSON.stringify(url.endsWith('/me') ? { user: { id: 'u1' } } : { id: 'b_1', undoes: 'c_1', ...body }), { status: url.endsWith('/me') ? 200 : 202 }) })
beforeEach(() => _resetWriteWindow())

describe('an undo that goes through the phone', () => {
  for (const status of ['queued', 'delivered']) {
    test(status + ': waiting, and not done', async () => {
      expect(await undo({ status, queued: true })).toMatchObject({ saved: false, queued: true, status, applied_on_phone: false, operation_id: 'b_1', undoes: 'c_1' })
    })
  }
  for (const status of ['rejected', 'expired']) {
    // An api from before it told the two apart says queued: true with every status.
    test(status + ': neither done nor waiting', async () => {
      const r = await undo({ status, queued: true, replayed: true })
      expect(r).toMatchObject({ saved: false, status, applied_on_phone: false, replayed: true, operation_id: 'b_1', undoes: 'c_1' })
      expect(r.queued).toBeUndefined()
      expect(JSON.stringify(r)).not.toMatch(/once get_active_session/)
      expect(r.message).toMatch(/not undone.*new idempotency_key/)
    })
  }
  for (const status of ['applied', 'partial']) {
    test(status + ': done', async () => {
      const r = await undo({ status, queued: true, replayed: true })
      expect(r).toMatchObject({ saved: true, status, applied_on_phone: true, undone: 'c_1' })
      expect(r.queued).toBeUndefined()
    })
  }
})
