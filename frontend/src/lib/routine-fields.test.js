// Every setting of an exercise a routine can be described with (create_routine, update_routine):
// what it is stored as, how it is taken off again, and that reading it and passing it back changes
// nothing.
import { describe, test, expect } from 'vitest'
import { createRoutine, updateRoutine, slotFields } from './routine-write.js'
import { buildSessionEntries } from './session-start.js'
import { nextPrescription } from './progression.js'
import { exLine } from './history.js'
import { buildPlanBundle } from './plan-share.js'
import { EXIDX, isOneLimb } from './exercises.js'

const SQUAT = '0043', BENCH = '0025', PLANK = '0463', RUN = '3666', CAT_COW = '4580'
const oneArm = Object.keys(EXIDX).find(id => isOneLimb(id) && EXIDX[id].bp !== 'cardio' && !EXIDX[id].hd)
const state = (ex = [], more = {}) => ({ unit: 'kg', customEx: [], workouts: [], exWeights: {}, week: {}, dayPlan: {}, routines: ex.length ? [{ id: 'r1', name: 'Day', emoji: 'figureStrength', ex }] : [], ...more })
const make = (exercises, S = state(), more = {}) => createRoutine(S, { name: 'New', exercises, ...more }, { id: 'n1' })
const ok = r => { expect(r.problems).toBeUndefined(); return r.routine.ex }
const fail = r => { expect(r.routine).toBeUndefined(); return r.problems }
const editAt = (S, edits, more = {}) => updateRoutine(S, 'r1', { edit_exercises: [].concat(edits), ...more })
const squat = extra => ({ id: SQUAT, sets: 3, reps: 8, weight: 100, mode: 'reps', ...extra })

describe('warm-ups', () => {
  test('a number, none, automatic and back to the setting', () => {
    expect(ok(make([{ exercise: SQUAT, warmup_sets: 2 }]))[0]).toMatchObject({ warmupSets: 2 })
    expect(ok(make([{ exercise: SQUAT, warmup_sets: 0 }]))[0].warmup).toBe('none')
    expect(ok(make([{ exercise: SQUAT, warmup_sets: 'auto' }]))[0].warmup).toBe('auto')
    const S = state([squat({ warmup: 'own', warmupRows: [{ wp: 50, r: 5 }] })])
    expect(ok(editAt(S, { position: 1, warmup_sets: 0 }))[0]).toEqual(squat({ warmup: 'none', warmupRows: null }))
    expect(ok(editAt(S, { position: 1, warmup_sets: null }))[0]).toEqual(squat({ warmup: null, warmupRows: null }))
  })
  test('exact weights open exactly, and stay when the work weight moves', () => {
    const S = state()
    const [slot] = ok(make([{ exercise: SQUAT, sets: 3, reps: 8, weight: 100, warmup_sets: [{ weight: 41.3, reps: 10 }, { weight: 77, reps: 4 }] }], S))
    expect(slot).toMatchObject({ warmup: 'own', warmupRows: [{ wp: 41, r: 10, w: 41.3, u: 'kg' }, { wp: 77, r: 4, w: 77, u: 'kg' }] })
    const [e] = buildSessionEntries(S, S.routines[0])
    expect(e.sets.slice(0, 2).map(s => [s.w, s.r, s.phase])).toEqual([[41.3, 10, 'warmup'], [77, 4, 'warmup']])
    ok(editAt({ ...S, routines: [{ ...S.routines[0], id: 'r1' }] }, { position: 1, weight: 110 }))
    const T = { ...S, routines: [{ ...S.routines[0], id: 'r1' }] }
    const [heavier] = ok(editAt(T, { position: 1, weight: 154 }))
    expect(heavier.warmupRows.map(r => [r.w, r.wp])).toEqual([[41.3, 27], [77, 50]])
  })
  test('pounds from a kg profile are stored in kg', () => {
    const [slot] = ok(make([{ exercise: SQUAT, warmup_sets: [{ weight: 95, reps: 5 }] }], state(), { unit: 'lb' }))
    expect(slot.warmupRows[0]).toMatchObject({ w: 43.1, u: 'kg' })
  })
  test('what cannot be', () => {
    expect(fail(make([{ exercise: SQUAT, warmup_sets: 9 }]))[0].field).toBe('exercises[0].warmup_sets')
    expect(fail(make([{ exercise: SQUAT, warmup_sets: [{ reps: 5 }] }]))[0].field).toBe('exercises[0].warmup_sets[0].weight')
    expect(fail(make([{ exercise: PLANK, seconds: 30, warmup_sets: [{ weight: 5, reps: 5 }] }]))[0].problem).toMatch(/reps/)
  })
})

