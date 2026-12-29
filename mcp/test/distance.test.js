// Exercises done by the metre (a sled, a carry): planned, read, previewed and written in metres.
import { describe, test, expect } from 'vitest'
import { z } from 'zod'
import { withProfile } from '../src/state.js'
import { getRoutine, previewSession, searchExercises, getWorkout } from '../src/tools.js'
import { getExercise, getExerciseHistory } from '../src/exercise-read.js'
import { updateRoutineTool, createRoutineTool, routineView, routineChanges } from '../src/routine-tools.js'
import { withCustomsIndexed } from '../src/tools.js'
import { createRoutine, updateRoutine } from '../../frontend/src/lib/routine-write.js'

const SLED = 'cx-sled', CARRY = 'cx-carry', SQUAT = '0043', ONE_ARM = '0336'
const doc = (ex, extra) => ({
  unit: 'kg', _rev: 3, workouts: [], week: {}, dayPlan: {}, exWeights: {}, bodyweight: [],
  customEx: [{ id: SLED, n: 'Own sled push', bp: 'upper legs', eq: 'sled machine', custom: true, ds: 1 }, { id: CARRY, n: 'Own carry', bp: 'waist', eq: 'dumbbell', custom: true, ds: 1 }],
  routines: [{ id: 'r1', name: 'Carries', emoji: 'dumbbell', prog: 'linear', ex }], ...extra,
})
const as = (S, fn) => withProfile({ state: S, user: { id: 'u', name: '' } }, fn)
const read = S => as(S, () => getRoutine.handler({ routine_id: 'r1' }))
const parse = (tool, p) => z.object(tool.schema).parse(JSON.parse(JSON.stringify(p)))
const update = (S, p) => withCustomsIndexed(S, () => updateRoutine(S, 'r1', parse(updateRoutineTool, { routine_id: 'r1', ...p })))
const create = (S, exercises) => withCustomsIndexed(S, () => createRoutine(S, parse(createRoutineTool, { name: 'New', exercises }), { id: 'n1' }))
const slot = { id: SLED, sets: 4, m: 40, weight: 80, mode: 'distance' }

