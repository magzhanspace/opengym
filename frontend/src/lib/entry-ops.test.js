import { describe, it, expect } from 'vitest'
import { applyEntryOps } from './entry-ops.js'
import { ensureIds, withIds } from './session-ids.js'
import { EXIDX } from './exercises.js'
import { makeSideSet, toggleSide } from './workout-model.js'

const BENCH = '0025', RUN = Object.values(EXIDX).find(e => /treadmill/.test(e.n) && e.bp === 'cardio').id
const PLANK = Object.values(EXIDX).find(e => e.hd).id
const S0 = (extra = {}) => ({ unit: 'kg', workouts: [], routines: [], customEx: [], exWeights: {}, bodyweight: [], ...extra })
const saved = (entries, extra = {}) => withIds({ id: 'w1', d: '2026-12-01', start: 1000, end: 2000, entries, ...extra })
const rows = (...xs) => xs.map(([w, r]) => ({ w, r, done: true }))
const bench = () => saved([{ id: BENCH, sets: rows([60, 8], [60, 8], [60, 7]), topW: 60, target: { id: BENCH, mode: 'reps', sets: 3, reps: 8 } }])
const run = (w, ops, ctx, S = S0()) => applyEntryOps(S, w, ops, ctx)
const ok = r => { expect(r.problems).toEqual([]); return r }

describe('sets of a saved workout', () => {
  it('changes one field of one set and says what it was', () => {
    const w = bench()
    const { changes } = ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.2', weight: 57.5 }]))
    expect(w.entries[0].sets.map(s => s.w)).toEqual([60, 60, 57.5])
    expect(w.entries[0].sets[2]).toEqual({ w: 57.5, r: 7, done: true, sid: 's~0.2' })
    expect(changes).toEqual([{ op: 'set_update', eid: 'e~0', sid: 's~0.2', what: EXIDX[BENCH].n + ', set 3, weight', before: 60, after: 57.5 }])
  })
  it('reads weights in the unit they are given in', () => {
    const w = bench()
    const { changes } = ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', weight: 135 }], { unit: 'lb' }))
    expect(w.entries[0].sets[0].w).toBe(61.2)
    expect(changes[0]).toMatchObject({ before: 132.3, after: 134.9 })
  })
  it('keeps the exact weight of an exercise pinned to the unit it is given in', () => {
    const S = S0({ exUnit: { [BENCH]: { unit: 'lb', _ts: 1 } } }), w = bench()
    const { changes } = ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', weight: 45 }, { op: 'set_add', eid: 'e~0', weight: 50, reps: 5 }, { op: 'exercise_add', exercise: BENCH, sets: [{ weight: 45, reps: 5 }] }, { op: 'exercise_add', exercise: '0043', sets: [{ weight: 45, reps: 5 }] }], { unit: 'lb' }, S))
    expect(w.entries.map(e => e.sets.map(s => s.w))).toEqual([[20.4117, 60, 60, 22.6796], [20.4117], [20.4]])
    expect(changes[0]).toMatchObject({ after: 45 })
  })
  it('adds a set like the last one, done, and takes one out', () => {
    const w = bench()
    w.entries[0].sets[2].rir = 1
    w.entries[0].sets[2].at = 77
    ok(run(w, [{ op: 'set_add', eid: 'e~0', reps: 5 }, { op: 'set_remove', eid: 'e~0', sid: 's~0.0' }]))
    const sets = w.entries[0].sets
    expect(sets.map(s => [s.w, s.r, s.done])).toEqual([[60, 8, true], [60, 7, true], [60, 5, true]])
    expect(sets[2].rir).toBeUndefined()
    expect(sets[2].at).toBeUndefined()
    expect(new Set(sets.map(s => s.sid)).size).toBe(3)
  })
  it('moves a set, and keeps the warm-ups in front', () => {
    const w = saved([{ id: BENCH, sets: [{ w: 30, r: 10, done: true, phase: 'warmup', warmup: true }, ...rows([60, 8], [70, 3])] }])
    ok(run(w, [{ op: 'set_move', eid: 'e~0', sid: 's~0.2', to: 1 }]))
    expect(w.entries[0].sets.map(s => s.w)).toEqual([30, 70, 60])
    expect(run(w, [{ op: 'set_move', eid: 'e~0', sid: 's~0.2', to: 0 }]).problems[0]).toMatchObject({ code: 'invalid', field: 'operations[0].to' })
  })
  it('turns a set into a warm-up and back', () => {
    const w = bench()
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.1', type: 'warmup' }]))
    expect(w.entries[0].sets[0]).toMatchObject({ sid: 's~0.1', warmup: true, done: true })
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.1', type: 'work' }]))
    expect(w.entries[0].sets[0].warmup).toBeUndefined()
  })
  it('keeps one effort scale on a set, and null clears it', () => {
    const w = bench()
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', rir: 2 }]))
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', rpe: 9 }]))
    expect(w.entries[0].sets[0]).toEqual({ w: 60, r: 8, done: true, sid: 's~0.0', rpe: 9 })
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', rir: 2, rpe: null }]))
    expect(w.entries[0].sets[0]).toEqual({ w: 60, r: 8, done: true, sid: 's~0.0', rir: 2 })
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', rpe: 9, rir: null }]))
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', rpe: null }]))
    expect(w.entries[0].sets[0].rpe).toBeUndefined()
  })
})

