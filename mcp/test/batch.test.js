// batch over a small api: what it takes, what it refuses, and how the one save is made.
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import http from 'node:http'
import { batch } from '../src/batch-tools.js'
import { ALL_TOOLS } from '../src/server.js'
import { SESSION_TOOLS } from '../src/session-tools.js'
import { _resetWriteWindow, WRITE_LIMIT } from '../src/write-core.js'

const DOC = () => ({
  unit: 'kg', restSec: 90, customEx: [], workouts: [], bodyweight: [], week: {}, dayPlan: {}, exWeights: {}, tz: 'Asia/Almaty', _ts: 1000,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 5, weight: 100, mode: 'reps' }] }, { id: 'r2', name: 'Pull', ex: [{ id: '2265', sets: 3, reps: 5, mode: 'reps' }] }],
})
let api
async function stub({ journal = true } = {}) {
  const s = { doc: DOC(), rev: 7, puts: [], other: [], before: null }
  s.server = http.createServer(async (req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    const url = new URL(req.url, 'http://x')
    if (url.pathname === '/api/me') return send(200, { user: { id: 'u1', name: 'Ana' } })
    if (url.pathname === '/api/changes' && journal) return send(200, { deleted: [], changes: [] })
    if (url.pathname === '/api/data' && req.method === 'GET') return send(200, { state: s.doc, rev: s.rev })
    if (url.pathname === '/api/data') {
      let raw = ''
      for await (const c of req) raw += c
      const body = JSON.parse(raw)
      s.puts.push(body)
      s.before?.()
      s.before = null
      if (body.baseRev !== s.rev) return send(409, { error: 'conflict', rev: s.rev, state: s.doc })
      s.doc = body.state
      return send(200, { ok: true, rev: ++s.rev, ...(journal ? { change_id: 'c' + s.puts.length } : {}) })
    }
    s.other.push(req.method + ' ' + url.pathname)
    send(404, { error: 'not found' })
  })
  await new Promise(r => s.server.listen(0, '127.0.0.1', r))
  s.env = { OPENGYM_URL: `http://127.0.0.1:${s.server.address().port}`, OPENGYM_TOKEN: 'tok.x' }
  return s
}
beforeEach(async () => { _resetWriteWindow(); api = await stub() })
afterEach(() => api.server.close())
const run = (operations, p = {}) => batch.handler({ operations, ...p }, { env: api.env })
const rename = (id, name) => ({ tool: 'update_routine', params: { routine_id: id, name } })
const log = (extra = {}) => ({ tool: 'log_workout', params: { date: '2026-03-02', name: 'Arms', exercises: [{ exercise: '0025', sets: [{ reps: 5, weight: 80 }] }], ...extra } })

