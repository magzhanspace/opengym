// The workout in progress end to end: an assistant with a scoped token, the real api, and a phone
// that applies what it is sent with the app's own code (frontend/src/lib/session-ops.js).
import { describe, test, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import { startServer, phone, HAVE_API, ALL } from './real-server.mjs'
import { applySessionBatch } from '../../frontend/src/lib/session-ops.js'

const UID = 'u_live', LONELY = 'u_never', now = Date.now()
const row = (sid, w, r, done) => ({ sid, w, r, done: !!done })
const session = () => ({
  id: 'sess-1', d: '2026-12-29', start: now - 20 * 60000, name: 'Push', routineIds: ['r1'], cur: 0, bw: 80,
  entries: [
    { eid: 'e1', id: '0025', rid: 'r1', target: { id: '0025', sets: 3, reps: 5, weight: 100, mode: 'reps' }, sets: [row('a1', 100, 5, true), row('a2', 100, 5, true), row('a3', 100, 5)] },
    { eid: 'e2', id: '0294', rid: 'r1', target: { id: '0294', sets: 2, reps: 12, weight: 12, mode: 'reps' }, sets: [row('b1', 12, 12), row('b2', 12, 12)] },
  ],
})
const DOC = () => ({
  unit: 'kg', restSec: 120, customEx: [], workouts: [], exWeights: {}, week: { 1: ['r1'] }, dayPlan: {}, bodyweight: [], deleted: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 5, weight: 100, mode: 'reps', restSec: 180 }, { id: '0294', sets: 2, reps: 12, weight: 12, mode: 'reps' }] }],
})

