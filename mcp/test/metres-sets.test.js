// A set done by the metre: logged, corrected and changed in the running workout in `metres`, one name
// everywhere, and what happens with a phone whose app does not know the field yet.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import { startServer, phone, HAVE_API, ALL } from './real-server.mjs'
import { withBase } from '../src/session-tools.js'
import { applySessionBatch, sessionSnapshot } from '../../frontend/src/lib/session-ops.js'
import { withCustomsIndexed } from '../src/tools.js'

const UID = 'u_sled', SLED = 'cx-sled', BENCH = '0025', now = Date.now()
const REPO = path.resolve(import.meta.dirname, '../..')
const row = (sid, m, w, done) => ({ sid, m, w, done: !!done })
const target = { id: SLED, sets: 3, m: 40, weight: 80, mode: 'distance' }
const session = () => ({
  id: 'sess-1', d: '2026-12-29', start: now - 20 * 60000, name: 'Sled', routineIds: ['r1'], cur: 0, bw: 80,
  entries: [
    { eid: 'e1', id: SLED, rid: 'r1', target: { ...target }, sets: [row('a1', 40, 80, true), row('a2', 40, 80), row('a3', 40, 80)] },
    { eid: 'e2', id: BENCH, rid: 'r1', target: { id: BENCH, sets: 1, reps: 5, weight: 60, mode: 'reps' }, sets: [{ sid: 'b1', w: 60, r: 5, done: false }] },
  ],
})
const DOC = () => ({
  unit: 'kg', restSec: 120, workouts: [], exWeights: {}, week: {}, dayPlan: {}, bodyweight: [], deleted: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  customEx: [{ id: SLED, n: 'Own sled push', bp: 'upper legs', eq: 'sled machine', custom: true, ds: 1 }],
  routines: [{ id: 'r1', name: 'Sled', ex: [{ ...target }, { id: BENCH, sets: 1, reps: 5, weight: 60, mode: 'reps' }] }],
})
const LATER = [[60, 80], [25, 100], [15, 120], [20, 0]]
const clone = v => JSON.parse(JSON.stringify(v))

