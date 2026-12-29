// What an operation on the workout in progress says it saw (`base`), which the phone holds against
// what is there by then (frontend/src/lib/session-ops.js, run here as the phone runs it).
import { describe, test, expect } from 'vitest'
import { withBase, sessionChanges, sessionView, sessionCounts } from '../src/session-tools.js'
import { sessionOps, workoutOps, OPS_TEXT } from '../src/op-schema.js'
import { applySessionBatch, sessionSnapshot } from '../../frontend/src/lib/session-ops.js'

const S = { unit: 'kg', customEx: [], routines: [], workouts: [] }
const session = () => ({
  id: 's1', cur: 0,
  entries: [{ eid: 'e1', id: '0025', target: { id: '0025' }, sets: [{ sid: 'a', w: 100, r: 5, done: true }, { sid: 'b', w: 100, r: 5 }, { sid: 'c', w: 90, r: 8 }] }],
})

test('a swap and a removal carry every set of the exercise, with whether it is done', () => {
  for (const op of [{ op: 'exercise_replace', eid: 'e1', exercise: '0289' }, { op: 'exercise_remove', eid: 'e1' }]) {
    const { base } = withBase(session(), [op], S)[0]
    expect(base).toMatchObject({ exercise: '0025', done: 1 })
    expect(base.sets).toEqual([
      expect.objectContaining({ sid: 'a', weight: 100, reps: 5, done: true, rir: null, rpe: null, note: null, tag: null, bands: null }),
      expect.objectContaining({ sid: 'b', weight: 100, reps: 5, done: false }), expect.objectContaining({ sid: 'c', weight: 90, reps: 8, done: false }),
    ])
  }
})

test('an operation after another one of the call is about what that one leaves; the session read is not touched', () => {
  const s = session()
  const ops = withBase(s, [{ op: 'set_update', eid: 'e1', sid: 'c', weight: 80 }, { op: 'exercise_remove', eid: 'e1' }], S)
  expect(ops[0].base).toMatchObject({ weight: 90 })
  expect(ops[1].base.sets[2]).toMatchObject({ sid: 'c', weight: 80 })
  expect(s).toEqual(session())
})

test('fewer sets, and a set taken out, carry the values of every row that goes', () => {
  const [op] = withBase(session(), [{ op: 'set_count', eid: 'e1', count: 1 }], S)
  expect(op.base).toMatchObject({ count: 3, sets: [{ sid: 'b', weight: 100, done: false }, { sid: 'c', weight: 90, reps: 8, rir: null, note: null }] })
  expect(withBase(session(), [{ op: 'set_count', eid: 'e1', count: 5 }], S)[0].base).toEqual({ count: 3 })
  const hold = { id: 's1', cur: 0, entries: [{ eid: 'e1', id: '0025', target: { mode: 'time' }, sets: [{ sid: 'l', side: 'L', sec: 30, w: 0, done: true }, { sid: 'r', side: 'R', sec: 30, w: 0 }] }] }
  expect(withBase(hold, [{ op: 'set_remove', eid: 'e1', sid: 'r' }], S)[0].base).toMatchObject({ done: false, sets: [{ sid: 'l', done: true }, { sid: 'r', done: false }] })
})

test('a set can be ticked off, as the description says, and an unknown field is still refused', () => {
  const op = { op: 'set_update', eid: 'e1', sid: 'b', done: true }
  expect(sessionOps.safeParse([op]).data).toEqual([op])
  expect(workoutOps.safeParse([op]).data).toEqual([op])
  expect(sessionOps.safeParse([{ ...op, doen: true }]).success).toBe(false)
  expect(OPS_TEXT).toMatch(/set_update \{[^}]*done\?/)
  expect(applySessionBatch({ ...S, active: session() }, { id: 'b', sessionId: 's1', ops: withBase(session(), [op], S) }).status).toBe('applied')
})

test('sets in another order are a change', () => {
  const s = session(), after = session()
  after.entries[0].sets.push(after.entries[0].sets.splice(1, 1)[0])
  expect(sessionChanges(s, after, S)).toEqual([{ what: expect.stringMatching(/order of the sets$/), eid: 'e1', before: ['100×5', '100×5', '90×8'], after: ['100×5', '90×8', '100×5'] }])
  expect(sessionChanges(s, session(), S)).toEqual([])
})

