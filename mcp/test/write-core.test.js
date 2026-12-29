// What every write tool shares (write-core.js), against a stand-in api that keeps a journal the way
// the server does: dry runs, revisions, idempotency keys, budgets and what a token lacks.
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import http from 'node:http'
import { writeProfile, idemOf, _resetWriteWindow } from '../src/write-core.js'
import { updateRoutineTool, createRoutineTool, routineChanges } from '../src/routine-tools.js'
import { logWorkout } from '../src/write-tools.js'
import { restoreWorkout } from '../src/workout-tools.js'
import { missingOf, toolAllowed, TOOL_NEEDS, instructionsFor, scopeAnswer, scopeError } from '../src/access.js'
import { ALL_TOOLS } from '../src/server.js'

const DOC = () => ({
  unit: 'kg', workouts: [], customEx: [], exWeights: {}, week: { 1: ['r1'] }, dayPlan: {}, _wid: 'w-1', _ts: 1,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 5, weight: 100, mode: 'reps' }] }],
})
let api
async function stub(doc, { journal = true } = {}) {
  const s = { doc, rev: 7, puts: [], changes: [], before: null }
  const server = http.createServer(async (req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    const url = new URL(req.url, 'http://x')
    if (url.pathname === '/api/me') return send(200, { user: { id: 'u1', name: 'Ana' } })
    if (url.pathname === '/api/changes' && journal) return send(200, { deleted: s.deleted || [], changes: s.changes.filter(c => c.idem?.key === url.searchParams.get('idem')) })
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
      s.rev++
      const id = 'c' + s.puts.length
      if (journal) s.changes.push({ id, rev: s.rev, idem: body.change.idem, result: body.change.result })
      return send(200, { ok: true, rev: s.rev, ...(journal ? { change_id: id } : {}) })
    }
    send(404, { error: 'not found' })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return Object.assign(s, { server, env: { OPENGYM_URL: `http://127.0.0.1:${server.address().port}`, OPENGYM_TOKEN: 'tok.x' } })
}
beforeEach(async () => { _resetWriteWindow(); api = await stub(DOC()) })
afterEach(() => api.server.close())
const update = p => updateRoutineTool.handler({ routine_id: 'r1', ...p }, { env: api.env })

describe('one path for every write', () => {
  test('a save says what changed, before and after, with the revision and the journal entry', async () => {
    const r = await update({ exercises: [{ exercise: '0025', sets: 5, weight: 90 }] })
    expect(r).toMatchObject({ saved: true, revision: 8, change_id: 'c1', routine: { id: 'r1' } })
    expect(r.changed).toEqual([{ what: 'barbell bench press', before: '3 × 5 · 100 kg', after: '5 × 5 · 90 kg' }])
    expect(api.puts[0].change).toMatchObject({ via: 'mcp', tool: 'update_routine', summary: 'Changed the routine "Push"' })
    expect(api.puts[0].change.idem).toBeUndefined()
  })

  test('dry_run gives the same changes and sends nothing', async () => {
    const r = await update({ name: 'Press', dry_run: true, idempotency_key: 'key-dry-1' })
    expect(r).toMatchObject({ saved: false, dry_run: true, revision: 7, changed: [{ what: 'name', before: 'Push', after: 'Press' }], would_save: { routine: { name: 'Press' } } })
    expect(api.puts).toHaveLength(0)
    expect(api.doc.routines[0].name).toBe('Push')
  })

  test('a deleted workout comes back with the kept weights that went with it, where the journal has them', async () => {
    // 100 kg that day, held at 105 by hand since: the workout alone would only say 100.
    const value = { id: 'w9', d: '2026-10-20', start: 1, end: 2, name: 'Push', prs: ['0025'], entries: [{ id: '0025', sets: [{ w: 100, r: 5, done: true }], topW: 100, target: { id: '0025' } }] }
    const row = { key: 'workouts', id: 'w9', at: 1, value }
    api.deleted = [{ ...row, exWeights: { '0025': { w: 105, d: '2026-10-20' } } }]
    const r = await restoreWorkout.handler({ workout_id: 'w9' }, { env: api.env })
    expect(r).toMatchObject({ saved: true, workout_id: 'w9' })
    expect(api.doc.exWeights['0025']).toEqual({ w: 105, d: '2026-10-20' })
    // A server that does not keep them: the workout's own record.
    api.server.close()
    api = await stub(DOC())
    api.deleted = [row]
    expect((await restoreWorkout.handler({ workout_id: 'w9' }, { env: api.env })).saved).toBe(true)
    expect(api.doc.exWeights['0025']).toEqual({ w: 100, d: '2026-10-20' })
  })

  test('nothing to change is not a save', async () => {
    const r = await update({ name: 'Push' })
    expect(r).toMatchObject({ saved: false, unchanged: true, revision: 7 })
    expect(api.puts).toHaveLength(0)
  })

  test('the same key twice is one change, and the answer is the first one', async () => {
    const p = { name: 'Legs', exercises: [{ exercise: '0025' }], idempotency_key: 'make-legs-1' }
    const a = await createRoutineTool.handler(p, { env: api.env })
    const b = await createRoutineTool.handler(p, { env: api.env })
    expect(a).toMatchObject({ saved: true, change_id: 'c1' })
    expect(b).toMatchObject({ saved: true, replayed: true, change_id: 'c1', routine: { id: a.routine.id } })
    expect(api.puts).toHaveLength(1)
    const other = await createRoutineTool.handler({ ...p, name: 'Arms' }, { env: api.env }).catch(e => e)
    expect(other.code).toBe('EIDEMPOTENCY')
  })

  test('the key is of what was asked, not of how the answer is wanted', () => {
    const base = { routine_id: 'r1', name: 'X', idempotency_key: 'kkkkkkkk' }
    expect(idemOf('t', { ...base, verbose: true, expected_revision: 4 })).toEqual(idemOf('t', { name: 'X', routine_id: 'r1', idempotency_key: 'kkkkkkkk' }))
    expect(idemOf('t', { ...base, name: 'Y' }).hash).not.toBe(idemOf('t', base).hash)
    expect(idemOf('other', base).hash).not.toBe(idemOf('t', base).hash)
    expect(idemOf('t', { name: 'X' })).toBe(null)
  })

  test('a server without a journal: saved, and the key is said not to have counted', async () => {
    api.server.close()
    api = await stub(DOC(), { journal: false })
    const r = await update({ name: 'Press', idempotency_key: 'key-old-1' })
    expect(r).toMatchObject({ saved: true, change_id: null, idempotency: expect.stringContaining('not supported') })
  })

  test('expected_revision: a phone saving in between is a conflict with what is there now, not a retry', async () => {
    api.before = () => { api.doc = { ...api.doc, routines: [{ ...api.doc.routines[0], name: 'Push A' }] }; api.rev = 8 }
    const r = await update({ name: 'Press', expected_revision: 7 })
    expect(r).toMatchObject({ saved: false, conflict: true, code: 'CONFLICT', expected_revision: 7, revision: 8, current: { routine: { name: 'Push A' } } })
    expect(api.puts).toHaveLength(1)
    expect((await update({ name: 'Press', expected_revision: 7 })).conflict).toBe(true)
    expect(api.puts).toHaveLength(1)
  })

  test('without it, the change is made again on what the phone saved', async () => {
    api.before = () => { api.doc = { ...api.doc, restSec: 60 }; api.rev = 8 }
    expect(await update({ name: 'Press' })).toMatchObject({ saved: true, revision: 9 })
    expect(api.doc).toMatchObject({ restSec: 60, routines: [{ name: 'Press' }] })
  })

  test('every problem is answered at once and nothing is sent', async () => {
    const r = await writeProfile({ tool: 't', env: api.env, change: () => ({ problems: [{ code: 'a' }, { code: 'b' }] }) })
    expect(r).toMatchObject({ saved: false, problems: [{ code: 'a' }, { code: 'b' }] })
    expect(api.puts).toHaveLength(0)
  })

  test('log_workout keeps its own fields next to the shared ones', async () => {
    const r = await logWorkout.handler({ exercises: [{ exercise: '0025', sets: [{ reps: 5, weight: 80 }] }] }, { env: api.env })
    expect(r).toMatchObject({ logged: true, saved: true, change_id: 'c1', revision: 8, workout_id: expect.any(String), exercises: [{ id: '0025' }] })
    expect(r.changed[0].after).toBe('Workout: 1 exercise, 1 set')
  })
})

test('a reordered routine is told as an order, an added and a removed exercise as such', () => {
  const x = (id, summary) => ({ id, name: id, summary })
  expect(routineChanges({ name: 'A', exercises: [x('a', '1'), x('b', '2')] }, { name: 'A', exercises: [x('b', '2'), x('a', '1')] }))
    .toEqual([{ what: 'order', before: ['a', 'b'], after: ['b', 'a'] }])
  expect(routineChanges({ exercises: [x('a', '1')] }, { exercises: [x('b', '2')] }))
    .toEqual([{ what: 'b', before: null, after: '2' }, { what: 'a', before: '1', after: null }])
})

describe('what a token lacks', () => {
  test('every tool says what it needs, so none is refused to every token', () => {
    for (const t of ALL_TOOLS) expect(TOOL_NEEDS[t.name], t.name).toBeTruthy()
  })
  test('a token from before deleting was a permission keeps it; a new one needs it ticked', () => {
    expect(toolAllowed('delete_routine', { plans: 'apply' })).toBe(true)
    expect(toolAllowed('delete_routine', { plans: 'apply', delete: 'off' })).toBe(false)
    expect(missingOf(TOOL_NEEDS.delete_workout, { workouts: 'view', delete: 'off' })).toEqual([['workouts', 'apply'], ['delete', 'apply']])
    // the workout in progress is never given to an old token
    expect(toolAllowed('get_active_session', { workouts: 'apply', plans: 'apply' })).toBe(false)
  })
  test('the answer names the row in Settings, for a token and for a connection', () => {
    const a = scopeAnswer(scopeError([['session', 'apply']]))
    expect(a).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'session', level: 'apply' }] })
    expect(a.hint).toMatch(/Settings.*Workout in progress at "Change directly".*next call.*connect openGym again/)
  })
  test('the instructions follow the scopes', () => {
    const none = instructionsFor(null)
    expect(none).not.toMatch(/Not allowed yet/)
    const v = instructionsFor({ workouts: 'view', plans: 'apply', delete: 'off' })
    expect(v).toMatch(/This connection may: .*set_day_plan/)
    expect(v).toMatch(/Not allowed yet: .*correct a logged workout \(needs Workouts at "Change directly"\)/)
  })
})
