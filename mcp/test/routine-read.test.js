// What get_routine reads is what update_routine takes: a routine passed back as it was read stays the
// same, and every weight says what it counts.
import { describe, test, expect } from 'vitest'
import { withProfile } from '../src/state.js'
import { getRoutine } from '../src/tools.js'
import { getExercise, getExerciseHistory } from '../src/exercise-read.js'
import { z } from 'zod'
import { updateRoutineTool } from '../src/routine-tools.js'
import { updateRoutine } from '../../frontend/src/lib/routine-write.js'

const BENCH = '0025', PLANK = '0463', SQUAT = '0043', YOGA = '4580', RUN = '0684', LEG_PRESS = '0739'
const ex = [
  { id: SQUAT, sets: 3, reps: 8, repsMin: 5, weight: 100, mode: 'reps', restSec: 120, warmup: 'own', warmupRows: [{ wp: 43, r: 10, w: 42.5, u: 'kg' }], tRir: 2, tempo: '3-1-1-0', inc: 2.5, prog: 'double', note: 'low bar' },
  { id: BENCH, sets: 3, reps: 10, weight: 30, mode: 'reps', pyramid: [10, 10, 'max'], pyramidWeight: [30, 50, 70], pyramidRest: [60, 0, 90] },
  { id: YOGA, sets: 3, reps: 16, side: true, mode: 'reps', sg: 'flow', sgRest: 60, sgCircuit: { mode: 'circuit', rounds: 3, gap: 5 } },
  { id: PLANK, sets: 3, sec: 30, mode: 'time', sg: 'flow', sgRest: 60, sgCircuit: { mode: 'circuit', rounds: 3, gap: 5 } },
  { id: RUN, sets: 1, mode: 'cardio', min: 20, speed: 9.5, incline: 2 },
  { id: LEG_PRESS, sets: 3, reps: 10, weight: 80, mode: 'reps', warmup: 'none', rpeMin: 8 },
]
const doc = extra => ({ unit: 'kg', _rev: 3, customEx: [], workouts: [], week: { 1: ['r1'] }, dayPlan: {}, exWeights: {}, bodyweight: [],
  routines: [{ id: 'r1', name: 'Mixed', emoji: 'dumbbell', prog: 'linear', ex: structuredClone(ex) }], ...extra })
const as = (S, fn) => withProfile({ state: S, user: { id: 'u', name: '' } }, fn)
const read = S => as(S, () => getRoutine.handler({ routine_id: 'r1' }))