describe('one save for all of them', () => {
  test('one PUT, each change with the number of its operation', async () => {
    const r = await run([rename('r1', 'A'), log(), rename('r1', 'B')])
    expect(r).toMatchObject({ saved: true, revision: 8, change_id: 'c1', summary: expect.stringMatching(/^3 changes: /) })
    expect(r.changed).toMatchObject([{ operation: 1, before: 'Push', after: 'A' }, { operation: 2 }, { operation: 3, before: 'A', after: 'B' }])
    expect(r.operations[1]).toMatchObject({ operation: 2, tool: 'log_workout', workout_id: expect.any(String), exercises: [{ id: '0025', name: 'barbell bench press' }] })
    expect(r.operations[1].exercises[0].sets).toBeUndefined()
    expect(api.puts).toHaveLength(1)
    expect(api.puts[0].change).toMatchObject({ via: 'mcp', tool: 'batch' })
    expect(api.doc.routines[0].name).toBe('B')
  })

  test('it is one of the hour\'s saves, not one for each', async () => {
    for (let i = 0; i < WRITE_LIMIT; i++) expect((await run([rename('r1', 'A' + i), rename('r2', 'B' + i)])).saved).toBe(true)
    await expect(run([rename('r1', 'X')])).rejects.toMatchObject({ code: 'ERATE' })
  })

  test('a phone saving in between: all of them again on what it saved', async () => {
    api.before = () => { api.doc = { ...api.doc, restSec: 60 }; api.rev = 8 }
    expect(await run([rename('r1', 'A'), rename('r2', 'B')])).toMatchObject({ saved: true, revision: 9 })
    expect(api.doc).toMatchObject({ restSec: 60, routines: [{ name: 'A' }, { name: 'B' }] })
  })

  test('what is so already does not stop the rest; all of it so already is no save', async () => {
    await run([log()])
    const r = await run([log(), rename('r1', 'Push'), rename('r2', 'B')])
    expect(r).toMatchObject({ saved: true, summary: 'Changed the routine "B"', operations: [{ operation: 1, unchanged: true, duplicate: true }, { operation: 2, unchanged: true }, { operation: 3 }] })
    expect(api.doc.workouts).toHaveLength(1)
    expect(await run([log(), rename('r2', 'B')])).toMatchObject({ saved: false, unchanged: true, changed: [] })
    expect(api.puts).toHaveLength(2)
  })

  test('operations that cancel each other out are no save: nothing sent, no change to undo, and it is said', async () => {
    const same = async (operations, touched) => {
      const start = structuredClone(api.doc), puts = api.puts.length
      const none = { saved: false, unchanged: true, changed: [], summary: expect.stringMatching(/as it was/) }
      expect(await run(operations, { dry_run: true }), touched).toMatchObject({ dry_run: true, ...none })
      const r = await run(operations, { idempotency_key: 'cancel-out-1' })
      expect(r, touched).toMatchObject({ ...none, change_id: null, undo: expect.stringMatching(/undo_last_change/), revision: api.rev })
      expect(api.puts).toHaveLength(puts)
      expect(api.doc).toEqual(start)
    }
    await same([rename('r1', 'Tmp'), rename('r1', 'Push')], 'routine')
    // A corrected workout and a check-in carry stamps of their own, which are no change of the user's.
    await run([log(), { tool: 'log_measurements', params: { date: '2026-03-02', values: { waist: 84 } } }])
    const workout_id = api.doc.workouts[0].id
    await same(['Legs', 'Arms'].map(name => ({ tool: 'update_workout', params: { workout_id, name } })), 'workout')
    await same([{ tool: 'delete_measurements', params: { date: '2026-03-02', confirm: true } }, { tool: 'log_measurements', params: { date: '2026-03-02', values: { waist: 84 } } }], 'check-in')
    // One that stays is a save, with only the way there told.
    expect(await run([rename('r1', 'Tmp'), rename('r1', 'Push'), rename('r2', 'B')])).toMatchObject({ saved: true, change_id: expect.any(String) })
  })

  test('verbose and a dry run give each operation in full', async () => {
    const dry = await run([log()], { dry_run: true })
    expect(dry).toMatchObject({ dry_run: true, operations: [{ would_log: { exercises: [{ sets: [{ weight: 80, reps: 5 }] }] } }] })
    expect(api.puts).toHaveLength(0)
    expect((await run([rename('r1', 'A')], { verbose: true })).operations[0].routine.exercises).toHaveLength(1)
  })
})