describe('a target for every set', () => {
  const list = [{ weight: 30, reps: 10 }, { weight: 50, reps: 10, rest_sec: 90 }, { weight: 70, reps: 10 }]
  test('stored as the pyramid of the editor, trained as said, never progressed', () => {
    const S = state()
    const [slot] = ok(make([{ exercise: BENCH, set_targets: list }], S))
    expect(slot).toMatchObject({ sets: 3, reps: 10, pyramid: [10, 10, 10], pyramidWeight: [30, 50, 70], pyramidRest: [0, 90, 0] })
    const [e] = buildSessionEntries(S, S.routines[0])
    expect(e.sets.map(s => [s.w, s.r])).toEqual([[30, 10], [50, 10], [70, 10]])
    expect(nextPrescription(S, slot, S.routines[0]).policy).toBe('off')
  })
  test('taken off again, and what cannot stand beside it', () => {
    const S = state([squat({ pyramid: [10, 8], pyramidWeight: [30, 40], sets: 2, reps: 10 })])
    expect(ok(editAt(S, { position: 1, set_targets: null, reps: 6 }))[0]).toEqual(squat({ sets: 2, reps: 6, pyramid: null, pyramidWeight: null }))
    const T = () => state([squat({ pyramid: [10, 8], sets: 2, reps: 10 })])
    expect(fail(editAt(T(), { position: 1, reps: 6 }))[0].field).toBe('edit_exercises[0].set_targets')
    expect(fail(editAt(T(), { position: 1, policy: 'linear' }))[0].field).toBe('edit_exercises[0].policy')
    expect(fail(make([{ exercise: BENCH, set_targets: [{ weight: 30 }] }]))[0].field).toBe('exercises[0].set_targets[0].reps')
  })
})

describe('per side', () => {
  test('reps are said for one side and stored for both', () => {
    expect(ok(make([{ exercise: SQUAT, reps: 10, reps_min: 8, side: true }]))[0]).toMatchObject({ side: true, reps: 20, repsMin: 16 })
    expect(ok(make([{ exercise: SQUAT, side: true, set_targets: [{ weight: 20, reps: 10 }, { reps: 'max' }] }]))[0].pyramid).toEqual([20, 'max'])
    expect(ok(make([{ exercise: oneArm, reps: 10 }]))[0]).toMatchObject({ side: true, reps: 20 })
  })
  test('turned on and off, the reps said stay the reps said', () => {
    const on = ok(editAt(state([squat()]), { position: 1, side: true }))[0]
    expect(on).toEqual(squat({ side: true, reps: 16 }))
    expect(ok(editAt(state([on]), { position: 1, side: false }))[0]).toEqual(squat())
    expect(ok(editAt(state([on]), { position: 1, side: null }))[0]).toEqual(squat())
  })
  test('the whole list passed back without a word about sides keeps reading both together', () => {
    const S = () => state([squat({ side: true, reps: 20 })])
    expect(ok(updateRoutine(S(), 'r1', { exercises: [{ exercise: SQUAT, reps: 24 }] }))[0].reps).toBe(24)
    expect(ok(editAt(S(), { position: 1, reps: 12 }))[0].reps).toBe(24)
    expect(ok(editAt(S(), { position: 1, reps: 24, reps_per_side: 12 }))[0].reps).toBe(24)
    expect(fail(editAt(S(), { position: 1, reps: 11, reps_per_side: 12 }))[0].field).toBe('edit_exercises[0].reps')
  })
  test('a hold is so long on each side', () => {
    const S = state()
    ok(make([{ exercise: PLANK, seconds: 30, sets: 2, side: true }], S))
    expect(buildSessionEntries(S, S.routines[0])[0].sets.map(s => [s.sec, s.side])).toEqual([[30, 'L'], [30, 'R'], [30, 'L'], [30, 'R']])
  })
})

