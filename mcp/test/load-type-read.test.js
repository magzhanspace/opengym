// Every answer that shows a weight says what it counts, for the user's own exercises too; an old
// workout is named by the key a correction takes; a hold's two sides are told apart.
import { describe, test, expect, beforeAll, afterAll, vi } from 'vitest'
import { withProfile } from '../src/state.js'
import { estimate1rm, getRoutine, getWorkout, listWorkouts, previewSession, withCustomsIndexed } from '../src/tools.js'
import { getExercise, getExerciseHistory } from '../src/exercise-read.js'
import { getActiveSession } from '../src/session-tools.js'
import { EXIDX } from '../../frontend/src/lib/exercises.js'

const OWN = 'c-press', ONE = 'c-one', SQUAT = '0043', PLANK = '0463', TODAY = '2026-10-21'
const stamp = { mode: 'reps', loadType: 'per_side', loadBase: 45 }
const set = (w, r) => ({ w, r, done: true })
const doc = () => ({
  unit: 'kg', tz: 'UTC', _rev: 3, week: {}, dayPlan: {}, exWeights: {}, bodyweight: [],
  customEx: [
    { id: OWN, n: 'My press', bp: 'chest', tg: 'pectorals', eq: 'leverage machine', custom: true },
    { id: ONE, n: 'My single arm row', bp: 'back', tg: 'lats', eq: 'leverage machine', custom: true },
  ],
  loadType: { [OWN]: { mode: 'per_side', _ts: 1 }, [ONE]: { mode: 'per_side', _ts: 1 } }, barWeights: { [OWN]: 45 },
  routines: [{ id: 'r1', name: 'Mine', prog: 'off', ex: [{ id: OWN, sets: 1, reps: 10, weight: 20, mode: 'reps' }, { id: PLANK, sets: 1, sec: 30, mode: 'time' }] }],
  workouts: [
    { d: '2026-10-01', start: 1000, name: 'Old', entries: [{ id: SQUAT, target: { mode: 'reps' }, sets: [set(100, 5), { w: 100, r: 5, done: false }] }, { id: PLANK, target: { mode: 'time', side: true }, sets: [{ sec: 30, side: 'L', done: true }, { sec: 25, side: 'R', done: true }] }] },
    { id: 'w2', d: '2026-10-12', start: 2000, name: 'Mine', entries: [{ id: OWN, target: stamp, sets: [set(20, 10)] }] },
    { id: 'w3', d: '2026-10-13', start: 3000, name: 'One', entries: [{ id: ONE, target: { mode: 'reps', loadType: 'per_side' }, sets: [set(20, 10)] }] },
  ],
})
const as = fn => withProfile({ state: doc(), user: { id: 'u', name: '' } }, fn)
const PER_SIDE = { load_type: 'per_side', base_weight: 45 }

beforeAll(() => { vi.useFakeTimers({ now: new Date(TODAY + 'T12:00:00Z'), toFake: ['Date'] }) })
afterAll(() => { vi.useRealTimers() })

