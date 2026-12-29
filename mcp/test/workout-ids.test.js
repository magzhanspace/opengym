// The ids get_workout names an exercise and a set by, on a workout stored without any.
import { test, expect } from 'vitest'
import { _seedStateForTests } from '../src/state.js'
import { TOOLS } from '../src/tools.js'

test('get_workout: an eid per exercise and a sid per set, the same on every read, and nothing stored', () => {
  const w = { id: 'w1', d: '2026-10-13', start: 1, end: 2, name: 'Push', prs: [], note: 'windy', entries: [
    { id: '0025', sets: [{ w: 40, r: 10, done: true, phase: 'warmup' }, { w: 100, r: 5, done: true, rir: 1 }] }, { id: '0025', note: 'paused', sets: [{ w: 80, r: 8, done: true }] },
  ] }
  const S = { unit: 'kg', _rev: 9, workouts: [w], customEx: [], routines: [], week: {}, dayPlan: {} }
  const before = structuredClone(S)
  _seedStateForTests(S)
  const read = () => TOOLS.find(t => t.name === 'get_workout').handler({ workout_id: 'w1' })
  const v = read()
  expect(v).toMatchObject({ revision: 9, note: 'windy', entries: [{ eid: 'e~0', sets: [{ sid: 's~0.0', type: 'warmup' }, { sid: 's~0.1', rir: 1 }] }, { eid: 'e~1', note: 'paused', sets: [{ sid: 's~1.0' }] }] })
  expect(read()).toEqual(v)
  expect(S).toEqual(before)
})
