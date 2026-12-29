import { describe, test, expect } from 'vitest'
import { policyFor, nextPrescription } from './progression.js'
import { seedBands } from './history.js'
import { buildSessionEntries } from './session-start.js'
import { EXIDX } from './exercises.js'
import { staysPut } from './no-progress.js'

const CAT_COW = '4580'
const SQUAT = '0043'
const stretch = Object.keys(EXIDX).find(id => EXIDX[id].cat === 'stretching')
const mobility = Object.keys(EXIDX).find(id => EXIDX[id].cat === 'mobility')

const withHistory = (ex, sets, n = 3) => ({
  unit: 'kg', week: {}, customEx: [],
  routines: [{ id: 'y', name: 'Yoga', ex: [ex] }],
  workouts: Array.from({ length: n }, (_, i) => ({
    id: 'w' + i, d: '2026-12-0' + (1 + i * 3), rid: 'y',
    entries: [{ id: ex.id, target: { ...ex }, planned: { sets: ex.sets, reps: ex.reps, sec: ex.sec, weight: ex.weight }, sets }],
  })),
})

describe('yoga, stretching and mobility stay at the plan', () => {
  test('which exercises', () => {
    expect([CAT_COW, stretch, mobility].map(staysPut)).toEqual([true, true, true])
    expect(staysPut(SQUAT)).toBe(false)
    expect(staysPut('nobody')).toBe(false)
    expect(staysPut(undefined)).toBe(false)
  })
  test('no rule of its own is off, even under a routine or a profile with one', () => {
    for (const id of [CAT_COW, stretch, mobility]) {
      expect(policyFor({ id }, null, 'reps')).toBe('off')
      expect(policyFor({ id }, { prog: 'double' }, 'reps', 'greyskull')).toBe('off')
      expect(policyFor({ id }, { prog: 'time' }, 'time')).toBe('off')
    }
  })
  test('a rule of its own wins, and other exercises are as before', () => {
    expect(policyFor({ id: CAT_COW, prog: 'double' }, null, 'reps')).toBe('double')
    expect(policyFor({ id: CAT_COW, prog: 'time' }, null, 'time')).toBe('time')
    expect(policyFor({ id: SQUAT }, { prog: 'double' }, 'reps')).toBe('double')
    expect(policyFor({ id: SQUAT }, null, 'reps')).toBe('linear')
    expect(policyFor(null, { prog: 'double' }, 'reps')).toBe('double')
  })
  test('cat cow done three times over opens at the same reps', () => {
    const cfg = { id: CAT_COW, sets: 3, reps: 10, weight: 0, mode: 'reps', bodyweight: true }
    const S = withHistory(cfg, [{ w: 0, r: 12, done: true }, { w: 0, r: 12, done: true }, { w: 0, r: 12, done: true }])
    expect(nextPrescription(S, cfg, S.routines[0])).toEqual({ policy: 'off', kind: 'off' })
    const [e] = buildSessionEntries(S, S.routines[0])
    expect(e.sets.map(s => s.r)).toEqual([10, 10, 10])
    // The same history with a rule picked for the exercise still climbs.
    const own = { ...cfg, prog: 'linear' }
    expect(nextPrescription(withHistory(own, S.workouts[0].entries[0].sets), own, null).reps).toBeGreaterThan(10)
  })
  test('its bands do not climb either', () => {
    const bands = [{ id: 'b1', name: 'Light', color: '#f2c94c', kg: 5 }, { id: 'b2', name: 'Heavy', color: '#eb5757', kg: 15 }]
    const cfg = extra => ({ id: CAT_COW, sets: 1, reps: 10, repsMin: 6, repsMax: 10, weight: 0, mode: 'reps', bands: ['b1'], ...extra })
    const seeded = extra => seedBands({ ...withHistory(cfg(extra), [{ w: 0, r: 10, done: true, bands: ['b1'] }]), bands }, cfg(extra), [{ w: 0, r: 10 }])[0]
    expect(seeded()).toMatchObject({ r: 10, bands: ['b1'] })
    expect(seeded({ prog: 'double' })).toMatchObject({ r: 6, bands: ['b2'] })
  })
})