describe('nothing is saved when one of them cannot be', () => {
  const problemsOf = async (...a) => { const r = await run(...a); expect(r.saved).toBe(false); expect(api.puts).toHaveLength(0); return r.problems }

  test('a problem met while changing, after a good one', async () => {
    expect(await problemsOf([rename('r1', 'A'), rename('gone', 'B'), rename('r2', 'C')])).toMatchObject([{ operation: 2, tool: 'update_routine' }])
  })
  test('params the tool would not take, all said at once', async () => {
    expect(await problemsOf([{ tool: 'update_routine', params: { routine_id: 'r1', nmae: 'A' } }, { tool: 'log_workout', params: { exercises: [] } }, { tool: 'update_routine', params: { routine_id: 'r1' } }]))
      .toMatchObject([{ operation: 1, code: 'invalid' }, { operation: 2, field: 'exercises' }, { operation: 3, field: 'routine' }])
  })
  test('a deletion without its own yes, and a routine\'s without a revision', async () => {
    expect(await problemsOf([{ tool: 'delete_workout', params: { workout_id: 'w1' } }, { tool: 'delete_routine', params: { routine_id: 'r1', confirm: false } }], { expected_revision: 7 }))
      .toMatchObject([{ operation: 1, code: 'confirm' }, { operation: 2, code: 'confirm' }])
    expect(await problemsOf([{ tool: 'delete_routine', params: { routine_id: 'r1', confirm: true } }])).toMatchObject([{ operation: 1, field: 'expected_revision' }])
  })
  test('how to save belongs to the batch, and so does the one revision', async () => {
    expect(await problemsOf([{ tool: 'update_routine', params: { ...rename('r1', 'A').params, dry_run: true } }])).toMatchObject([{ operation: 1, field: 'dry_run' }])
    const del = { tool: 'delete_routine', params: { routine_id: 'r1', confirm: true, expected_revision: 6 } }
    expect(await problemsOf([del], { expected_revision: 7 })).toMatchObject([{ field: 'expected_revision' }])
    // The one the deletion names holds for the batch.
    expect(await run([rename('r2', 'B'), del])).toMatchObject({ conflict: true, expected_revision: 6, revision: 7 })
    expect(api.puts).toHaveLength(0)
  })
  test('tools with a way of their own, readers and names nobody has', async () => {
    const names = [...SESSION_TOOLS.map(t => t.name), 'batch', 'undo_last_change', 'restore_workout', 'nope']
    expect((await problemsOf(names.map(tool => ({ tool, params: { confirm: true } })))).map(p => [p.operation, p.tool, p.code])).toEqual(names.map((n, i) => [i + 1, n, 'not_in_batch']))
    expect(await problemsOf([{ tool: 'list_changes' }])).toMatchObject([{ operation: 1, code: 'not_in_batch' }])
    // One that is added later and writes past writeProfile is stopped before it does.
    const { apiConfig, apiFetch } = await import('../src/api-client.js')
    ALL_TOOLS.push({ name: 'own_way', schema: {}, handler: (_, { env, fetchImpl }) => apiFetch(apiConfig(env), '/api/own', { method: 'POST', body: {}, fetchImpl }) })
    try { expect(await problemsOf([rename('r1', 'A'), { tool: 'own_way' }])).toMatchObject([{ operation: 2, code: 'not_in_batch' }]) } finally { ALL_TOOLS.pop() }
    expect(api.other).toEqual([])
  })
  test('a server that keeps no copies deletes no workout in a batch either', async () => {
    api.server.close()
    api = await stub({ journal: false })
    await expect(run([rename('r1', 'A'), { tool: 'delete_workout', params: { workout_id: 'w1', confirm: true } }])).rejects.toMatchObject({ code: 'EUNSUPPORTED' })
    expect(api.puts).toHaveLength(0)
  })
  test('a deletion asks the server for the journal', async () => {
    await run([log()])
    await run([rename('r1', 'A'), { tool: 'delete_workout', params: { workout_id: api.doc.workouts[0].id, confirm: true } }])
    expect(api.puts[1].change.require_journal).toBe(true)
  })
})

test('the key stands for the changes: a yes or a revision given with them is not another request', async () => {
  const del = extra => [{ tool: 'delete_routine', params: { routine_id: 'r1', confirm: true, ...extra } }]
  await run(del({ expected_revision: 7 }), { idempotency_key: 'one-key-1' })
  await run([rename('r2', 'B')], { idempotency_key: 'one-key-1' })
  api.doc = DOC()
  await run(del({}), { idempotency_key: 'one-key-1', expected_revision: 9 })
  const [a, b, c] = api.puts.map(p => p.change.idem.hash)
  expect(c).toBe(a)
  expect(b).not.toBe(a)
})

// A tool that saves the profile and is added later belongs in a batch without being named here:
// this says so when one does not come to writeProfile.
test('every write tool but the named ones can be in a batch', async () => {
  const { collectWrite } = await import('../src/write-core.js')
  const out = new Set([...SESSION_TOOLS.map(t => t.name), 'batch', 'undo_last_change'])
  const params = { confirm: true, expected_revision: 7, name: 'x', favourite: true, routine_id: 'r1', workout_id: 'w1', exercise: '0025', exercises: [], days: {}, operations: [] }
  for (const t of ALL_TOOLS.filter(t => t.schema.idempotency_key && !out.has(t.name))) {
    expect((await collectWrite(() => t.handler(params, { env: api.env }))).write?.change, t.name).toBeTypeOf('function')
  }
  expect(api.puts).toHaveLength(0)
})