describe('problems', () => {
  it('are all reported at once, and nothing is applied', () => {
    const w = bench(), before = JSON.stringify(w)
    const { problems, changes } = run(w, [
      { op: 'set_update', eid: 'e~0', sid: 's~0.0', weight: 50 },
      { op: 'set_update', eid: 'e~0', sid: 'gone', weight: 50 },
      { op: 'set_update', eid: 'e~9', sid: 's~0.0', weight: 50 },
      { op: 'set_update', eid: 'e~0', sid: 's~0.0', weight: -1, seconds: 5 },
      { op: 'exercise_replace', eid: 'e~0', exercise: 'no such thing at all' },
      { op: 'nope' },
    ])
    expect(problems.map(p => [p.code, p.field])).toEqual([
      ['not-found', 'operations[1].sid'], ['not-found', 'operations[2].eid'],
      ['wrong-mode', 'operations[3].seconds'], ['invalid', 'operations[3].weight'],
      ['not-found', 'operations[4].exercise'], ['invalid', 'operations[5].op'],
    ])
    expect(problems[0].candidates).toHaveLength(3)
    expect(changes).toEqual([])
    expect(JSON.stringify(w)).toBe(before)
  })
  it('an exercise is never left without a set, but all of them can be exchanged in one go', () => {
    const one = () => saved([{ id: BENCH, sets: rows([60, 8]) }])
    expect(run(one(), [{ op: 'set_remove', eid: 'e~0', sid: 's~0.0' }]).problems[0].code).toBe('empty')
    const w = one()
    ok(run(w, [{ op: 'set_remove', eid: 'e~0', sid: 's~0.0' }, { op: 'set_add', eid: 'e~0', weight: 50, reps: 10 }]))
    expect(w.entries[0].sets).toMatchObject([{ w: 50, r: 10, done: true }])
    expect(run(one(), [{ op: 'exercise_remove', eid: 'e~0' }]).problems[0].code).toBe('empty')
  })
})

describe('the same exercise twice in one workout', () => {
  it('only the one the id names is changed', () => {
    const w = saved([{ id: BENCH, sets: rows([60, 8]) }, { id: '0043', sets: rows([80, 5]) }, { id: BENCH, sets: rows([60, 8]) }])
    ok(run(w, [{ op: 'set_update', eid: 'e~2', sid: 's~2.0', weight: 40 }]))
    expect(w.entries.map(e => e.sets[0].w)).toEqual([60, 80, 40])
    ok(run(w, [{ op: 'exercise_replace', eid: 'e~2', exercise: '0289' }]))
    expect(w.entries.map(e => e.id)).toEqual([BENCH, '0043', '0289'])
  })
})

