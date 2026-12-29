import { describe, test, expect } from 'vitest'
import { sessionOpsToRoutines } from './routine-from-session.js'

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
