// What every write tool shares (write-core.js), against a stand-in api that keeps a journal the way
// the server does: dry runs, revisions, idempotency keys, budgets and what a token lacks.
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import { writeProfile, idemOf, _resetWriteWindow } from '../src/write-core.js'
import { updateRoutineTool, createRoutineTool, deleteRoutineTool, routineChanges } from '../src/routine-tools.js'
import { logWorkout } from '../src/write-tools.js'
import { restoreWorkout, deleteWorkout } from '../src/workout-tools.js'
import { missingOf, toolAllowed, TOOL_NEEDS, instructionsFor, scopeAnswer, scopeError } from '../src/access.js'
import { ALL_TOOLS } from '../src/server.js'
import { TOOLS } from '../src/tools.js'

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
    if (url.pathname === '/api/changes' && journal) s.asked = (s.asked || 0) + 1
    if (url.pathname === '/api/changes' && journal) return send(200, { deleted: s.deleted || [], changes: s.changes.filter(c => c.idem?.key === url.searchParams.get('idem')) })
    if (url.pathname === '/api/data' && req.method === 'GET') return send(200, { state: s.doc, rev: s.rev })
    if (url.pathname === '/api/data') {
      let raw = ''
      for await (const c of req) raw += c
      const body = JSON.parse(raw)
      s.puts.push(body)
      if (s.refuse) return send(...s.refuse)
      s.before?.()
      s.before = null
      if (body.baseRev !== s.rev) return send(409, { error: 'conflict', rev: s.rev, state: s.doc })
      if (s.takesNothing) return send(200, { ok: true, unchanged: true, rev: s.rev })
      s.doc = body.state
      s.rev++
      const id = 'c' + s.puts.length
      if (journal && !s.rolledBack) s.changes.push({ id, rev: s.rev, idem: body.change.idem, result: body.change.result })
      return send(200, { ok: true, rev: s.rev, ...(journal && !s.rolledBack ? { change_id: id } : {}) })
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

  test('the bar an older app left in the other unit is read right, and goes back as it was', async () => {
    const e = w => ({ id: '1463', topW: w, target: { id: '1463', mode: 'reps', loadType: 'per_side', loadBase: 45, loadUnit: 'kg' }, sets: [{ w, r: 10, done: true }] })
    const was = { workouts: [{ id: 'w1', d: '2026-10-11', vol: 440, entries: [e(44)] }, { id: 'w2', d: '2026-10-12', vol: 550, entries: [e(55)] }], active: { id: 'a1', d: '2026-10-20', entries: [e(44)] } }
    Object.assign(api.doc, structuredClone(was), { unit: 'lb', unitSet: { at: 1, convert: true } })
    await update({ name: 'Press' })
    expect({ workouts: api.puts[0].state.workouts, active: api.puts[0].state.active }).toEqual(was)
    // One the change is about goes whole, in one unit, and the other stays.
    let seen
    await writeProfile({ tool: 't', env: api.env, change: S => { seen = S.active.entries[0].target; S.workouts[0].name = 'Legs'; return { summary: 's', changed: [{ what: 'name' }] } } })
    expect(seen).toMatchObject({ loadBase: 99, loadUnit: 'lb' })
    expect(api.puts[1].state.workouts).toEqual([expect.objectContaining({ name: 'Legs', vol: 1870, entries: [expect.objectContaining({ target: expect.objectContaining({ loadBase: 99, loadUnit: 'lb' }) })] }), was.workouts[1]])
    expect(api.puts[1].state.active).toEqual(was.active)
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

  describe('deleting and bringing back', () => {
    const W9 = { id: 'w9', d: '2026-10-20', start: 1, end: 2, name: 'Push', prs: ['0025'], entries: [{ id: '0025', sets: [{ w: 100, r: 5, done: true }], topW: 100, target: { id: '0025' } }] }
    const kept = extra => ({ key: 'workouts', id: 'w9', at: 1, value: structuredClone(W9), exWeights: { '0025': { w: 100, d: '2026-10-20' } }, ...extra })
    const old = async doc => { api.server.close(); api = await stub(doc, { journal: false }) }
    const del = p => deleteWorkout.handler({ workout_id: 'w9', confirm: true, ...p }, { env: api.env })
    const back = p => restoreWorkout.handler({ workout_id: 'w9', ...p }, { env: api.env })

    test('a workout is deleted only where the server keeps a copy: asked first, and asked of the save', async () => {
      api.doc.workouts = [structuredClone(W9)]
      expect(await del()).toMatchObject({ saved: true, change_id: 'c1' })
      expect(api.puts[0].change.require_journal).toBe(true)
      await old({ ...DOC(), workouts: [structuredClone(W9)] })
      for (const p of [{}, { dry_run: true }, { idempotency_key: 'del-old-1' }]) {
        const e = await del(p).catch(x => x)
        expect(e).toMatchObject({ code: 'EUNSUPPORTED', message: expect.stringMatching(/nothing was deleted/i) })
      }
      expect(api.puts).toHaveLength(0)
      expect(api.doc.workouts).toHaveLength(1)
    })

    test('a copy the server could not write: nothing deleted, and no promise of a way back', async () => {
      api.doc.workouts = [structuredClone(W9)]
      api.refuse = [503, { error: 'no', code: 'ENOJOURNAL' }]
      const e = await del().catch(x => x)
      expect(e).toMatchObject({ code: 'ENOJOURNAL', message: expect.stringMatching(/nothing was (deleted|saved)/i) })
    })

    // The server was rolled back between the question whether it keeps a copy and the save.
    describe('no copy was kept after all', () => {
      const at = Date.parse('2026-10-20T10:00:00Z')
      const whole = (sets, entry = {}, over = {}) => ({ id: 'w9', d: '2026-10-20', start: at, end: at + 45 * 60000, name: 'Push', routineIds: ['r1'], routineId: 'r1', prs: ['0025'], bw: 80, vol: 1, note: 'good', entries: [{ id: '0025', eid: 'e1', topW: 100, target: { id: '0025', sets: 3 }, note: 'slow', sets, ...entry }], ...over })
      const lose = async w => {
        api.doc = { ...DOC(), tz: 'UTC', workouts: [structuredClone(w)] }
        api.rolledBack = true
        const r = await del()
        expect(r).toMatchObject({ saved: true, change_id: null, undoable: false, unit: 'kg', warning: expect.stringMatching(/no copy/) })
        expect(r.restore).toBeUndefined()
        expect(api.doc.workouts).toEqual([])
        return r
      }
      const set = o => ({ w: 100, r: 5, done: true, sid: 's1', at: at + 1, ...o })

      test('what log_workout carries whole comes with the call that writes it', async () => {
        const w = whole([set({ rir: 0 }), set({ w: 97.5, r: 8, failure: true, rpe: 9.5 }), set({ w: 0, r: 12, weightOrigin: 'manual' })])
        const r = await lose(w)
        expect(r).not.toHaveProperty('cannot_log_again')
        expect(r.deleted_workout).toEqual(w)
        expect(r.log_again).toMatchObject({ date: w.d, start: '10:00', duration_min: 45, name: 'Push', note: 'good', bodyweight: 80, unit: 'kg' })
        expect((await logWorkout.handler(r.log_again, { env: api.env })).saved).toBe(true)
        const [now] = api.doc.workouts
        expect([now.d, now.start, now.end, now.name, now.note, now.bw, now.entries[0].note]).toEqual([w.d, w.start, w.end, w.name, w.note, w.bw, 'slow'])
        expect(now.entries[0].sets).toEqual([{ w: 100, r: 5, done: true, rir: 0 }, { w: 97.5, r: 8, done: true, failure: true, rpe: 9.5 }, { w: 0, r: 12, done: true }])
      })

      test('warm-ups, one side left out, tempo and a rest of its own: no call is offered, the record is handed over whole', async () => {
        const w = whole([
          set({ w: 6, r: 5, warmup: true }),
          set({ w: 12, r: 15, done: false, tempo: '3-1-1-0', restSec: 45, sides: { L: { w: 12, r: 8, done: true }, R: { w: 16, r: 7, done: false } } }),
        ])
        const r = await lose(w)
        expect(r).not.toHaveProperty('log_again')
        expect(r.cannot_log_again).toEqual(['warm-up sets', 'reps per side', 'tempo', 'rest per set'])
        for (const why of r.cannot_log_again) expect(r.warning).toContain(why)
        expect(r.warning).not.toMatch(/`log_again`/)
        expect(r.deleted_workout).toEqual(w)
      })

      test('anything else log_workout would drop or change is a reason, one nobody thought of too', async () => {
        const why = async (...a) => { const r = await lose(whole(...a)); expect(r.log_again).toBeUndefined(); return r.cannot_log_again }
        expect(await why([set(), set({ done: false })])).toEqual(['sets that were not done'])
        expect(await why([set({ type: 'dropset', drops: [{ w: 80, r: 5 }] })])).toEqual(['drop sets and rest-pause'])
        expect(await why([set({ note: 'grip', tag: 'pause' })])).toEqual(['notes on a set', 'tags on a set'])
        expect(await why([set({ somethingNew: 1 })])).toEqual(['somethingNew'])
        expect(await why([set()], { sg: 'a', noProg: true })).toEqual(['supersets', 'not counted for progression'])
        expect(await why([set()], {}, { hr: { avg: 120 }, circuits: [{ rounds: 3 }] })).toEqual(['heart rate', 'circuits'])
        expect(await why([set({ r: 5.5 })])).toEqual([expect.stringMatching(/reps/)])
        expect(await why([set()], { note: 'n'.repeat(281) })).toEqual(['the note of an exercise'])
        expect(await why([set()], { target: { id: '0025', dbLoad: 'each' } })).toEqual(['what a weight counts'])
        // Said then and not now: the same numbers would count as another weight.
        expect(await why([set()], { target: { id: '0025', loadType: 'per_side', loadBase: 20 } })).toEqual(['what a weight counts'])
        expect(await why([set()], {}, { end: undefined })).toEqual(['when it was and how long it took'])
        expect(await why([set()], {}, { gym: { id: 'gone', name: 'Old gym' } })).toEqual([expect.stringMatching(/gym/)])
      })

      test('cardio keeps its distance, and a form video is counted out, never handed over', async () => {
        const run = whole([{ min: 30, speed: 10, km: 5, incline: 1, done: true }], { id: '3666', target: { id: '3666', mode: 'cardio' } })
        const r = await lose(run)
        expect(r.cannot_log_again).toBeUndefined()
        expect(r.log_again.exercises[0].sets).toEqual([{ minutes: 30, distance: 5, incline: 1 }])
        const sled = await lose(whole([{ m: 40, w: 80, done: true }, { m: 25, w: 100, failure: true, done: true }], { target: { id: '0025', mode: 'distance' } }))
        expect(sled.log_again.exercises[0].sets).toEqual([{ metres: 40, weight: 80 }, { metres: 25, weight: 100, failure: true }])
        const v = await lose(whole([set({ media: [{ kind: 'video', hash: 'a'.repeat(64) }] })]))
        expect(v.cannot_log_again).toEqual(['photos and videos'])
        expect(JSON.stringify(v)).not.toMatch(/a{64}/)
      })
    })

    test('a routine is deleted by an older server as before, and the answer says it does not come back', async () => {
      const p = { routine_id: 'r1', confirm: true, expected_revision: 7 }
      const yes = await deleteRoutineTool.handler({ ...p, dry_run: true }, { env: api.env })
      expect(yes).not.toHaveProperty('undoable')
      expect(await deleteRoutineTool.handler(p, { env: api.env })).not.toHaveProperty('undoable')
      expect(api.puts[0].change.require_journal).toBeUndefined()
      await old(DOC())
      const no = { undoable: false, warning: expect.stringMatching(/cannot be (undone|brought back)/) }
      expect(await deleteRoutineTool.handler({ ...p, dry_run: true }, { env: api.env })).toMatchObject({ dry_run: true, ...no })
      expect(await deleteRoutineTool.handler(p, { env: api.env })).toMatchObject({ saved: true, change_id: null, ...no })
      expect(api.doc.routines).toEqual([])
    })

    test('a workout deleted in kg comes back in lb where the profile is in lb by now', async () => {
      api.doc = { ...DOC(), unit: 'lb', unitSet: { at: 5, convert: true } }
      api.deleted = [kept({ unit: 'kg' })]
      expect((await back()).saved).toBe(true)
      expect(api.doc.workouts[0].entries[0].sets[0].w).toBe(220.5)
      expect(api.doc.exWeights['0025'].w).toBe(220.5)
    })

    test('the save names what it brings back', async () => {
      api.deleted = [kept()]
      await back()
      expect(api.puts[0].change.restores).toEqual({ type: 'workout', id: 'w9' })
    })

    test('a profile reset while it was on its way is not given the workout back', async () => {
      const reset = () => { api.doc = { ...DOC(), resetAt: 9, workouts: [], exWeights: {} }; api.rev++; api.deleted = [] }
      // Between the trash and the save.
      api.deleted = [kept()]
      api.before = reset
      expect(await back()).toMatchObject({ saved: false, problems: [{ code: 'not_found' }] })
      expect(api.puts).toHaveLength(1)
      expect(api.doc.workouts).toEqual([])
      // Told by the server, on the save itself.
      api.deleted = [kept()]
      api.refuse = [410, { error: 'gone', code: 'EGONE' }]
      expect(await back()).toMatchObject({ saved: false, problems: [{ code: 'not_found' }] })
      expect(api.doc.workouts).toEqual([])
    })

    test('the trash is read after the profile it is put into, never before', async () => {
      const seen = []
      const spy = (url, o) => { seen.push(`${o?.method || 'GET'} ${new URL(url).pathname}`); return fetch(url, o) }
      api.deleted = [kept()]
      await restoreWorkout.handler({ workout_id: 'w9' }, { env: api.env, fetchImpl: spy })
      expect(seen.slice(-3)).toEqual(['GET /api/data', 'GET /api/changes', 'PUT /api/data'])
    })
  })

  test('nothing to change is not a save', async () => {
    const r = await update({ name: 'Push' })
    expect(r).toMatchObject({ saved: false, unchanged: true, revision: 7 })
    expect(api.puts).toHaveLength(0)
  })

  test('a tool that says what it changed, and left the profile as it was, saved nothing', async () => {
    const write = change => writeProfile({ tool: 't', env: api.env, change: S => { change(S); return { summary: 'Did', changed: [{ what: 'x', before: 1, after: 2 }], shown: { id: 'r1' } } } })
    const none = { saved: false, unchanged: true, changed: [], change_id: null, revision: 7, id: 'r1', undo: expect.stringMatching(/undo_last_change/) }
    // Only stamps, the sync's own notes and the order of keys.
    expect(await write(S => {
      S._ts = 99; S.edited = { week: 99 }; S.deleted = { workouts: { w1: -99 } }
      const { id, ...r } = S.routines[0]
      S.routines[0] = { ...r, _ts: 99, _f: { name: 99 }, id }
      S.gymNotes = { 'g|1': { _ts: 99 } }
    })).toMatchObject(none)
    expect(api.puts).toHaveLength(0)
    // The server compares too, and what it did not take is not called saved.
    api.takesNothing = true
    expect(await write(S => { S.restSec = 1 })).toMatchObject(none)
    expect(api.puts).toHaveLength(1)
    api.takesNothing = false
    for (const real of [S => { S.routines[0].ex.push({ id: '2265' }) }, S => { S.week[1] = [] }, S => { S.bodyweight = [{ d: '2026-10-20', w: 80, t: 5 }] }, S => { S.bodyweight[0].ins = [{ id: 'a', at: '07:00', w: 80, t: 5 }] }]) {
      expect(await write(real)).toMatchObject({ saved: true, change_id: expect.any(String) })
    }
  })

  test('saved without an entry in the journal: an undo would take back another change, and the answer says so', async () => {
    api.rolledBack = true
    expect(await update({ name: 'Press' })).toMatchObject({ saved: true, change_id: null, undoable: false, warning: expect.stringMatching(/undo_last_change.*earlier/) })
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
  test('a token that only reads is told it may see the changes, and that undoing is what is missing', () => {
    const [may, not] = instructionsFor({ workouts: 'view', plans: 'view', delete: 'off' }).split('Not allowed yet:')
    expect(may).toContain('list_changes')
    expect(not).not.toContain('see what was changed')
    expect(may).not.toContain('undo_last_change')
    expect(not).toContain('take a change back')
  })
  test('every tool that changes something, or finds the change, shows a call', () => {
    const OLD = ['log_workout', 'create_routine', 'update_routine', 'delete_routine']
    for (const t of ALL_TOOLS) {
      if (TOOLS.includes(t) || OLD.includes(t.name)) continue
      const said = /Example[^{]*(\{.*?\})\.(?: |$)/.exec(t.description)?.[1]
      expect(said, t.name).toBeTruthy()
      // Only what the tool takes.
      for (const [, k] of said.slice(1, -1).replace(/\[[^\]]*\]|\{.*\}/g, '').matchAll(/(?:^|, )([a-z_]+)/g)) expect(Object.keys(t.schema), t.name).toContain(k)
    }
  })
  test('a tool named anywhere exists, and every tool is in the instructions, the README and docs/MCP_REMOTE.md', () => {
    const names = new Set(ALL_TOOLS.map(t => t.name))
    const verbs = /\b(?:get|list|set_day|set_exercise|create|update|delete|restore|replace|undo|finish|discard|pin|skip|search|log|preview|estimate)_[a-z0-9_]+\b/g
    const fields = new Set(ALL_TOOLS.flatMap(t => Object.keys(t.schema)))
    const said = instructionsFor(null)
    for (const [where, text] of [['instructions', said], ...ALL_TOOLS.map(t => [t.name, t.description])]) {
      for (const [w] of text.matchAll(verbs)) if (w !== 'create_custom' && !fields.has(w)) expect(names.has(w), `${where} names ${w}`).toBe(true)
    }
    const rows = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('|')).join('\n')
    const readme = rows('../README.md'), docs = rows('../../docs/MCP_REMOTE.md')
    for (const n of names) {
      const word = new RegExp(`\\b${n}\\b`)
      expect([n, word.test(said), word.test(readme), word.test(docs)]).toEqual([n, true, true, true])
    }
  })
  test('the instructions follow the scopes', () => {
    const none = instructionsFor(null)
    expect(none).not.toMatch(/Not allowed yet/)
    const v = instructionsFor({ workouts: 'view', plans: 'apply', delete: 'off' })
    expect(v).toMatch(/This connection may: .*set_day_plan/)
    expect(v).toMatch(/Not allowed yet: .*correct a logged workout \(needs Workouts at "Change directly"\)/)
  })
})
