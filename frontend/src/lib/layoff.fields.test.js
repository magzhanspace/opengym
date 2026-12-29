// A break (lib/layoff.js) over the fields a routine can have since then: how the weight is counted
// (lib/load-type.js), sides, and a target for every set. The cut is of the number that is typed, in
// its own meaning: the plates on one side, one dumbbell.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildSessionEntries } from './session-start.js'
import { setLoadType } from './load-type.js'
import { createRoutine } from './routine-write.js'

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 29, 12) }) })
afterAll(() => { vi.useRealTimers() })

const BENCH = '0025', PRESS = '0739', BELL_PRESS = '0289', CURL = '0294'
/** The session 28 days after one done as the routine asked. */
function after28(exercise, { type = null, base = null, then = () => {} } = {}) {
  const S = { unit: 'kg', exWeights: {}, week: {}, dayPlan: {}, bodyweight: [], customEx: [], routines: [], workouts: [] }
  if (base) S.barWeights = { [exercise.exercise]: base }
  if (type) expect(setLoadType(S, exercise.exercise, type, 1)).toBe(true)
  expect(createRoutine(S, { name: 'A', exercises: [exercise] }).problems).toBeUndefined()
  const [r] = S.routines
  for (const slot of r.ex) delete slot.wAt   // planned long ago, not after the last session
  const [first] = buildSessionEntries({ ...S, active: { d: '2026-10-01' } }, r)
  const done = s => ({ ...s, done: true, ...(s.sides ? { sides: { L: { ...s.sides.L, done: true }, R: { ...s.sides.R, done: true } } } : {}) })
  S.workouts.push({ id: 'w', d: '2026-10-01', start: new Date(2026, 9, 1, 18).getTime(), routineIds: [r.id], entries: [{ id: first.id, rid: r.id, target: first.target, planned: first.planned, sets: first.sets.map(done) }] })
  then(S)
  return buildSessionEntries(S, r)[0]
}
const work = e => e.sets.filter(s => !s.warmup)

describe('28 days without the exercise', () => {
  it('per side: the plates go down, also to less than the bar weighs, and the bar stays stamped', () => {
    const e = after28({ exercise: BENCH, sets: 3, reps: 8, weight: 27.5 }, { type: 'per_side' })
    expect(e.plan).toMatchObject({ kind: 'comeback', weight: 22.5, layoff: { was: 27.5, applied: true } })
    expect(e.target).toMatchObject({ weight: 22.5, loadType: 'per_side', loadBase: 20 })
    expect(after28({ exercise: BENCH, sets: 3, reps: 8, weight: 10 }, { type: 'per_side' }).plan).toMatchObject({ kind: 'comeback', weight: 7.5 })
    expect(after28({ exercise: PRESS, sets: 3, reps: 8, weight: 60 }, { type: 'per_side', base: 45 }).target).toMatchObject({ weight: 50, loadType: 'per_side', loadBase: 45 })
  })
  it('counted another way since, or on another bar: the cut is of the same load, told as it is today', () => {
    const slot = { exercise: BENCH, sets: 3, reps: 8, weight: 40 }
    // 40 on each side of a 20 bar is 100, or 45 on each side of a 10 one.
    expect(after28(slot, { type: 'per_side', then: S => setLoadType(S, BENCH, 'total', 2) }).plan).toMatchObject({ kind: 'comeback', weight: 85, layoff: { was: 100 } })
    expect(after28(slot, { type: 'per_side', then: S => { S.barWeights = { [BENCH]: 10 } } }).plan).toMatchObject({ kind: 'comeback', layoff: { was: 45 } })
  })
  it('the whole weight: never under the bar', () => {
    expect(after28({ exercise: BENCH, sets: 3, reps: 8, weight: 22.5 }, { type: 'total' }).target).toMatchObject({ weight: 20, loadType: 'total' })
  })
  it('per hand and per side of the body: one dumbbell goes down, each side keeps its reps', () => {
    const e = after28({ exercise: BELL_PRESS, sets: 2, reps_per_side: 8, weight: 24, side: true }, { type: 'per_hand' })
    expect(e.target).toMatchObject({ weight: 20, dbLoad: 'each', side: true, comeback: 15 })
    for (const s of work(e)) expect([s.sides.L.w, s.sides.L.r, s.sides.R.w, s.sides.R.r]).toEqual([20, 8, 20, 8])
  })
  it('a target for every set stays as planned, with a word about the break', () => {
    const e = after28({ exercise: CURL, side: true, set_targets: [{ weight: 10, reps: 10 }, { weight: 12, reps: 8 }] })
    expect(work(e).map(s => [s.sides.L.w, s.sides.L.r])).toEqual([[10, 10], [12, 8]])
    expect(e.plan).toMatchObject({ layoff: { days: 28, pct: 15, applied: false }, warn: [expect.stringContaining('The sets open at'), 28, '10 · 12', 'kg', '7.5 · 10', 15] })
    expect(e.target.comeback).toBeUndefined()
  })
  it('the effort asked for stays, and the warm-ups ramp to the lighter weight', () => {
    const e = after28({ exercise: BENCH, sets: 3, reps: 8, weight: 100, target_rir: 2, warmup_sets: 2 })
    expect(e.target).toMatchObject({ weight: 85, tRir: 2 })
    for (const s of e.sets.filter(x => x.warmup)) expect(s.w).toBeLessThan(85)
  })
})