describe('get_routine', () => {
  test('every setting under the name it is given by, the older names beside them', () => {
    const [squat, bench, yoga, plank, run, press] = read(doc()).exercises
    expect(squat).toMatchObject({ reps: 8, reps_min: 5, rest_sec: 120, note: 'low bar', warmup_sets: [{ weight: 42.5, reps: 10 }], target_rir: 2, tempo: '3-1-1-0', increment: 2.5, policy: 'double', policy_override: 'double' })
    expect(bench).toMatchObject({ policy: 'off', policy_override: null, pyramid: [10, 10, 'max'], set_targets: [{ weight: 30, reps: 10, rest_sec: 60 }, { weight: 50, reps: 10 }, { weight: 70, reps: 'max', rest_sec: 90 }] })
    expect(yoga).toMatchObject({ side: true, reps: 16, reps_per_side: 8, superset_group: 'flow', group: { id: 'flow', type: 'circuit', rounds: 3, gap_sec: 5, rest_sec: 60 } })
    expect(plank).toMatchObject({ sec: 30, seconds: 30, group: { id: 'flow' } })
    expect(run).toMatchObject({ min: 20, minutes: 20, speed: 9.5, speed_unit: 'kmh', incline: 2 })
    expect(press).toMatchObject({ warmup_sets: 0, target_rpe: 8 })
  })

  // As a client sends it: JSON, through the tool's own schema, no field renamed.
  const passBack = (S, field) => {
    const p = z.object(updateRoutineTool.schema).parse(JSON.parse(JSON.stringify({ routine_id: 'r1', [field]: read(S).exercises })))
    const next = structuredClone(S)
    expect(updateRoutine(next, 'r1', p).problems).toBeUndefined()
    // The same down to the order of the keys: write-core.js tells "nothing to change" by the text.
    expect(JSON.stringify(next.routines)).toBe(JSON.stringify(S.routines))
    return next.routines
  }
  test('settings taken off or a kind of set changed first: passed back, still not a letter differs', () => {
    const off = { target_rir: null, target_rpe: null, tempo: null, warmup_sets: null, set_targets: null, increment: null, policy: null }
    const edits = [
      [[{ position: 1, ...off }, { position: 2, ...off }, { position: 3, group: null }, { position: 4, group: null }, { position: 5, incline: null }, { position: 6, ...off }]],
      [[{ position: 1, target_rpe: 8, warmup_sets: 2, tempo: null }, { position: 6, target_rir: 1, warmup_sets: [{ percent: 50, reps: 5 }] }], [{ position: 1, target_rir: 1, warmup_sets: 'auto' }, { position: 6, target_rpe: 7 }]],
      [[{ position: 1, warmup_sets: 'auto', increment: 2.5, tempo: '3110' }], [{ position: 1, seconds: 30 }, { position: 2, seconds: 40, sets: 5 }]],
      [[{ position: 1, seconds: 30 }], [{ position: 1, target_rpe: 8 }]],
      [[{ position: 4, reps: 12 }, { position: 6, set_targets: [{ reps: 10, weight: 50, rest_sec: 60 }, { reps: 8 }] }], [{ position: 6, set_targets: [{ reps: 5 }] }]],
    ]
    for (const steps of edits) {
      const S = doc()
      for (const edit_exercises of steps) expect(updateRoutine(S, 'r1', { edit_exercises }).problems).toBeUndefined()
      for (const field of ['exercises', 'edit_exercises']) passBack(S, field)
    }
  })
  test('read, passed back whole or one by one: the template is unchanged', () => {
    for (const unit of ['kg', 'lb']) {
      const S = doc({ unit })
      S.routines[0].ex[0].warmupRows[0].u = unit
      for (const field of ['exercises', 'edit_exercises']) expect(passBack(S, field)).toEqual(S.routines)
    }
  })

  test('what only the editor sets, or a clock counts, comes back too; a new number keeps its limit', () => {
    const S = doc(), circuit = { mode: 'circuit', rounds: 30, gap: 5 }
    S.routines[0].ex = [
      { id: YOGA, sets: 30, sec: 30, side: true, mode: 'time', sg: 'flow', sgCircuit: circuit }, { id: PLANK, sets: 30, sec: 30, mode: 'time', sg: 'flow', sgCircuit: circuit },
      { id: SQUAT, sets: 99, reps: 5, weight: 60, mode: 'reps', sg: 'emom', sgCircuit: { mode: 'emom', every: 60, count: 99 } },
      { id: BENCH, sets: 45, reps: 300, weight: 20, mode: 'reps' }, { id: LEG_PRESS, sets: 2, reps: 600, side: true, weight: 20, mode: 'reps' },
      { id: '0336', sets: 3, reps: 24, repsMin: 16, side: true, weight: 20, mode: 'reps' },
    ]
    expect(read(S).exercises[5]).toMatchObject({ reps: 24, reps_per_side: 12, reps_min: 16, reps_min_per_side: 8 })
    for (const field of ['exercises', 'edit_exercises']) expect(passBack(S, field)).toEqual(S.routines)
    const sets = (position, n) => updateRoutine(structuredClone(S), 'r1', { edit_exercises: [{ position, sets: n }] }).problems?.[0].problem
    expect([sets(1, 50), sets(1, 51), sets(4, 20), sets(4, 21)]).toEqual([undefined, 'must be 1 to 50', undefined, 'must be 1 to 20'])
  })

  test('an exercise named by neither id nor exercise is refused with that said', () => {
    const p = z.object(updateRoutineTool.schema).parse({ routine_id: 'r1', add_exercises: [{ sets: 3 }] })
    expect(updateRoutine(doc(), 'r1', p).problems).toEqual([{ field: 'add_exercises[0].exercise', input: null, problem: 'no exercise named' }])
  })

  test('what a weight counts, in the routine, on the exercise and in its history', async () => {
    const S = doc({
      loadType: { [LEG_PRESS]: { mode: 'per_side', _ts: 1 } }, barWeights: { [LEG_PRESS]: 47 },
      workouts: [
        { id: 'w1', d: '2026-01-05', entries: [{ id: LEG_PRESS, target: { mode: 'reps' }, sets: [{ w: 160, r: 10, done: true }] }] },
        { id: 'w2', d: '2026-01-12', entries: [{ id: LEG_PRESS, target: { mode: 'reps', loadType: 'per_side', loadBase: 47 }, sets: [{ w: 60, r: 10, done: true }] }] },
      ],
    })
    const list = read(S).exercises
    expect(list[5]).toMatchObject({ load_type: 'per_side', base_weight: 47 })
    expect(list[0].load_type).toBe('unknown')
    expect(list[3].load_type).toBe('bodyweight_plus')
    expect(list[4]).not.toHaveProperty('load_type')
    expect(await as(S, () => getExercise.handler({ exercise_id: LEG_PRESS }, { env: {} }))).toMatchObject({ load_type: 'per_side', base_weight: 47 })
    const h = as(S, () => getExerciseHistory.handler({ exercise_id: LEG_PRESS })).history
    expect(h.map(x => [x.load_type, x.base_weight])).toEqual([['per_side', 47], ['unknown', undefined]])
  })
})