describe.skipIf(!HAVE_API)('sets in metres, end to end', () => {
  let srv, ai, tel, dir, old
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() }, { TOKEN_LIVE_OPS_PER_HOUR: '1000' })
    ai = await srv.assistant((await srv.token(UID, ALL)).token)
  }, 30000)
  afterAll(async () => { await srv?.stop(); if (dir) fs.rmSync(dir, { recursive: true, force: true }) })
  afterEach(() => tel?.stop())
  // As the app does it: its own exercises are in the index while it applies.
  const indexed = apply => (S, b, ctx) => withCustomsIndexed(S, () => apply(S, b, ctx))
  const open = async (apply = applySessionBatch, snapshot) => {
    tel = phone(srv, UID, { ...DOC(), active: session() }, { apply: indexed(apply), ...(snapshot ? { snapshot } : {}) })
    await tel.report()
    tel.run()
  }
  const sets = (eid = 'e1') => tel.S.active.entries.find(e => e.eid === eid)?.sets
  const stored = id => srv.stored(UID).workouts.find(w => w.id === id)

  test('logged in metres, corrected in metres, and taken back', async () => {
    const log = { name: 'Sled day', date: '2026-12-01', exercises: [{ exercise: 'Own sled push', sets: [{ metres: 40, weight: 80 }, { metres: 25, weight: 100, failure: true }, { metres: 20, warmup: true }] }] }
    const dry = await ai('log_workout', { ...log, dry_run: true })
    expect(dry.would_log.exercises[0].sets[0]).toMatchObject({ label: '40 m · 80', metres: 40, weight: 80 })
    expect(dry.would_log.exercises[0].sets[0]).not.toHaveProperty('reps')
    const made = await ai('log_workout', log)
    expect(made.saved, JSON.stringify(made)).toBe(true)
    const [w] = srv.stored(UID).workouts
    expect(w.entries[0]).toMatchObject({ id: SLED, target: { mode: 'distance' }, sets: [{ m: 40, w: 80, done: true }, { m: 25, w: 100, failure: true }, { m: 20, phase: 'warmup' }] })
    expect((await ai('log_workout', log)).duplicate).toBe(true)
    const [e] = (await ai('get_workout', { workout_id: w.id })).entries
    const operations = [{ op: 'set_update', eid: e.eid, sid: e.sets[0].sid, metres: 60 }, { op: 'set_add', eid: e.eid, metres: 15, weight: 120 }]
    expect((await ai('update_workout', { workout_id: w.id, operations, dry_run: true })).changed[0]).toMatchObject({ what: expect.stringMatching(/, metres$/), before: 40, after: 60 })
    expect(stored(w.id).entries[0].sets[0].m).toBe(40)
    const r = await ai('update_workout', { workout_id: w.id, operations })
    expect(r.changed[0]).toMatchObject({ what: expect.stringMatching(/, metres$/), before: 40, after: 60 })
    expect(r.changed[1].after).toMatchObject({ metres: 15, weight: 120 })
    expect(stored(w.id).entries[0].sets.map(s => [s.m, s.w])).toEqual(LATER)
    expect((await ai('undo_last_change', { confirm: true, change_id: r.change_id })).saved).toBe(true)
    expect(stored(w.id).entries[0].sets.map(s => s.m)).toEqual([40, 25, 20])
  })

  test('reps and seconds are refused with metres named, in every tool', async () => {
    await open()
    for (const bad of [{ reps: 10, weight: 80 }, { seconds: 30 }, { weight: 80 }]) {
      const r = await ai('log_workout', { date: '2026-12-02', exercises: [{ exercise: SLED, sets: [bad] }] })
      expect(r.saved).toBe(false)
      expect(JSON.stringify(r.problems)).toMatch(/metres/)
    }
    const r = await ai('update_active_session', { operations: [{ op: 'set_update', eid: 'e1', sid: 'a2', reps: 5 }] })
    expect(r.problems[0]).toMatchObject({ code: 'wrong-mode', hint: expect.stringMatching(/metres and weight/) })
    expect((await ai('update_active_session', { operations: [{ op: 'set_update', eid: 'e2', sid: 'b1', metres: 5 }] })).problems[0].problem).toMatch(/not logged in metres/)
    expect(srv.stored(UID).workouts.filter(w => w.d === '2026-12-02')).toEqual([])
  })

  test('the running workout: a set, an added set, an added exercise, and the way back', async () => {
    await open()
    const operations = [{ op: 'set_update', eid: 'e1', sid: 'a2', metres: 60, weight: 90 }, { op: 'set_add', eid: 'e1', metres: 20 }, { op: 'exercise_add', exercise: SLED, sets: [{ metres: 10, weight: 40 }] }]
    const dry = await ai('update_active_session', { dry_run: true, operations })
    expect(dry.changed[0]).toMatchObject({ before: '40 m · 80', after: '60 m · 90' })
    expect(sets()[1].m).toBe(40)
    const before = clone(tel.S.active.entries)
    const r = await ai('update_active_session', { operations })
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'applied' })
    expect(sets().map(s => [s.m, s.w])).toEqual([[40, 80], [60, 90], [40, 80], [20, 80]])
    expect(tel.S.active.entries[2]).toMatchObject({ id: SLED, target: { mode: 'distance', m: 10, weight: 40 }, sets: [{ m: 10, w: 40, done: false }] })
    const undo = await ai('undo_last_change', { confirm: true })
    expect(JSON.stringify(await ai('get_active_session', { operation_id: undo.operation_id }))).toContain('"applied"')
    expect(tel.S.active.entries.map(e => e.sets.map(s => [s.m, s.w]))).toEqual(before.map(e => e.sets.map(s => [s.m, s.w])))
  })

  test('metres the user typed meanwhile stay, and an exercise with them is not taken out', async () => {
    await open()
    sets()[1].m = 55
    const r = await ai('update_active_session', { operations: [{ op: 'set_update', eid: 'e1', sid: 'a2', metres: 60 }, { op: 'exercise_remove', eid: 'e1', allow_done: true }] })
    expect(r.left_alone.map(p => p.reason)).toEqual(['kept_user_value', 'kept_user_value'])
    expect(sets()[1].m).toBe(55)
  })

  test('save_to_routine takes the metres along', async () => {
    await open()
    const operations = ['a2', 'a3'].map(sid => ({ op: 'set_update', eid: 'e1', sid, metres: 50 }))
    const r = await ai('update_active_session', { operations, save_to_routine: true })
    expect(r.routine.saved, JSON.stringify(r.routine)).toBe(true)
    expect(srv.stored(UID).routines[0].ex[0]).toMatchObject({ mode: 'distance', m: 50, weight: 80 })
    await ai('undo_last_change', { confirm: true, change_id: r.routine.change_id })
  })

  test('an exercise added with 40 and 60 m does not go into the routine as another distance, and the answer says so', async () => {
    await open()
    const was = srv.stored(UID).routines[0].ex, go = metres => ai('update_active_session', { save_to_routine: true, operations: [{ op: 'exercise_add', exercise: SLED, sets: metres.map(m => ({ metres: m, weight: 30 })) }] })
    const r = await go([40, 60])
    expect(tel.S.active.entries[2].sets.map(s => s.m)).toEqual([40, 60])
    expect(r.routine, JSON.stringify(r.routine)).toMatchObject({ saved: false, left_alone: [{ op: 'exercise_add', reason: expect.stringMatching(/one metres for all sets/) }] })
    expect(srv.stored(UID).routines[0].ex).toEqual(was)
    expect((await go([40, 40])).routine.saved).toBe(true)
    expect(srv.stored(UID).routines[0].ex[2]).toMatchObject({ id: SLED, sets: 2, m: 40, weight: 30 })
  })

  /* The app of before this field: the operations of commit fc9bc33ff, and a snapshot that does not say it knows metres. */
  const OLD = 'fc9bc33ff'
  const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true } catch { return false } })()
  describe.skipIf(!has)('a phone from before the field', () => {
    beforeAll(async () => {
      fs.mkdirSync(path.join(REPO, 'dist'), { recursive: true })
      dir = fs.mkdtempSync(path.join(REPO, 'dist/old-metres-'))
      execFileSync('git', ['archive', '--format=tar', '-o', path.join(dir, 'old.tar'), OLD, 'frontend/src/lib', 'frontend/package.json', 'api/shared', ':(exclude,glob)**/*.test.*'], { cwd: REPO })
      execFileSync('tar', ['-xf', path.join(dir, 'old.tar'), '-C', dir])
      old = await import(/* @vite-ignore */ path.join(dir, 'frontend/src/lib/session-ops.js'))
    }, 60000)
    beforeEach(() => open((S, b, ctx) => old.applySessionBatch(S, b, ctx), old.sessionSnapshot))

    test('left to itself it would take the weight and drop the metres without a word', () => {
      const S = { ...DOC(), active: session() }
      const r = old.applySessionBatch(S, { id: 'b', sessionId: 'sess-1', ops: [{ op: 'set_update', eid: 'e1', sid: 'a2', metres: 60, weight: 90 }] })
      expect([r.status, S.active.entries[0].sets[1].m, S.active.entries[0].sets[1].w]).toEqual(['applied', 40, 90])
    })

    test('so metres are not sent to it, the whole call is refused, and the answer says why', async () => {
      const before = clone(tel.S.active)
      for (const operations of [
        [{ op: 'set_update', eid: 'e1', sid: 'a2', metres: 60, weight: 90 }], [{ op: 'set_update', eid: 'e2', sid: 'b1', weight: 70 }, { op: 'set_add', eid: 'e1', metres: 20 }],
        [{ op: 'exercise_add', exercise: SLED, sets: [{ metres: 10 }] }],
      ]) for (const dry_run of [true, false]) {
        const r = await ai('update_active_session', { operations, dry_run })
        expect(r.saved).toBe(false)
        expect(r.problems, JSON.stringify(r)).toEqual([expect.objectContaining({ code: 'app-too-old', field: expect.stringMatching(/metres$/), hint: expect.stringMatching(/update/i) })])
      }
      expect((await ai('get_active_session')).waiting).toEqual([])
      expect(tel.S.active).toEqual(before)
    })

    test('everything else works there, and metres typed on it meanwhile still win', async () => {
      expect(await ai('update_active_session', { operations: [{ op: 'set_update', eid: 'e1', sid: 'a2', weight: 90 }] })).toMatchObject({ status: 'applied' })
      expect(sets()[1]).toMatchObject({ m: 40, w: 90 })
      sets()[2].m = 55
      const gone = await ai('update_active_session', { operations: [{ op: 'exercise_remove', eid: 'e1', allow_done: true }] })
      expect(gone, JSON.stringify(gone)).toMatchObject({ saved: false, left_alone: [{ reason: 'kept_user_value' }] })
      const r = await ai('update_active_session', { operations: [{ op: 'set_add', eid: 'e1' }, { op: 'set_update', eid: 'e1', sid: 'a1', weight: 10 }] })
      expect(r).toMatchObject({ status: 'partial', changed: [{ after: { metres: 55, weight: 80 } }], left_alone: [{ reason: 'set_done' }] })
      expect(JSON.stringify(r)).not.toMatch(/meters/)
      expect(sets().map(s => s.m)).toEqual([40, 40, 55, 55])
    })
  })
})