describe('groups', () => {
  test('a circuit, with its rounds as everyone\'s sets', () => {
    const ex = ok(make([
      { exercise: CAT_COW, seconds: 30, side: true, group: { id: 'yoga', type: 'circuit', rounds: 3, rest_sec: 60, gap_sec: 10, name: 'Flow' } },
      { exercise: PLANK, seconds: 30, group: { id: 'yoga' } },
      { exercise: SQUAT },
    ]))
    const sg = ex[0].sg
    expect(sg).toMatch(/^sg-yoga-/)
    expect(sg.length).toBeLessThanOrEqual(20)
    for (const e of ex.slice(0, 2)) expect(e).toMatchObject({ sg, sets: 3, sgRest: 60, sgName: 'Flow', sgCircuit: { mode: 'circuit', rounds: 3, gap: 10 } })
    expect(ex[2].sg).toBeUndefined()
  })
  test('a superset, changed by its own id, taken apart', () => {
    const S = state([squat({ sg: 'sgA' }), { ...squat(), id: BENCH, sg: 'sgA' }, squat({ id: PLANK, reps: undefined, mode: 'time', sec: 30 })])
    const ex = ok(editAt(S, { position: 1, group: { id: 'sgA', rest_sec: 90 } }))
    expect(ex.map(e => [e.sg, e.sgRest])).toEqual([['sgA', 90], ['sgA', 90], [undefined, undefined]])
    ex.forEach(e => { if (e.sg) Object.assign(e, { sgName: 'Pair' }) })
    const off = ok(editAt(state(ex), { position: 2, group: null }))
    expect(off.map(e => [e.sg, e.sgRest, e.sgName])).toEqual([[undefined, null, null], [undefined, null, null], [undefined, undefined, undefined]])
    const apart = ok(editAt(S, { position: 2, group: null }))
    expect(apart.map(e => [e.sg, e.sgRest])).toEqual([[undefined, null], [undefined, null], [undefined, undefined]])
  })
  test('members apart, a superset of one, two answers for one group', () => {
    const g = { id: 'a', type: 'superset' }
    expect(fail(make([{ exercise: SQUAT, group: g }, { exercise: PLANK }, { exercise: BENCH, group: g }]))[0].problem).toMatch(/next to each other/)
    expect(fail(make([{ exercise: SQUAT, group: g }]))[0].problem).toMatch(/two exercises/)
    expect(fail(make([{ exercise: SQUAT, group: { ...g, rounds: 3 } }, { exercise: BENCH, group: { ...g, rounds: 4 } }]))[0].field).toBe('exercises[1].group.rounds')
  })
})

