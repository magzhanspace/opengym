import { describe, it, expect } from 'vitest'
import { applySessionBatch, changesPlaces, lifecycleOf, remapPlaces, rowsOverCount, sessionBack, sessionSnapshot, withOwnActive, workSetCount, KEPT } from './session-ops.js'
import { ensureIds } from './session-ids.js'
import { attachSetVideo } from './set-videos.js'
import { EXIDX } from './exercises.js'
import { isSideSet, isWarmupRow, makeSideSet } from './workout-model.js'
import { cascadeWeight, liveReramp } from './history.js'
import { liveHrPatches } from './phone-workout.js'
import { patchSetIn } from './watch-sync.js'
import { reRoundOpenSets, switchGym } from './gym-inventory.js'
import { applyAdjust } from './live-activity.js'
import { applyWidgetSet } from './widget-logger.js'

const BENCH = '0025', PRESS = '0426', CURL = '0294'
const PLANK = Object.values(EXIDX).find(e => e.hd).id
const row = (w, r, done = false, extra = {}) => ({ w, r, done, ...extra })
const target = (sets, reps, weight) => ({ mode: 'reps', sets, reps, weight })
function state(entries, { active = {}, ...extra } = {}) {
  const S = {
    unit: 'kg', workouts: [], customEx: [], exWeights: {}, bodyweight: [], restSec: 90,
    routines: [{ id: 'r1', name: 'Push', ex: [] }],
    active: { id: 'live1', d: '2026-12-29', start: 1000, name: 'Push', routineIds: ['r1'], bw: null, cur: 0, entries, ...active },
    ...extra,
  }
  ensureIds(S.active, { derived: true })
  return S
}
const two = () => state([
  { id: BENCH, target: target(3, 8, 60), sets: [row(60, 8, true, { at: 5 }), row(60, 8), row(60, 8)] },
  { id: PRESS, target: target(2, 10, 30), sets: [row(30, 10), row(30, 10)] },
])
const run = (S, ops, ctx = {}, batch = {}) => applySessionBatch(S, { id: 'b_1', sessionId: 'live1', ops: [].concat(ops), ...batch }, ctx)
const sets = (S, i = 0) => S.active.entries[i].sets
const findRow = (S, sid) => sets(S).find(s => s.sid === sid)
// Runs a batch, then what it says takes it back.
function thereAndBack(S, ops, ctx) {
  const before = JSON.stringify(sessionSnapshot(S))
  const res = run(S, ops, ctx)
  expect(res.status).toBe('applied')
  expect(JSON.stringify(sessionSnapshot(S))).not.toBe(before)
  const back = run(S, res.inverse, ctx)
  expect(back.parts.filter(p => p.status !== 'applied')).toEqual([])
  return JSON.parse(before)
}

describe('what leaves the phone', () => {
  it('is the training only: no picture, video, recording, heart rate or bookkeeping', () => {
    const S = two()
    S.active.applied = [{ id: 'b_0', inverse: [] }]
    S.active.note = 'felt good'
    S.active.entries[0].media = [{ hash: 'a'.repeat(64), kind: 'image' }]
    S.active.entries[0].target.token = 'x'
    Object.assign(sets(S)[0], { media: [{ hash: 'b'.repeat(64), kind: 'video' }], hr: 150, restHr: 90, voice: 'x' })
    const snap = sessionSnapshot(S), text = JSON.stringify(snap)
    expect(text).not.toMatch(/hash|kind|"hr"|restHr|voice|token|applied/)
    // Only that there is something: a set with a video is the person's work, and not to be taken out unasked.
    expect([snap.entries[0].media, snap.entries[0].sets[0].media, snap.entries[1].media, snap.entries[1].sets[0].media]).toEqual([true, true, undefined, undefined])
    delete snap.entries[0].sets[0].media
    expect(snap).toMatchObject({ id: 'live1', unit: 'kg', note: 'felt good', cur: 0 })
    expect(snap.entries[0].sets[0]).toEqual({ sid: 's~0.0', w: 60, r: 8, done: true, at: 5 })
  })
  it('has the rest that is running, by its end, and one held by what is left', () => {
    const S = two(), tm = { left: 57, total: 90, endsAt: 1_800_000_000_000, forIdx: 1, forSet: 0 }
    expect(sessionSnapshot(S, tm).timer).toEqual({ eid: 'e~1', running: true, ends_at: 1_800_000_000_000, total_sec: 90 })
    expect(sessionSnapshot(S, { ...tm, paused: true }).timer).toEqual({ eid: 'e~1', running: false, remaining_sec: 57, total_sec: 90 })
    expect(sessionSnapshot(S, { ...tm, forIdx: undefined }).timer.eid).toBe(null)
    for (const none of [null, { ...tm, ready: true, left: 0 }, { ...tm, kind: 'switch' }]) expect(sessionSnapshot(S, none).timer).toBe(null)
    expect(sessionSnapshot(S)).not.toHaveProperty('timer')   // not known here
  })
  it('is nothing without a workout, and never the editor of a past one', () => {
    expect(sessionSnapshot({ active: null })).toBe(null)
    const S = two()
    S.active.editingWorkoutId = 'w7'
    expect(sessionSnapshot(S)).toBe(null)
  })
  it('names the sets of a session from before the ids, and leaves the session as it is', () => {
    const S = { unit: 'kg', active: { id: 'x', entries: [{ id: BENCH, sets: [row(60, 8)] }] } }
    expect(sessionSnapshot(S).entries[0]).toMatchObject({ eid: 'e~0', sets: [{ sid: 's~0.0' }] })
    expect(S.active.entries[0].eid).toBeUndefined()
  })
})

describe('a set', () => {
  it('takes a new weight, and what was done stays done', () => {
    const S = two()
    const res = run(S, { op: 'set_update', eid: 'e~0', sid: 's~0.2', weight: 65, base: { weight: 60, reps: 8, done: false } })
    expect(res).toMatchObject({ status: 'applied', sessionId: 'live1', parts: [{ i: 0, op: 'set_update', eid: 'e~0', sid: 's~0.2', set: 3, exercise: BENCH, status: 'applied' }] })
    expect(sets(S).map(s => [s.w, s.done])).toEqual([[60, true], [60, false], [65, false]])
    expect(res.inverse).toEqual([{ op: 'set_update', eid: 'e~0', sid: 's~0.2', weight: 60, base: { weight: 65, done: false } }])
  })
  it('that the person changed, ticked or has the keyboard in keeps theirs, and the rest applies', () => {
    const S = two()
    sets(S)[1].w = 62.5                       // typed since
    Object.assign(sets(S)[2], { done: true }) // ticked since
    const base = { weight: 60, reps: 8, done: false }
    const res = run(S, [
      { op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: 70, base },
      { op: 'set_update', eid: 'e~0', sid: 's~0.2', weight: 70, base },
      { op: 'set_update', eid: 'e~1', sid: 's~1.0', weight: 70, base: { weight: 30, reps: 10, done: false } },
      { op: 'set_update', eid: 'e~1', sid: 's~1.1', weight: 32.5, base: { weight: 30, reps: 10, done: false } },
    ], { focus: [{ eid: 'e~1', sid: 's~1.0' }] })
    expect(res.status).toBe('partial')
    expect(res.parts.map(p => [p.status, p.reason])).toEqual([['skipped', KEPT], ['skipped', KEPT], ['skipped', KEPT], ['applied', undefined]])
    expect(sets(S).map(s => s.w)).toEqual([60, 62.5, 60])
    expect(sets(S, 1).map(s => s.w)).toEqual([30, 32.5])
  })
  it('that only changed elsewhere (its reps) still takes the weight', () => {
    const S = two()
    sets(S)[1].r = 6
    expect(run(S, { op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: 70, base: { weight: 60, reps: 8, done: false } }).status).toBe('applied')
    expect(sets(S)[1]).toMatchObject({ w: 70, r: 6 })
  })
  it('that is done is only touched with a yes to it', () => {
    const S = two(), op = { op: 'set_update', eid: 'e~0', sid: 's~0.0', weight: 55, base: { weight: 60, done: true } }
    expect(run(S, op)).toMatchObject({ status: 'rejected', parts: [{ reason: 'set_done' }], inverse: [] })
    expect(run(S, { ...op, allow_done: true }).status).toBe('applied')
    expect(sets(S)[0]).toMatchObject({ w: 55, done: true, at: 5 })
  })
  it('that was undone meanwhile is not ticked over the person', () => {
    const S = two()
    expect(run(S, { op: 'set_update', eid: 'e~0', sid: 's~0.1', done: false, allow_done: true, base: { done: true } }).parts[0].reason).toBe(KEPT)
  })
  it('reads weights in the unit of the batch, base too', () => {
    const S = two()
    expect(run(S, { op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: 145, base: { weight: 132.3 } }, {}, { unit: 'lb' }).status).toBe('applied')
    expect(sets(S)[1].w).toBeCloseTo(65.8, 1)
  })
  it('logged per side takes one side, and the other side stays', () => {
    const S = state([{ id: CURL, target: { ...target(2, 20, 12), perSide: true }, sets: [makeSideSet({ w: 12, r: 20 }), makeSideSet({ w: 12, r: 20 })] }])
    const op = { op: 'set_update', eid: 'e~0', sid: 's~0.0', side: 'L', weight: 14, base: { L: { weight: 12, done: false }, R: { weight: 12 } } }
    const res = run(S, op)
    expect(res.status).toBe('applied')
    expect([sets(S)[0].sides.L.w, sets(S)[0].sides.R.w]).toEqual([14, 12])
    expect(run(S, res.inverse).status).toBe('applied')
    expect(sets(S)[0].sides.L.w).toBe(12)
    sets(S)[0].sides.L.w = 13
    expect(run(S, op).parts[0].reason).toBe(KEPT)
  })
  it('says what is wrong instead of throwing', () => {
    const S = two()
    const res = run(S, [
      { op: 'set_update', eid: 'e~0', sid: 'gone', weight: 1 }, { op: 'set_update', eid: 'e~9', sid: 's', weight: 1 },
      { op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: -4 }, { op: 'nope' }, null,
    ])
    expect(res.status).toBe('rejected')
    expect(res.parts.map(p => p.reason)).toEqual(['not_found', 'not_found', 'invalid', 'invalid', 'invalid'])
  })
})