test('a change of one side is a change, also while the other side is done', () => {
  const at = (L, R) => { const s = session(); s.entries[0].sets[1] = { sid: 'b', w: 12, r: 20, sides: { L: { w: 12, r: 10, done: true, ...L }, R: { w: 12, r: 10, ...R } } }; return s }
  const said = (L, R) => sessionChanges(at(), at(L, R), S)
  expect(said({}, {})).toEqual([])
  expect(said({}, { w: 14, r: 12 })).toEqual([{ what: expect.stringMatching(/: set 2$/), eid: 'e1', sid: 'b', before: 'L 12×10, done · R 12×10', after: 'L 12×10, done · R 14×12' }])
  expect(said({}, { rir: 0 })[0].after).toBe('L 12×10, done · R 12×10 (RIR 0)')
  // The harder side alone says nothing of the other one.
  expect(sessionChanges(at({ rir: 1 }, { rir: 2 }), at({ rir: 1 }, { rir: 3 }), S)).toHaveLength(1)
  for (const R of [{ done: true }, { rpe: 9 }, { w: 0 }]) expect(said({}, R)).toHaveLength(1)
})

test('what the words round away is a change all the same', () => {
  const at = speed => ({ id: 's1', cur: 0, entries: [{ eid: 'e1', id: '0025', target: { mode: 'cardio' }, sets: [{ sid: 'a', min: 10, speed }] }] })
  expect(sessionChanges(at(8), at(8.04), S)).toHaveLength(1)
})

test('done sets are counted as the phone counts them: each side of a set per side', () => {
  const s = session()
  s.entries[0].sets[1] = { sid: 'b', sides: { L: { w: 20, r: 8, done: true }, R: { w: 20, r: 8, done: true } }, done: true }
  s.entries[0].sets[2] = { sid: 'c', sides: { L: { w: 20, r: 8, done: true }, R: { w: 20, r: 8 } } }
  expect(sessionCounts(s)).toEqual({ sets_done: 4, sets_left: 1 })
  expect(sessionView(s, S).exercises[0].sets_done).toBe(4)
  expect(applySessionBatch({ ...S, active: s }, { id: 'b', sessionId: 's1', ops: [{ op: 'discard', base: { done: sessionCounts(s).sets_done } }] }).status).toBe('applied')
})

test('the rest that is running is told by its end, one held by what is left, none as null', () => {
  const now = Date.now(), at = timer => sessionView({ ...session(), ...(timer === undefined ? {} : { timer }) }, S).timer
  expect(at({ eid: 'e1', running: true, ends_at: now + 60000, total_sec: 90 })).toEqual({ eid: 'e1', running: true, ends_at: new Date(now + 60000).toISOString(), remaining_sec: expect.any(Number), total_sec: 90 })
  expect(at({ eid: null, running: false, remaining_sec: 40, total_sec: 90 })).toEqual({ eid: null, running: false, remaining_sec: 40, total_sec: 90 })
  expect(at({ eid: 'e1', running: true, ends_at: now - 1000, total_sec: 90 })).toBe(null)   // over, and the phone was locked
  expect(at(null)).toBe(null)
  expect(at(undefined)).toBe(null)                                                          // an app from before this
})