describe('the rest', () => {
  test('a range, an effort, a tempo, a rule and its step', () => {
    const [slot] = ok(make([{ exercise: SQUAT, reps: 12, reps_min: 8, target_rir: 2, tempo: '3110', policy: 'double', increment: 5 }]))
    expect(slot).toMatchObject({ reps: 12, repsMin: 8, tRir: 2, tempo: '3-1-1-0', prog: 'double', inc: 5 })
    const S = state([slot])
    const bare = ok(editAt(S, { position: 1, reps_min: null, target_rir: null, tempo: null, policy: null, increment: null }))[0]
    for (const k of ['repsMin', 'prog', 'inc']) expect(bare).not.toHaveProperty(k)
    expect(bare).toMatchObject({ tRir: null, tempo: null })
    const rpe = ok(editAt(state([slot]), { position: 1, target_rpe: 8 }))[0]
    expect(rpe).toMatchObject({ rpeMin: 8, tRir: null })
    const back = ok(editAt(state([{ ...rpe, rpeMax: 9 }]), { position: 1, target_rir: 1 }))[0]
    expect(back).toMatchObject({ tRir: 1, rpeMin: null, rpeMax: null })
    expect(slotFields(S, back)).toMatchObject({ target_rir: 1 })
    expect(slotFields(S, back)).not.toHaveProperty('target_rpe')
  })
  test('a null reads as nothing set: the same line, session, next target and shared plan', () => {
    const NULLS = Object.fromEntries(['tRir', 'rpeMin', 'rpeMax', 'warmup', 'warmupRows', 'pyramid', 'pyramidWeight', 'pyramidRest', 'setsMax', 'backoff', 'lastToFailure', 'tempo', 'incline', 'level', 'restOff', 'wAt', 'sgName', 'sgRest', 'sgCircuit'].map(k => [k, null]))
    for (const plain of [squat({ prog: 'triple' }), squat({ sg: 'a' }), { id: PLANK, sets: 3, sec: 30, mode: 'time', sg: 'a' }, { id: RUN, sets: 1, min: 20, speed: 8, mode: 'cardio' }]) {
      const read = slot => {
        const S = state([slot, { ...squat(), id: BENCH, sg: slot.sg }]), r = S.routines[0]
        return JSON.parse(JSON.stringify([exLine(slot, 'kg'), buildSessionEntries(S, r), nextPrescription(S, slot, r), slotFields(S, slot, r.ex), buildPlanBundle(S, 'x').routines], (k, v) => (v === null ? undefined : v)))
      }
      expect(read({ ...plain, ...NULLS })).toEqual(read(plain))
    }
  })
  test('a range per side: read for one side too, and either pair read goes back', () => {
    const S = state(ok(make([{ exercise: SQUAT, side: true, reps: 12, reps_min: 8, policy: 'double' }])))
    const slot = S.routines[0].ex[0], read = slotFields(S, slot)
    expect([slot.reps, slot.repsMin]).toEqual([24, 16])
    expect(read).toMatchObject({ reps_per_side: 12, reps_min: 16, reps_min_per_side: 8 })
    const { reps_per_side, reps_min, reps_min_per_side } = read
    for (const pair of [{ reps_per_side, reps_min_per_side }, { reps_per_side, reps_min }, { reps_per_side, reps_min, reps_min_per_side }, { reps: 24, reps_min, reps_per_side }, { reps_min, reps_min_per_side }, { reps_min_per_side }]) {
      expect(ok(editAt(S, { position: 1, ...pair }))[0], JSON.stringify(pair)).toEqual(slot)
      expect(ok(updateRoutine(state([slot]), 'r1', { exercises: [{ id: SQUAT, ...pair }] }))[0], JSON.stringify(pair)).toEqual(slot)
    }
    const to = fields => { const x = ok(editAt(state([slot]), { position: 1, ...fields }))[0]; return [x.reps, x.repsMin] }
    expect(to({ reps_per_side: 10, reps_min_per_side: 6 })).toEqual([20, 12])
    expect(to({ reps_min_per_side: 10 })).toEqual([24, 20])
    expect(to({ reps_min_per_side: null })).toEqual([24, undefined])
    expect(fail(editAt(state([slot]), { position: 1, reps_min_per_side: 12 }))[0].field).toBe('edit_exercises[0].reps_min_per_side')
    expect(fail(editAt(S, { position: 1, reps_min: 7, reps_min_per_side: 8 }))[0].problem).toMatch(/disagree/)
  })
  test('4 to 12 per side told 8 to 12: raised, or refused where the 8 is also the stored number, never ignored', () => {
    const slot = squat({ side: true, reps: 24, repsMin: 8 })
    const both = [fields => editAt(state([slot]), { position: 1, ...fields }), fields => updateRoutine(state([slot]), 'r1', { exercises: [{ id: SQUAT, ...fields }] })]
    for (const put of both) {
      const [p] = fail(put({ reps_per_side: 12, reps_min: 8 }))
      expect(p.field).toMatch(/reps_min$/)
      expect(p.problem).toMatch(/4 to 12 .*reps_min_per_side/)
      expect(ok(put({ reps_per_side: 12, reps_min_per_side: 8 }))[0]).toMatchObject({ reps: 24, repsMin: 16 })
      expect(ok(put({ reps_per_side: 12, reps_min: 6 }))[0]).toMatchObject({ reps: 24, repsMin: 12 })
      // Of one side it cannot be: read, both sides together, though the top moves.
      const high = f => updateRoutine(state([{ ...slot, repsMin: 16 }]), 'r1', { edit_exercises: [{ position: 1, ...f }] })
      expect(ok(high({ reps_per_side: 14, reps_min: 16 }))[0]).toMatchObject({ reps: 28, repsMin: 16 })
      expect(ok(put(slotFields(state(), slot)))[0]).toEqual(slot)
      expect(ok(put({ reps: 24, reps_per_side: 12, reps_min: 8 }))[0]).toEqual(slot)
    }
  })
  test('a step in seconds or an own warm-up, sent again on a hold that was done in reps', () => {
    const hold = squat({ reps: undefined, mode: 'time', sec: 30, inc: 2.5, warmup: 'auto' })
    expect(ok(editAt(state([hold]), { position: 1, warmup_sets: 'auto', increment: 2.5 }))[0]).toEqual(hold)
    const own = { ...hold, warmup: 'own', warmupRows: [{ wp: 40, r: 10, w: 40, u: 'kg' }] }
    expect(ok(editAt(state([own]), { position: 1, warmup_sets: [{ weight: 40, reps: 10 }] }))[0]).toEqual(own)
    expect(fail(editAt(state([own]), { position: 1, warmup_sets: 'auto' }))[0].field).toBe('edit_exercises[0].warmup_sets')
    expect(fail(editAt(state([own]), { position: 1, warmup_sets: [{ weight: 50, reps: 10 }] }))[0].field).toBe('edit_exercises[0].warmup_sets')
  })
  // A server from before these fields puts back a key that is missing, never one that is null.
  test('whatever a write takes off is said with null, where the slot had it', () => {
    const gone = (slot, fields) => { const S = state([squat(slot)]), out = ok(editAt(S, { position: 1, ...fields }))[0]; return Object.keys(out).filter(k => out[k] === null).sort() }
    expect(gone({}, { target_rpe: 8, warmup_sets: 2, tempo: null, set_targets: null })).toEqual([])
    expect(gone({ warmup: 'own', warmupRows: [{ wp: 40, r: 10 }] }, { warmup_sets: 2 })).toEqual(['warmup', 'warmupRows'])
    expect(gone({ warmup: 'own', warmupRows: [{ wp: 40, r: 10 }] }, { warmup_sets: 'auto' })).toEqual(['warmupRows'])
    expect(gone({ pyramid: [10, 8], pyramidWeight: [50, 60], pyramidRest: [60, 0] }, { set_targets: null })).toEqual(['pyramid', 'pyramidRest', 'pyramidWeight'])
    expect(gone({ pyramid: [10, 8], pyramidWeight: [50, 60] }, { set_targets: [{ reps: 5 }] })).toEqual(['pyramidWeight'])
    expect(gone({ setsMax: 5, backoff: true, lastToFailure: true, repsMin: 5 }, { set_targets: [{ reps: 5 }] })).toEqual(['backoff', 'lastToFailure', 'setsMax'])
    expect(gone({ restOff: true }, { rest_sec: 90 })).toEqual(['restOff'])
  })
  test('cardio in the profile\'s speed unit', () => {
    expect(ok(make([{ exercise: RUN, minutes: 25, speed: 9.5, incline: 2, level: 4 }]))[0]).toMatchObject({ min: 25, speed: 9.5, incline: 2, level: 4 })
    expect(ok(make([{ exercise: RUN, speed: 6 }], state([], { unit: 'lb' })))[0].speed).toBe(9.66)
    const S = state([{ id: RUN, sets: 1, min: 20, speed: 8, incline: 3 }])
    expect(ok(editAt(S, { position: 1, incline: null }))[0]).toEqual({ id: RUN, sets: 1, min: 20, speed: 8, incline: null })
  })
  test('a field for the other kind of exercise is refused, not swallowed', () => {
    expect(fail(make([{ exercise: SQUAT, minutes: 5 }]))[0].field).toBe('exercises[0].minutes')
    expect(fail(make([{ exercise: RUN, tempo: '3110' }]))[0].field).toBe('exercises[0].tempo')
    expect(fail(make([{ exercise: PLANK, seconds: 30, reps_min: 5 }]))[0].field).toBe('exercises[0].reps_min')
    expect(fail(make([{ exercise: SQUAT, policy: 'time' }]))[0].field).toBe('exercises[0].policy')
    expect(fail(make([{ exercise: SQUAT, reps: 8, reps_min: 8 }]))[0].field).toBe('exercises[0].reps_min')
    expect(fail(make([{ exercise: SQUAT, target_rir: 2, target_rpe: 8 }]))[0].field).toBe('exercises[0].target_rir')
  })
})

