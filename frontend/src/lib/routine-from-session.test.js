import { describe, test, expect } from 'vitest'
import { sessionOpsToRoutines } from './routine-from-session.js'
import { EXIDX } from './exercises.js'

// 0025 barbell bench press, 0294 dumbbell curl, 0289 dumbbell bench press
const setup = () => {
  const S = {
    unit: 'kg', customEx: [], week: { 1: ['r1'] },
    routines: [{ id: 'r1', name: 'Push', ex: [
      { id: '0025', sets: 3, reps: 5, weight: 100, mode: 'reps', restSec: 180, prog: 'linear', sg: 'a' },
      { id: '0294', sets: 3, reps: 12, mode: 'reps', sg: 'a' },
    ] }, { id: 'r2', name: 'Other', ex: [{ id: '0025', sets: 1, reps: 1, mode: 'reps' }] }],
  }
  const row = (sid, w, r, done) => ({ sid, w, r, ...(done ? { done: true } : {}) })
  const session = { id: 's', routineIds: ['r1'], cur: 0, entries: [
    { eid: 'e1', id: '0025', rid: 'r1', sets: [row('a', 100, 5, true), row('b', 100, 5), row('c', 100, 5)] },
    { eid: 'e2', id: '0294', rid: 'r1', sets: [row('d', 12, 12), row('e', 12, 12)] },
  ] }
  return { S, session, ex: () => S.routines[0].ex }
}

