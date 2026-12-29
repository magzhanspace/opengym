import { describe, it, expect } from 'vitest'
import { ensureIds, needsIds, withIds, withoutIds, findEntry, findSet, settleActiveIds } from './session-ids.js'
import { copyRowAt } from './history.js'
import { buildCompletedWorkout } from './finish-workout.js'

const old = () => ({ id: 'w1', d: '2026-10-01', entries: [
  { id: '0025', sets: [{ w: 60, r: 8, done: true }, { w: 60, r: 7, done: true }] },
  { id: '0025', sets: [{ w: 40, r: 12, done: true }] },
] })
const idsOf = w => w.entries.map(e => [e.eid, e.sets.map(s => s.sid)])

describe('ids of a workout from before them', () => {
  it('are derived from the place, the same on every device, and the record is left alone', () => {
    const w = old(), before = JSON.stringify(w)
    expect(idsOf(withIds(w))).toEqual([['e~0', ['s~0.0', 's~0.1']], ['e~1', ['s~1.0']]])
    expect(withIds(w)).toEqual(withIds(old()))
    expect(JSON.stringify(w)).toBe(before)
  })
  it('are written into it as they were read', () => {
    const w = old()
    ensureIds(w, { derived: true })
    expect(w).toEqual(withIds(old()))
    expect(ensureIds(w, { derived: true })).toBe(false)
  })
  it('never collide with one that moved away from its place', () => {
    const w = withIds(old())
    w.entries[0].sets.splice(0, 0, { w: 20, r: 10, done: true })   // an older app added a row
    const again = withIds(w)
    const sids = again.entries.flatMap(e => e.sets.map(s => s.sid))
    expect(new Set(sids).size).toBe(4)
    expect(sids.slice(1)).toEqual(['s~0.0', 's~0.1', 's~1.0'])
    expect(withIds(w)).toEqual(again)
  })
})

describe('ids of a running session', () => {
  it('are random, and short enough for the watch rows they already name', () => {
    const a = old(); ensureIds(a)
    expect(needsIds(a)).toBe(false)
    for (const s of a.entries.flatMap(e => e.sets)) expect(s.sid).toMatch(/^[A-Za-z0-9_-]{1,40}$/)
    const b = old(); ensureIds(b)
    expect(idsOf(a)).not.toEqual(idsOf(b))
  })
  it('a copied set gets its own, the set it was copied from keeps the one it had', () => {
    const a = old(); ensureIds(a)
    const first = a.entries[0].sets[0].sid
    a.entries[0].sets = copyRowAt(a.entries[0].sets, 0)
    expect(a.entries[0].sets[1].sid).toBe(first)
    ensureIds(a)
    expect(a.entries[0].sets[0].sid).toBe(first)
    expect(a.entries[0].sets[1].sid).not.toBe(first)
  })
  it('find the entry and the set, and nothing for no id', () => {
    const w = withIds(old())
    expect(findSet(findEntry(w, 'e~1'), 's~1.0').w).toBe(40)
    expect(findEntry(old(), undefined)).toBe(null)
    expect(findSet(old().entries[0], undefined)).toBe(null)
  })
  it('go into the saved workout', () => {
    const a = { ...old(), start: 1, end: 2 }; ensureIds(a)
    expect(idsOf(buildCompletedWorkout(a))).toEqual(idsOf(a))
  })
})

describe('the store gives them', () => {
  it('to a session that starts, and derived ones to a session that was open before the update', () => {
    const S = { active: old() }
    expect(settleActiveIds({ active: null }, S)).toBe(true)
    expect(S.active.entries[0].eid).not.toBe('e~0')
    const prev = { active: old() }, next = { active: old() }
    next.active.entries[0].sets[0].w = 62.5
    expect(settleActiveIds(prev, next)).toBe(true)
    expect(idsOf(next.active)).toEqual(idsOf(withIds(old())))
  })
  it('not to a session the change only looked at', () => {
    const next = { active: old() }
    expect(settleActiveIds({ active: old() }, next)).toBe(false)
    expect(next.active).toEqual(old())
    const same = old()
    expect(settleActiveIds({ active: same }, { active: same })).toBe(false)
  })
})

it('withoutIds leaves what was logged', () => {
  expect(withoutIds(withIds(old()).entries)).toEqual(old().entries)
})