describe('the list of sets', () => {
  it('grows and shrinks from the end, and never loses a set that is done', () => {
    const S = two()
    expect(run(S, { op: 'set_count', eid: 'e~0', count: 5, base: { count: 3 } }).status).toBe('applied')
    expect(sets(S).map(s => [s.w, s.done])).toEqual([[60, true], [60, false], [60, false], [60, false], [60, false]])
    expect(run(S, { op: 'set_count', eid: 'e~0', count: 1, base: { count: 5 } }).status).toBe('applied')
    expect(sets(S)).toHaveLength(1)
    const T = two()
    sets(T)[2].done = true
    expect(run(T, { op: 'set_count', eid: 'e~0', count: 2, base: { count: 3 } }).parts[0].reason).toBe(KEPT)
    expect(sets(T)).toHaveLength(3)
  })
  it('does not add the fourth set twice when the person added it already', () => {
    const S = two()
    sets(S).push(row(60, 8, false, { sid: 'mine' }))
    expect(run(S, { op: 'set_add', eid: 'e~0', base: { count: 3 } }).parts[0].reason).toBe(KEPT)
    expect(run(S, { op: 'set_count', eid: 'e~0', count: 4, base: { count: 3 } }).parts[0].reason).toBe(KEPT)
    expect(workSetCount(S.active.entries[0])).toBe(4)
  })
  it('keeps at least one set in an exercise', () => {
    const S = state([{ id: BENCH, target: target(1, 8, 60), sets: [row(60, 8)] }])
    expect(run(S, { op: 'set_remove', eid: 'e~0', sid: 's~0.0' })).toMatchObject({ status: 'rejected', parts: [{ reason: 'empty' }] })
  })
  it('counts a hold per side as one set', () => {
    const S = state([{ id: PLANK, target: { mode: 'time', sets: 2, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R'].map(side => ({ sec: 30, w: 0, done: false, side })) }])
    expect(workSetCount(S.active.entries[0])).toBe(2)
    const before = thereAndBack(S, { op: 'set_count', eid: 'e~0', count: 1 })
    expect(sessionSnapshot(S).entries[0].sets).toEqual(before.entries[0].sets)
  })
})

describe('the list of exercises', () => {
  it('swaps the next exercise in place and leaves the marker and the done sets', () => {
    const S = two()
    const res = run(S, { op: 'exercise_replace', eid: 'e~1', exercise: CURL, base: { exercise: PRESS } })
    expect(res.status).toBe('applied')
    expect(S.active.entries.map(e => [e.eid, e.id])).toEqual([['e~0', BENCH], ['e~1', CURL]])
    expect(S.active.cur).toBe(0)
    expect(sets(S)[0]).toMatchObject({ done: true, at: 5 })
    expect(run(S, res.inverse).status).toBe('applied')
    expect(S.active.entries[1]).toMatchObject({ eid: 'e~1', id: PRESS, sets: [{ w: 30, r: 10 }, { w: 30, r: 10 }] })
  })
  it('puts the new exercise beside one with logged sets, inside its superset', () => {
    const S = two()
    S.active.entries.forEach(e => { e.sg = 'ss' })
    const res = run(S, { op: 'exercise_replace', eid: 'e~0', exercise: CURL })
    expect(S.active.entries.map(e => [e.id, e.sg])).toEqual([[BENCH, 'ss'], [CURL, 'ss'], [PRESS, 'ss']])
    expect(S.active.entries[S.active.cur].id).toBe(BENCH)
    expect(run(S, res.inverse).status).toBe('applied')
    expect(S.active.entries.map(e => [e.id, e.sg])).toEqual([[BENCH, 'ss'], [PRESS, 'ss']])
  })
  it('takes the logged sets over to the other exercise with a yes to done work', () => {
    const S = two()
    expect(run(S, { op: 'exercise_replace', eid: 'e~0', exercise: CURL, allow_done: true }).status).toBe('applied')
    expect(S.active.entries).toHaveLength(2)
    expect(S.active.entries[0]).toMatchObject({ id: CURL, eid: 'e~0' })
    expect(sets(S)[0]).toMatchObject({ w: 60, done: true, at: 5 })
  })
  it('is left alone where the person is typing or swapped it already', () => {
    const S = two()
    for (const op of [{ op: 'exercise_replace', eid: 'e~1', exercise: CURL }, { op: 'exercise_remove', eid: 'e~1' }]) {
      expect(run(S, op, { focus: [{ eid: 'e~1', sid: 's~1.1' }] }).parts[0].reason).toBe(KEPT)
    }
    expect(run(S, { op: 'exercise_replace', eid: 'e~1', exercise: CURL, base: { exercise: BENCH } }).parts[0].reason).toBe(KEPT)
    expect(S.active.entries[1].id).toBe(PRESS)
  })
  it('does not lose an exercise with done sets unless told to', () => {
    const S = two()
    expect(run(S, { op: 'exercise_remove', eid: 'e~0' }).parts[0].reason).toBe('set_done')
    expect(run(S, { op: 'exercise_remove', eid: 'e~0', allow_done: true, base: { done: 0 } }).parts[0].reason).toBe(KEPT)
    expect(S.active.entries).toHaveLength(2)
  })
  it('keeps the marker on its exercise through adds, moves and removals', () => {
    const S = two()
    S.active.cur = 1
    expect(run(S, [{ op: 'exercise_add', exercise: CURL, sets: [{ weight: 10, reps: 12 }], at: 0 }, { op: 'exercise_move', eid: 'e~1', to: 0 }]).status).toBe('applied')
    expect(S.active.entries.map(e => e.id)).toEqual([PRESS, CURL, BENCH])
    expect(S.active.cur).toBe(0)
  })
  it('gives a superset back whole when a removed member comes back', () => {
    const S = two()
    sets(S)[0].done = false
    S.active.entries.forEach(e => { e.sg = 'ss' })
    const before = thereAndBack(S, { op: 'exercise_remove', eid: 'e~1' })
    expect(sessionSnapshot(S).entries.map(e => [e.id, e.sg, e.eid, e.sets.length])).toEqual(before.entries.map(e => [e.id, e.sg, e.eid, e.sets.length]))
  })
  it.each([
    [{ op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: 70, reps: 5 }], [{ op: 'set_update', eid: 'e~0', sid: 's~0.1', rir: 2 }],
    [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', reps: 7, allow_done: true }], [{ op: 'set_update', eid: 'e~0', sid: 's~0.1', done: true }],
    [{ op: 'set_add', eid: 'e~0', weight: 50 }], [{ op: 'set_remove', eid: 'e~0', sid: 's~0.1' }], [{ op: 'set_move', eid: 'e~0', sid: 's~0.2', to: 0 }],
    [{ op: 'set_count', eid: 'e~0', count: 2 }], [{ op: 'exercise_add', exercise: CURL }], [{ op: 'exercise_move', eid: 'e~1', to: 0 }],
    [{ op: 'exercise_update', eid: 'e~0', note: 'elbows in' }], [{ op: 'rest_set', eid: 'e~0', seconds: 150 }], [{ op: 'rest_set', eid: 'e~0', seconds: 0 }],
  ])('%j can be taken back', op => {
    const S = two()
    const before = thereAndBack(S, op)
    const plain = x => JSON.parse(JSON.stringify(x, (k, v) => (['weightOrigin', 'at', 'topW'].includes(k) || (k === 'cur' ) ? undefined : v)))
    expect(plain(sessionSnapshot(S))).toEqual(plain(before))
  })
  it('takes back a set that was added as done, and leaves it once it was changed or unticked', () => {
    const plank = () => state([{ id: PLANK, target: { mode: 'time', sets: 1, sec: 30, perSide: true }, sets: ['L', 'R'].map(side => ({ sec: 30, w: 0, done: false, side })) }])
    const sided = () => state([{ id: BENCH, target: target(1, 8, 12), sets: [makeSideSet(row(12, 8))] }])
    for (const make of [two, plank, sided]) {
      const S = make(), n = sets(S).length
      const before = thereAndBack(S, { op: 'set_add', eid: 'e~0', done: true })
      expect(sets(S)).toHaveLength(n)
      expect(sessionSnapshot(S).entries[0].sets).toEqual(before.entries[0].sets)
    }
    for (const touch of [s => { s.r = 5 }, s => { s.done = false }]) {
      const S = two(), { inverse } = run(S, { op: 'set_add', eid: 'e~0', done: true })
      touch(sets(S)[3])
      expect(run(S, inverse).parts[0].reason).toBe(KEPT)
      expect(sets(S)).toHaveLength(4)
    }
  })
  it('takes back an exercise that was added with a set done', () => {
    const S = two()
    thereAndBack(S, { op: 'exercise_add', exercise: CURL, sets: [{ weight: 10, reps: 12, done: true }, { weight: 10, reps: 12 }] })
    expect(S.active.entries).toHaveLength(2)
  })
  it('puts a done set back in its place, there and back again', () => {
    const S = two(), order = () => sets(S).map(s => s.sid)
    expect(run(S, { op: 'set_move', eid: 'e~0', sid: 's~0.0', to: 2 }).parts[0].reason).toBe('set_done')
    const res = run(S, { op: 'set_move', eid: 'e~0', sid: 's~0.0', to: 2, allow_done: true })
    expect(order()).toEqual(['s~0.1', 's~0.2', 's~0.0'])
    const back = run(S, res.inverse)
    expect(back.status).toBe('applied')
    expect(order()).toEqual(['s~0.0', 's~0.1', 's~0.2'])
    expect(run(S, back.inverse).status).toBe('applied')
    expect(order()).toEqual(['s~0.1', 's~0.2', 's~0.0'])
  })
  it('takes a grade off again where there was none, and leaves one the person set after it was taken off', () => {
    const tread = Object.values(EXIDX).find(e => /treadmill/i.test(e.n) && e.bp === 'cardio').id
    const make = extra => state([{ id: tread, target: { mode: 'cardio' }, sets: [{ min: 10, speed: 8, done: false, ...extra }] }])
    const S = make()
    thereAndBack(S, { op: 'set_update', eid: 'e~0', sid: 's~0.0', incline: 3, base: { incline: null } })
    expect(sets(S)[0].incline).toBeUndefined()
    const T = make({ incline: 2 }), { inverse } = run(T, { op: 'set_update', eid: 'e~0', sid: 's~0.0', incline: 0 })
    sets(T)[0].incline = 5
    expect(run(T, inverse).parts[0].reason).toBe(KEPT)
  })
  it('gives back all that was hung on a set that became a warm-up, or a warm-up that became a set', () => {
    const marks = { note: 'left felt odd', tag: 'red', bands: ['b1'], tempo: '3010', restSec: 0 }
    const video = [{ hash: 'c'.repeat(64), kind: 'video' }]
    const reps = extra => state([{ id: BENCH, target: target(3, 8, 60), sets: [row(60, 8), row(60, 8), row(60, 8, false, extra)] }])
    const sided = extra => { const s = makeSideSet(row(12, 8)); s.sides.L.rir = 0; return state([{ id: BENCH, target: target(2, 8, 12), sets: [makeSideSet(row(12, 8)), { ...s, ...extra }] }]) }
    const hold = extra => state([{ id: PLANK, target: { mode: 'time', sets: 2, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R'].map((side, i) => ({ sec: 30, w: 0, done: false, side, ...(i > 1 ? extra : {}) })) }])
    for (const [make, sid] of [[reps, 's~0.2'], [sided, 's~0.1'], [hold, 's~0.2'], [hold, 's~0.3']]) for (const [type, extra] of [['warmup', { failure: true }], ['warmup', { done: true, at: 7, failure: true }], ['work', { phase: 'warmup', warmup: true }]]) {
      if (extra.done && make === sided) continue
      const S = make({ ...marks, ...extra, media: video })
      const op = { op: 'set_update', eid: 'e~0', sid, type, weight: 5, allow_done: true }
      const res = run(S, op), was = make({ ...marks, ...extra, media: video })
      expect(res.status).toBe('applied')
      expect(JSON.stringify(res.inverse)).not.toMatch(/hash|mime|"kind"/)
      const back = run(S, res.inverse)
      expect([sid, type, back.parts.filter(p => p.status !== 'applied')]).toEqual([sid, type, []])
      expect(sessionSnapshot(S).entries[0].sets).toEqual(sessionSnapshot(was).entries[0].sets)
      expect(findRow(S, sid).media).toEqual(video)
      // And there once more.
      expect(run(S, back.inverse).status).toBe('applied')
      expect(!!findRow(S, sid).warmup).toBe(type === 'warmup')
    }
  })
  it('leaves a set that became a warm-up as the person has it by then', () => {
    for (const touch of [s => { s.w = 25 }, s => { s.note = 'easy' }, s => { s.done = true }]) {
      const S = two(), { inverse } = run(S, { op: 'set_update', eid: 'e~0', sid: 's~0.2', type: 'warmup' })
      touch(findRow(S, 's~0.2'))
      const was = JSON.stringify(S.active)
      expect(run(S, inverse).parts[0].reason).toBe(KEPT)
      expect(JSON.stringify(S.active)).toBe(was)
    }
    const S = two(), { inverse } = run(S, { op: 'set_update', eid: 'e~0', sid: 's~0.2', type: 'warmup' })
    expect(run(S, inverse, { focus: [{ eid: 'e~0', sid: 's~0.2' }] }).parts[0].reason).toBe(KEPT)
    S.active.entries[0].sets = sets(S).filter(s => s.sid !== 's~0.2')
    expect(run(S, inverse).parts[0].status).toBe('skipped')
  })
  it('puts a warm-up back behind the working sets, where it was before it was moved to the front', () => {
    const S = state([{ id: BENCH, target: target(2, 8, 60), sets: [row(60, 8), row(60, 8), row(20, 10, false, { phase: 'warmup', warmup: true })] }]), order = () => sets(S).map(s => s.sid)
    const back = run(S, run(S, { op: 'set_move', eid: 'e~0', sid: 's~0.2', to: 0 }).inverse)
    expect(back.status).toBe('applied')
    expect(order()).toEqual(['s~0.0', 's~0.1', 's~0.2'])
    expect(run(S, back.inverse).status).toBe('applied')
    expect(order()).toEqual(['s~0.2', 's~0.0', 's~0.1'])
    // Nobody else may ask for that order.
    expect(run(S, { op: 'set_move', eid: 'e~0', sid: 's~0.2', to: 2 }).parts[0].reason).toBe('invalid')
  })
  it('a set that stays where it is has nothing to take back', () => {
    expect(run(two(), { op: 'set_move', eid: 'e~0', sid: 's~0.1', to: 1 })).toMatchObject({ status: 'applied', inverse: [] })
  })
  it('moves a hold per side as one set, whichever row is named, and puts it back', () => {
    const three = (...done) => state([{ id: PLANK, target: { mode: 'time', sets: 3, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R', 'L', 'R'].map((side, i) => ({ sec: 30, w: 0, done: done.includes(i), side })) }])
    for (const sid of ['s~0.0', 's~0.1', 's~0.2', 's~0.3', 's~0.4', 's~0.5']) for (const to of [0, 1, 2, 3, 4]) for (const done of [[], [0], [1], [2, 3], [5]]) {
      const S = three(...done), was = sets(S).map(s => s.sid)
      const at = Math.floor(was.indexOf(sid) / 2) * 2, own = done.some(i => i === at || i === at + 1)
      if (own) {
        expect(run(S, { op: 'set_move', eid: 'e~0', sid, to }).parts[0].reason).toBe('set_done')
        expect(sets(S).map(s => s.sid)).toEqual(was)
      }
      const res = run(S, { op: 'set_move', eid: 'e~0', sid, to, allow_done: true })
      expect(res.status).toBe('applied')
      const back = res.inverse.length ? run(S, res.inverse) : null
      expect([sid, to, done, back?.parts.filter(p => p.status !== 'applied') ?? []]).toEqual([sid, to, done, []])
      expect([sid, to, done, sets(S).map(s => s.sid)]).toEqual([sid, to, done, was])
    }
  })
  it('does not move a hold when its other side has the keyboard in it or was ticked since', () => {
    const hold = () => state([{ id: PLANK, target: { mode: 'time', sets: 2, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R'].map(side => ({ sec: 30, w: 0, done: false, side })) }])
    const op = { op: 'set_move', eid: 'e~0', sid: 's~0.1', to: 2, allow_done: true, base: { done: false, sets: [{ sid: 's~0.0', done: false }, { sid: 's~0.1', done: false }] } }
    expect(run(hold(), op).status).toBe('applied')
    expect(run(hold(), op, { focus: [{ eid: 'e~0', sid: 's~0.0' }] }).parts[0].reason).toBe(KEPT)
    const S = hold()
    sets(S)[0].done = true
    expect(run(S, op).parts[0].reason).toBe(KEPT)
    // Ticked after the move: the way back leaves it too.
    const T = hold(), res = run(T, op)
    sets(T).find(s => s.sid === 's~0.0').done = true
    expect(run(T, res.inverse).parts[0].reason).toBe(KEPT)
  })
  it('gives a drop set and a rest-pause set back as what they were', () => {
    for (const extra of [{ type: 'dropset', drops: [{ w: 40, r: 6 }] }, { type: 'restpause', clusters: [{ r: 3, restSec: 15 }] }]) {
      for (const op of [{ op: 'set_remove', eid: 'e~0', sid: 's~0.2' }, { op: 'set_count', eid: 'e~0', count: 2 }, { op: 'exercise_remove', eid: 'e~0', allow_done: true }]) {
        const S = two()
        Object.assign(sets(S)[2], extra)
        thereAndBack(S, op)
        expect(sets(S)[2]).toMatchObject(extra)
      }
    }
  })
  it('does not take back a set the person has done since', () => {
    const S = two()
    const { inverse } = run(S, { op: 'set_add', eid: 'e~0' })
    Object.assign(sets(S)[3], { done: true })
    expect(run(S, inverse).parts[0].reason).toBe(KEPT)
    expect(sets(S)).toHaveLength(4)
  })
})

describe('a way back that takes something out or puts it as it was', () => {
  const VIDEO = { hash: 'c'.repeat(64), mime: 'video/mp4', kind: 'video', size: 1000, width: 100, height: 100, at: 0 }, PHOTO = { hash: 'd'.repeat(64), mime: 'image/webp', kind: 'image', size: 1000, width: 100, height: 100, at: 0 }
  const added = S => S.active.entries.findIndex(e => ![BENCH, PRESS].includes(e.id))
  const hold = () => state([{ id: PLANK, target: { mode: 'time', sets: 2, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R'].map(side => ({ sec: 30, w: 0, done: false, side })) }])
  const last = S => sets(S).at(-1), at = i => S => sets(S)[i]
  // What the assistant did, and the set and the exercise its way back would take or overwrite.
  const DONE = [{ weight: 10, reps: 12, done: true }, { weight: 10, reps: 12 }]
  const EDITS = {
    'a set added as done': [two, { op: 'set_add', eid: 'e~0', done: true }, last],
    'a set added': [two, { op: 'set_add', eid: 'e~0' }, last],
    'a hold per side added': [hold, { op: 'set_add', eid: 'e~0', done: true }, last],
    'more sets': [two, { op: 'set_count', eid: 'e~0', count: 4 }, last],
    'a set that became a warm-up': [two, { op: 'set_update', eid: 'e~0', sid: 's~0.2', type: 'warmup' }, at(0)],
    'an exercise added with a set done': [two, { op: 'exercise_add', exercise: CURL, sets: DONE }, S => sets(S, added(S))[0], added],
    'an exercise added': [two, { op: 'exercise_add', exercise: CURL }, S => sets(S, added(S))[0], added],
    'an exercise added beside a done one': [two, { op: 'exercise_replace', eid: 'e~0', exercise: CURL }, S => sets(S, added(S))[0], added],
    'another exercise': [two, { op: 'exercise_replace', eid: 'e~1', exercise: CURL }, S => sets(S, 1)[0], () => 1],
    'another exercise with the done sets': [two, { op: 'exercise_replace', eid: 'e~0', exercise: CURL, allow_done: true }, S => sets(S)[0], () => 0],
  }
  const ON_SET = {
    video: (S, s) => { const e = S.active.entries.findIndex(x => x.sets.includes(s)); expect(attachSetVideo(S, { entry: e, set: S.active.entries[e].sets.indexOf(s) }, VIDEO, { local: true })).toBe('added') },
    note: (S, s) => { s.note = 'left felt odd' }, 'something new': (S, s) => { s.someday = 1 }, 'a smaller weight': (S, s) => { s.w += 0.25 },
  }
  const ON_EXERCISE = {
    note: (S, e) => { e.note = 'elbows in' }, photo: (S, e) => { e.media = [PHOTO] }, 'its rest': (S, e) => { e.target = { ...e.target, restSec: 45 } },
    'another set': (S, e) => { e.sets.push({ ...e.sets[0], sid: 'mine' }) }, 'the order of its sets': (S, e) => { e.sets.reverse() }, brand: (S, e) => { e.brand = 'Technogym' },
  }
  const cases = Object.entries(EDITS).flatMap(([name, [make, op, set, entry]]) => [
    ...Object.entries(ON_SET).map(([what, fn]) => [name, `${what} on the set`, make, op, S => fn(S, set(S))]),
    ...(entry ? Object.entries(ON_EXERCISE).map(([what, fn]) => [name, `${what} of the exercise`, make, op, S => fn(S, S.active.entries[entry(S)])]) : []),
  ])
  it.each(cases)('%s stays once the person put in: %s', (_name, _what, make, op, touch) => {
    const S = make(), { status, inverse } = run(S, op)
    expect(status).toBe('applied')
    expect(JSON.stringify(inverse)).not.toMatch(/hash|mime|"kind"/)
    touch(S)
    const was = JSON.stringify(S.active)
    expect(run(S, inverse).parts.map(p => p.reason)).toEqual(inverse.map(() => KEPT))
    expect(JSON.stringify(S.active)).toBe(was)
  })
  it.each(Object.entries(EDITS))('%s is taken back when nothing changed, or what changed was put right again', (_name, [make, op, set]) => {
    for (const touch of [() => {}, S => { const s = set(S), w = s.w; Object.assign(s, { note: 'x', failure: true, w: w + 5 }); Object.assign(s, { note: '', drops: [], type: 'straight', w, weightOrigin: 'manual', edited: true, at: 9 }); delete s.failure }, S => { S.active = JSON.parse(JSON.stringify(S.active)) }]) {
      const S = make(), before = sessionSnapshot(S), { inverse } = run(S, op)
      touch(S)
      expect(run(S, inverse).status).toBe('applied')
      expect(sessionSnapshot(S).entries.map(e => [e.id, e.sets.map(s => [s.sid, s.w])])).toEqual(before.entries.map(e => [e.id, e.sets.map(s => [s.sid, s.w])]))
    }
  })
  it('is held against what the whole batch left, and against later batches that were taken back', () => {
    const S = two(), plan = () => sessionSnapshot(S).entries.map(({ topW: _topW, ...e }) => e), before = plan()
    const one = run(S, { op: 'exercise_add', exercise: CURL, sets: DONE }), eid = S.active.entries[2].eid
    const more = run(S, [{ op: 'set_add', eid, weight: 12 }, { op: 'exercise_update', eid, note: 'slow' }, { op: 'rest_set', eid, seconds: 60 }, { op: 'set_update', eid, sid: sets(S, 2)[1].sid, weight: 11, rir: 0, done: true }])
    expect([more.status, run(S, more.inverse).status, run(S, one.inverse).status]).toEqual(['applied', 'applied', 'applied'])
    expect(plan()).toEqual(before)
    const res = run(S, [{ op: 'set_add', eid: 'e~0', done: true }, { op: 'exercise_remove', eid: 'e~0', allow_done: true }])
    expect(run(S, res.inverse).status).toBe('applied')
    expect(plan()).toEqual(before)
  })
  // The heart rate of every set done so far, as App.jsx writes it: nobody touched the phone.
  const pulse = S => {
    S.active.entries.flatMap(e => e.sets).filter(s => s.done).forEach((s, i) => { s.at = 21000 + i * 20000 })
    const samples = Array.from({ length: 300 }, (_, i) => [1000 + i * 1000, 100 + (i % 40)])
    const patches = liveHrPatches(S.active, samples, { rests: Object.fromEntries(S.active.entries.flatMap((e, i) => e.sets.map((s, j) => [`${i}:${j}`, { from: s.at, to: s.at + 10000 }]))), from: 1000 })
    for (const { where, fields } of patches) expect(patchSetIn(S, where, fields)).toBe(true)
    return patches.length
  }
  const side = () => state([{ id: CURL, target: { ...target(2, 16, 10), perSide: true }, sets: [makeSideSet(row(10, 16)), makeSideSet(row(10, 16))] }])
  const MEASURED = {
    ...Object.fromEntries(Object.entries(EDITS).filter(([, [, op]]) => op.done || op.sets || op.allow_done)),
    'a done set that became a warm-up': [two, { op: 'set_update', eid: 'e~0', sid: 's~0.1', type: 'warmup', done: true }, S => findRow(S, 's~0.1')],
    'a set per side added as done': [side, { op: 'set_add', eid: 'e~0', done: true }, last],
  }
  it.each(Object.entries(MEASURED))('%s is taken back after the phone measured the heart rate, and stays after what the person put in', (_name, [make, op, set]) => {
    const { 'a smaller weight': _w, ...hung } = ON_SET, numbers = s => (isSideSet(s) ? s.sides.L : s)
    for (const touch of [null, ...Object.values(hung), (_S, s) => { numbers(s).w += 0.25 }, (_S, s) => { s.type = 'drop' }]) {
      const S = make(), before = sessionSnapshot(S), { status, inverse } = run(S, op, { now: 60000 })
      expect(status).toBe('applied')
      expect(pulse(S)).toBeGreaterThan(0)
      expect(set(S).hr).toBeTruthy()
      expect(set(S).restHr).toBeTruthy()
      if (touch) touch(S, set(S))
      const res = run(S, inverse)
      expect(res.parts.map(p => p.reason)).toEqual(inverse.map(() => (touch ? KEPT : undefined)))
      if (!touch) expect(sessionSnapshot(S).entries.map(e => [e.id, e.sets.map(s => [s.sid, s.w, s.done])])).toEqual(before.entries.map(e => [e.id, e.sets.map(s => [s.sid, s.w, s.done])]))
    }
  })
  it('a heart rate on the side of a set, and on a started workout, is nobody\'s change either', () => {
    const S = side(), { inverse } = run(S, { op: 'set_add', eid: 'e~0', done: true })
    Object.assign(last(S).sides.L, { hr: { avg: 100, max: 120 } })
    expect(run(S, inverse).status).toBe('applied')
    const W = two()
    const back = sessionBack(W.active)
    expect(pulse(W)).toBe(1)
    W.active.reopenedAt = 5
    expect(run(W, back)).toMatchObject({ status: 'applied', effects: { discard: true } })
  })
  // The screen's own setter (Workout.jsx setField): a typed weight goes on to the open sets behind it.
  const typeWeight = (S, i, w, sd) => {
    const e = S.active.entries[0]
    if (sd) { e.sets[i].sides[sd].w = w; e.sets[i].sides[sd].weightOrigin = 'manual' } else Object.assign(e.sets[i], { w, weightOrigin: 'manual' })
    e.sets = cascadeWeight(e.sets, i, w, sd, e.target.backoffStep)
  }
  it('a weight that followed the one typed into an earlier set does not keep a set that was added', () => {
    for (const [make, sd] of [[two], [side, 'L']]) for (const op of [{ op: 'set_add', eid: 'e~0' }, { op: 'set_count', eid: 'e~0', count: 5 }]) {
      const S = make(), n = sets(S).length, { inverse } = run(S, op)
      typeWeight(S, 1, 65, sd)
      expect(sd ? last(S).sides[sd].w : last(S).w).toBe(65)
      expect(run(S, inverse).status).toBe('applied')
      expect(sets(S)).toHaveLength(n)
      expect(sd ? sets(S)[1].sides[sd].w : sets(S)[1].w).toBe(65)
    }
    // With back-off sets each one follows a step lower.
    const B = two()
    B.active.entries[0].target.backoffStep = 2.5
    const { inverse } = run(B, { op: 'set_add', eid: 'e~0' })
    typeWeight(B, 1, 65)
    expect(last(B).w).toBeLessThan(65)
    expect(run(B, inverse).status).toBe('applied')
  })
  it('a weight the person gave that set stays: typed, stepped on the Lock Screen, or logged from the widget', () => {
    const touches = {
      typed: S => { typeWeight(S, 1, 65); typeWeight(S, 3, 65) },
      'stepped on the Lock Screen': S => { expect(applyAdjust(S, 0, 3, 'w', 62.5)).toBe(true) },
      'stepped after it followed': S => { typeWeight(S, 1, 65); applyAdjust(S, 0, 3, 'w', 67.5) },
      'its reps': S => { typeWeight(S, 1, 65); applyAdjust(S, 0, 3, 'r', 6) },
      'logged from the widget': S => { typeWeight(S, 1, 65); expect(applyWidgetSet(S, { wid: 'live1', entryIdx: 0, exId: BENCH, setIdx: 3, w: 65, r: 8, at: 9000 })).toBe(true) },
    }
    for (const [what, fn] of Object.entries(touches)) {
      const S = two(), { inverse } = run(S, { op: 'set_add', eid: 'e~0' })
      fn(S)
      expect([what, run(S, inverse).parts[0].reason]).toEqual([what, KEPT])
      expect(sets(S)).toHaveLength(4)
    }
  })
  it('a warm-up of the ramp that followed the working weight goes too, one that was typed stays', () => {
    const ramp = () => state([{ id: BENCH, target: target(2, 8, 60), sets: [row(30, 8, false, { phase: 'warmup', warmup: true }), row(60, 8), row(60, 8)] }])
    const follow = S => { typeWeight(S, 2, 100); sets(S)[2].w = 100; S.active.entries[0].sets = liveReramp(sets(S), 2.5, 20) }
    for (const [own, reason] of [[() => {}, undefined], [S => { sets(S)[1].w += 5 }, KEPT]]) {
      const S = ramp(), { inverse } = run(S, { op: 'set_add', eid: 'e~0', type: 'warmup' })
      const was = sets(S)[1].w
      expect(isWarmupRow(sets(S)[1])).toBe(true)
      follow(S)
      expect(sets(S)[1].w).toBeGreaterThan(was)
      own(S)
      expect(run(S, inverse).parts[0].reason).toBe(reason)
    }
  })
  // The phone is at a place linked to another gym (lib/gym-auto.js applyAutoGym): the open sets move onto what that one has.
  const PLATES = { home: { kg: { 20: 4, 10: 2, 5: 2, 2.5: 2, 1.25: 2 } }, away: { kg: { 20: 4, 10: 2 } } }
  const gyms = () => state([{ id: BENCH, target: target(2, 8, 65), sets: [row(65, 8), row(65, 8)] }], {
    active: { gym: { id: 'home', name: 'Home' } }, activeEquipId: 'home', invGym: 'home',
    equipProfiles: Object.keys(PLATES).map(id => ({ id, name: id, plates: PLATES[id] })), plates: PLATES.home,
  })
  const arrive = S => { expect(switchGym(S, 'away')).toBe(true); expect(reRoundOpenSets(S)).toBeGreaterThan(0) }
  it('weights that moved onto the plates of the gym the phone found itself in are not the person\'s', () => {
    for (const op of [{ op: 'set_add', eid: 'e~0', weight: 65 }, { op: 'exercise_add', exercise: PRESS, sets: [{ weight: 65, reps: 5 }] }, { op: 'set_update', eid: 'e~0', sid: 's~0.1', type: 'warmup' }, { op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: 75 }, null]) {
      const back = S => (op ? run(S, op).inverse : [sessionBack(S.active)])
      const S = gyms(), inverse = back(S)
      arrive(S)
      expect([op, run(S, inverse).parts.map(p => p.reason)]).toEqual([op, inverse.map(() => undefined)])
      const mine = gyms(), kept = back(mine)
      arrive(mine)
      for (const e of mine.active.entries) for (const s of e.sets) s.w += 2.5
      expect([op, run(mine, kept).parts.map(p => p.reason)]).toEqual([op, kept.map(() => KEPT)])
      // The same weight in the same gym was put there by hand.
      const same = gyms(), stays = back(same)
      for (const e of same.active.entries) for (const s of e.sets) s.w = 60
      expect([op, run(same, stays).parts.map(p => p.reason)]).toEqual([op, stays.map(() => KEPT)])
    }
  })
  it('gives the videos back to the done sets that went over to the other exercise', () => {
    const S = two()
    sets(S)[0].media = [VIDEO]
    const { inverse } = run(S, { op: 'exercise_replace', eid: 'e~0', exercise: CURL, allow_done: true })
    expect(sets(S)[0].media).toEqual([VIDEO])
    expect(run(S, inverse).status).toBe('applied')
    expect([S.active.entries[0].id, sets(S)[0].media]).toEqual([BENCH, [VIDEO]])
  })
  it('a workout that was started is discarded only as it was started', () => {
    const touch = {
      'a weight': S => { sets(S)[1].w = 65 }, 'a note': S => { S.active.note = 'slept badly' }, 'a note of an exercise': S => { S.active.entries[0].note = 'x' }, photo: S => { S.active.entries[1].media = [PHOTO] },
      video: S => { sets(S)[1].media = [VIDEO] }, 'an exercise': S => { S.active.entries.pop() }, order: S => { S.active.entries.reverse() }, name: S => { S.active.name = 'Mine' }, untick: S => { sets(S)[0].done = false },
    }
    for (const [what, fn] of Object.entries(touch)) {
      const S = two(), back = sessionBack(S.active)
      fn(S)
      const res = run(S, back)
      expect([what, res.parts[0].reason, !!res.effects.discard]).toEqual([what, KEPT, false])
    }
    const S = two(), back = sessionBack(S.active)
    Object.assign(S.active, { cur: 1, workoutView: 'focus', applied: [{ id: 'b_1' }], pausedMs: 5000, start: 6000 })
    expect(run(S, back, { focus: [{ eid: 'e~0', sid: 's~0.1' }] }).parts[0].reason).toBe(KEPT)
    expect(run(S, back)).toMatchObject({ status: 'applied', effects: { discard: true } })
  })
})

describe('a photo or a video', () => {
  const VIDEO = [{ hash: 'c'.repeat(64), mime: 'video/mp4', kind: 'video' }], PHOTO = [{ hash: 'd'.repeat(64), mime: 'image/webp', kind: 'image' }]
  const onSet = (e, s) => () => { const S = two(); sets(S, e)[s].media = VIDEO; return S }
  const onEntry = e => () => { const S = two(); S.active.entries[e].media = PHOTO; return S }
  const CASES = {
    'set_remove': [onSet(0, 2), { op: 'set_remove', eid: 'e~0', sid: 's~0.2' }],
    'set_remove of a done set': [onSet(0, 0), { op: 'set_remove', eid: 'e~0', sid: 's~0.0' }],
    'set_count': [onSet(0, 2), { op: 'set_count', eid: 'e~0', count: 2 }],
    'exercise_remove, on a set': [onSet(1, 1), { op: 'exercise_remove', eid: 'e~1' }],
    'exercise_remove, on the exercise': [onEntry(1), { op: 'exercise_remove', eid: 'e~1' }],
    'exercise_replace, on a set': [onSet(1, 0), { op: 'exercise_replace', eid: 'e~1', exercise: CURL }],
  }
  it.each(Object.entries(CASES))('%s: stays without a yes, and with one it is said that it is gone', (_name, [make, op]) => {
    // Asked of the phone, and of the snapshot, which only tells that there is one (a dry run).
    for (const S of [make(), (() => { const x = make(); return { ...x, active: sessionSnapshot(x) } })()]) {
      const was = JSON.stringify(S.active)
      expect(run(S, op).parts[0]).toMatchObject({ status: 'skipped', reason: 'has_media', problem: expect.any(String) })
      expect(JSON.stringify(S.active)).toBe(was)
      const res = run(S, { ...op, allow_done: true })
      expect(res.parts[0]).toMatchObject({ status: 'applied', media_lost: true })
      expect(JSON.stringify(res)).not.toMatch(/hash|mime/)
      // What comes back has none, and does not say it has.
      expect(run(S, res.inverse).status).toBe('applied')
      expect(JSON.stringify(S.active)).not.toMatch(/"media"/)
    }
  })
  it('the other row of a hold counts too', () => {
    const S = state([{ id: PLANK, target: { mode: 'time', sets: 2, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R'].map(side => ({ sec: 30, w: 0, done: false, side })) }])
    sets(S)[3].media = VIDEO
    for (const op of [{ op: 'set_remove', eid: 'e~0', sid: 's~0.2' }, { op: 'set_count', eid: 'e~0', count: 1 }]) expect(run(S, op).parts[0].reason).toBe('has_media')
  })
  it('of an exercise is asked about in a swap, and stays with it after a yes', () => {
    const S = onEntry(1)(), op = { op: 'exercise_replace', eid: 'e~1', exercise: CURL }
    expect(run(S, op).parts[0].reason).toBe('has_media')
    const res = run(S, { ...op, allow_done: true })
    expect(res.parts[0]).not.toHaveProperty('media_lost')
    expect(S.active.entries[1]).toMatchObject({ id: CURL, media: PHOTO })
  })
  it('goes nowhere when the exercise stays or its sets go over, so nothing is asked or lost', () => {
    const S = onSet(0, 0)()
    const res = run(S, { op: 'exercise_replace', eid: 'e~0', exercise: CURL })
    expect(res.parts[0]).toMatchObject({ status: 'applied' })
    expect([S.active.entries.map(e => e.id), sets(S)[0].media]).toEqual([[BENCH, CURL, PRESS], VIDEO])
    const T = onSet(0, 0)(), over = run(T, { op: 'exercise_replace', eid: 'e~0', exercise: CURL, allow_done: true })
    expect(over.parts[0]).not.toHaveProperty('media_lost')
    expect(sets(T)[0].media).toEqual(VIDEO)
    for (const op of [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', weight: 50, allow_done: true }, { op: 'set_move', eid: 'e~0', sid: 's~0.0', to: 1, allow_done: true }, { op: 'exercise_move', eid: 'e~0', to: 1 }]) {
      expect(run(onSet(0, 0)(), op).parts[0]).toMatchObject({ status: 'applied' })
    }
  })
  it('that came after the sets were read keeps them, with a yes too', () => {
    for (const [name, [make, op]] of Object.entries(CASES)) {
      const S = make(), done = name.includes('done')
      const base = { ...(op.op.startsWith('exercise') ? { media: null } : {}), sets: [{ sid: op.sid, media: null }] }
      if (op.op === 'exercise_remove' || op.op === 'exercise_replace') base.sets = sets(S, 1).map(s => ({ sid: s.sid, media: null }))
      if (op.op === 'set_count') base.sets = [{ sid: 's~0.2', media: null }]
      expect([name, done, run(S, { ...op, allow_done: true, base }).parts[0].reason]).toEqual([name, done, KEPT])
    }
  })
  it('is not made up when a discarded workout comes back from its snapshot', () => {
    const S = onSet(0, 0)()
    S.active.entries[1].media = PHOTO
    const { inverse } = run(S, { op: 'discard' })
    const { effects } = run({ ...S, active: null }, inverse)
    expect(effects.restore.entries).toHaveLength(2)
    expect(JSON.stringify(effects.restore)).not.toContain('media')
  })
})

describe('rest and timer', () => {
  it('sets the rest of the exercise the way the screen does, and keeps a rest picked since', () => {
    const S = two()
    expect(run(S, { op: 'rest_set', eid: 'e~0', seconds: 120, base: { seconds: null } }).status).toBe('applied')
    expect(S.active.entries[0].target.restSec).toBe(120)
    expect(run(S, { op: 'rest_set', eid: 'e~0', seconds: 60, base: { seconds: null } }).parts[0].reason).toBe(KEPT)
    expect(run(S, { op: 'rest_set', eid: 'e~0', seconds: 0 }).status).toBe('applied')
    expect(S.active.entries[0].target).toMatchObject({ restOff: true })
    expect(run(S, { op: 'rest_set', eid: 'e~0', seconds: 99999 }).parts[0].reason).toBe('invalid')
  })
  it('hands the timer to the phone, and knows when none runs', () => {
    expect(run(two(), { op: 'timer', action: 'add', seconds: 30 }).effects.timer).toEqual([{ action: 'add', seconds: 30 }])
    expect(run(two(), { op: 'timer', action: 'skip' }, { timer: null }).parts[0].reason).toBe('no_timer')
    expect(run(two(), { op: 'timer', action: 'explode' }).parts[0].reason).toBe('invalid')
  })
})

describe('start, finish and discard', () => {
  it('starts only when nothing is open', () => {
    const op = { op: 'start', routineIds: ['r1'] }
    expect(run({ ...two(), active: null }, op, {}, { sessionId: null })).toMatchObject({ status: 'applied', effects: { start: { routineIds: ['r1'] } }, sessionId: 'b_1' })
    const S = two(), was = JSON.stringify(S)
    expect(run(S, op, {}, { sessionId: null })).toMatchObject({ status: 'rejected', parts: [{ reason: 'session_active' }] })
    expect(JSON.stringify(S)).toBe(was)
    S.active.editingWorkoutId = 'w7'
    expect(run(S, op, {}, { sessionId: null }).parts[0].reason).toBe('editing')
    expect(run({ ...two(), active: null }, { op: 'start', routineIds: ['gone'] }).parts[0].reason).toBe('not_found')
    // Archived on another device since the assistant looked.
    const shelved = { ...two(), active: null }
    shelved.routines = shelved.routines.map(r => (r.id === 'r1' ? { ...r, archivedAt: 5 } : r))
    expect(run(shelved, op, {}, { sessionId: null })).toMatchObject({ status: 'rejected', parts: [{ reason: 'archived-routine', hint: expect.stringMatching(/archived: false/) }] })
  })
  it('finishes with a set done, and asks about an empty workout', () => {
    expect(run(two(), { op: 'finish' })).toMatchObject({ status: 'applied', effects: { finish: true } })
    const S = two()
    sets(S)[0].done = false
    expect(run(S, { op: 'finish' }).parts[0].reason).toBe('nothing_logged')
    expect(run(S, { op: 'finish', allow_empty: true }).effects.finish).toBe(true)
  })
  it('does not discard work done since, and gives the discarded workout back', () => {
    const S = two()
    expect(run(S, { op: 'discard', base: { done: 0 } }).parts[0].reason).toBe(KEPT)
    const { inverse } = run(S, { op: 'discard', base: { done: 1 } })
    const back = run({ ...S, active: null }, inverse, {}, { sessionId: null })
    expect(back.effects.restore).toMatchObject({ id: 'live1', entries: [{ id: BENCH }, { id: PRESS }] })
    expect(applySessionBatch({ unit: 'kg', active: null }, { id: 'b_9', ops: [{ op: 'start', session: { ...sessionSnapshot(two()), timer: { eid: 'e~0', running: true } } }] }).effects.restore).not.toHaveProperty('timer')
    expect(run(S, inverse).parts[0].reason).toBe('session_active')
    expect(run({ ...S, active: null, unit: 'lb' }, inverse).parts[0].reason).toBe('unit_changed')
  })
  it('refuses what belongs to another workout, an editor, or came too late', () => {
    const op = { op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: 70 }
    expect(run(two(), op, {}, { sessionId: 'other' }).parts[0].reason).toBe('another_session')
    expect(run({ ...two(), active: null }, op).parts[0].reason).toBe('no_session')
    expect(run(two(), op, { now: 100 }, { exp: 50 })).toMatchObject({ status: 'expired' })
    const S = two()
    S.active.editingWorkoutId = 'w7'
    const was = JSON.stringify(S)
    expect(run(S, op).parts[0].reason).toBe('editing')
    expect(JSON.stringify(S)).toBe(was)
  })
})

it('changes only the copy it was given', () => {
  const S = two(), was = JSON.stringify(S), own = withOwnActive(S)
  run(own, [{ op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: 70 }, { op: 'exercise_move', eid: 'e~1', to: 0 }, { op: 'rest_set', eid: 'e~0', seconds: 30 }])
  expect(JSON.stringify(S)).toBe(was)
  expect(own.active.entries[0].id).toBe(PRESS)
})
it('follows places by id', () => {
  const S = two(), own = withOwnActive(S)
  run(own, [{ op: 'exercise_move', eid: 'e~1', to: 0 }, { op: 'set_add', eid: 'e~0', after: 's~0.0' }])
  const place = remapPlaces(S.active.entries, own.active.entries)
  expect(place({ idx: 0, i: 1 })).toEqual({ idx: 1, i: 2 })
  expect(place({ idx: 1 })).toEqual({ idx: 0 })
  expect(remapPlaces(S.active.entries, [])({ idx: 0 })).toBe(null)
  expect([changesPlaces({ ops: [{ op: 'set_update' }] }), changesPlaces({ ops: [{ op: 'exercise_replace' }] })]).toEqual([false, true])
  expect([lifecycleOf({ ops: [{ op: 'finish' }] }), lifecycleOf({ ops: [{ op: 'timer' }] })]).toEqual(['finish', null])
})

describe('an exercise whose sets the person changed since they were read', () => {
  // What an author read off a snapshot, in the words of an operation.
  const seen = (S, i) => sessionSnapshot(S).entries[i].sets.map(s => ({ sid: s.sid, weight: s.w, reps: s.r, rir: s.rir ?? null, done: s.done }))
  const swap = (S, i, base, more = {}) => ({ op: 'exercise_replace', eid: S.active.entries[i].eid, exercise: CURL, base: { exercise: S.active.entries[i].id, sets: base }, ...more })
  const drop = (S, i, base, more = {}) => ({ op: 'exercise_remove', eid: S.active.entries[i].eid, base: { sets: base }, ...more })

  it('is replaced or taken out when the change was there already when the sets were read', () => {
    for (const make of [swap, drop]) {
      const S = two()
      sets(S, 1)[0].w = 37.5
      expect(run(S, make(S, 1, seen(S, 1))).status).toBe('applied')
      expect(S.active.entries.some(e => e.id === PRESS)).toBe(false)
    }
  })
  it('stays when a set was changed, added, taken out or ticked after that, and the rest of the batch applies', () => {
    const touch = {
      weight: S => { sets(S, 1)[1].w = 37.5 }, reps: S => { sets(S, 1)[0].r = 12 }, rir: S => { sets(S, 1)[0].rir = 1 },
      added: S => { sets(S, 1).push(row(30, 10)); ensureIds(S.active) }, gone: S => { sets(S, 1).pop() }, ticked: S => { sets(S, 1)[0].done = true },
    }
    for (const make of [swap, drop]) for (const [what, fn] of Object.entries(touch)) {
      const S = two(), base = seen(S, 1)
      fn(S)
      const before = JSON.stringify(S.active.entries[1])
      const res = run(S, [make(S, 1, base), { op: 'set_update', eid: 'e~0', sid: 's~0.2', weight: 65, base: { weight: 60, done: false } }])
      expect([what, res.status, res.parts[0].reason, res.parts[1].status]).toEqual([what, 'partial', KEPT, 'applied'])
      expect(JSON.stringify(S.active.entries[1])).toBe(before)
      expect(sets(S)[2].w).toBe(65)
    }
  })
  it('is replaced as before without base.sets', () => {
    const S = two()
    sets(S, 1)[0].w = 37.5
    expect(run(S, { op: 'exercise_replace', eid: 'e~1', exercise: CURL, base: { exercise: PRESS } }).status).toBe('applied')
  })
  it('a done set that was corrected stays with a swap, but stops the exercise from being taken out', () => {
    const S = two(), base = seen(S, 0)
    sets(S)[0].r = 6
    expect(run(S, drop(S, 0, base, { allow_done: true })).parts[0].reason).toBe(KEPT)
    expect(run(S, swap(S, 0, base)).status).toBe('applied')
    expect(sets(S)[0]).toMatchObject({ r: 6, done: true })
  })
  it('a change the same batch made is not the person\'s', () => {
    const S = two(), base = seen(S, 1)
    expect(run(S, [{ op: 'set_add', eid: 'e~1' }, { op: 'set_update', eid: 'e~1', sid: 's~1.0', weight: 35 }, swap(S, 1, base)]).status).toBe('applied')
  })
  it('counts weights in the unit the author used, seconds, and the two sides of a set', () => {
    const S = two(), lb = seen(S, 1).map(s => ({ ...s, weight: 66.1 }))
    expect(run(S, swap(S, 1, lb), { unit: 'lb' }).status).toBe('applied')
    const P = state([{ id: PLANK, target: { mode: 'time', sets: 1, sec: 45 }, sets: [{ w: 0, sec: 45, done: false }] }])
    const held = [{ sid: 's~0.0', seconds: 45, weight: 0, done: false }]
    sets(P)[0].sec = 60
    expect(run(P, swap(P, 0, held)).parts[0].reason).toBe(KEPT)
    const L = state([{ id: BENCH, target: target(1, 8, 12), sets: [makeSideSet(row(12, 8))] }])
    const both = [{ sid: 's~0.0', L: { weight: 12, reps: 4, done: false }, R: { weight: 12, reps: 4, done: false } }]
    sets(L)[0].sides.R.done = true
    expect(run(L, swap(L, 0, both)).parts[0].reason).toBe(KEPT)
    sets(L)[0].sides.R.done = false
    expect(run(L, swap(L, 0, both)).status).toBe('applied')
  })
  it('tells a 0 the person typed from nothing: RIR 0 is not the RIR nobody gave', () => {
    const S = two()
    sets(S)[1].rir = 0
    expect(run(S, { op: 'set_update', eid: 'e~0', sid: 's~0.1', rpe: 9, base: { rir: null, rpe: null, done: false } }).parts[0].reason).toBe(KEPT)
    expect(sets(S)[1]).toMatchObject({ rir: 0 })
    // Seen as 0 it is no change, and the other way round it is one.
    expect(run(S, { op: 'set_update', eid: 'e~0', sid: 's~0.1', rpe: 9, base: { rir: 0, rpe: null, done: false } }).status).toBe('applied')
    expect(run(two(), { op: 'set_update', eid: 'e~0', sid: 's~0.1', rir: 2, base: { rir: 0, rpe: null, done: false } }).parts[0].reason).toBe(KEPT)
    // The numbers of a set as well: no reps yet, and none managed.
    for (const [key, field] of [['w', 'weight'], ['r', 'reps']]) {
      const T = two()
      sets(T)[1][key] = 0
      expect([field, run(T, { op: 'set_update', eid: 'e~0', sid: 's~0.1', [field]: 5, base: { [field]: null } }).parts[0].reason]).toEqual([field, KEPT])
    }
    // No grade is a grade of 0.
    const C = state([{ id: BENCH, target: { mode: 'cardio' }, sets: [{ min: 10, speed: 8, done: false }] }])
    for (const incline of [0, null]) expect(run(C, { op: 'set_update', eid: 'e~0', sid: 's~0.0', minutes: 10, incline: 0, base: { minutes: 10, incline } }).parts[0].reason).not.toBe(KEPT)
  })
  it('stays when a note, a tag or bands were put on a set, changed or taken off after that', () => {
    const marks = { note: ['grip slipped', 'left felt odd'], tag: ['red', 'blue'], bands: [['b1'], ['b1', 'b2']] }
    // As they stand in the snapshot, null for none.
    const marked = S => sessionSnapshot(S).entries[1].sets.map((s, k) => ({ ...seen(S, 1)[k], note: s.note ?? null, tag: s.tag ?? null, bands: s.bands ?? null }))
    const put = (S, key, v) => { if (v === undefined) delete sets(S, 1)[1][key]; else sets(S, 1)[1][key] = v }
    for (const make of [swap, drop]) for (const [key, [one, other]] of Object.entries(marks)) {
      for (const [was, now] of [[undefined, one], [one, other], [one, undefined]]) {
        const S = two()
        put(S, key, was)
        const base = marked(S), plain = seen(S, 1)
        put(S, key, now)
        const before = JSON.stringify(S.active.entries[1])
        expect([key, was, now, run(S, make(S, 1, base)).parts[0].reason]).toEqual([key, was, now, KEPT])
        expect(JSON.stringify(S.active.entries[1])).toBe(before)
        // A base that does not name the field does not judge it.
        expect(run(S, make(S, 1, plain)).status).toBe('applied')
      }
      const S = two()
      put(S, key, one)
      expect([key, run(S, make(S, 1, marked(S))).status]).toEqual([key, 'applied'])
      const none = two()   // an emptied field is none
      put(none, key, key === 'bands' ? [] : '')
      expect([key, run(none, make(none, 1, marked(two()))).status]).toEqual([key, 'applied'])
    }
  })
  it('a set taken out by itself keeps a note put on it since the same way', () => {
    const S = two(), op = { op: 'set_remove', eid: 'e~1', sid: 's~1.1', base: { weight: 30, reps: 10, done: false, note: null } }
    sets(S, 1)[1].note = 'grip slipped'
    expect(run(S, op).parts[0].reason).toBe(KEPT)
    delete sets(S, 1)[1].note
    expect(run(S, op).status).toBe('applied')
  })
  it('the way back of a swap or an added exercise leaves a note, a tag or bands put on it since', () => {
    for (const op of [{ op: 'exercise_replace', eid: 'e~1', exercise: CURL }, { op: 'exercise_add', exercise: CURL }]) {
      for (const [key, v] of [['note', 'light'], ['tag', 'red'], ['bands', ['b1']]]) {
        const S = two(), { inverse } = run(S, op)
        sets(S, S.active.entries.findIndex(e => e.id === CURL))[0][key] = v
        expect([key, run(S, inverse).parts[0].reason]).toEqual([key, KEPT])
      }
    }
  })
  it('a set with a side that is done is not taken out by its other side, without a yes to it', () => {
    const hold = done => state([{ id: PLANK, target: { mode: 'time', sets: 2, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R'].map((side, i) => ({ sec: 30, w: 0, done: done && i === 0, side })) }])
    const right = S => ({ op: 'set_remove', eid: 'e~0', sid: 's~0.1', base: { seconds: 30, done: false } })
    const S = hold(true), was = JSON.stringify(S.active.entries)
    expect(run(S, right(S)).parts[0]).toMatchObject({ status: 'skipped', reason: 'set_done' })
    expect(run(S, right(S), { focus: [] }).status).toBe('rejected')
    expect(JSON.stringify(S.active.entries)).toBe(was)
    const both = done => [{ sid: 's~0.0', seconds: 30, done }, { sid: 's~0.1', seconds: 30, done: false }]
    // Seen done, and the user said yes to that: both rows go. Ticked, or changed, since it was read: they stay.
    expect(run(hold(true), { ...right(), allow_done: true, base: { ...right().base, sets: both(true) } }).status).toBe('applied')
    expect(run(hold(true), { ...right(), allow_done: true, base: { ...right().base, sets: both(false) } }).parts[0].reason).toBe(KEPT)
    const T = hold(false)
    sets(T)[0].sec = 45
    expect(run(T, { ...right(), base: { ...right().base, sets: both(false) } }).parts[0].reason).toBe(KEPT)
    expect(run(hold(false), right(), { focus: [{ eid: 'e~0', sid: 's~0.0' }] }).parts[0].reason).toBe(KEPT)
    expect(run(hold(false), { ...right(), base: { ...right().base, sets: both(false) } }).status).toBe('applied')

    const P = state([{ id: CURL, target: { ...target(1, 8, 12), perSide: true }, sets: [makeSideSet(row(12, 8)), makeSideSet(row(12, 8))] }])
    sets(P)[0].sides.L.done = true
    expect(run(P, { op: 'set_remove', eid: 'e~0', sid: 's~0.0', side: 'R' }).parts[0].reason).toBe('set_done')
    expect(sets(P)).toHaveLength(2)
  })
  it('fewer sets leaves one whose values the person changed, and the rest of the batch applies', () => {
    const S = two(), base = { count: 2, sets: [seen(S, 1)[1]] }
    const op = { op: 'set_count', eid: 'e~1', count: 1, base }
    expect(run(two(), op).status).toBe('applied')
    sets(S, 1)[1].w = 75
    const res = run(S, [op, { op: 'set_update', eid: 'e~0', sid: 's~0.1', weight: 65, base: { weight: 60 } }])
    expect(res.parts.map(p => [p.status, p.reason])).toEqual([['skipped', KEPT], ['applied', undefined]])
    expect(sets(S, 1).map(s => s.w)).toEqual([30, 75])
    // Another set stands at the end now than the one that was to go.
    const M = two()
    sets(M, 1).reverse()
    expect(run(M, op).parts[0].reason).toBe(KEPT)
    // Changed before by the same batch: not the person's.
    expect(run(two(), [{ op: 'set_update', eid: 'e~1', sid: 's~1.1', weight: 35, base: { weight: 30 } }, op]).status).toBe('applied')
  })
  it('a swap with a yes to the done sets leaves nothing of the old exercise\'s plan on the card', () => {
    const S = two()
    Object.assign(S.active.entries[0], { plan: { kind: 'up', weight: 60 }, planned: { id: BENCH, weight: 60 }, carried: true })
    const res = run(S, { op: 'exercise_replace', eid: 'e~0', exercise: PRESS, allow_done: true })
    expect(res.status).toBe('applied')
    expect(S.active.entries[0]).toMatchObject({ id: PRESS, sets: [{ w: 60, done: true }, {}, {}] })
    for (const k of ['plan', 'planned', 'carried']) expect(S.active.entries[0]).not.toHaveProperty(k)
    run(S, res.inverse)
    expect(S.active.entries[0]).toMatchObject({ id: BENCH, plan: { weight: 60 }, planned: { id: BENCH }, carried: true })
  })
  it('a hold per side becomes a warm-up with both its rows, or not at all when the other side is done', () => {
    const make = (extra = {}) => state([{ id: PLANK, target: { mode: 'time', sets: 2, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R'].map((side, i) => ({ sec: 30, w: 0, done: false, side, ...(i === 3 ? extra : {}) })) }])
    const op = { op: 'set_update', eid: 'e~0', sid: 's~0.2', type: 'warmup', base: { type: 'work', done: false } }
    const order = S => sets(S).map(s => [s.sid, s.side, !!s.warmup])
    const S = make(), res = run(S, op)
    expect(order(S)).toEqual([['s~0.2', 'L', true], ['s~0.3', 'R', true], ['s~0.0', 'L', false], ['s~0.1', 'R', false]])
    expect(run(S, res.inverse).status).toBe('applied')
    expect(order(S)).toEqual(order(make()))
    const P = state([{ id: CURL, target: { ...target(1, 8, 12), perSide: true }, sets: [makeSideSet(row(12, 8)), makeSideSet(row(12, 8))] }])
    sets(P)[0].sides.L.rir = 3
    expect(run(P, run(P, { op: 'set_update', eid: 'e~0', sid: 's~0.0', type: 'warmup' }).inverse).status).toBe('applied')
    expect([sets(P)[0].sid, sets(P)[0].sides.L.rir, !!sets(P)[0].warmup]).toEqual(['s~0.0', 3, false])
    // The effort of a set made a warm-up, and its place, come back with it.
    const W = two()
    sets(W, 1)[1].rir = 2
    const back = run(W, { op: 'set_update', eid: 'e~1', sid: 's~1.1', type: 'warmup', base: { type: 'work', rir: 2, rpe: null, done: false } }).inverse
    expect(sets(W, 1).map(s => s.sid)).toEqual(['s~1.1', 's~1.0'])
    expect(run(W, back).status).toBe('applied')
    expect(sets(W, 1).map(s => [s.sid, s.rir, !!s.warmup])).toEqual([['s~1.0', undefined, false], ['s~1.1', 2, false]])
    expect(run(make({ done: true }), op).parts[0].reason).toBe('set_done')
    expect(run(make(), op, { focus: [{ eid: 'e~0', sid: 's~0.3' }] }).parts[0].reason).toBe(KEPT)
  })
  it('names what set_count would take, from the end, both rows of a hold per side', () => {
    const S = state([{ id: PLANK, target: { mode: 'time', sets: 2, sec: 30, perSide: true }, sets: ['L', 'R', 'L', 'R'].map(side => ({ sec: 30, w: 0, done: false, side })) }])
    expect(rowsOverCount(S.active.entries[0], 1).map(r => r.sid)).toEqual(['s~0.2', 's~0.3'])
    expect(rowsOverCount(S.active.entries[0], 2)).toEqual([])
  })
  it('an effort is one value with two scales: the person\'s RPE stays under a new RIR, and the way back gives the old one', () => {
    for (const per of [false, true]) {
      const make = () => state([{ id: BENCH, target: target(1, 8, 60), sets: [per ? makeSideSet(row(60, 8)) : row(60, 8)] }])
      const at = S => (per ? sets(S)[0].sides.L : sets(S)[0])
      const op = more => ({ op: 'set_update', eid: 'e~0', sid: 's~0.0', ...(per ? { side: 'L' } : {}), ...more })
      const base = v => (per ? { L: { rir: null, rpe: null, done: false, ...v }, done: false } : { rir: null, rpe: null, done: false, ...v })
      const S = make()
      at(S).rpe = 9
      expect(run(S, op({ rir: 3, base: base() })).parts[0].reason).toBe(KEPT)
      expect(at(S)).toMatchObject({ rpe: 9 })
      const T = make()
      at(T).rir = 3
      const res = run(T, op({ rpe: 8, base: base({ rir: 3 }) }))
      expect(at(T)).toMatchObject({ rpe: 8 })
      expect(at(T).rir).toBeUndefined()
      const U = JSON.parse(JSON.stringify(T))
      expect(run(T, res.inverse).status).toBe('applied')
      expect([at(T).rir, at(T).rpe]).toEqual([3, undefined])
      // The other scale used since: that is the person's.
      delete at(U).rpe; at(U).rir = 0
      expect(run(U, res.inverse).parts[0].reason).toBe(KEPT)
    }
  })
  it('one side of a set that was done stays with a swap, and the other exercise comes in next to it', () => {
    const half = () => state([{ id: BENCH, target: target(1, 8, 20), sets: [{ sid: 'x', sides: { L: { w: 20, r: 8, done: true }, R: { w: 20, r: 6, done: false } } }] }])
    const S = half()
    const res = run(S, { op: 'exercise_replace', eid: 'e~0', exercise: CURL })
    expect(res.status).toBe('applied')
    expect(S.active.entries.map(e => e.id)).toEqual([BENCH, CURL])
    expect(sets(S)[0]).toMatchObject({ sid: 'x', sides: { L: { w: 20, r: 8, done: true }, R: { w: 20, r: 6, done: false } } })
    expect(run(S, res.inverse).status).toBe('applied')
    expect(S.active.entries.map(e => e.id)).toEqual([BENCH])
    expect(sets(S)[0].sides.L.done).toBe(true)
  })
  it('the way back of a swap or an added exercise leaves what was typed into it since', () => {
    for (const op of [{ op: 'exercise_replace', eid: 'e~1', exercise: CURL }, { op: 'exercise_add', exercise: CURL }]) {
      const S = two(), { inverse } = run(S, op)
      const mine = S.active.entries.findIndex(e => e.id === CURL)
      sets(S, mine)[0].w = 17.5
      expect(run(S, inverse).parts[0].reason).toBe(KEPT)
      expect(sets(S, mine)[0].w).toBe(17.5)
    }
  })
  it('a whole batch goes back, the changes made after the swap first', () => {
    const S = two()
    const swapped = run(S, [{ op: 'exercise_replace', eid: 'e~1', exercise: CURL }])
    const sid = sets(S, 1)[0].sid
    const later = run(S, { op: 'set_update', eid: 'e~1', sid, weight: 20 })
    expect(run(S, [...later.inverse, ...swapped.inverse]).status).toBe('applied')
    expect(S.active.entries[1].id).toBe(PRESS)
  })
})
