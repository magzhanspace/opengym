// The archive across devices (lib/routines.js archiveRoutine, settleArchive): what a merge leaves is
// what the same actions leave on one device, and a loop can always go on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { archiveRoutine, unarchiveRoutine } from './routines.js'
import { activeRoutines, isArchived } from './routine-archive.js'
import { effectiveRoutineIds } from './history.js'
import { loopAt, isSimpleSequence, refillAfter, refillIfComplete, saveRotation, segmentAt, sequenceOf } from './rotation.js'
import { queueOf, queueRemaining } from './queue.js'
import { mergeStates, stampChange } from './sync-merge.js'
import { effectiveRoutineIds as apiRoutineIds } from '../../../api/queue.js'

const TODAY = '2026-10-29'   // a Thursday
const T0 = new Date(2026, 9, 29, 12).getTime()
beforeEach(() => { vi.useFakeTimers({ now: T0 }) })
afterEach(() => { vi.useRealTimers() })

const clone = o => JSON.parse(JSON.stringify(o))
const plusDays = n => { const d = new Date(T0); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv') }
const state = (extra = {}) => ({
  unit: 'kg', _ts: T0 - 9000, workouts: [], exWeights: {}, customEx: [],
  routines: ['A', 'B', 'C', 'D'].map((id, i) => ({ id, name: ['Push', 'Pull', 'Legs', 'Arms'][i], ex: [{ id: '0025', sets: 3, reps: 5 }] })),
  week: {}, dayPlan: {}, ...extra,
})
// One change on one device, as the store saves it, `n` ms after noon.
const does = (S, n, act) => { const prev = clone(S); act(S, { today: TODAY, now: T0 + n }); S._ts = stampChange(prev, S, T0 + n); return S }
const archives = id => (S, at) => archiveRoutine(S, id, at)
const loops = seq => (S, at) => saveRotation(S, seq, '', at.today, at.now)
// Two devices from one copy, each with its own change; both ways of merging them, which must agree.
const met = (base, mine, theirs) => {
  const one = does(clone(base), 100, mine), two = does(clone(base), 200, theirs)
  const out = mergeStates(one, two), back = mergeStates(two, one)
  expect(back).toEqual(out)
  // Met again, by either copy and in either order, nothing moves any more.
  for (const old of [one, two, out]) for (const m of [mergeStates(out, old), mergeStates(old, out)]) expect(m).toEqual(out)
  return out
}
const train = (S, id, day, start) => {
  const w = { id: 'w' + start, d: day, start, routineIds: [id], name: id, entries: [] }
  S.workouts.push(w)
  refillAfter(S, w, day, start + 1)
}
// The loop from here on: which sessions it gives, one a day, or it stops.
const goesOn = (S, days = 24) => {
  const s = clone(S), out = []
  for (let n = 0; n < days; n++) {
    const day = plusDays(n), [id] = effectiveRoutineIds(s, day, day)
    if (!id || !queueRemaining(s, day).includes(id)) continue
    out.push(id)
    train(s, id, day, T0 + n * 86400000 + 1000)
  }
  return out
}
const consistent = (S, why) => {
  if (!S.rotation || !S.queue || S.queue.rotationId !== S.rotation.id) return
  const seq = sequenceOf(S)
  expect(S.rotation.sequence, why).toEqual(seq)
  if (!isSimpleSequence(seq)) expect(S.queue.ids, why).toEqual(segmentAt(seq, loopAt(S)).ids)
  else expect([...S.queue.ids].sort(), why).toEqual([...seq].sort())
}

describe('archived on one device, put in a new loop on the other', () => {
  it.each([
    [['A', 'rest', 'B']], [['A', 'B', 'A', 'C']], [['A', 'B', 'C']], [['A', 'rest', 'A', 'B']], [['B', 'A', 'rest', 'C']], [['A', 'B', 'rest']],
  ])('%j runs on as one saved and then archived on one device', seq => {
    const one = does(does(state(), 100, loops(seq)), 200, archives('A'))
    for (const m of [met(state(), archives('A'), loops(seq)), met(state(), loops(seq), archives('A'))]) {
      consistent(m)
      expect(m.rotation.sequence).toEqual(one.rotation.sequence)
      expect(m.rotation.at).toBe(one.rotation.at)
      expect(m.queue.ids).toEqual(one.queue.ids)
      expect(goesOn(m)).toEqual(goesOn(one))
      expect(new Set(goesOn(m))).toEqual(new Set(seq.filter(x => x !== 'rest' && x !== 'A')))
      for (let n = 0; n < 7; n++) expect(apiRoutineIds(m, plusDays(n))).toEqual(effectiveRoutineIds(m, plusDays(n), plusDays(n)))
    }
  })
  it('a loop of nothing else is left empty, as archiving its last routine leaves it', () => {
    const m = met(state(), archives('A'), loops(['A', 'rest']))
    expect(m.queue).toBeNull()
    expect(m.rotation.sequence).toEqual([])
  })
  it('two routines, each archived elsewhere', () => {
    const m = met(does(state(), 50, loops(['A', 'B', 'rest', 'C', 'A', 'D'])), archives('A'), archives('B'))
    consistent(m)
    expect(m.rotation.sequence).toEqual(['rest', 'C', 'D'])
    expect(new Set(goesOn(m))).toEqual(new Set(['C', 'D']))
  })
  it('the round that went on meanwhile stays where it got to', () => {
    const base = does(state(), 50, loops(['A', 'rest', 'B', 'rest', 'C']))
    const m = met(base, S => train(S, 'A', TODAY, T0 + 100), archives('D'))
    consistent(m)
    expect(m.queue.ids).toEqual(['B'])
    const n = met(base, S => train(S, 'A', TODAY, T0 + 100), archives('A'))
    consistent(n)
    expect(n.queue.ids).toEqual(['B'])
    expect(new Set(goesOn(n))).toEqual(new Set(['B', 'C']))
  })
})

describe('the days given on the other device', () => {
  it('come off as archiving takes them off; an exact list stays one', () => {
    const plan = S => { S.week = { 1: ['A', 'B'], 4: ['C'], 5: ['A'] }; S.queue = { ids: ['B'], since: T0 - 5000, startsOn: '2026-10-28', label: 'W1' }; S.dayPlan = { '2026-10-20': 'A', '2026-11-05': 'A', '2026-12-31': ['B', 'A'] } }
    const one = does(does(state(), 100, plan), 200, archives('A'))
    const m = met(state(), archives('A'), plan)
    for (const S of [one, m]) {
      expect(S.week).toEqual({ 1: ['B'], 4: ['C'] })
      expect(S.dayPlan).toEqual({ '2026-10-20': 'A', '2026-12-31': ['B'] })
      expect(effectiveRoutineIds(S, '2026-12-31', TODAY)).toEqual(['B'])
      expect(apiRoutineIds(S, '2026-12-31')).toEqual(['B'])
    }
  })
  it('a day planned there before the archiving keeps its other routines', () => {
    const base = state({ week: { 1: ['A', 'B'] }, dayPlan: { '2026-11-05': ['A', 'B'] } })
    const m = met(base, S => { S.week[1] = ['A', 'C']; S.dayPlan['2026-11-05'] = ['A', 'C'] }, archives('A'))
    expect(m.week).toEqual({ 1: ['C'] })
    expect(m.dayPlan).toEqual({ '2026-11-05': ['C'] })
  })
  it('back from the archive it is on none of them', () => {
    const plan = (S, at) => { S.week = { 1: ['A', 'B'], 5: ['A'] }; S.dayPlan = { '2026-10-20': 'A', '2026-12-31': 'A' }; loops(['A', 'rest', 'B'])(S, at) }
    const m = met(state(), archives('A'), plan)
    does(m, 300, (S, at) => { unarchiveRoutine(S, 'A', at) })
    expect(m.week).toEqual({ 1: ['B'] })
    expect(m.dayPlan).toEqual({ '2026-10-20': 'A' })
    expect(goesOn(m)).not.toContain('A')
  })
  it('a copy that still holds them, from an app without the archive, loses them on the way back', () => {
    const S = state({ week: { 1: ['A', 'B'], 5: ['A'] }, dayPlan: { '2026-10-20': 'A', '2026-12-31': 'A', '2026-12-30': ['A', 'B'] }, queue: { ids: ['A', 'B'], since: T0 - 5000, startsOn: '2026-10-28', label: 'W1' },
      programme: { id: 'gone', saved: { week: { 1: ['A'] } } } })
    S.routines[0].archivedAt = T0 - 100
    expect(unarchiveRoutine(S, 'A', { today: TODAY, now: T0 })).toMatchObject({ changed: true, weekdays: [1, 5], dates: ['2026-12-30', '2026-12-31'], loop: true, saved: true })
    expect(S).toMatchObject({ week: { 1: ['B'] }, dayPlan: { '2026-10-20': 'A', '2026-12-30': ['B'] }, queue: { ids: ['B'] }, programme: { saved: { week: {} } } })
    expect(S.week[5]).toBeUndefined()
    expect(isArchived(S.routines[0])).toBe(false)
  })
  it('given there before it came back here, it is off them too, whenever the devices meet', () => {
    const one = does(state(), 100, archives('A'))
    const two = does(state(), 200, S => { S.week = { 1: ['A', 'B'] }; S.dayPlan = { '2026-12-31': 'A' } })
    does(one, 300, (S, at) => { unarchiveRoutine(S, 'A', at) })
    for (const m of [mergeStates(one, two), mergeStates(two, one)]) {
      expect(m.week).toEqual({ 1: ['B'] })
      expect(m.dayPlan).toEqual({})
    }
    // Given after it came back, it is a plan like any other.
    does(two, 400, S => { S.week = { 1: ['A'], 2: ['A'] } })
    expect(mergeStates(one, two).week).toEqual({ 1: ['A'], 2: ['A'] })
  })
})

/* ------------------------------- at random ------------------------------- */

const rng = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const SEQS = [['A', 'rest', 'B'], ['A', 'B', 'A', 'C'], ['A', 'B', 'C'], ['D', 'rest', 'A', 'B', 'rest', 'rest', 'C'], ['A', 'A', 'B'], ['rest', 'C', 'A', 'D', 'A'], ['B', 'rest', 'B', 'rest', 'A']]
const planned = (S, ids) => ids.filter(id => id === 'rest' || activeRoutines(S).some(r => r.id === id))
// The planning a device offers, with what is in its archive left out, as its pickers leave it out.
const act = {
  archive: id => (S, at) => { archiveRoutine(S, id, at) },
  unarchive: id => (S, at) => { unarchiveRoutine(S, id, at) },
  week: (d, ids) => S => { const v = planned(S, ids); S.week = { ...S.week }; if (v.length) S.week[d] = v; else delete S.week[d] },
  date: (iso, v) => S => { const left = planned(S, [].concat(v)); S.dayPlan = { ...S.dayPlan }; if (left.length) S.dayPlan[iso] = Array.isArray(v) ? left : left[0]; else delete S.dayPlan[iso] },
  coach: ids => (S, at) => { const v = planned(S, ids); S.queue = v.length ? { ids: v, since: T0 - 1, startsOn: at.today, label: 'W1' } : null },
  loop: seq => (S, at) => { const v = planned(S, seq); if (v.some(x => x !== 'rest')) saveRotation(S, v, '', at.today, at.now) },
  train: k => (S, at) => { const ids = queueRemaining(S, at.today); if (ids.length) train(S, ids[k % ids.length], at.today, at.now) },
}
const ROUNDS = Number(globalThis.process?.env?.ARCHIVE_ROUNDS) || 300
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
const some = r => ['A', 'B', 'C', 'D'].filter(() => r() < 0.5)
const planOf = S => ({
  archived: S.routines.filter(isArchived).map(r => r.id), week: S.week, dayPlan: S.dayPlan, sequence: S.rotation?.sequence.length ? S.rotation.sequence : null, at: S.rotation?.sequence.length ? S.rotation.at ?? null : null,
  queue: !S.queue ? null : { ids: S.queue.ids, startsOn: S.queue.startsOn, label: S.queue.label, since: S.queue.since },
})
const synced = (one, two) => {
  const m = mergeStates(one, two)
  expect(mergeStates(two, one)).toEqual(m)
  for (const old of [one, two, m]) for (const x of [mergeStates(m, old), mergeStates(old, m)]) expect(x).toEqual(m)
  return m
}

describe('at random, two devices against one', () => {
  const base = () => state({ week: { 1: ['A', 'B'], 3: ['C'], 5: ['A'] }, dayPlan: { '2026-10-20': 'A', '2026-11-05': ['A', 'D'], '2026-11-06': 'B' } })

  // One device plans the loop, both plan days and archive: every such action has one meaning, so
  // the merge has to say word for word what one device says after the same actions in their order.
  it('the merge is what the same actions make on one device', () => {
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const r = rng(seed), log = []
      let two = [base(), base()], one = base(), looped = false
      // A second time in and out of the archive is not told from the first by a copy that saw only
      // the first: what that copy planned in between stays, so it is left out here.
      const back = new Set()
      for (let n = 1; n <= 9; n++) {
        const who = r() < 0.5 ? 0 : 1, S = two[who], roll = r()
        const away = S.routines.filter(isArchived).map(x => x.id)
        const id = pick(r, ['A', 'B', 'C', 'D'])
        // Asked for on the device that made it, with what that one offers: one back from the archive
        // elsewhere, not heard of here yet, is not on its list.
        const [name, ...args] = roll < 0.3 ? ['archive', id] : roll < 0.45 && away.length ? ['unarchive', pick(r, away)]
          : roll < 0.65 && who === 0 && !looped ? (looped = true, r() < 0.7 ? ['loop', planned(S, pick(r, SEQS))] : ['coach', planned(S, some(r))])
          : roll < 0.85 ? ['week', pick(r, [1, 3, 5]), planned(S, some(r))] : ['date', pick(r, ['2026-11-05', '2026-11-06', '2026-12-31']), r() < 0.5 && planned(S, [id]).length ? id : planned(S, some(r))]
        if (name === 'archive' && back.has(id)) continue
        if (name === 'unarchive') back.add(args[0])
        const was = JSON.stringify(planOf(S))
        does(S, n * 10, act[name](...args))
        // Saved as it was already: no edit, on either.
        if (JSON.stringify(planOf(S)) === was) continue
        log.push([n, who, name, ...args])
        does(one, n * 10, act[name](...args))
        if (r() < 0.2) { const m = synced(...two); two = [clone(m), clone(m)]; log.push('sync') }
      }
      const m = synced(...two)
      expect(planOf(m), `seed ${seed}: ${JSON.stringify([log, planOf(m), planOf(one)])}`).toEqual(planOf(one))
      consistent(m)
    }
  }, 60000 + ROUNDS * 20)

  it('whatever both did, the loop goes on through every routine in it', () => {
    let ran = 0
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const r = rng(seed * 7919), log = []
      let two = [base(), base()]
      if (r() < 0.6) { const S = does(base(), 1, act.loop(pick(r, SEQS))); two = [clone(S), clone(S)]; log.push(S.rotation.sequence) }
      for (let n = 1; n <= 9; n++) {
        const who = r() < 0.5 ? 0 : 1, S = two[who], roll = r()
        const away = S.routines.filter(isArchived).map(x => x.id)
        const id = pick(r, ['A', 'B', 'C', 'D'])
        const [name, ...args] = roll < 0.25 ? ['archive', id] : roll < 0.4 && away.length ? ['unarchive', pick(r, away)]
          : roll < 0.6 ? ['loop', pick(r, SEQS)] : roll < 0.9 ? ['train', Math.floor(r() * 4)] : ['date', pick(r, ['2026-10-29', '2026-10-30', '2026-11-02']), r() < 0.5 ? id : some(r)]
        log.push([n, who, name, ...args])
        does(S, n * 10, act[name](...args))
        if (r() < 0.2) { const m = synced(...two); refillIfComplete(m, TODAY, T0 + n * 10 + 5); two = [clone(m), clone(m)]; log.push('sync') }
      }
      const m = synced(...two)
      consistent(m, `seed ${seed * 7919}: ${JSON.stringify([log, m.rotation, m.queue, m.routines, ...two.map(s => [s.rotation, s.queue, s.edited, s.undone])])}`)
      if (!m.rotation?.sequence.length) continue
      ran++
      refillIfComplete(m, TODAY, T0 + 1000)
      for (const [iso, v] of Object.entries(m.dayPlan)) if (iso >= TODAY) expect([].concat(v).some(x => isArchived(m.routines.find(y => y.id === x))), log).toBe(false)
      m.dayPlan = {}
      expect(new Set(goesOn(m, 40)), `seed ${seed * 7919}: ${JSON.stringify([log, m.rotation, m.queue, m.workouts.map(w => [w.start - T0, w.routineIds])])}`).toEqual(new Set(m.rotation.sequence.filter(x => x !== 'rest')))
      expect(queueOf(m)).not.toBeNull()
    }
    expect(ran).toBeGreaterThan(ROUNDS / 3)
  }, 60000 + ROUNDS * 20)
})