describe('edit_exercises', () => {
  const twice = () => state([squat(), squat({ sets: 1, reps: 20, weight: 60 }), { id: BENCH, sets: 3, reps: 5, weight: 80, mode: 'reps' }])
  test('only the one named changes, the others are the same byte for byte', () => {
    const S = twice(), before = JSON.stringify(S.routines[0].ex)
    const ex = ok(editAt(S, { exercise: BENCH, note: 'slow' }))
    expect(ex[2]).toEqual({ id: BENCH, sets: 3, reps: 5, weight: 80, mode: 'reps', note: 'slow' })
    expect(JSON.stringify(ex.slice(0, 2))).toBe(JSON.stringify(JSON.parse(before).slice(0, 2)))
    expect(ex.map(e => e.wAt)).toEqual([undefined, undefined, undefined])
  })
  test('the same exercise twice needs the position', () => {
    const S = twice(), before = JSON.stringify(S)
    const [p] = fail(editAt(S, { exercise: SQUAT, sets: 5 }))
    expect(p.candidates.map(c => c.position)).toEqual([1, 2])
    expect(JSON.stringify(S)).toBe(before)
    expect(ok(editAt(S, { position: 2, sets: 5 }))[1].sets).toBe(5)
    expect(fail(editAt(twice(), { position: 3, exercise: SQUAT, sets: 5 }))[0].field).toBe('edit_exercises[0].position')
    expect(fail(editAt(twice(), { position: 9, sets: 5 }))[0].field).toBe('edit_exercises[0].position')
    expect(fail(editAt(twice(), { sets: 5 }))[0].problem).toMatch(/which exercise/)
    expect(fail(updateRoutine(twice(), 'r1', { exercises: [{ exercise: SQUAT }], edit_exercises: [{ position: 1 }] }))[0].field).toBe('edit_exercises')
  })
})

