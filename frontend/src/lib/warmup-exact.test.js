// Warm-up rows saved at an exact weight: that weight, on no grid and at no share of the work set.
import { describe, test, expect } from 'vitest'
import { warmupBlock, cleanOwnRow, ownRowsLine, ownRowsFromSession } from './warmup-ramp.js'
import { liveReramp, rerampWarmups } from './history.js'

const cfg = extra => ({ id: '0043', sets: 3, reps: 5, weight: 100, mode: 'reps', warmup: 'own', warmupRows: [{ wp: 41, r: 10, w: 41.3, u: 'kg' }, { wp: 60, r: 5 }, { wp: 95, r: 1, w: 105, u: 'kg' }], ...extra })
const work = w => [{ w, r: 5, done: false }]
const block = (c, w, unit = 'kg') => warmupBlock({ unit }, c, work(w), { grid: 2.5, floor: 20, unit })

describe('exact warm-ups', () => {
  test('beside rows that follow the work weight', () => {
    expect(block(cfg(), 100).map(r => r.w)).toEqual([41.3, 60, 105])
    expect(block(cfg(), 0).map(r => r.w)).toEqual([41.3, 105])
    const [side] = block(cfg({ side: true }), 100)
    expect([side.sides.L.w, side.sides.L.r, side.sides.R.r]).toEqual([41.3, 10, 10])
  })
  test('the same plates after the profile switches its unit', () => {
    expect(block(cfg(), 220, 'lb')[0].w).toBe(91.05)
  })
  test('stay when the work weight moves in the workout, the others move with it', () => {
    const rows = [...block(cfg(), 100), ...work(80)]
    expect(liveReramp(rows, 2.5, 20).map(r => r.w)).toEqual([41.3, 47.5, 105, 80])
    expect(rerampWarmups(rows, 2.5, 20).map(r => r.w)).toEqual([41.3, 47.5, 105, 80])
  })
  test('junk is no weight, and an app from before reads the percent', () => {
    expect(cleanOwnRow({ wp: 40, r: 5, w: 'x' })).toEqual({ wp: 40, r: 5 })
    expect(cleanOwnRow({ wp: 40, r: 5, w: -1, u: 'st' })).toEqual({ wp: 40, r: 5 })
    expect(cleanOwnRow({ wp: 40, r: 5, w: 40, u: 'st' })).toEqual({ wp: 40, r: 5, w: 40 })
    expect(ownRowsLine(cfg().warmupRows)).toContain('41.3 × 10')
    expect(ownRowsFromSession([...block(cfg(), 100), ...work(100)], 20)[0]).toEqual({ wp: 41, r: 10, w: 41.3 })
  })
})