describe('the phone, given what this side saw', () => {
  const side = (w, r, done = false) => ({ w, r, done })
  const reps = { mode: 'reps', sets: 2, reps: 8, weight: 20 }
  // Each kind of set, and what a person does to it at the bar meanwhile.
  const KINDS = {
    'a set per side': [reps, [{ sid: 'x', sides: { L: side(20, 8), R: side(20, 8) } }], s => { s.sides.R.w = 22 }],
    'a set per side, one side ticked meanwhile': [reps, [{ sid: 'x', sides: { L: side(20, 8), R: side(20, 8) } }], s => { s.sides.L.done = true }],
    'a warm-up': [reps, [{ sid: 'x', w: 10, r: 10, phase: 'warmup' }, { sid: 'y', w: 20, r: 8 }], s => { s.w = 12 }],
    'a set that is done, next to one that is not': [reps, [{ sid: 'x', w: 20, r: 8 }, { sid: 'y', w: 20, r: 8, done: true }], s => { s.r = 7 }],
    'a set without an effort': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { s.rir = 2 }],
    'a set without an effort, given RIR 0': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { s.rir = 0 }],
    'a set with RIR 0, taken off': [reps, [{ sid: 'x', w: 20, r: 8, rir: 0 }], s => { delete s.rir }],
    'a side without an effort, given RIR 0': [reps, [{ sid: 'x', sides: { L: side(20, 8), R: side(20, 8) } }], s => { s.sides.R.rir = 0 }],
    'a set given a drop': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { Object.assign(s, { type: 'dropset', drops: [{ w: 15, r: 6 }] }) }],
    'a set with a drop, changed': [reps, [{ sid: 'x', w: 20, r: 8, type: 'dropset', drops: [{ w: 15, r: 6 }] }], s => { s.drops = [{ w: 15, r: 0 }] }],
    'a side given a drop': [reps, [{ sid: 'x', sides: { L: side(20, 8), R: side(20, 8) } }], s => { Object.assign(s.sides.L, { type: 'dropset', drops: [{ w: 15, r: 6 }] }) }],
    'a set given a burst': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { Object.assign(s, { type: 'restpause', clusters: [{ r: 0, restSec: 15 }] }) }],
    'a set marked as taken to failure': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { s.failure = true }],
    'a set given no rest timer': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { s.restSec = 0 }],
    'a set given a tempo': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { s.tempo = '3010' }],
    'cardio without a level': [{ mode: 'cardio', sets: 1, min: 10, speed: 8 }, [{ sid: 'x', min: 10, speed: 8 }], s => { s.level = 5 }],
    'a set with an effort': [reps, [{ sid: 'x', w: 20, r: 8, rir: 1 }], s => { s.rir = 3 }],
    'a side without an effort': [reps, [{ sid: 'x', sides: { L: side(20, 8), R: side(20, 8) } }], s => { s.sides.L.rpe = 9 }],
    'a hold': [{ mode: 'time', sets: 1, sec: 30 }, [{ sid: 'x', sec: 30, w: 0 }], s => { s.sec = 45 }],
    'cardio without a grade': [{ mode: 'cardio', sets: 1, min: 10, speed: 8 }, [{ sid: 'x', min: 10, speed: 8 }], s => { s.incline = 3 }],
    'a set without a note': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { s.note = 'elbow' }],
    'a set with a note': [reps, [{ sid: 'x', w: 20, r: 8, note: 'elbow' }], s => { s.note = 'knee' }],
    'a set without a tag': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { s.tag = 'drop' }],
    'a set without bands': [reps, [{ sid: 'x', w: 20, r: 8 }], s => { s.bands = ['red'] }],
    'a set with bands': [reps, [{ sid: 'x', w: 20, r: 8, bands: ['red'] }], s => { s.bands = ['red', 'blue'] }],
    'a set per side without a note': [reps, [{ sid: 'x', sides: { L: side(20, 8), R: side(20, 8) } }], s => { s.note = 'elbow' }],
  }
  const phone = (target, sets) => ({ ...S, active: { id: 's1', d: '2026-12-29', start: 1000, cur: 0, entries: [{ eid: 'e1', id: '0294', target, sets: structuredClone(sets) }, { eid: 'e2', id: '0025', target: reps, sets: [{ sid: 'z', w: 60, r: 5 }] }] } })
  for (const [name, [target, sets, touch]] of Object.entries(KINDS)) {
    for (const op of [{ op: 'exercise_replace', eid: 'e1', exercise: '0289' }, { op: 'exercise_remove', eid: 'e1', allow_done: true }]) {
      test(`${name}: ${op.op} goes through, and stops once the user touched the set`, () => {
        const P = phone(target, sets), ops = withBase(sessionSnapshot(P), [op], S)
        expect(applySessionBatch(structuredClone(P), { id: 'b1', ops, sessionId: 's1' }).status).toBe('applied')
        touch(P.active.entries[0].sets[0])
        const was = structuredClone(P.active.entries)
        const r = applySessionBatch(P, { id: 'b2', ops, sessionId: 's1' })
        expect(r.parts[0]).toMatchObject({ status: 'skipped', reason: 'kept_user_value' })
        expect(P.active.entries).toEqual(was)
      })
    }
  }
  for (const [name, mark] of Object.entries({ note: { note: 'elbow' }, tag: { tag: 'drop' }, bands: { bands: ['red'] } })) {
    test(`a set the user gave a ${name} meanwhile is not removed`, () => {
      const P = phone(reps, [{ sid: 'x', w: 20, r: 8 }, { sid: 'y', w: 20, r: 8 }])
      const ops = withBase(sessionSnapshot(P), [{ op: 'set_remove', eid: 'e1', sid: 'x' }], S)
      expect(applySessionBatch(structuredClone(P), { id: 'b1', ops, sessionId: 's1' }).status).toBe('applied')
      Object.assign(P.active.entries[0].sets[0], mark)
      expect(applySessionBatch(P, { id: 'b2', ops, sessionId: 's1' }).parts[0]).toMatchObject({ status: 'skipped', reason: 'kept_user_value' })
      expect(P.active.entries[0].sets).toHaveLength(2)
    })
  }
  test('RIR 0 the user typed is not replaced by an RPE, and a set with a new drop is not counted out', () => {
    const run = (touch, op) => {
      const P = phone(reps, [{ sid: 'x', w: 20, r: 8 }, { sid: 'y', w: 20, r: 8 }])
      const ops = withBase(sessionSnapshot(P), [op], S)
      expect(applySessionBatch(structuredClone(P), { id: 'b1', ops, sessionId: 's1' }).status).toBe('applied')
      touch(P.active.entries[0].sets[1])
      const was = structuredClone(P.active.entries)
      expect(applySessionBatch(P, { id: 'b2', ops, sessionId: 's1' }).parts[0]).toMatchObject({ status: 'skipped', reason: 'kept_user_value' })
      expect(P.active.entries).toEqual(was)
    }
    run(s => { s.rir = 0 }, { op: 'set_update', eid: 'e1', sid: 'y', rpe: 9 })
    run(s => { s.failure = true }, { op: 'set_update', eid: 'e1', sid: 'y', type: 'warmup' })
    for (const op of [{ op: 'set_count', eid: 'e1', count: 1 }, { op: 'set_remove', eid: 'e1', sid: 'y' }]) {
      run(s => { s.rir = 0 }, op)
      run(s => { Object.assign(s, { type: 'dropset', drops: [{ w: 15, r: 6 }] }) }, op)
    }
  })
  test('a hold per side is not moved once its other side was ticked', () => {
    const P = phone({ mode: 'time', sets: 2, sec: 30, perSide: true }, ['a', 'b', 'c', 'd'].map((sid, i) => ({ sid, side: i % 2 ? 'R' : 'L', sec: 30, w: 0 })))
    const ops = withBase(sessionSnapshot(P), [{ op: 'set_move', eid: 'e1', sid: 'b', to: 2, allow_done: true }], S)
    expect(applySessionBatch(structuredClone(P), { id: 'b1', ops, sessionId: 's1' }).status).toBe('applied')
    P.active.entries[0].sets[0].done = true
    expect(applySessionBatch(P, { id: 'b2', ops, sessionId: 's1' }).parts[0]).toMatchObject({ status: 'skipped', reason: 'kept_user_value' })
  })
  test('a video the user attached meanwhile keeps the set and the exercise, and one that was seen is asked about', () => {
    const VIDEO = [{ hash: 'c'.repeat(64), mime: 'video/mp4', kind: 'video' }]
    for (const op of [{ op: 'set_remove', eid: 'e1', sid: 'y' }, { op: 'set_count', eid: 'e1', count: 1 }, { op: 'exercise_remove', eid: 'e1' }, { op: 'exercise_replace', eid: 'e1', exercise: '0289' }]) {
      const P = phone(reps, [{ sid: 'x', w: 20, r: 8 }, { sid: 'y', w: 20, r: 8 }]), run = ops => applySessionBatch(structuredClone(P), { id: 'b', ops, sessionId: 's1' }).parts[0]
      const before = withBase(sessionSnapshot(P), [{ ...op, allow_done: true }], S)
      expect(run(before).status).toBe('applied')
      P.active.entries[0].sets[1].media = VIDEO
      expect(run(before).reason).toBe('kept_user_value')
      expect(run(withBase(sessionSnapshot(P), [op], S)).reason).toBe('has_media')
      expect(run(withBase(sessionSnapshot(P), [{ ...op, allow_done: true }], S))).toMatchObject({ status: 'applied', media_lost: true })
      if (op.op.startsWith('exercise')) {
        delete P.active.entries[0].sets[1].media
        P.active.entries[0].media = [{ hash: 'd'.repeat(64), mime: 'image/webp', kind: 'image' }]
        expect(run(before).reason).toBe('kept_user_value')
        expect(run(withBase(sessionSnapshot(P), [op], S)).reason).toBe('has_media')
      }
    }
  })
  test('an empty note, tag or list of bands is none: neither there nor added is it a change', () => {
    const empty = { note: '', tag: '', bands: [], drops: [], clusters: [], failure: false, level: 0 }, plain = { sid: 'x', w: 20, r: 8 }
    for (const op of [{ op: 'exercise_replace', eid: 'e1', exercise: '0289' }, { op: 'exercise_remove', eid: 'e1' }, { op: 'set_remove', eid: 'e1', sid: 'x' }]) {
      for (const [seen, now] of [[plain, { ...plain, ...empty }], [{ ...plain, ...empty }, plain]]) {
        const ops = withBase(sessionSnapshot(phone(reps, [seen, { sid: 'y', w: 20, r: 8 }])), [op], S)
        expect(applySessionBatch(phone(reps, [now, { sid: 'y', w: 20, r: 8 }]), { id: 'b', ops, sessionId: 's1' }).status).toBe('applied')
      }
    }
  })
  test('a set with one side done stays with its exercise when that is swapped, and so does what the user puts in the other side', () => {
    const P = phone(reps, [{ sid: 'x', sides: { L: side(20, 8, true), R: side(20, 8) } }])
    const ops = withBase(sessionSnapshot(P), [{ op: 'exercise_replace', eid: 'e1', exercise: '0289' }], S)
    P.active.entries[0].sets[0].sides.R.r = 6
    expect(applySessionBatch(P, { id: 'b', ops, sessionId: 's1' }).status).toBe('applied')
    expect(P.active.entries.map(e => e.id)).toEqual(['0294', '0289', '0025'])
    expect(P.active.entries[0].sets).toMatchObject([{ sid: 'x', sides: { L: { r: 8, done: true }, R: { r: 6 } } }])
  })
  test('a side that was done already is changed with allow_done, and is no change of the user\'s', () => {
    const P = phone(reps, [{ sid: 'x', sides: { L: side(20, 8, true), R: side(20, 8) } }])
    const run = op => applySessionBatch(structuredClone(P), { id: 'b', ops: withBase(sessionSnapshot(P), [{ op: 'set_update', eid: 'e1', sid: 'x', ...op }], S), sessionId: 's1' }).parts[0]
    expect(run({ side: 'L', weight: 22, allow_done: true }).status).toBe('applied')
    expect(run({ side: 'L', weight: 22 }).reason).toBe('set_done')
    expect(run({ side: 'R', weight: 22 }).status).toBe('applied')
    expect(run({ weight: 22, allow_done: true }).status).toBe('applied')
  })
})

test('the machine an older app left in the unit before the switch is told in the unit of the sets', () => {
  const s = { ...session(), unit: 'lb', entries: [{ eid: 'e1', id: '1463', target: { id: '1463', loadType: 'per_side', loadBase: 45, loadUnit: 'kg' }, sets: [{ sid: 'a', w: 44, r: 10 }] }] }
  const base = (convert, unit = 'lb') => sessionView(s, { ...S, unit, unitSet: { at: 1, convert } }).exercises[0].base_weight
  expect([base(true), base(false)]).toEqual([99, 45])
  // The phone switched and the profile here has not heard yet: nothing to tell it by.
  expect(base(true, 'kg')).toBe(45)
})
