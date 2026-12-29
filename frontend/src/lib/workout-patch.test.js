import { describe, expect, it } from 'vitest'
import { patchWorkout, removeWorkout, putWorkoutBack } from './workout-patch.js'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'
import { withIds } from './session-ids.js'
import { mergeStates, stampChange } from './sync-merge.js'
import { stampPut } from '../../../api/sync-stamps.js'
import { bestWeightFor, lastEntryFor, workoutVolume } from './history.js'
import { nextPrescription } from './progression.js'
import { best1RM } from './onerm.js'
import { muscleBalanceWindow, loadOfWorkouts } from './muscles.js'
import { EXIDX } from './exercises.js'
import { makeSideSet } from './workout-model.js'
import { convertStateUnit } from './units.js'

const V2 = '2265', PLATED = '2664', BENCH = '0025'   // two seated rows that are easy to mix up
const clone = v => JSON.parse(JSON.stringify(v))
const at = (d, t = '18:00') => new Date(d + 'T' + t + ':00').getTime()
const NOW = at('2026-12-20', '12:00')
const rows = (...xs) => xs.map(([w, r]) => ({ w, r, done: true }))
const entry = (id, ...xs) => ({ id, sets: rows(...xs), topW: Math.max(...xs.map(x => x[0])), target: { id, mode: 'reps', sets: 3, reps: 8, weight: xs[0][0] } })
const workout = (id, d, entries, extra = {}) => {
  const w = { id, d, start: at(d), end: at(d, '19:00'), routineIds: [], routineId: null, name: 'Pull', bw: 80, entries, prs: [], ...extra }
  return { ...w, vol: workoutVolume(w) }
}
const profile = (extra = {}) => ({
  _ts: at('2026-12-18', '19:00'), unit: 'kg', routines: [], customEx: [], bodyweight: [], measurements: [], active: null,
  workouts: [
    workout('w1', '2026-12-10', [entry(V2, [50, 8], [50, 8], [50, 8])], { prs: [V2] }),
    workout('w2', '2026-12-12', [entry(PLATED, [45, 8], [45, 8], [45, 8])], { prs: [PLATED] }),
    workout('w3', '2026-12-18', [entry(BENCH, [60, 8]), entry(V2, [55, 5], [55, 8], [55, 4])], { prs: [V2, BENCH] }),
  ],
  exWeights: { [V2]: { w: 55, d: '2026-12-18' }, [PLATED]: { w: 45, d: '2026-12-12' }, [BENCH]: { w: 60, d: '2026-12-18' } },
  ...extra,
})
const fix = (S, id, patch, ctx) => {
  const res = patchWorkout(S, id, patch, { now: NOW, ...ctx })
  expect(res.problems).toBeUndefined()
  return res
}
const REPLACE = { operations: [{ op: 'exercise_replace', eid: 'e~1', exercise: PLATED }] }

describe('an exercise logged under the wrong name', () => {
  it('moves its sets to the right one, and everything read from the history follows', () => {
    const S = profile()
    const { workout: w, changes } = fix(S, 'w3', REPLACE)
    expect(w.entries[1]).toMatchObject({ id: PLATED, eid: 'e~1' })
    expect(w.entries[1].sets.map(s => [s.w, s.r])).toEqual([[55, 5], [55, 8], [55, 4]])
    expect(w._ts).toBe(NOW)
    // The kept weight goes with the sets; the exercise nobody did that day is back at its own best.
    expect(S.exWeights[V2]).toEqual({ w: 50, d: '2026-12-10' })
    expect(S.exWeights[PLATED]).toEqual({ w: 55, d: '2026-12-18' })
    expect(S.exWeights[BENCH]).toEqual({ w: 60, d: '2026-12-18' })
    expect(w.prs.sort()).toEqual([BENCH, PLATED].sort())
    expect(bestWeightFor(S, V2)).toBe(50)
    expect(bestWeightFor(S, PLATED)).toBe(55)
    expect(best1RM(S, V2).w).toBe(50)
    expect(best1RM(S, PLATED).w).toBe(55)
    expect(lastEntryFor(S, V2).sets[0].w).toBe(50)
    expect(lastEntryFor(S, PLATED).sets[0].w).toBe(55)
    expect(changes[0]).toMatchObject({ what: 'exercise', before: { id: V2 }, after: { id: PLATED } })
    expect(changes.filter(c => /kept weight/.test(c.what)).map(c => [c.before, c.after])).toEqual([[55, 50], [45, 55]])
    expect(changes.find(c => c.what === 'records')).toBeTruthy()
  })
  it('gives both exercises the next weight they would have had with the right one logged', () => {
    const S = profile(), right = profile()
    right.workouts[2].entries[1] = entry(PLATED, [55, 5], [55, 8], [55, 4])
    right.exWeights = { ...right.exWeights, [V2]: { w: 50, d: '2026-12-10' }, [PLATED]: { w: 55, d: '2026-12-18' } }
    const next = (P, id) => nextPrescription(P, { id, mode: 'reps', sets: 3, reps: 8, weight: 40 })
    const before = next(S, V2)
    fix(S, 'w3', REPLACE)
    for (const id of [V2, PLATED]) expect(next(S, id)).toEqual(next(right, id))
    expect(next(S, V2)).not.toEqual(before)
  })
  it('moves the sets to the other muscles', () => {
    const S = profile()
    const groups = P => loadOfWorkouts(muscleBalanceWindow(P.workouts, 30, NOW, '2026-12-20'))
    const before = groups(S)
    fix(S, 'w3', { operations: [{ op: 'exercise_replace', eid: 'e~1', exercise: BENCH }] })
    const right = profile()
    right.workouts[2].entries[1] = entry(BENCH, [55, 5], [55, 8], [55, 4])
    expect(groups(S)).toEqual(groups(right))
    expect(groups(S)).not.toEqual(before)
  })
})