test('an operation queued by an assistant of before names the metres `meters`, and that is still read', () => {
  const S = { ...DOC(), active: session() }
  const take = (m, key) => {
    const P = clone(S), ops = clone(withBase(sessionSnapshot(P), [{ op: 'exercise_remove', eid: 'e2' }, { op: 'set_remove', eid: 'e1', sid: 'a2' }], S)).slice(1)
    const rename = b => { b[key] = b.metres; if (key !== 'metres') delete b.metres }
    rename(ops[0].base); ops[0].base.sets.forEach(rename)
    P.active.entries[0].sets[1].m = m
    return applySessionBatch(P, { id: 'b', sessionId: 'sess-1', ops }).parts[0]
  }
  for (const key of ['metres', 'meters']) {
    expect(take(40, key).status).toBe('applied')
    expect(take(45, key).reason).toBe('kept_user_value')
  }
})

test('a phone says which fields it knows, and a workout brought back does not keep that', () => {
  const S = { ...DOC(), active: session() }, snap = sessionSnapshot(S)
  expect(snap.knows).toEqual(['metres'])
  const r = applySessionBatch({ ...S, active: null }, { id: 'b', ops: [{ op: 'start', session: snap }] })
  expect(r.status).toBe('applied')
  expect(r.effects.restore).not.toHaveProperty('knows')
})