describe('exercises measured in metres', () => {
  test('get_routine says the metres, and what it says goes back without a change', () => {
    const S = doc([slot, { id: SQUAT, sets: 3, m: 15, weight: 0, mode: 'distance', restSec: 60, tRir: 2 }, { id: CARRY, sets: 2, weight: 24, mode: 'distance' }, { id: ONE_ARM, sets: 2, m: 30, mode: 'distance', side: true, weight: 10 }])
    const list = read(S).exercises
    expect(list.map(x => [x.mode, x.metres, x.reps, x.policy, x.summary])).toEqual([
      ['distance', 40, undefined, 'off', '4 × 40 m · 80 kg'], ['distance', 15, undefined, 'off', '3 × 15 m'], ['distance', 20, undefined, 'off', '2 × 20 m · 24 kg'], ['distance', 30, undefined, 'off', '2 × 30 m · 10 kg']])
    for (const field of ['exercises', 'edit_exercises']) {
      const next = structuredClone(S)
      expect(update(next, { [field]: list }).problems).toBeUndefined()
      expect(JSON.stringify(next.routines)).toBe(JSON.stringify(S.routines))
    }
  })

  test('created and changed in metres, from and to the other kinds of set', () => {
    const S = doc([slot, { id: SQUAT, sets: 3, reps: 10, repsMin: 8, side: true, weight: 60, mode: 'reps' }])
    const made = create(S, [{ exercise: 'Own sled push', sets: 4, metres: 40, weight: 80 }, { exercise: CARRY }, { exercise: SQUAT, metres: 25 }, { exercise: ONE_ARM, metres: 25 }, { exercise: SLED, reps: 8 }, { exercise: SLED, seconds: 30 }])
    expect(made.problems).toBeUndefined()
    expect(made.routine.ex.map(e => [e.mode, e.m, e.reps, e.sec, e.side])).toEqual([
      ['distance', 40, undefined, undefined, undefined], ['distance', 20, undefined, undefined, undefined], ['distance', 25, undefined, undefined, undefined], ['distance', 25, undefined, undefined, undefined],
      ['reps', undefined, 8, undefined, undefined], ['time', undefined, undefined, 30, undefined]])
    const before = as(S, () => routineView(S, 'r1')).routine
    const edited = update(S, { edit_exercises: [{ position: 1, metres: 60 }, { position: 2, metres: 20 }] }).routine.ex
    expect(edited[0]).toEqual({ ...slot, m: 60 })
    expect(edited[1]).toEqual({ id: SQUAT, sets: 3, weight: 60, mode: 'distance', m: 20 })
    expect(routineChanges(before, as(S, () => routineView(S, 'r1')).routine)[0]).toMatchObject({ before: expect.stringMatching(/^4 × 40 m · 80 kg/), after: expect.stringMatching(/^4 × 60 m · 80 kg/) })
    expect(update(S, { edit_exercises: [{ position: 1, reps: 12 }, { position: 2, seconds: 45 }] }).routine.ex.map(e => [e.mode, e.m ?? null, e.reps, e.sec])).toEqual([['reps', null, 12, undefined], ['time', null, undefined, 45]])
  })

  test('what does not go with metres is refused', () => {
    const problem = ex => create(doc([slot]), [ex]).problems[0]
    expect(problem({ exercise: SLED, metres: 20, reps: 5 }).problem).toMatch(/one of them/)
    expect(problem({ exercise: SLED, metres: 20, seconds: 5 }).problem).toMatch(/one of them/)
    expect(problem({ exercise: '3666', metres: 20 }).problem).toMatch(/minutes/)
    expect(problem({ exercise: SLED, metres: 20, side: true }).field).toBe('exercises[0].side')
    expect(problem({ exercise: SLED, metres: 20, tempo: '3110' }).field).toBe('exercises[0].tempo')
    expect(() => parse(createRoutineTool, { name: 'x', exercises: [{ exercise: SLED, metres: 0 }] })).toThrow()
  })

  const done = (m, w) => ({ id: 'w1', d: '2026-01-05', start: Date.UTC(2026, 0, 5, 10), end: Date.UTC(2026, 0, 5, 11), name: 'Carries', routineIds: ['r1'], entries: [{ id: SLED, target: { ...slot }, sets: [{ m, w, done: true }, { m, w, done: true }] }] })
  const preview = (S, date) => as(S, () => previewSession.handler({ routine_id: 'r1', date })).exercises[0]
  test('preview_session: the planned metres, those of every set, and what moved', () => {
    const first = preview(doc([slot]), '2026-01-08')
    expect(first).toMatchObject({ mode: 'distance', policy: 'off', planned: { sets: 4, metres: 40, weight: 80, summary: '4 × 40 m · 80 kg' }, changed: [], differs_from_plan: false })
    expect(first.opening_sets.map(s => [s.metres, s.w])).toEqual(Array(4).fill([40, 80]))
    const later = preview(doc([slot], { workouts: [done(30, 90)], startFrom: 'last' }), '2026-01-08')
    expect(later.opening_sets[0]).toMatchObject({ metres: 30, w: 90 })
    expect(later).toMatchObject({ weight_source: 'last_session', changed: ['weight', 'metres'], differs_from_plan: true })
    const squat = preview(doc([{ id: SQUAT, sets: 3, reps: 5, weight: 60, mode: 'reps' }]), '2026-01-08')
    expect(squat.planned).not.toHaveProperty('metres', expect.anything())
    expect(squat.opening_sets[0]).not.toHaveProperty('metres')
  })

  test('get_exercise and search_exercises know the kind, a logged set says its metres', async () => {
    const S = doc([], { workouts: [done(30, 90)] })
    expect(await as(S, () => getExercise.handler({ exercise_id: SLED }, { env: {} }))).toMatchObject({ mode: 'distance', progression: { policy: 'off' } })
    expect(as(S, () => searchExercises.handler({ query: 'own sled push' })).exercises[0]).toMatchObject({ id: SLED, mode: 'distance' })
    expect(as(S, () => getExerciseHistory.handler({ exercise_id: SLED })).history[0]).toMatchObject({ mode: 'distance', sets: [{ metres: 30, w: 90 }, { metres: 30 }] })
    const w = as(S, () => getWorkout.handler({ workout_id: 'w1' }))
    expect((w.entries || w.workout.entries)[0].sets[0]).toMatchObject({ label: '30 m · 90', metres: 30, w: 90 })
  })
})
