// Everything an exercise can be given, through the tools: a yoga circuit that does not grow by
// itself, exact warm-ups, a target per set, single edits; previewed, saved, replayed.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'
import { buildSessionEntries } from '../../frontend/src/lib/session-start.js'
import { buildCompletedWorkout } from '../../frontend/src/lib/finish-workout.js'

const UID = 'u_fields', CAT_COW = '4580', PLANK = '0463', SQUAT = '0043', BENCH = '0025'
const DOC = () => ({
  unit: 'kg', customEx: [], workouts: [], exWeights: {}, bodyweight: [], dayPlan: {}, deleted: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  routines: [{ id: 'r1', name: 'Legs', emoji: 'figureStrength', prog: 'linear', ex: [
    { id: SQUAT, sets: 3, reps: 8, weight: 100, mode: 'reps', restSec: 120 }, { id: BENCH, sets: 3, reps: 5, weight: 80, mode: 'reps' }, { id: SQUAT, sets: 1, reps: 20, weight: 60, mode: 'reps' },
  ] }],
  week: {},
})
const DAY = 864e5
const numbers = entries => entries.map(e => e.sets.map(s => [s.side || '', s.sides ? [s.sides.L.r, s.sides.R.r] : s.r ?? null, s.sec ?? null]))

describe.skipIf(!HAVE_API)('the exercise fields of a routine', () => {
  let srv, ai
  beforeAll(async () => { srv = await startServer({ [UID]: DOC() }); ai = await srv.assistant((await srv.token(UID, ALL)).token) }, 30000)
  afterAll(() => srv?.stop())

  // Opens the routine as the app does on day n, does every set (and more than asked), saves it.
  const train = async (routineId, n) => {
    const start = Date.UTC(2026, 10, 2) + n * DAY
    const S = srv.stored(UID)
    const entries = buildSessionEntries(S, S.routines.find(r => r.id === routineId))
    const opened = numbers(entries)
    for (const e of entries) {
      e.sets = e.sets.map(s => s.sides
        ? { ...s, done: true, sides: { L: { ...s.sides.L, r: s.sides.L.r + 3, done: true }, R: { ...s.sides.R, r: s.sides.R.r + 3, done: true } }, r: s.r + 6 }
        : { ...s, done: true, ...(s.r != null ? { r: s.r + 3 } : { sec: s.sec + 10 }) })
    }
    const w = buildCompletedWorkout({ id: 'w' + routineId + n, routineId, name: 'x', start, d: new Date(start).toISOString().slice(0, 10), entries }, { end: start + 1200000 })
    const saved = await srv.appSave(UID, s => { s.workouts = [...(s.workouts || []), w] })
    expect(saved.status).toBe(200)
    return opened
  }
  const yoga = (name, extra) => ({
    name, exercises: [
      { exercise: CAT_COW, reps: 8, side: true, ...extra, group: { id: 'flow', type: 'circuit', rounds: 3, rest_sec: 60, gap_sec: 5 } },
      { exercise: '4580', seconds: 30, side: true, ...extra, group: { id: 'flow' } },
    ],
  })

  test('a yoga circuit opens at the same reps and seconds a week later, with the rule off and without a word about it', async () => {
    for (const [name, extra] of [['Yoga off', { policy: 'off' }], ['Yoga', {}]]) {
      const made = await ai('create_routine', { ...yoga(name, extra), verbose: true })
      expect(made).toMatchObject({ saved: true })
      const id = srv.stored(UID).routines.at(-1).id
      const [reps, hold] = srv.stored(UID).routines.at(-1).ex
      expect(reps).toMatchObject({ side: true, reps: 16, sets: 3, sgRest: 60, sgCircuit: { mode: 'circuit', rounds: 3, gap: 5 } })
      expect(hold).toMatchObject({ side: true, sec: 30, sg: reps.sg })
      const first = await train(id, 0)
      expect(first).toEqual([[['', [8, 8], null], ['', [8, 8], null], ['', [8, 8], null]], [0, 1, 2].flatMap(() => [['L', null, 30], ['R', null, 30]])])
      expect(await train(id, 7)).toEqual(first)
      expect(await train(id, 14)).toEqual(first)
    }
  })

  test('single edits: previewed, saved once, everything else as it was', async () => {
    const before = srv.stored(UID)
    const twice = await ai('update_routine', { routine_id: 'r1', edit_exercises: [{ exercise: SQUAT, sets: 5 }] })
    expect(twice.problems[0].candidates.map(c => c.position)).toEqual([1, 3])
    const args = { routine_id: 'r1', edit_exercises: [
      { position: 1, warmup_sets: [{ weight: 42.5, reps: 10 }], target_rir: 2, tempo: '3110' },
      { position: 2, set_targets: [{ weight: 30, reps: 10 }, { weight: 50, reps: 10 }, { weight: 70, reps: 10 }] },
    ] }
    const preview = await ai('update_routine', { ...args, dry_run: true })
    expect(preview.dry_run).toBe(true)
    expect(srv.stored(UID)).toEqual(before)
    const lines = JSON.stringify(preview)
    for (const s of ['42.5 × 10', 'RIR 2', 'tempo 3-1-1-0', '30 × 10, 50 × 10, 70 × 10']) expect(lines).toContain(s)
    const saved = await ai('update_routine', { ...args, idempotency_key: 'edit-key-0001' })
    expect(saved).toMatchObject({ saved: true })
    expect(await ai('update_routine', { ...args, idempotency_key: 'edit-key-0001' })).toMatchObject({ replayed: true })
    const now = srv.stored(UID)
    expect(now._rev).toBe(before._rev + 1)
    const [squat, bench, back] = now.routines.find(r => r.id === 'r1').ex
    expect(squat).toEqual({ ...before.routines[0].ex[0], warmup: 'own', warmupRows: [{ wp: 43, r: 10, w: 42.5, u: 'kg' }], tRir: 2, tempo: '3-1-1-0' })
    expect(bench).toMatchObject({ pyramid: [10, 10, 10], pyramidWeight: [30, 50, 70] })
    expect(back).toEqual(before.routines[0].ex[2])
    expect(now.workouts).toEqual(before.workouts)
  })

  test('null takes a setting off; a stale revision saves nothing', async () => {
    const rev = srv.stored(UID)._rev
    expect(JSON.stringify(await ai('update_routine', { routine_id: 'r1', edit_exercises: [{ position: 1, tempo: null }], expected_revision: rev - 1 }))).toMatch(/conflict/)
    expect(srv.stored(UID)._rev).toBe(rev)
    await ai('update_routine', { routine_id: 'r1', edit_exercises: [{ position: 1, tempo: null, target_rir: null, warmup_sets: null }], expected_revision: rev })
    expect(srv.stored(UID).routines[0].ex[0]).toEqual({ ...DOC().routines[0].ex[0], tempo: null, tRir: null, warmup: null, warmupRows: null })
  })

  test('an own exercise by the metre: made, planned, changed, previewed, and sent back as read', async () => {
    const sled = await ai('create_exercise', { name: 'Own sled push', body_part: 'upper legs', equipment: 'sled machine', mode: 'distance' })
    expect(sled.saved, JSON.stringify(sled)).toBe(true)
    const made = await ai('create_routine', { name: 'Carries', exercises: [{ exercise: 'Own sled push', sets: 4, metres: 40, weight: 80 }] })
    expect(made.saved, JSON.stringify(made)).toBe(true)
    expect(JSON.stringify(made.changed)).toContain('4 × 40 m · 80 kg')
    const mine = () => srv.stored(UID).routines.find(r => r.name === 'Carries')
    expect(mine().ex[0]).toMatchObject({ mode: 'distance', m: 40, sets: 4, weight: 80 })
    const { exercises } = await ai('get_routine', { routine_id: mine().id })
    expect(exercises[0]).toMatchObject({ mode: 'distance', metres: 40, summary: '4 × 40 m · 80 kg' })
    for (const list of [{ exercises }, { edit_exercises: exercises }]) expect(await ai('update_routine', { routine_id: mine().id, ...list })).toMatchObject({ saved: false, unchanged: true })
    expect((await ai('update_routine', { routine_id: mine().id, edit_exercises: [{ position: 1, metres: 60 }] })).saved).toBe(true)
    expect(mine().ex[0].m).toBe(60)
    expect((await ai('preview_session', { routine_id: mine().id })).exercises[0]).toMatchObject({ planned: { metres: 60, summary: '4 × 60 m · 80 kg' }, opening_sets: [{ metres: 60 }, {}, {}, {}] })
    expect(await ai('get_exercise', { exercise_id: exercises[0].id })).toMatchObject({ mode: 'distance', routines: [{ policy: 'off' }] })
  })

  test('get_routine straight into update_routine, whole or one by one: a long circuit stays as it is', async () => {
    const made = await ai('create_routine', { name: 'Long', verbose: true, exercises: [
      { id: CAT_COW, seconds: 30, side: true, group: { id: 'a', type: 'circuit', rounds: 30, rest_sec: 60 } }, { id: PLANK, seconds: 30, group: { id: 'a' } }, { id: SQUAT, weight: 60, warmup_sets: [{ weight: 42.5, reps: 10 }], target_rpe: 8 },
    ] })
    expect(made.saved, JSON.stringify(made)).toBe(true)
    const mine = () => srv.stored(UID).routines.find(r => /^Long/.test(r.name)), was = mine()
    expect(was.ex.map(e => e.sets)).toEqual([30, 30, 3])
    const { exercises } = await ai('get_routine', { routine_id: was.id })
    for (const list of [{ exercises }, { edit_exercises: exercises }]) {
      const r = await ai('update_routine', { routine_id: was.id, ...list })
      expect(r, JSON.stringify(r)).toMatchObject({ unchanged: true, changed: [] })
      const renamed = await ai('update_routine', { routine_id: was.id, name: 'Long ' + Object.keys(list)[0], ...list })
      expect(renamed.saved, JSON.stringify(renamed)).toBe(true)
      expect(mine().ex).toEqual(was.ex)
    }
    // Settings taken off, a hold made of a squat with automatic warm-ups: read and sent back, no new revision.
    for (const change of [{ warmup_sets: null, target_rpe: null }, { warmup_sets: 'auto', target_rir: 2, tempo: '3110' }, { seconds: 30 }]) {
      expect((await ai('update_routine', { routine_id: was.id, edit_exercises: [{ position: 3, ...change }] })).saved).toBe(true)
      const rev = srv.stored(UID)._rev, now = (await ai('get_routine', { routine_id: was.id })).exercises
      for (const list of [{ exercises: now }, { edit_exercises: now }]) expect(await ai('update_routine', { routine_id: was.id, ...list })).toMatchObject({ saved: false, unchanged: true })
      expect(srv.stored(UID)._rev).toBe(rev)
    }
  })
})