describe('every shape of set', () => {
  it('a per-side set is changed one side at a time, its summary follows', () => {
    let side = makeSideSet({ w: 14, r: 20 })
    side = toggleSide(toggleSide(side, 'L'), 'R')
    const w = saved([{ id: '0289', target: { id: '0289', side: true, reps: 20 }, sets: [side] }])
    expect(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', reps: 18 }]).problems[0].code).toBe('needs-side')
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', side: 'R', weight: 12, reps: 8 }]))
    const row = w.entries[0].sets[0]
    expect(row).toMatchObject({ w: 14, r: 18, done: true, sides: { L: { w: 14, r: 10, done: true }, R: { w: 12, r: 8, done: true } } })
    ok(run(w, [{ op: 'set_add', eid: 'e~0', reps: 16 }]))
    expect(w.entries[0].sets[1]).toMatchObject({ r: 16, done: true, sides: { L: { w: 14, r: 8, done: true }, R: { w: 12, r: 8, done: true } } })
  })
  it('a drop set keeps its drops, and a rest-pause set its bursts', () => {
    const w = saved([{ id: BENCH, sets: [
      { w: 60, r: 8, done: true, type: 'dropset', drops: [{ w: 40, r: 6 }] },
      { w: 60, r: 14, done: true, type: 'restpause', clusters: [{ r: 4, restSec: 15 }, { r: 2, restSec: 15 }] },
    ] }])
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', weight: 62.5 }, { op: 'set_update', eid: 'e~0', sid: 's~0.1', reps: 13 }]))
    expect(w.entries[0].sets[0]).toMatchObject({ w: 62.5, drops: [{ w: 40, r: 6 }], type: 'dropset' })
    expect(w.entries[0].sets[1]).toMatchObject({ r: 13, clusters: [{ r: 4 }, { r: 2 }] })
    expect(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.1', reps: 5 }]).problems[0].field).toBe('operations[0].reps')
    expect(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', type: 'warmup' }]).problems[0].code).toBe('wrong-mode')
    ok(run(w, [{ op: 'set_add', eid: 'e~0', after: 's~0.0' }]))
    expect(w.entries[0].sets[1].drops).toBeUndefined()
  })
  it('a hold per side goes in and out as a pair', () => {
    const w = saved([{ id: PLANK, target: { id: PLANK, mode: 'time', side: true }, sets: [{ sec: 40, w: 0, done: true, side: 'L' }, { sec: 40, w: 0, done: true, side: 'R' }] }])
    ok(run(w, [{ op: 'set_add', eid: 'e~0', seconds: 30 }]))
    expect(w.entries[0].sets.map(s => [s.side, s.sec, s.done])).toEqual([['L', 40, true], ['R', 40, true], ['L', 30, true], ['R', 30, true]])
    ok(run(w, [{ op: 'set_remove', eid: 'e~0', sid: 's~0.1' }]))
    expect(w.entries[0].sets.map(s => s.sec)).toEqual([30, 30])
  })
  it('cardio is minutes, speed and incline, and a distance keeps its speed right', () => {
    const w = saved([{ id: RUN, target: { id: RUN, mode: 'cardio' }, sets: [{ min: 20, speed: 9, km: 3, done: true }] }])
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', minutes: 30, incline: 5 }]))
    expect(w.entries[0].sets[0]).toEqual({ min: 30, speed: 6, km: 3, incline: 5, done: true, sid: 's~0.0' })
    ok(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', speed: 5 }], { speedUnit: 'mph' }))
    expect(w.entries[0].sets[0].speed).toBeCloseTo(8.05, 1)
    expect(w.entries[0].sets[0].km).toBeUndefined()
    expect(run(w, [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', reps: 5 }]).problems[0].code).toBe('wrong-mode')
  })
})

describe('sets done by the metre', () => {
  const SLED = 'cx-sled', target = { id: SLED, mode: 'distance', sets: 2, m: 40, weight: 80 }
  const Own = { unit: 'kg', workouts: [], routines: [], exWeights: {}, customEx: [{ id: SLED, n: 'Own sled', bp: 'upper legs', custom: true, ds: 1 }] }
  const go = (w, ops, ctx) => applyEntryOps(Own, w, ops, ctx)
  const day = () => ({ id: 'w1', d: '2026-03-01', start: 1, end: 2, entries: [{ id: SLED, eid: 'a', target, sets: [{ sid: 'x', m: 40, w: 80, done: true }] }] })
  const first = (w, op) => go(w, [op]).problems[0]
  it('are changed and added in metres, whole and at least one, with the weight', () => {
    const w = day(), r = go(w, [{ op: 'set_update', eid: 'a', sid: 'x', metres: 62.4, weight: 90 }, { op: 'set_add', eid: 'a' }, { op: 'set_add', eid: 'a', metres: 15 }])
    expect(r.problems).toEqual([])
    expect(w.entries[0].sets.map(s => [s.m, s.w, s.done])).toEqual([[62, 90, true], [62, 90, true], [15, 90, true]])
    expect(r.changes[0]).toMatchObject({ what: expect.stringMatching(/, metres$/), before: 40, after: 62 })
    for (const metres of [0, -5, 100001, '40', null]) expect(first(day(), { op: 'set_update', eid: 'a', sid: 'x', metres })).toMatchObject({ code: 'invalid', field: 'operations[0].metres' })
  })
  it('take no reps, seconds or effort, and other sets take no metres', () => {
    for (const k of ['reps', 'seconds', 'rir', 'minutes']) expect(first(day(), { op: 'set_update', eid: 'a', sid: 'x', [k]: 5 })).toMatchObject({ code: 'wrong-mode', hint: 'its sets take metres and weight' })
    const reps = { ...day(), entries: [{ id: SLED, eid: 'a', target: { id: SLED }, sets: [{ sid: 'x', w: 80, r: 10, done: true }] }] }
    expect(first(reps, { op: 'set_update', eid: 'a', sid: 'x', metres: 40 })).toMatchObject({ code: 'wrong-mode', hint: expect.stringMatching(/add it again with metres/) })
  })
  it('an exercise is added with its metres, never with made up ones', () => {
    const w = day(), add = (ref, sets) => ({ op: 'exercise_add', exercise: ref, sets })
    expect(go(w, [add(SLED, [{ metres: 20, weight: 60 }, { metres: 10, type: 'warmup' }]), add('0025', [{ metres: 30 }])]).problems).toEqual([])
    expect(w.entries.slice(1).map(e => [e.target.mode, e.sets.map(s => s.m)])).toEqual([['distance', [10, 20]], ['distance', [30]]])
    expect(first(day(), add(SLED, [{ weight: 60 }]))).toMatchObject({ field: 'operations[0].sets[0].metres', problem: 'metres missing' })
    expect(first(day(), add(SLED, [{ weight: 60, reps: 8 }]))).toMatchObject({ code: 'wrong-mode' })
    expect(first(day(), add('0025', [{ metres: 30 }, { reps: 8 }]))).toMatchObject({ code: 'wrong-mode' })
    expect(first(day(), add('3666', [{ metres: 30 }]))).toMatchObject({ code: 'wrong-mode' })
  })
})

describe('exercises of a saved workout', () => {
  it('a replacement keeps the sets as they were done', () => {
    const w = saved([{ id: '2265', note: 'seat 4', rid: 'r1', brand: 'X', media: [{ hash: 'h' }], sets: rows([55, 5], [55, 8], [55, 4]), target: { id: '2265', mode: 'reps', sets: 3, reps: 8, subs: ['0025'] } }])
    const { changes } = ok(run(w, [{ op: 'exercise_replace', eid: 'e~0', exercise: '2664' }]))
    const e = w.entries[0]
    expect(e).toMatchObject({ id: '2664', eid: 'e~0', note: 'seat 4', rid: 'r1', topW: 55, media: [{ hash: 'h' }], target: { id: '2664', sets: 3, reps: 8 } })
    expect(e.sets.map(s => [s.w, s.r, s.done, s.sid])).toEqual([[55, 5, true, 's~0.0'], [55, 8, true, 's~0.1'], [55, 4, true, 's~0.2']])
    expect(e.brand).toBeUndefined()
    expect(e.target.subs).toBeUndefined()
    expect(changes[0]).toMatchObject({ what: 'exercise', before: { id: '2265' }, after: { id: '2664' } })
  })
  it('refuses to call lifted sets cardio, and names the candidates of an ambiguous name', () => {
    expect(run(bench(), [{ op: 'exercise_replace', eid: 'e~0', exercise: RUN }]).problems[0].code).toBe('wrong-mode')
  })
  it('adds, moves and removes, and a superset stays together', () => {
    const w = saved([
      { id: BENCH, sg: 'g', sets: rows([60, 8]) }, { id: '0043', sg: 'g', sets: rows([80, 5]) }, { id: '0289', sets: rows([20, 10]) },
    ])
    ok(run(w, [{ op: 'exercise_add', exercise: PLANK, at: 1, sets: [{ seconds: 60 }] }]))
    expect(w.entries.map(e => e.id)).toEqual([BENCH, '0043', PLANK, '0289'])
    expect(w.entries[2]).toMatchObject({ target: { mode: 'time' }, sets: [{ sec: 60, w: 0, done: true }] })
    ok(run(w, [{ op: 'exercise_move', eid: 'e~0', to: 3 }]))
    expect(w.entries.map(e => [e.id, e.sg])).toEqual([[PLANK, undefined], ['0289', undefined], [BENCH, 'g'], ['0043', 'g']])
    ok(run(w, [{ op: 'exercise_remove', eid: 'e~1' }]))
    expect(w.entries.map(e => [e.id, e.sg])).toEqual([[PLANK, undefined], ['0289', undefined], [BENCH, undefined]])
  })
  it('a note is written, kept short and cleared', () => {
    const w = bench()
    ok(run(w, [{ op: 'exercise_update', eid: 'e~0', note: ' slow ' }]))
    expect(w.entries[0].note).toBe('slow')
    ok(run(w, [{ op: 'exercise_update', eid: 'e~0', note: null }]))
    expect('note' in w.entries[0]).toBe(false)
  })
})

describe('a running session', () => {
  const live = () => {
    const A = { id: 'a1', d: '2026-12-29', start: 1000, cur: 1, entries: [
      { id: BENCH, target: { id: BENCH, mode: 'reps', sets: 3, reps: 8, weight: 60 }, sets: [{ w: 60, r: 8, done: true, at: 5 }, { w: 60, r: 8, done: false }, { w: 60, r: 8, done: false }] },
      { id: '2265', target: { id: '2265', mode: 'reps', sets: 3, reps: 10, weight: 50 }, sets: [{ w: 50, r: 10, done: false }, { w: 50, r: 10, done: false }, { w: 50, r: 10, done: false }] },
    ] }
    ensureIds(A)
    return A
  }
  it('a new weight stays through a later cascade, a tick has its time', () => {
    const A = live(), e = A.entries[0]
    ok(run(A, [{ op: 'set_update', eid: e.eid, sid: e.sets[2].sid, weight: 65 }, { op: 'set_update', eid: e.eid, sid: e.sets[1].sid, done: true }], { now: 99 }))
    expect(A.entries[0].sets[2]).toMatchObject({ w: 65, weightOrigin: 'manual', done: false })
    expect(A.entries[0].sets[1]).toMatchObject({ done: true, at: 99 })
    expect(A.entries[0].sets[0]).toMatchObject({ done: true, at: 5 })
  })
  it('an added set waits to be ticked', () => {
    const A = live()
    ok(run(A, [{ op: 'set_add', eid: A.entries[0].eid }]))
    expect(A.entries[0].sets[3]).toMatchObject({ w: 60, r: 8, done: false })
  })
  it('an exercise with nothing logged is swapped in place, its slot kept, the marker on it', () => {
    const A = live(), eid = A.entries[1].eid
    ok(run(A, [{ op: 'exercise_replace', eid, exercise: '2664' }], {}, S0({ active: A })))
    expect(A.entries).toHaveLength(2)
    expect(A.entries[1]).toMatchObject({ id: '2664', eid })
    expect(A.entries[1].sets).toHaveLength(3)
    expect(A.entries[1].sets.every(s => !s.done && s.sid)).toBe(true)
    expect(A.cur).toBe(1)
  })
  it('one with a logged set keeps it, the replacement goes in beside', () => {
    const A = live()
    ok(run(A, [{ op: 'exercise_replace', eid: A.entries[0].eid, exercise: '0289' }], {}, S0({ active: A })))
    expect(A.entries.map(e => e.id)).toEqual([BENCH, '0289', '2265'])
    expect(A.entries[0].sets[0].done).toBe(true)
    expect(A.cur).toBe(2)
  })
  it('the marker follows its exercise when others are added, moved and removed', () => {
    const A = live(), S = S0({ active: A })
    ok(run(A, [{ op: 'exercise_add', exercise: '0289', at: 0 }], {}, S))
    expect([A.entries.length, A.entries[A.cur].id]).toEqual([3, '2265'])
    expect(A.entries[0].sets.every(s => !s.done)).toBe(true)
    ok(run(A, [{ op: 'exercise_move', eid: A.entries[0].eid, to: 2 }], {}, S))
    expect(A.entries[A.cur].id).toBe('2265')
    ok(run(A, [{ op: 'exercise_remove', eid: A.entries[0].eid }], {}, S))
    expect(A.entries[A.cur].id).toBe('2265')
    ok(run(A, [{ op: 'exercise_add', exercise: '0043', sets: [{ weight: 80, reps: 5 }, { weight: 80, reps: 5 }] }], {}, S))
    expect(A.entries.at(-1)).toMatchObject({ target: { sets: 2, reps: 5, weight: 80, mode: 'reps' }, sets: [{ w: 80, r: 5, done: false }, { w: 80, r: 5, done: false }] })
  })
})