describe('sets put right', () => {
  it('a record made by a typo goes, with the weight it left', () => {
    const S = profile()
    S.workouts[2].entries[1].sets[1].w = 550
    S.workouts[2].entries[1].topW = 550
    S.exWeights[V2].w = 550
    const { workout: w } = fix(S, 'w3', { operations: [{ op: 'set_update', eid: 'e~1', sid: 's~1.1', weight: 45 }, { op: 'set_update', eid: 'e~1', sid: 's~1.0', weight: 45 }, { op: 'set_update', eid: 'e~1', sid: 's~1.2', weight: 45 }] })
    expect(w.prs).toEqual([BENCH])
    expect(w.entries[1].topW).toBe(45)
    expect(w.vol).toBe(workoutVolume(w))
    expect(S.exWeights[V2]).toEqual({ w: 50, d: '2026-12-10' })
    expect(best1RM(S, V2).w).toBe(50)
  })
  it('a set that was heavier moves the kept weight that came from it, and no other', () => {
    const S = profile()
    fix(S, 'w3', { operations: [{ op: 'set_update', eid: 'e~1', sid: 's~1.0', weight: 57.5 }] })
    expect(S.exWeights[V2]).toEqual({ w: 57.5, d: '2026-12-18' })
    const T = profile({ exWeights: { [V2]: { w: 70, d: '2026-12-19' } } })
    fix(T, 'w3', { operations: [{ op: 'set_update', eid: 'e~1', sid: 's~1.0', weight: 57.5 }] })
    expect(T.exWeights[V2]).toEqual({ w: 70, d: '2026-12-19' })
  })
  it('of the same exercise done twice, only the one named changes', () => {
    const S = profile()
    S.workouts[2].entries.push(entry(V2, [40, 12]))
    fix(S, 'w3', { operations: [{ op: 'exercise_replace', eid: 'e~2', exercise: PLATED }] })
    const w = S.workouts[2]
    expect(w.entries.map(e => [e.eid, e.id])).toEqual([['e~0', BENCH], ['e~1', V2], ['e~2', PLATED]])
    expect(w.entries[1].sets.map(s => s.w)).toEqual([55, 55, 55])
    // The kept weight is the other one's, and stays with it.
    expect(S.exWeights[V2].w).toBe(55)
    expect(S.exWeights[PLATED].w).toBe(45)
  })
  it('an id read before the first edit still names the same row after it', () => {
    const S = profile()
    const sid = withIds(S.workouts[2]).entries[1].sets[2].sid
    fix(S, 'w3', { operations: [{ op: 'set_remove', eid: 'e~1', sid: 's~1.0' }] })
    fix(S, 'w3', { operations: [{ op: 'set_update', eid: 'e~1', sid, reps: 6 }] })
    expect(S.workouts[2].entries[1].sets.map(s => [s.w, s.r])).toEqual([[55, 8], [55, 6]])
  })
  it('per-side, drop, rest-pause, timed and cardio sets come through an edit beside them', () => {
    const plank = Object.values(EXIDX).find(e => e.hd).id, run = Object.values(EXIDX).find(e => /treadmill/.test(e.n) && e.bp === 'cardio').id
    const S = profile()
    const side = makeSideSet({ w: 20, r: 16, done: true })
    side.sides.L.done = side.sides.R.done = true
    const others = [
      { id: '0294', sets: [side], topW: 20, target: { id: '0294', mode: 'reps', side: true } },
      { id: '0027', sets: [{ w: 60, r: 8, done: true, type: 'dropset', drops: [{ w: 40, r: 6 }] }, { w: 60, r: 12, done: true, type: 'restpause', clusters: [{ r: 3, rest: 15 }] }], topW: 60, target: { id: '0027', mode: 'reps' } },
      { id: plank, sets: [{ sec: 60, w: 0, done: true }], topW: null, target: { id: plank, mode: 'time' } },
      { id: run, sets: [{ min: 20, speed: 6, km: 2, incline: 3, done: true }], topW: null, target: { id: run, mode: 'cardio' } },
    ]
    S.workouts[2].entries.push(...clone(others))
    fix(S, 'w3', { operations: [{ op: 'set_update', eid: 'e~1', sid: 's~1.0', reps: 6 }] })
    const strip = e => { const { eid: _e, ...rest } = clone(e); rest.sets.forEach(s => { delete s.sid }); return rest }
    expect(S.workouts[2].entries.slice(2).map(strip)).toEqual(others)
  })
  it('says every problem of a call at once and changes nothing', () => {
    const S = profile(), was = clone(S)
    const { problems } = patchWorkout(S, 'w3', { date: '2027-01-01', bodyweight: -1, gym: 'Nowhere', nmae: 'x', operations: [{ op: 'set_update', eid: 'e~9', sid: 's', reps: 1 }, { op: 'set_update', eid: 'e~1', sid: 's~1.0', reps: -4 }] }, { now: NOW })
    expect(problems.map(p => p.field)).toEqual(['nmae', 'date', 'bodyweight', 'gym', 'operations[0].eid', 'operations[1].reps'])
    for (const p of problems) expect(p).toMatchObject({ code: expect.any(String), problem: expect.any(String) })
    expect(S).toEqual(was)
    expect(patchWorkout(S, 'nope', { name: 'x' }).problems[0].code).toBe('not-found')
    expect(patchWorkout(S, 'w3', {}).problems[0].code).toBe('invalid')
  })
  it('refuses to untick the last set of an exercise, which would drop it from the history', () => {
    const S = profile(), was = clone(S)
    expect(patchWorkout(S, 'w3', { operations: [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', done: false }] }, { now: NOW }).problems).toEqual([expect.objectContaining({ code: 'empty', eid: 'e~0' })])
    expect(S).toEqual(was)
  })
})

describe('the workout itself', () => {
  const gyms = { equipProfiles: [{ id: 'g1', name: 'Home' }, { id: 'g2', name: 'Big gym' }] }
  it('name, note, body weight and gym are set, and null clears them', () => {
    const S = profile(gyms)
    const { changes } = fix(S, 'w3', { name: ' Back ', note: 'knee', bodyweight: 180, gym: 'big GYM' }, { unit: 'lb' })
    expect(S.workouts[2]).toMatchObject({ name: 'Back', note: 'knee', bw: 81.6, gym: { id: 'g2', name: 'Big gym' }, _ts: NOW })
    expect(changes).toEqual([
      { what: 'name', before: 'Pull', after: 'Back' }, { what: 'note', before: null, after: 'knee' },
      { what: 'bodyweight', before: 176.4, after: 179.9 }, { what: 'gym', before: null, after: 'Big gym' },
    ])
    fix(S, 'w3', { name: null, note: null, bodyweight: null, gym: null })
    const w = S.workouts[2]
    expect(w.name).toBe('Workout')
    for (const k of ['note', 'bw', 'gym']) expect(w).not.toHaveProperty(k)
    expect(patchWorkout(S, 'w3', { gym: 'x' }).problems[0]).toMatchObject({ code: 'not-found', candidates: [{ id: 'g1', name: 'Home' }, { id: 'g2', name: 'Big gym' }] })
  })
  it('a note alone gives the sets no ids and leaves them byte for byte', () => {
    const S = profile(), entries = JSON.stringify(S.workouts[2].entries)
    fix(S, 'w3', { note: 'slept badly' })
    expect(JSON.stringify(S.workouts[2].entries)).toBe(entries)
  })
  it('a call that changes nothing leaves the record and its stamp alone', () => {
    const S = profile(), was = JSON.stringify(S)
    for (const patch of [
      { name: 'Pull', note: null, bodyweight: 80, date: '2026-12-18', start: '18:00', duration_min: 60 },
      { operations: [{ op: 'set_update', eid: 'e~1', sid: 's~1.0', weight: 55 }] },
      { operations: [{ op: 'set_update', eid: 'e~1', sid: 's~1.0', weight: 60 }, { op: 'set_update', eid: 'e~1', sid: 's~1.0', weight: 55 }] },
      { operations: [{ op: 'exercise_replace', eid: 'e~1', exercise: V2 }] },
    ]) expect(fix(S, 'w3', patch).changes).toEqual([])
    expect(JSON.stringify(S)).toBe(was)
  })
  it('moves to another day, in order, with its length, and the records are read again', () => {
    const S = profile()
    const { changes } = fix(S, 'w3', { date: '2026-12-08' })
    expect(S.workouts.map(w => w.id)).toEqual(['w3', 'w1', 'w2'])
    expect(S.workouts[0]).toMatchObject({ d: '2026-12-08', start: at('2026-12-08'), end: at('2026-12-08', '19:00') })
    // 55 came before the 50 now.
    expect(S.workouts[1].prs).toEqual([])
    expect(changes).toContainEqual({ what: 'date', before: '2026-12-18', after: '2026-12-08' })
    expect(changes).toContainEqual({ what: 'records of 2026-12-10', before: [EXIDX[V2].n], after: [] })
  })
  it('start and length together, and never past now', () => {
    const S = profile()
    fix(S, 'w3', { start: '07:30', duration_min: 45 })
    expect(S.workouts[2]).toMatchObject({ start: at('2026-12-18', '07:30'), end: at('2026-12-18', '08:15') })
    expect(patchWorkout(S, 'w3', { date: '2026-12-20', start: '11:30' }, { now: NOW }).problems[0]).toMatchObject({ code: 'invalid', field: 'start' })
    expect(patchWorkout(S, 'w3', { duration_min: 5000 }, { now: NOW }).problems[0]).toMatchObject({ field: 'duration_min' })
    for (const date of ['2026-02-30', '18.12.2026', null]) expect(patchWorkout(S, 'w3', { date }, { now: NOW }).problems[0].field).toBe('date')
  })
  it('reads the clock in the zone of the person when one is given', () => {
    const S = profile()
    S.workouts[2].start = Date.UTC(2026, 11, 18, 14); S.workouts[2].end = Date.UTC(2026, 11, 18, 15)   // 19:00 there
    fix(S, 'w3', { start: '20:00' }, { tz: 'Asia/Almaty' })
    expect(S.workouts[2].start).toBe(Date.UTC(2026, 11, 18, 15))
    fix(S, 'w3', { date: '2026-12-17' }, { tz: 'Asia/Almaty' })
    expect(S.workouts[2]).toMatchObject({ d: '2026-12-17', start: Date.UTC(2026, 11, 17, 15), end: Date.UTC(2026, 11, 17, 16) })
  })
  it('a workout from before ids is found by its day and start, and keeps that as its id', () => {
    const S = profile()
    delete S.workouts[1].id
    const key = `2026-12-12|${at('2026-12-12')}`
    fix(S, key, { duration_min: 90, date: '2026-12-13', operations: [{ op: 'set_update', eid: 'e~0', sid: 's~0.0', reps: 9 }] })
    expect(S.workouts[1]).toMatchObject({ id: key, d: '2026-12-13', end: at('2026-12-13', '19:30') })
    expect(S.workouts).toHaveLength(3)
    expect(S.workouts[1].entries[0].sets[0].r).toBe(9)
  })
})

// The document the way the server stores a write from the MCP server, and a phone that was away.
const T = NOW + 1000
const stored = (cur, next) => { const doc = clone(next); stampPut(cur, doc, { overRead: true, stamped: false, now: T }); return doc }

describe('two devices', () => {
  const phoneWith = (base, mut) => { const p = clone(base); mut(p); p._ts = stampChange(base, p, T + 5000); return p }
  it('a phone with an older copy and a newer change does not bring the old sets or weight back', () => {
    const base = profile(), S = clone(base)
    fix(S, 'w3', REPLACE)
    const server = stored(base, S)
    const phone = phoneWith(base, p => { p.bodyweight.push({ d: '2026-12-20', w: 80 }) })
    for (const m of [mergeStates(phone, server), mergeStates(server, phone)]) {
      expect(m.workouts).toHaveLength(3)
      expect(m.workouts[2].entries[1]).toMatchObject({ id: PLATED, eid: 'e~1' })
      expect(m.exWeights[V2].w).toBe(50)
      expect(m.exWeights[PLATED].w).toBe(55)
      expect(m.bodyweight).toHaveLength(1)
    }
  })
  it('a note written on the phone meanwhile is kept beside the corrected sets', () => {
    const base = profile(), S = clone(base)
    fix(S, 'w3', REPLACE)
    const server = stored(base, S)
    const phone = phoneWith(base, p => { p.workouts[2] = { ...p.workouts[2], note: 'good one', _ts: T + 5000 } })
    const m = mergeStates(phone, server)
    expect(m.workouts[2].note).toBe('good one')
    expect(m.workouts[2].entries[1].id).toBe(PLATED)
  })
  it('a deleted workout stays deleted, and one put back stays', () => {
    const base = profile(), S = clone(base)
    const { workout: w, exWeights } = removeWorkout(S, 'w3', { now: NOW })
    const server = stored(base, S)
    const phone = phoneWith(base, p => { p.bodyweight.push({ d: '2026-12-20', w: 80 }) })
    const m = mergeStates(phone, server)
    expect(m.workouts.map(x => x.id)).toEqual(['w1', 'w2'])
    expect(m.exWeights[V2].w).toBe(50)
    const S2 = clone(server)
    putWorkoutBack(S2, w, { exWeights, now: NOW })
    const doc = clone(S2)
    stampPut(server, doc, { overRead: true, stamped: false, now: T + 9000 })
    for (const x of [mergeStates(m, doc), mergeStates(doc, m)]) {
      expect(x.workouts.map(y => y.id)).toEqual(['w1', 'w2', 'w3'])
      expect(x.exWeights[V2].w).toBe(55)
    }
  })
})

describe('delete and put back', () => {
  it('takes the kept weights it set with it, and gives everything back as it was', () => {
    const S = profile(), was = clone(S)
    const gone = removeWorkout(S, 'w3', { now: NOW })
    expect(gone.workout).toEqual(was.workouts[2])
    expect(S.workouts.map(w => w.id)).toEqual(['w1', 'w2'])
    expect(S.exWeights).toEqual({ [V2]: { w: 50, d: '2026-12-10' }, [PLATED]: { w: 45, d: '2026-12-12' } })
    expect(gone.exWeights).toEqual({ [V2]: { w: 55, d: '2026-12-18' }, [BENCH]: { w: 60, d: '2026-12-18' } })
    expect(best1RM(S, V2).w).toBe(50)
    const back = putWorkoutBack(S, gone.workout, { exWeights: gone.exWeights, now: NOW })
    expect(back.workout).toEqual(was.workouts[2])
    expect(S.workouts).toEqual(was.workouts)
    expect(S.exWeights).toEqual(was.exWeights)
    // Twice is once.
    putWorkoutBack(S, gone.workout, { now: NOW })
    expect(S.workouts).toHaveLength(3)
    expect(removeWorkout(S, 'x').problems[0].code).toBe('not-found')
  })
  it('comes back in the unit the profile has by then, kept weights too', () => {
    const LB = v => Math.round(v * 2.20462 * 2) / 2
    for (const given of [true, false]) {
      const S = profile(), gone = removeWorkout(S, 'w3', { now: NOW })
      const lb = convertStateUnit(S, 'lb')
      lb.unitSet = { at: NOW, convert: true }
      const { workout: w } = putWorkoutBack(lb, gone.workout, { ...(given ? { exWeights: gone.exWeights } : {}), unit: 'kg', now: NOW })
      expect(w.entries[1].sets.map(s => s.w)).toEqual([LB(55), LB(55), LB(55)])
      expect(w.entries[1].topW).toBe(LB(55))
      expect(w.vol).toBe(workoutVolume(w))
      expect(w.bw).toBeCloseTo(176.4, 1)
      expect(lb.exWeights[V2]).toEqual({ w: LB(55), d: '2026-12-18' })
      expect(gone.workout.entries[1].sets[0].w).toBe(55)
    }
  })
  it('keeps its numbers where the switch of the unit kept them, or the unit is the same', () => {
    const S = profile(), gone = removeWorkout(S, 'w3', { now: NOW })
    const relabelled = { ...clone(S), unit: 'lb', unitSet: { at: NOW, convert: false } }
    for (const T of [S, relabelled]) {
      expect(putWorkoutBack(T, gone.workout, { exWeights: gone.exWeights, unit: 'kg', now: NOW }).workout.entries[1].sets[0].w).toBe(55)
      expect(T.exWeights[V2].w).toBe(55)
    }
  })
  // A session whose records changed says when, for the other devices.
  const unstamped = ({ _ts, ...w }) => w
  // 200 was a typo: the 100 after it is the first real record.
  const typo = () => profile({
    workouts: [
      workout('a', '2026-12-10', [entry(BENCH, [90, 5])], { prs: [BENCH] }),
      workout('b', '2026-12-12', [entry(BENCH, [200, 5]), entry(V2, [50, 8])], { prs: [BENCH, V2] }),
      workout('c', '2026-12-14', [entry(V2, [55, 8]), entry(BENCH, [100, 5]), entry(PLATED, [40, 8])], { prs: [PLATED, V2] }),
      workout('d', '2026-12-16', [entry(BENCH, [95, 5])]),
      workout('e', '2026-12-18', [entry(BENCH, [105, 5])]),
    ],
    exWeights: { [BENCH]: { w: 200, d: '2026-12-12' }, [V2]: { w: 55, d: '2026-12-14' } },
  })
  describe('a correction acts as the delete does', () => {
    const sets = (_id, eid, w) => ({ operations: [{ op: 'set_update', eid, sid: `s~${eid.slice(2)}.0`, weight: w }] })
    const prs = S => S.workouts.map(w => [w.id, [...w.prs].sort()])
    const holders = (S, ex) => S.workouts.filter(w => w.prs.includes(ex)).map(w => w.id)
    // The same edit made in the app's editor, by the store's own functions.
    const editor = (S, id, mut) => { editCompletedSession(S, id); mut(S.active); saveWorkoutEdit(S, NOW); return S }
    it('200 put right to 20: the 100 after it gets the record, from the tool and from the editor', () => {
      const S = typo(), was = clone(S), app = editor(typo(), 'b', A => { A.entries[0].sets[0].w = 20 })
      const { changes } = fix(S, 'b', sets('b', 'e~0', 20))
      expect(prs(S)).toEqual([['a', [BENCH]], ['b', [V2]], ['c', [BENCH, V2, PLATED].sort()], ['d', []], ['e', [BENCH]]])
      expect(app.workouts).toEqual(S.workouts)
      expect(app.exWeights).toEqual(S.exWeights)
      expect(S.exWeights[BENCH]).toEqual({ w: 105, d: '2026-12-18' })
      // Stamped where the records changed, untouched elsewhere.
      expect(S.workouts.map(w => w._ts)).toEqual([undefined, NOW, NOW, undefined, NOW])
      expect(S.workouts[3]).toEqual(was.workouts[3])
      expect(changes.filter(c => /^records of/.test(c.what)).map(c => c.what)).toEqual(['records of 2026-12-14', 'records of 2026-12-18'])
    })
    it('an exercise replaced: its record goes to who leads now, and the other one is read again', () => {
      const S = typo()
      S.workouts[3].entries.push(entry(PLATED, [70, 5]))
      S.workouts[3].prs = [PLATED]
      fix(S, 'b', { operations: [{ op: 'exercise_replace', eid: 'e~0', exercise: PLATED }] })
      expect(holders(S, BENCH)).toEqual(['a', 'c', 'e'])
      // 200 there now stands in front of the 40 and the 70.
      expect(holders(S, PLATED)).toEqual(['b'])
      expect(holders(S, V2)).toEqual(['b', 'c'])
      fix(S, 'b', { operations: [{ op: 'exercise_replace', eid: 'e~0', exercise: BENCH }] })
      expect(prs(S)).toEqual([['a', [BENCH]], ['b', [BENCH, V2].sort()], ['c', [V2, PLATED].sort()], ['d', [PLATED]], ['e', []]])
    })
    it('up: the edited session takes the record, the later ones it beats lose theirs, nobody else gains', () => {
      const S = typo()
      fix(S, 'b', sets('b', 'e~0', 20))
      fix(S, 'd', sets('d', 'e~0', 110))
      expect(holders(S, BENCH)).toEqual(['a', 'c', 'd'])
    })
    it('there and back gives the records they had', () => {
      for (const [id, eid, over, back] of [['b', 'e~0', 20, 200], ['b', 'e~1', 70, 50], ['a', 'e~0', 300, 90], ['c', 'e~1', 250, 100], ['d', 'e~0', 220, 95], ['e', 'e~0', 80, 105]]) {
        const S = typo(), was = prs(S)
        fix(S, id, sets(id, eid, over))
        fix(S, id, sets(id, eid, back))
        expect([id, over, prs(S)]).toEqual([id, over, was])
      }
    })
    it('on an assistance machine the record is the least help', () => {
      const DIP = '0017'
      const S = profile({ exWeights: { [DIP]: { w: 5, d: '2026-12-12' } }, workouts: [
        workout('a', '2026-12-10', [entry(DIP, [40, 5])], { prs: [DIP] }), workout('b', '2026-12-12', [entry(DIP, [5, 5])], { prs: [DIP] }),
        workout('c', '2026-12-14', [entry(DIP, [30, 5])]), workout('d', '2026-12-16', [entry(DIP, [35, 5])]),
      ] })
      fix(S, 'b', sets('b', 'e~0', 50))
      expect(holders(S, DIP)).toEqual(['a', 'c'])
      expect(S.exWeights[DIP].w).toBe(30)
      fix(S, 'b', sets('b', 'e~0', 5))
      expect(holders(S, DIP)).toEqual(['a', 'b'])
    })
    it('imported history, filed without records, gets none', () => {
      const S = typo()
      for (const w of S.workouts) w.prs = []
      fix(S, 'b', sets('b', 'e~0', 20))
      expect(S.workouts.flatMap(w => w.prs)).toEqual([])
    })
    it('holds on a device with an older copy and a newer change', () => {
      const base = typo(), mcp = clone(base), app = editor(clone(base), 'b', A => { A.entries[0].sets[0].w = 20 })
      app._ts = stampChange(base, app, NOW)
      fix(mcp, 'b', sets('b', 'e~0', 20))
      const phone = clone(base)
      phone.bodyweight.push({ d: '2026-12-20', w: 80 })
      phone._ts = stampChange(base, phone, NOW + 5000)
      for (const server of [app, stored(base, mcp)]) for (const m of [mergeStates(phone, server), mergeStates(server, phone)]) {
        expect(holders(m, BENCH)).toEqual(['a', 'c', 'e'])
        expect(m.workouts[1].entries[0].sets[0].w).toBe(20)
        expect(m.exWeights[BENCH].w).toBe(105)
        expect(m.bodyweight).toHaveLength(1)
      }
    })
  })

  it('hands the records it stood in front of to the sessions that lead now', () => {
    const S = typo()
    removeWorkout(S, 'b', { now: NOW })
    expect(S.workouts.map(w => [w.id, w.prs])).toEqual([['a', [BENCH]], ['c', [PLATED, V2, BENCH]], ['d', []], ['e', [BENCH]]])
    expect(S.exWeights[BENCH]).toEqual({ w: 105, d: '2026-12-18' })
  })
  it('put back, records, kept weights and order are what they were, whichever workout it was', () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      const S = typo(), was = clone(S)
      // Badges no rebuild would give (another meaning of a dumbbell weight, an older build) are not
      // this delete's to judge.
      S.workouts[3].prs = was.workouts[3].prs = id === 'd' ? [] : [BENCH]
      const gone = removeWorkout(S, id, { now: NOW })
      putWorkoutBack(S, clone(gone.workout), { exWeights: clone(gone.exWeights), now: NOW })
      expect(S.workouts.map(unstamped)).toEqual(was.workouts)
      expect(S.exWeights).toEqual(was.exWeights)
    }
  })
  it('two sessions of one day, and the same weight twice, go and come back the same', () => {
    const S = profile({
      workouts: [
        workout('am', '2026-12-10', [entry(BENCH, [80, 5])], { prs: [BENCH], start: at('2026-12-10', '08:00') }),
        workout('pm', '2026-12-10', [entry(BENCH, [80, 5])]),
      ],
      exWeights: { [BENCH]: { w: 80, d: '2026-12-10' } },
    })
    S.workouts.push(workout('z', '2026-12-11', [entry(BENCH, [80, 5])]))
    const was = clone(S)
    const gone = removeWorkout(S, 'am', { now: NOW })
    expect(S.workouts.map(w => w.prs)).toEqual([[BENCH], []])
    putWorkoutBack(S, gone.workout, { exWeights: gone.exWeights, now: NOW })
    expect(S.workouts.map(unstamped)).toEqual(was.workouts)
    expect(S.exWeights).toEqual(was.exWeights)
  })
  it('the record handed on, and taken back, holds on a device with an older copy and a newer change', () => {
    const base = typo(), app = clone(base), mcp = clone(base)
    const gone = removeWorkout(app, 'b', { now: NOW })
    app._ts = stampChange(base, app, NOW)
    removeWorkout(mcp, 'b', { now: NOW })
    const phone = clone(base)
    phone.bodyweight.push({ d: '2026-12-20', w: 80 })
    phone._ts = stampChange(base, phone, NOW + 5000)
    // One that also corrected a set of the session the record goes to, before the delete.
    const editor = clone(base)
    editor.workouts[2].entries[1].sets[0].r = 6
    editor.workouts[2]._ts = NOW - 5000
    editor._ts = stampChange(base, editor, NOW - 5000)
    for (const server of [app, stored(base, mcp)]) for (const other of [phone, editor]) for (const m of [mergeStates(other, server), mergeStates(server, other)]) {
      expect(m.workouts.map(w => [w.id, w.prs.includes(BENCH)])).toEqual([['a', true], ['c', true], ['d', false], ['e', true]])
      expect(m.workouts[1].entries[1].sets[0].r).toBe(other === editor ? 6 : 5)
      if (other === phone) expect(m.exWeights[BENCH].w).toBe(105)
    }
    const back = clone(app)
    putWorkoutBack(back, gone.workout, { exWeights: gone.exWeights, now: NOW + 9000 })
    back._ts = stampChange(app, back, NOW + 9000)
    for (const m of [mergeStates(phone, back), mergeStates(back, phone)]) expect(m.workouts.map(w => w.prs.includes(BENCH))).toEqual([true, true, false, false, false])
  })
  it('imported history, filed without records, gets none from a delete', () => {
    const S = typo()
    for (const w of S.workouts) w.prs = []
    removeWorkout(S, 'b', { now: NOW })
    expect(S.workouts.flatMap(w => w.prs)).toEqual([])
  })
  it('a workout is found by its record too, and one from before ids only by its own day and start', () => {
    const S = typo()
    for (const w of S.workouts) delete w.id
    removeWorkout(S, clone(S.workouts[1]), { now: NOW })
    expect(S.workouts.map(w => w.d)).toEqual(['2026-12-10', '2026-12-14', '2026-12-16', '2026-12-18'])
  })

  it('an id that two workouts from before ids share picks neither; the record itself still says which day goes', () => {
    const S = typo()
    for (const w of S.workouts) delete w.id
    S.workouts.splice(2, 0, { ...clone(S.workouts[1]), name: 'Other' })
    const was = clone(S), key = `${S.workouts[1].d}|${S.workouts[1].start}`
    for (const r of [removeWorkout(S, key, { now: NOW }), patchWorkout(S, key, { note: 'x' }, { now: NOW })]) {
      expect(r).toMatchObject({ problems: [{ code: 'ambiguous', candidates: [{}, { name: 'Other' }] }] })
    }
    expect(S).toEqual(was)
    removeWorkout(S, clone(S.workouts[1]), { now: NOW })
    expect(S.workouts).toHaveLength(was.workouts.length - 2)
  })

  it('without the weights, the records say what to put back', () => {
    const S = profile(), was = clone(S)
    const gone = removeWorkout(S, 'w3', { now: NOW })
    putWorkoutBack(S, gone.workout, { now: NOW })
    expect(S.exWeights).toEqual(was.exWeights)
  })
  it('a record set meanwhile that it beats goes, and a heavier kept weight stays', () => {
    const S = profile()
    const gone = removeWorkout(S, 'w1', { now: NOW })
    expect(S.exWeights[V2]).toEqual({ w: 55, d: '2026-12-18' })
    S.workouts.unshift(workout('w0', '2026-12-11', [entry(V2, [48, 8])], { prs: [V2] }))
    putWorkoutBack(S, gone.workout, { now: NOW })
    expect(S.workouts.map(w => [w.id, w.prs.includes(V2)])).toEqual([['w1', true], ['w0', false], ['w2', false], ['w3', true]])
    expect(S.exWeights[V2]).toEqual({ w: 55, d: '2026-12-18' })
  })
})
