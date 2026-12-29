// Back after a break (frontend/src/lib/layoff.js): preview_session says it, and opens at the same
// numbers as a session started on the phone (sheets.jsx beginWorkout and start_session, which runs it:
// both build with buildCombinedEntries).
import { describe, beforeEach, beforeAll, afterAll, test, expect, vi } from 'vitest'
import { _seedStateForTests } from '../src/state.js'
import { previewSession } from '../src/tools.js'
import { findSubstitutesTool } from '../src/gym-tools.js'
import { buildCombinedEntries } from '../../frontend/src/lib/session-merge.js'

const BENCH = '0025', HACK = '0743', ROW = '0027'
const done = w => [{ w, r: 8, done: true }, { w, r: 8, done: true }]
const cfg = (id, weight, extra = {}) => ({ id, sets: 2, reps: 8, mode: 'reps', weight, ...extra })
let S
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 29, 12) }) })
afterAll(() => { vi.useRealTimers() })
beforeEach(() => {
  S = {
    unit: 'kg', exWeights: {}, week: {}, dayPlan: {}, bodyweight: [],
    routines: [{ id: 'A', name: 'Full body', ex: [cfg(BENCH, 75), cfg(HACK, 110), cfg(ROW, 70, { prog: 'off' })] }],
    workouts: [{ id: 'w1', d: '2026-10-01', start: new Date(2026, 9, 1, 18).getTime(), routineIds: ['A'], name: 'Full body',
      entries: [[BENCH, 75], [HACK, 110], [ROW, 70]].map(([id, w]) => ({ id, rid: 'A', target: cfg(id, w), sets: done(w) })) }],
  }
  _seedStateForTests(S)
})
const weights = e => e.sets.filter(s => !s.warmup).map(s => s.w)

describe('preview_session after a break', () => {
  test('28 days on: lighter, with the days, what it was and why', () => {
    const [bench, hack, row] = previewSession.handler({ routine_id: 'A' }).exercises.map(e => e.prescription)
    expect(bench).toMatchObject({ kind: 'comeback', weight: 65, after_break: { days: 28, percent: 15, was: 75, suggested: 65, of: 'weight', applied: true } })
    expect(bench.why).toBe('Days since last time: 28. It was 75 kg, start at 65 kg (about 15 % less).')
    expect(hack).toMatchObject({ kind: 'comeback', weight: 95 })
    // Progression off: the plan's 70 stays, with the suggestion.
    expect(row.after_break).toMatchObject({ applied: false, was: 70, suggested: 60 })
    expect(row.warning).toBe('Days since last time: 28. The plan sets the weight, so it stays. Consider 60 kg (about 15 % less).')
  })

  test('the phone opens at the same numbers', () => {
    const plan = e => ({ kind: e.plan.kind, weight: e.plan.weight })
    const app = buildCombinedEntries(S, ['A']).entries
    const seen = previewSession.handler({ routine_id: 'A' }).exercises
    expect(app.map(weights)).toEqual([[65, 65], [95, 95], [70, 70]])
    seen.forEach((e, i) => expect({ kind: e.prescription.kind, weight: e.prescription.weight }).toEqual(plan(app[i])))
    expect(seen.map(e => e.opening_sets.filter(s => s.phase === 'work').map(s => s.w))).toEqual(app.map(weights))
  })

  test('a day asked about counts to that day', () => {
    const [bench] = previewSession.handler({ routine_id: 'A', date: '2026-10-10' }).exercises
    expect(bench.prescription.after_break).toBeUndefined()
    const [later] = previewSession.handler({ routine_id: 'A', date: '2026-11-26' }).exercises
    expect(later.prescription).toMatchObject({ kind: 'comeback', after_break: { days: 56, percent: 25 } })
  })

  test('find_substitutes says the same break beside the weight of last time', () => {
    const at = { exercise_id: BENCH, equipment: ['barbell', 'bench'] }
    const { exercise, substitutes } = findSubstitutesTool.handler(at)
    expect(exercise).toMatchObject({ working_weight: 75, last_done: '2026-10-01', after_break: { days: 28, percent: 15 } })
    // Never done: the weight is only a hint from the replaced one, and there is no break to speak of.
    expect(substitutes.filter(x => !x.done_before).every(x => !x.after_break)).toBe(true)
    S.workouts[0].d = '2026-10-20'
    _seedStateForTests(S)
    expect(findSubstitutesTool.handler(at).exercise.after_break).toBeUndefined()
  })
})