describe.skipIf(!HAVE_API)('the workout in progress, assistant to phone', () => {
  let srv, ai, tel
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC(), [LONELY]: DOC() }, { TOKEN_LIVE_OPS_PER_HOUR: '1000' })
    ai = await srv.assistant((await srv.token(UID, ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  beforeEach(async () => {
    tel = phone(srv, UID, { ...DOC(), active: session() }, { apply: applySessionBatch })
    await tel.report()
    tel.run()
  })
  afterEach(() => tel.stop())
  const sets = eid => tel.S.active.entries.find(e => e.eid === eid)?.sets

  test('read: the exercises and sets with their ids, what is done, the revision', async () => {
    const r = await ai('get_active_session')
    expect(r).toMatchObject({ state: 'active', session_id: 'sess-1', phone: { online: true }, workout: { name: 'Push', current_eid: 'e1' } })
    expect(r.session_revision).toBe(tel.srev)
    expect(r.workout.exercises[0]).toMatchObject({ eid: 'e1', id: '0025', name: 'barbell bench press', sets_done: 2 })
    expect(r.workout.exercises[0].sets[2]).toMatchObject({ sid: 'a3', done: false, w: 100, r: 5 })
  })

  test('the third set lighter and the next exercise swapped, on the phone at once; done sets stay', async () => {
    const seen = await ai('get_active_session')
    const r = await ai('update_active_session', { expected_revision: seen.session_revision, operations: [
      { op: 'set_update', eid: 'e1', sid: 'a3', weight: 90 }, { op: 'exercise_replace', eid: 'e2', exercise: '0289' },
    ] })
    expect(r).toMatchObject({ saved: true, status: 'applied', applied_on_phone: true })
    expect(sets('e1').map(s => [s.w, s.done])).toEqual([[100, true], [100, true], [90, false]])
    expect(tel.S.active.entries.map(e => e.id)).toEqual(['0025', '0289'])
    expect(tel.S.active.cur).toBe(0)
    expect(r.changed.map(c => c.what)).toEqual(expect.arrayContaining(['barbell bench press: set 3', 'exercise']))
    // This workout only: the template is as it was.
    expect(srv.stored(UID).routines).toEqual(DOC().routines)
  })

  test('pounds for an exercise pinned to them reach the phone and the routine exactly, others to the tenth', async () => {
    const OTHER = 'u_lb', doc = { ...DOC(), exUnit: { '0294': { unit: 'lb', _ts: 1 }, '0289': { unit: 'lb', _ts: 1 } } }
    const own = await startServer({ [OTHER]: doc }), it = await own.assistant((await own.token(OTHER, ALL)).token)
    const p = phone(own, OTHER, { ...doc, active: session() }, { apply: applySessionBatch })
    try {
      await p.report()
      p.run()
      const r = await it('update_active_session', { unit: 'lb', save_to_routine: true, operations: [
        { op: 'set_update', eid: 'e1', sid: 'a3', weight: 45 }, { op: 'set_update', eid: 'e2', sid: 'b1', weight: 45 }, { op: 'set_update', eid: 'e2', sid: 'b2', weight: 45 },
        { op: 'exercise_add', exercise: '0289', sets: [{ weight: 50, reps: 8 }] },
      ] })
      expect(r).toMatchObject({ status: 'applied', routine: { saved: true } })
      expect(p.S.active.entries.map(e => e.sets.at(-1).w)).toEqual([20.4, 20.4117, 22.6796])
      expect(own.stored(OTHER).routines[0].ex.slice(1).map(x => x.weight)).toEqual([20.4117, 22.6796])
      // After a swap in the same call the weight is the new exercise's.
      await it('update_active_session', { unit: 'lb', operations: [{ op: 'exercise_replace', eid: 'e1', exercise: '0289', allow_done: true }, { op: 'set_add', eid: 'e1', weight: 45, reps: 5 }] })
      expect(p.S.active.entries[0].sets.at(-1).w).toBe(20.4117)
    } finally { p.stop(); await own.stop() }
  }, 30000)

  test('a carry in pounds keeps its metres and its exact weight, on the phone and in the routine', async () => {
    const OTHER = 'u_carry', CARRY = '2917', doc = { ...DOC(), exUnit: { [CARRY]: { unit: 'lb', _ts: 1 } } }
    const own = await startServer({ [OTHER]: doc }), it = await own.assistant((await own.token(OTHER, ALL)).token)
    const p = phone(own, OTHER, { ...doc, active: session() }, { apply: applySessionBatch })
    try {
      await p.report()
      p.run()
      const add = (...sets) => it('update_active_session', { unit: 'lb', save_to_routine: true, operations: [{ op: 'exercise_add', exercise: CARRY, sets }] })
      const slots = () => own.stored(OTHER).routines[0].ex.filter(x => x.id === CARRY)
      expect(await add({ metres: 40, weight: 45 }, { metres: 40, weight: 45 })).toMatchObject({ status: 'applied', routine: { saved: true } })
      expect(p.S.active.entries.at(-1).sets.map(s => [s.m, s.w])).toEqual([[40, 20.4117], [40, 20.4117]])
      expect(slots()).toEqual([expect.objectContaining({ mode: 'distance', sets: 2, m: 40, weight: 20.4117 })])
      // Different weights: the metres go in, the weight is said to be left out.
      const r = await add({ metres: 20, weight: 45 }, { metres: 20, weight: 50 })
      expect(r.routine, JSON.stringify(r.routine)).toMatchObject({ saved: true, left_alone: [{ op: 'exercise_add', reason: expect.stringMatching(/without a weight/) }] })
      expect(slots()[1]).toMatchObject({ mode: 'distance', sets: 2, m: 20 })
      expect(slots()[1].weight || 0).toBe(0)
      expect(await add({ metres: 40, weight: 45 }, { metres: 60, weight: 45 })).toMatchObject({ status: 'applied', routine: { saved: false } })
      expect(slots()).toHaveLength(2)
    } finally { p.stop(); await own.stop() }
  }, 30000)

  test('undo of a change to the workout goes through the phone too', async () => {
    await ai('update_active_session', { operations: [{ op: 'set_update', eid: 'e1', sid: 'a3', weight: 85 }] })
    expect(sets('e1')[2].w).toBe(85)
    const change = (await ai('list_changes', { limit: 1 })).changes[0]
    expect(change).toMatchObject({ by: { kind: 'mcp', name: 'Claude' }, undoable: true, items: [{ key: 'session', id: 'sess-1' }] })
    const r = await ai('undo_last_change', { confirm: true, change_id: change.change_id })
    expect(r).toMatchObject({ saved: false, queued: true, applied_on_phone: false, undoes: change.change_id, operation_id: expect.any(String) })
    const done = await ai('get_active_session', { operation_id: r.operation_id })
    expect(JSON.stringify(done)).toContain('"applied"')
    expect(sets('e1')[2].w).toBe(100)
  })

  test('dry_run and a wrong id send nothing', async () => {
    const before = structuredClone(tel.S.active)
    const dry = await ai('update_active_session', { dry_run: true, operations: [{ op: 'set_update', eid: 'e1', sid: 'a3', weight: 90 }] })
    expect(dry).toMatchObject({ saved: false, dry_run: true, changed: [{ what: 'barbell bench press: set 3', sid: 'a3' }] })
    const bad = await ai('update_active_session', { operations: [{ op: 'set_update', eid: 'nope', sid: 'a3', weight: 90 }, { op: 'exercise_remove', eid: 'nor-this' }] })
    expect(bad.saved).toBe(false)
    expect(bad.problems).toHaveLength(2)
    expect((await ai('get_active_session')).waiting).toEqual([])
    expect(tel.S.active).toEqual(before)
  })

  test('a done set is left alone, and it is said', async () => {
    const r = await ai('update_active_session', { operations: [{ op: 'set_update', eid: 'e1', sid: 'a1', weight: 50 }, { op: 'set_update', eid: 'e1', sid: 'a3', weight: 50 }] })
    expect(sets('e1').map(s => s.w)).toEqual([100, 100, 50])
    expect(r).toMatchObject({ status: 'partial' })
    expect(r.left_alone).toEqual([expect.objectContaining({ sid: 'a1', reason: 'set_done' })])
    expect(r.changed).toHaveLength(1)
  })

  test('the user types a set while the assistant changes others: nothing typed is lost', async () => {
    const seen = await ai('get_active_session')
    // Typed after the assistant looked, and still being typed in b1: the phone has not reported it.
    sets('e1')[2].w = 97.5
    tel.focus = [{ eid: 'e2', sid: 'b1' }]
    const r = await ai('update_active_session', { expected_revision: seen.session_revision, operations: [
      { op: 'set_update', eid: 'e1', sid: 'a3', weight: 60 }, { op: 'set_update', eid: 'e2', sid: 'b1', weight: 10 }, { op: 'set_update', eid: 'e2', sid: 'b2', weight: 10 },
    ] })
    expect(sets('e1')[2].w).toBe(97.5)
    expect(sets('e2').map(s => s.w)).toEqual([12, 10])
    expect(r).toMatchObject({ saved: true, status: 'partial', changed: [{ sid: 'b2' }] })
    expect(r.left_alone.map(p => [p.sid, p.reason])).toEqual([['a3', 'kept_user_value'], ['b1', 'kept_user_value']])
  })

  test('an exercise with a set the user changed meanwhile is neither swapped nor removed', async () => {
    await ai('get_active_session')
    // On the phone, not reported yet.
    sets('e2')[1].r = 9
    const r = await ai('update_active_session', { operations: [{ op: 'exercise_replace', eid: 'e2', exercise: '0289' }] })
    expect(tel.S.active.entries.map(e => e.id)).toEqual(['0025', '0294'])
    expect(r).toMatchObject({ saved: false, status: 'rejected', changed: [], left_alone: [{ eid: 'e2', reason: 'kept_user_value' }] })
  })

  test('operations of one call that touch the same set and exercise do not stand in each other\'s way', async () => {
    const operations = [{ op: 'set_update', eid: 'e1', sid: 'a3', weight: 90 }, { op: 'set_update', eid: 'e1', sid: 'a3', weight: 80 }, { op: 'set_add', eid: 'e1', weight: 60, reps: 8 }, { op: 'set_count', eid: 'e1', count: 5 }, { op: 'set_update', eid: 'e2', sid: 'b2', weight: 14 }, { op: 'exercise_replace', eid: 'e2', exercise: '0289' }]
    expect((await ai('update_active_session', { operations, dry_run: true })).left_alone).toBeUndefined()
    expect(await ai('update_active_session', { operations })).toMatchObject({ status: 'applied', applied_on_phone: true })
    expect(sets('e1')).toHaveLength(5)
    expect(sets('e1')[2].w).toBe(80)
    expect(tel.S.active.entries[1].id).toBe('0289')
  })

  test('a workout that moved on is a conflict with what is there now', async () => {
    const seen = await ai('get_active_session')
    sets('e1')[2].done = true
    await tel.report()
    const r = await ai('update_active_session', { expected_revision: seen.session_revision, operations: [{ op: 'set_update', eid: 'e1', sid: 'a3', weight: 60 }] })
    expect(r).toMatchObject({ saved: false, conflict: true, code: 'CONFLICT', current: { exercises: [{ eid: 'e1', sets_done: 3 }, {}] } })
    expect(sets('e1')[2].w).toBe(100)
  })

  test('the phone away: queued, never called done; applied once when it is back', async () => {
    tel.stop()
    const p = ai('update_active_session', { idempotency_key: 'later-0001', operations: [{ op: 'set_update', eid: 'e2', sid: 'b2', weight: 14 }] })
    const r = await p
    expect(r).toMatchObject({ saved: false, applied_on_phone: false })
    expect(['queued', 'delivered']).toContain(r.status)
    expect(r.message).toMatch(/Do not send it again/)
    const again = await ai('update_active_session', { idempotency_key: 'later-0001', operations: [{ op: 'set_update', eid: 'e2', sid: 'b2', weight: 14 }] })
    expect(again.operation_id).toBe(r.operation_id)
    await tel.report()
    expect(sets('e2')[1].w).toBe(14)
    expect(await ai('get_active_session', { operation_id: r.operation_id })).toMatchObject({ status: 'applied', applied_on_phone: true })
  }, 40000)

  test('save_to_routine is a second save: the template follows, or says why not', async () => {
    const r = await ai('update_active_session', { save_to_routine: true, operations: [{ op: 'set_update', eid: 'e2', sid: 'b1', weight: 14 }, { op: 'set_update', eid: 'e2', sid: 'b2', weight: 14 }] })
    expect(r).toMatchObject({ status: 'applied', routine: { saved: true, changed: [{ routine: 'Push' }] } })
    expect(srv.stored(UID).routines[0].ex[1]).toMatchObject({ id: '0294', sets: 2, reps: 12, weight: 14 })
    const noPlans = await srv.assistant((await srv.token(UID, { ...ALL, plans: 'view' })).token)
    const half = await noPlans('update_active_session', { save_to_routine: true, operations: [{ op: 'rest_set', eid: 'e2', seconds: 45 }] })
    expect(half).toMatchObject({ applied_on_phone: true, routine: { saved: false, code: 'ESCOPE', needs: [{ category: 'plans', level: 'apply' }] } })
  })

  test('finish and discard need the explicit yes; a workout going on is never replaced by a start', async () => {
    expect((await ai('start_session', { routine_ids: ['r1'] })).code).toBe('SESSION_ACTIVE')
    expect(await ai('finish_session', { confirm: true, dry_run: true })).toMatchObject({ dry_run: true, would_finish: { sets_done: 2, sets_left: 3 } })
    expect(JSON.stringify(await ai('discard_session', {}))).toMatch(/confirm/)
    expect(tel.S.active).toBeTruthy()
    expect(await ai('discard_session', { confirm: true })).toMatchObject({ applied_on_phone: true, workout: { sets_done: 2 } })
    expect(tel.S.active).toBe(null)
    expect((await ai('get_active_session')).state).toBe('none')
    expect(await ai('start_session', { routine_ids: ['r1'] })).toMatchObject({ applied_on_phone: true, routine_names: ['Push'] })
    expect(tel.S.active.routineIds).toEqual(['r1'])
    expect(await ai('finish_session', { confirm: true })).toMatchObject({ saved: false, problems: [{ code: 'nothing_logged' }] })
  })

  test('sets in another order reach the phone', async () => {
    expect(await ai('update_active_session', { operations: [{ op: 'set_move', eid: 'e1', sid: 'a3', to: 0 }] })).toMatchObject({ applied_on_phone: true, changed: [{ eid: 'e1' }] })
    expect(sets('e1').map(s => s.sid)).toEqual(['a3', 'a1', 'a2'])
  })

  test('the side still to do is changed on the phone while the other one is done', async () => {
    tel.S.active.entries = [{ ...tel.S.active.entries[1], sets: [{ sid: 'b1', w: 12, r: 20, sides: { L: { w: 12, r: 10, done: true }, R: { w: 12, r: 10 } } }] }]
    await tel.report()
    const r = await ai('update_active_session', { operations: [{ op: 'set_update', eid: 'e2', sid: 'b1', side: 'R', weight: 14, reps: 12 }] })
    expect(r).toMatchObject({ saved: true, status: 'applied', changed: [{ sid: 'b1', after: expect.stringContaining('R 14×12') }] })
    expect(sets('e2')[0].sides).toMatchObject({ L: { w: 12, r: 10, done: true }, R: { w: 14, r: 12 } })
  })
  test('a set with a video is told, and goes only with a yes, which says the video is gone', async () => {
    sets('e2')[1].media = [{ hash: 'c'.repeat(64), mime: 'video/mp4', kind: 'video' }]
    tel.S.active.entries[1].media = [{ hash: 'd'.repeat(64), mime: 'image/webp', kind: 'image' }]
    await tel.report()
    const seen = await ai('get_active_session')
    expect(seen.workout.exercises[1]).toMatchObject({ media: true, sets: [{ sid: 'b1' }, { sid: 'b2', media: true }] })
    expect(seen.workout.exercises[0]).not.toHaveProperty('media')
    expect(seen.workout.exercises[1].sets[0]).not.toHaveProperty('media')
    expect(JSON.stringify(seen)).not.toMatch(/hash|mime|cccc|dddd/)
    const op = { op: 'set_remove', eid: 'e2', sid: 'b2' }
    const no = await ai('update_active_session', { operations: [op] })
    expect(no).toMatchObject({ saved: false, left_alone: [{ reason: 'has_media' }], message: expect.stringContaining('photo') })
    expect(sets('e2')).toHaveLength(2)
    const yes = { operations: [{ ...op, allow_done: true }] }
    expect(await ai('update_active_session', { ...yes, dry_run: true })).toMatchObject({ dry_run: true, media_lost: true, warning: expect.stringContaining('undo') })
    expect(await ai('update_active_session', yes)).toMatchObject({ saved: true, status: 'applied', media_lost: true, warning: expect.stringContaining('undo') })
    expect(sets('e2').map(s => s.sid)).toEqual(['b1'])
    expect(await ai('update_active_session', { operations: [{ op: 'set_remove', eid: 'e1', sid: 'a3' }] })).not.toHaveProperty('media_lost')
  })
  test('a workout with a set done on both sides can be discarded', async () => {
    const side = { w: 12, r: 6, done: true }
    sets('e2')[0] = { sid: 'b1', w: 12, r: 12, done: true, sides: { L: { ...side }, R: { ...side } } }
    await tel.report()
    expect(await ai('discard_session', { confirm: true })).toMatchObject({ applied_on_phone: true, workout: { sets_done: 4, sets_left: 2 } })
  })

  test('a workout with only one side of a set done can be finished', async () => {
    tel.S.active.entries = [{ ...tel.S.active.entries[1], sets: [{ sid: 'b1', w: 12, r: 12, sides: { L: { w: 12, r: 6, done: true }, R: { w: 12, r: 6 } } }] }]
    await tel.report()
    expect((await ai('get_active_session')).workout.exercises[0].sets_done).toBe(1)
    expect(await ai('finish_session', { confirm: true })).toMatchObject({ applied_on_phone: true, workout: { sets_done: 1, sets_left: 1 } })
  })

  test('save_to_routine takes only what the phone did', async () => {
    await ai('get_active_session')
    sets('e2')[1].r = 9   // the user's, not reported yet
    const before = srv.stored(UID).routines[0].ex.map(e => e.id)
    const r = await ai('update_active_session', { save_to_routine: true, operations: [{ op: 'exercise_replace', eid: 'e2', exercise: '0289' }, { op: 'rest_set', eid: 'e1', seconds: 150 }] })
    expect(r).toMatchObject({ status: 'partial', routine: { saved: true } })
    expect(srv.stored(UID).routines[0].ex.map(e => e.id)).toEqual(before)
    expect(srv.stored(UID).routines[0].ex[0].restSec).toBe(150)
  })

  test('save_to_routine adds an exercise of their own the way it is logged', async () => {
    const own = { id: 'c1', n: 'Zorbl hold', bp: 'waist', eq: 'body weight', custom: true, hd: true, tg: 'abs', sm: [], primaries: ['abs'], secondaries: [], aliases: [] }
    await srv.appSave(UID, s => { s.customEx = [own] })
    tel.S.customEx = [own]
    await tel.report()
    const r = await ai('update_active_session', { save_to_routine: true, operations: [{ op: 'exercise_add', exercise: 'c1' }] })
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'applied', routine: { saved: true } })
    expect(srv.stored(UID).routines[0].ex.at(-1)).toMatchObject({ id: 'c1', mode: 'time', sec: 45 })
  })

  test('save_to_routine waits for the phone\'s word', async () => {
    tel.stop()
    const rev = srv.stored(UID)._rev
    const r = await ai('update_active_session', { save_to_routine: true, operations: [{ op: 'rest_set', eid: 'e1', seconds: 100 }] })
    expect(r).toMatchObject({ applied_on_phone: false, routine: { saved: false, message: expect.stringMatching(/update_routine/) } })
    expect(srv.stored(UID)._rev).toBe(rev)
  }, 40000)

  test('the rest on the phone is read with the workout', async () => {
    tel.S.active.timer = { eid: 'e1', running: false, remaining_sec: 40, total_sec: 90 }
    await tel.report()
    expect((await ai('get_active_session')).workout.timer).toEqual({ eid: 'e1', running: false, remaining_sec: 40, total_sec: 90 })
  })

  test('a token without the workout in progress is told what to allow', async () => {
    const plain = await srv.assistant((await srv.token(UID, { workouts: 'apply', plans: 'apply' })).token)
    expect((await plain('get_active_session')).error).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'session', level: 'view' }] })
  })

  test('a phone that never spoke here: not known, not "no workout"', async () => {
    const other = await srv.assistant((await srv.token(LONELY, ALL)).token)
    const r = await other('get_active_session')
    expect(r).toMatchObject({ state: 'unknown', session_id: null })
    expect(r.message).toMatch(/may be going on/)
    expect(await other('start_session', { routine_ids: ['r1'], dry_run: true })).toMatchObject({ dry_run: true, warning: expect.stringMatching(/may be going on/), would_start: { routine_names: ['Push'] } })
    expect((await other('finish_session', { confirm: true })).message).toMatch(/may be going on/)
  })

  test('the phone gone for good: the last it said, marked as old', async () => {
    tel.S.active = null
    await tel.report()
    expect(await ai('get_active_session')).toMatchObject({ state: 'none', message: 'No workout is in progress.' })
  })
})