describe('what a weight counts', () => {
  test('get_workout: as it was logged, with the volume the app shows', () => {
    const w = as(() => getWorkout.handler({ workout_id: 'w2' }))
    expect(w.entries[0]).toMatchObject(PER_SIDE)
    expect(w.volume).toBe(850)   // (20 + 20 + 45) × 10
    const old = as(() => getWorkout.handler({ date: '2026-10-01' }))
    expect(old.entries[0].load_type).toBe('unknown')
    expect(old.entries[1].load_type).toBe('bodyweight_plus')
  })
  test('list_workouts: an own one-arm machine counts one side, as in the app', () => {
    const list = as(() => listWorkouts.handler({})).workouts
    expect(Object.fromEntries(list.map(w => [w.id, w.volume]))).toMatchObject({ w2: 850, w3: 200 })
    expect(as(() => getWorkout.handler({ workout_id: 'w3' })).volume).toBe(200)
  })
  test('an estimate from a workout that never said how it counted is unknown, not what the exercise says now', () => {
    const S = { ...doc(), workouts: [{ id: 'w0', d: '2026-10-02', start: 1, entries: [{ id: OWN, target: { mode: 'reps' }, sets: [set(120, 5)] }] }, doc().workouts[1]] }
    const on = fn => withProfile({ state: S, user: { id: 'u', name: '' } }, fn)
    const one = on(() => estimate1rm.handler({ exercise_id: OWN })), row = on(() => estimate1rm.handler({})).pr_table.find(p => p.exId === OWN)
    for (const x of [one, row]) { expect(x.load_type).toBe('unknown'); expect(x).not.toHaveProperty('base_weight') }
    expect([one.best.w, one.trend.map(p => p.load_type)]).toEqual([120, ['unknown', undefined]])
    expect(on(() => getExerciseHistory.handler({ exercise_id: OWN })).best_1rm).toMatchObject({ w: 120, load_type: 'unknown' })
    S.workouts.shift()
    expect(on(() => estimate1rm.handler({ exercise_id: OWN }))).toMatchObject(PER_SIDE)
  })
  test('get_active_session', async () => {
    const session = { id: 's1', d: TODAY, start: Date.now(), cur: 0, entries: [{ eid: 'e1', id: OWN, target: stamp, sets: [{ sid: 'a', w: 20, r: 10, done: false }] }] }
    const fetchImpl = async () => new Response(JSON.stringify({ state: 'active', srev: 1, sessionId: 's1', session }), { status: 200, headers: { 'content-type': 'application/json' } })
    const l = await as(() => getActiveSession.handler({}, { env: { OPENGYM_URL: 'http://127.0.0.1:1', OPENGYM_TOKEN: 'x' }, fetchImpl }))
    expect(l.workout.exercises[0]).toMatchObject(PER_SIDE)
  })
  test('preview_session, get_routine and get_exercise', async () => {
    const preview = as(() => previewSession.handler({ routine_id: 'r1' })).exercises
    expect(preview[0]).toMatchObject(PER_SIDE)
    expect(preview[1].load_type).toBe('bodyweight_plus')
    expect(as(() => getRoutine.handler({ routine_id: 'r1' })).exercises[0]).toMatchObject(PER_SIDE)
    expect(await as(() => getExercise.handler({ exercise_id: OWN }, { env: {} }))).toMatchObject(PER_SIDE)
  })
  // A loaded carry and a loaded hold have a weight too; a run has none.
  test('for metres and seconds as for reps, never for cardio', async () => {
    const S = doc(), RUN = '0684'
    const slots = [{ id: OWN, sets: 1, m: 20, weight: 20, mode: 'distance' }, { id: OWN, sets: 1, sec: 30, weight: 20, mode: 'time' }, { id: RUN, sets: 1, min: 20, speed: 9, mode: 'cardio' }]
    S.routines = [{ id: 'r1', name: 'Mine', prog: 'off', ex: slots }]
    S.workouts = [{ id: 'w1', d: '2026-10-12', start: 1, entries: [
      { id: OWN, target: { ...stamp, mode: 'distance' }, sets: [{ w: 20, m: 20, done: true }] }, { id: OWN, target: { ...stamp, mode: 'time' }, sets: [{ w: 20, sec: 30, done: true }] },
      { id: RUN, target: { mode: 'cardio' }, sets: [{ min: 20, speed: 9, done: true }] },
    ] }]
    const on = fn => withProfile({ state: S, user: { id: 'u', name: '' } }, fn)
    for (const list of [on(() => getRoutine.handler({ routine_id: 'r1' })).exercises, on(() => previewSession.handler({ routine_id: 'r1' })).exercises, on(() => getWorkout.handler({ workout_id: 'w1' })).entries]) {
      expect(list[0]).toMatchObject(PER_SIDE)
      expect(list[1]).toMatchObject(PER_SIDE)
      expect(list[2]).not.toHaveProperty('load_type')
    }
    expect(on(() => getExerciseHistory.handler({ exercise_id: OWN })).history.map(h => [h.load_type, h.base_weight])).toEqual([['per_side', 45], ['per_side', 45]])
    expect(await on(() => getExercise.handler({ exercise_id: PLANK }, { env: {} }))).toMatchObject({ mode: 'time', load_type: 'bodyweight_plus' })
    expect(await on(() => getExercise.handler({ exercise_id: RUN }, { env: {} }))).not.toHaveProperty('load_type')
  })
  test('a read inside another keeps the own exercises until the outer one ends', () => {
    const S = doc()
    withCustomsIndexed(S, () => {
      as(() => getRoutine.handler({ routine_id: 'r1' }))
      expect(EXIDX[OWN]).toBeTruthy()
    })
    expect(EXIDX[OWN]).toBeUndefined()
  })
})

describe('a workout saved before ids', () => {
  test('has the key a correction takes, wherever it is named', async () => {
    const h = as(() => getExerciseHistory.handler({ exercise_id: SQUAT })).history[0]
    expect(h.workout_id).toBe('2026-10-01|1000')
    expect((await as(() => getExercise.handler({ exercise_id: SQUAT }, { env: {} }))).last_done.workout_id).toBe(h.workout_id)
    const { unfinished } = await as(() => listWorkouts.handler({ include: ['unfinished'] }, { env: {}, fetchImpl: () => { throw new Error('no api') } }))
    expect(unfinished[0].id).toBe(h.workout_id)
    expect(as(() => getWorkout.handler({ workout_id: h.workout_id })).routine_name).toBe('Old')
  })
  test('the two sides of a hold are told apart', () => {
    expect(as(() => getExerciseHistory.handler({ exercise_id: PLANK })).history[0].sets.map(s => [s.side, s.sec])).toEqual([['L', 30], ['R', 25]])
    expect(as(() => getWorkout.handler({ date: '2026-10-01' })).entries[1].sets.map(s => s.side)).toEqual(['L', 'R'])
  })
})