describe('a change of the workout in progress, in the routine too', () => {
  test('the weight of every set still to do is the plan; the slot keeps the rest', () => {
    const { S, session, ex } = setup()
    const other = structuredClone(S.routines[1])
    const r = sessionOpsToRoutines(S, session, [{ op: 'set_update', eid: 'e1', sid: 'b', weight: 90 }, { op: 'set_update', eid: 'e1', sid: 'c', weight: 90 }])
    expect(r).toEqual({ routines: [{ id: 'r1', name: 'Push' }], skipped: [] })
    expect(ex()[0]).toMatchObject({ id: '0025', sets: 3, reps: 5, weight: 90, restSec: 180, prog: 'linear', sg: 'a' })
    expect(S.routines[1]).toEqual(other)
  })

  test('one set of several does not become the plan for all of them', () => {
    const { S, session } = setup()
    const before = structuredClone(S)
    const r = sessionOpsToRoutines(S, session, [{ op: 'set_update', eid: 'e1', sid: 'c', weight: 90 }])
    expect(r.routines).toEqual([])
    expect(r.skipped).toEqual([{ op: 'set_update', eid: 'e1', reason: expect.stringContaining('one weight for all sets') }])
    expect(S).toEqual(before)
  })

  test('a swap keeps the place, sets, reps, rest and superset, not the weight', () => {
    const { S, session, ex } = setup()
    sessionOpsToRoutines(S, session, [{ op: 'exercise_replace', eid: 'e1', exercise: '0289' }])
    expect(ex().map(s => s.id)).toEqual(['0289', '0294'])
    expect(ex()[0]).toMatchObject({ sets: 3, reps: 5, restSec: 180, sg: 'a' })
    expect(ex()[1].sg).toBe('a')
    expect(ex()[0].weight || 0).toBe(0)
  })

  test('rest, one more set, order, an added and a removed exercise', () => {
    const { S, session, ex } = setup()
    sessionOpsToRoutines(S, session, [{ op: 'rest_set', eid: 'e2', seconds: 60 }, { op: 'set_add', eid: 'e2' }, { op: 'exercise_move', eid: 'e2', to: 0 }, { op: 'timer', action: 'start' }])
    expect(ex().map(s => s.id)).toEqual(['0294', '0025'])
    expect(ex()[0]).toMatchObject({ restSec: 60, sets: 4 })
    const two = setup()
    sessionOpsToRoutines(two.S, two.session, [{ op: 'exercise_remove', eid: 'e2' }, { op: 'exercise_add', exercise: '0289', at: 0, sets: [{ weight: 30, reps: 10 }, { weight: 30, reps: 10 }] }])
    expect(two.ex().map(s => s.id)).toEqual(['0289', '0025'])
    expect(two.ex()[0]).toMatchObject({ sets: 2, reps: 10, weight: 30 })
  })

  const add = (exercise, sets, more = {}) => {
    const { S, session, ex } = setup(), before = structuredClone(S)
    Object.assign(S, more)
    const r = sessionOpsToRoutines(S, session, [{ op: 'exercise_add', exercise, sets }])
    return { ...r, slot: ex()[2], same: JSON.stringify(S.routines) === JSON.stringify(before.routines), reason: r.skipped?.map(x => x.reason).join() }
  }
  test('an added exercise whose sets differ is not planned at a made up target, and that is said', () => {
    for (const [exercise, a, b] of [
      ['2917', { metres: 40, weight: 30 }, { metres: 60, weight: 30 }], ['0463', { seconds: 40 }, { seconds: 60 }], ['0289', { reps: 12, weight: 30 }, { reps: 8, weight: 30 }],
      ['3666', { minutes: 5, speed: 6 }, { minutes: 30, speed: 6 }], ['3666', { minutes: 5, speed: 6 }, { minutes: 5, speed: 12 }],
    ]) {
      const r = add(exercise, [a, b])
      expect(r, exercise).toMatchObject({ same: true, routines: [], skipped: [{ op: 'exercise_add' }] })
      expect(r.reason).toMatch(/not added to the routine.*one (metres|seconds|reps|minutes|speed) for all sets/)
    }
    expect(add('2917', [{ metres: 10, type: 'warmup' }])).toMatchObject({ same: true, skipped: [{ op: 'exercise_add' }] })
  })
  test('an added exercise whose sets are alike is planned so: metres, seconds, cardio', () => {
    const twice = s => [s, { ...s }]
    expect(add('2917', [{ metres: 10, type: 'warmup' }, ...twice({ metres: 40, weight: 30 })])).toMatchObject({ skipped: [], slot: { mode: 'distance', sets: 2, m: 40, weight: 30 } })
    expect(add('0463', twice({ seconds: 70 }))).toMatchObject({ skipped: [], slot: { mode: 'time', sets: 2, sec: 70 } })
    expect(add('3666', twice({ minutes: 7, speed: 11, incline: 3 }))).toMatchObject({ skipped: [], slot: { sets: 2, min: 7, speed: 11, incline: 3 } })
    expect(add('3666', [{ minutes: 7, speed: 6 }], { unit: 'lb' }).slot.speed).toBeCloseTo(9.66, 1)
  })
  test('what is no target is left out of the plan and said: a weight that differs, a speed nobody gave', () => {
    const r = add('0289', [{ reps: 10, weight: 30 }, { reps: 10, weight: 35 }])
    expect([r.slot.reps, r.slot.weight, r.reason]).toEqual([10, 0, expect.stringMatching(/without a weight/)])
    const run = add('3666', [{ minutes: 7 }])
    expect([run.slot.min, run.reason]).toEqual([7, expect.stringMatching(/no speed was given/)])
  })
  test('one more set of another size adds a set, and says its size is left out; a swapped hold keeps its seconds', () => {
    const { S, session, ex } = setup()
    S.routines[0].ex = [{ id: '2917', sets: 2, m: 40, weight: 30, mode: 'distance' }, { id: '0463', sets: 2, sec: 70, mode: 'time' }]
    session.entries = [{ eid: 'e1', id: '2917', rid: 'r1', sets: [{ sid: 'a', m: 40, w: 30 }] }, { eid: 'e2', id: '0463', rid: 'r1', sets: [{ sid: 'b', sec: 70, w: 0 }] }]
    const hold = Object.values(EXIDX).find(e => e.hd && e.id !== '0463').id
    const r = sessionOpsToRoutines(S, session, [{ op: 'set_add', eid: 'e1', metres: 40 }, { op: 'set_add', eid: 'e1', metres: 20, weight: 30 }, { op: 'exercise_replace', eid: 'e2', exercise: hold }])
    expect(ex()).toMatchObject([{ sets: 4, m: 40 }, { id: hold, sets: 2, sec: 70 }])
    expect(r.skipped).toEqual([{ op: 'set_add', eid: 'e1', reason: expect.stringMatching(/one more set.*its own metres/) }])
  })

  test('a superset that loses one of its two is none any more', () => {
    for (const eid of ['e1', 'e2']) {
      const { S, session, ex } = setup(), other = structuredClone(S.routines[0].ex)
      sessionOpsToRoutines(S, session, [{ op: 'exercise_remove', eid }])
      expect(ex()).toHaveLength(1)
      expect(ex()[0]).not.toHaveProperty('sg')
      expect(setup().S.routines[0].ex).toEqual(other)
    }
  })

  test('an exercise that is not in the routine is said, a wrong name changes nothing', () => {
    const { S, session } = setup()
    session.entries[1].id = '0289'
    expect(sessionOpsToRoutines(S, session, [{ op: 'rest_set', eid: 'e2', seconds: 60 }]).skipped[0].reason).toMatch(/not in the routine/)
    const two = setup(), before = structuredClone(two.S)
    const r = sessionOpsToRoutines(two.S, two.session, [{ op: 'rest_set', eid: 'e1', seconds: 60 }, { op: 'exercise_replace', eid: 'e2', exercise: 'no such lift at all' }])
    expect(r.problems.length).toBe(1)
    expect(two.S).toEqual(before)
  })
})
