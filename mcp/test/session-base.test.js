// What an operation on the workout in progress says it saw (`base`), which the phone holds against
// what is there by then.
import { test, expect } from 'vitest'
import { withBase } from '../src/session-tools.js'

const S = { unit: 'kg', customEx: [], routines: [], workouts: [] }
const session = () => ({
  id: 's1', cur: 0,
  entries: [{ eid: 'e1', id: '0025', target: { id: '0025' }, sets: [{ sid: 'a', w: 100, r: 5, done: true }, { sid: 'b', w: 100, r: 5 }, { sid: 'c', w: 90, r: 8 }] }],
})

test('a swap and a removal carry the sets still to do, not the done ones', () => {
  for (const op of [{ op: 'exercise_replace', eid: 'e1', exercise: '0289' }, { op: 'exercise_remove', eid: 'e1' }]) {
    const { base } = withBase(session(), [op], S)[0]
    expect(base).toMatchObject({ exercise: '0025', done: 1 })
    expect(base.sets).toEqual([expect.objectContaining({ sid: 'b', weight: 100, reps: 5, done: false }), expect.objectContaining({ sid: 'c', weight: 90, reps: 8, done: false })])
  }
})

test('an operation after another one of the call is about what that one leaves; the session read is not touched', () => {
  const s = session()
  const ops = withBase(s, [{ op: 'set_update', eid: 'e1', sid: 'c', weight: 80 }, { op: 'exercise_remove', eid: 'e1' }], S)
  expect(ops[0].base).toMatchObject({ weight: 90 })
  expect(ops[1].base.sets[1]).toMatchObject({ sid: 'c', weight: 80 })
  expect(s).toEqual(session())
})