test('what is read back can be passed back and changes nothing', () => {
  const S = state()
  const c = { id: 'c', type: 'circuit' }
  ok(createRoutine(S, { name: 'All', exercises: [
    { exercise: SQUAT, sets: 4, reps: 12, reps_min: 8, side: true, weight: 40, target_rpe: 8, tempo: '3-1-X-0', policy: 'double', increment: 1.25, warmup_sets: [{ weight: 20, reps: 8 }, { percent: 60, reps: 4 }], rest_sec: 90, note: 'knees out' },
    { exercise: BENCH, side: true, set_targets: [{ weight: 30, reps: 10, rest_sec: 60 }, { weight: 50, reps: 'max' }], warmup_sets: 0 },
    { exercise: PLANK, seconds: 40, side: true, target_rir: 1, group: { ...c, rounds: 3, rest_sec: 45, name: 'Core' }, warmup_sets: 1 },
    { exercise: CAT_COW, reps: 8, group: { id: 'c' } },
    { exercise: RUN, minutes: 12, speed: 7.7, incline: 1.5, level: 3 },
  ] }, { id: 'r1' }))
  const before = JSON.parse(JSON.stringify(S.routines[0]))
  const read = before.ex.map((s, i) => ({ position: i + 1, exercise: s.id, sets: s.sets, reps: s.mode === 'reps' ? s.reps : undefined, weight: s.weight, rest_sec: s.restSec, note: s.note, policy_override: s.prog || null, ...slotFields(S, s, before.ex) }))
  expect(ok(editAt(S, read))).toEqual(before.ex)
  expect(ok(updateRoutine(S, 'r1', { exercises: read }))).toEqual(before.ex)
})

test('cardio read back with the rule it is under changes nothing; off is taken everywhere', () => {
  const run = { id: RUN, sets: 1, min: 20, speed: 8, incline: 3 }
  for (const said of [{ policy: 'off' }, { policy: 'off', policy_override: null }, { policy: null }]) {
    const S = state([run])
    const read = { position: 1, exercise: RUN, sets: 1, ...said, ...slotFields(S, run, [run]) }
    expect(ok(editAt(S, read))).toEqual([run])
    expect(ok(updateRoutine(S, 'r1', { exercises: [read] }))).toEqual([run])
  }
  expect(ok(make([{ exercise: RUN, minutes: 20, policy: 'off' }]))[0]).not.toHaveProperty('prog')
  expect(fail(make([{ exercise: RUN, policy: 'linear' }]))[0].field).toBe('exercises[0].policy')
  expect(ok(make([{ exercise: SQUAT, policy: 'off' }, { exercise: PLANK, seconds: 30, policy: 'off' }, { exercise: BENCH, set_targets: [{ reps: 5 }], policy: 'off' }])).map(e => e.prog)).toEqual(['off', 'off', 'off'])
  const sled = { id: SQUAT, sets: 3, mode: 'distance', m: 20, weight: 0 }
  expect(ok(editAt(state([sled]), { position: 1, policy: 'off' }))).toEqual([sled])
})
