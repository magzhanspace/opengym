// api/kept-weights.js works the working weights out again when an undo needs them. How a set reads is one
// piece of code (api/shared/logged-set.js), which load is the better one is a hand copy of exercises.js
// (isAssisted, beatsWeight), and so is going through the entries of a workout. They must say the same.
import { afterEach, describe, expect, it } from 'vitest'
import { bestLoad } from '../../../api/kept-weights.js'
import { beatsWeight, EXDB, isAssisted, registerCustom } from './exercises.js'
import { bestWeightForEntry } from './history.js'

const done = (w, more) => ({ w, r: 5, done: true, ...more })
const two = id => ({ entries: [{ id, sets: [done(40), done(60)] }] })
const less = (S, id) => bestLoad(S, two(id), id) === 40

describe('the working weight as the api reads it', () => {
  afterEach(() => registerCustom([]))
  it('knows every assistance machine of the catalogue, and no other exercise as one', () => {
    expect(EXDB.filter(e => less({}, e.id) !== isAssisted(e.id)).map(e => [e.id, e.n])).toEqual([])
    expect(EXDB.filter(e => isAssisted(e.id)).length).toBeGreaterThan(5)
  })
  it('and those the user made', () => {
    const customEx = [
      { id: 'c1', n: 'Assisted dip', eq: 'leverage machine' }, { id: 'c2', n: 'Assisted dip', eq: 'band' },
      { id: 'c3', n: 'Dip', eq: 'cable', assisted: true }, { id: 'c4', n: 'Assisted pull-up', eq: 'leverage machine', assisted: false },
    ]
    registerCustom(customEx)
    expect(customEx.map(e => less({ customEx }, e.id))).toEqual([true, false, true, false])
    expect(customEx.map(e => isAssisted(e.id))).toEqual([true, false, true, false])
  })
  it('reads the same best load from any workout', () => {
    let s = 7
    const R = () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 }
    const pick = xs => xs[Math.floor(R() * xs.length)]
    const load = () => pick([0, 20, 22.5, 50, 70, 100])
    const side = () => ({ w: load(), r: 5, done: R() < 0.7 })
    const row = () => {
      const x = { w: load(), done: R() < 0.75, ...pick([{ r: 5 }, { r: 5 }, { r: 5 }, { reps: 5 }, { sec: 30 }, { min: 10 }, { min: 20, speed: 9 }, { m: 25 }, { r: 5, m: 25 }, {}]), ...pick([{}, {}, {}, { mode: 'reps' }, { mode: 'time' }, { mode: 'distance' }, { mode: 'amrap' }, { unit: 'sec' }]), ...pick([{}, {}, {}, { phase: 'warmup' }, { warmup: true }, { phase: 'work', warmup: true }]) }
      if (R() < 0.2) x.sides = { L: side(), R: side() }
      return x
    }
    for (let n = 0; n < 4000; n++) {
      const id = pick(['0025', '0017'])
      const entries = Array.from({ length: 1 + Math.floor(R() * 2) }, () => ({
        id, sets: Array.from({ length: Math.floor(R() * 4) }, row), ...(R() < 0.5 ? { topW: load() } : {}),
        ...pick([{}, { target: { id, mode: 'reps', reps: 5 } }, { target: { id, mode: 'time', sec: 30 } }, { target: { id, m: 25 } }]),
      }))
      let best = 0
      for (const e of entries) { const w = bestWeightForEntry(e); if (beatsWeight(id, w, best)) best = w }
      expect(bestLoad({}, { entries }, id), JSON.stringify(entries)).toBe(best)
    }
  })
  it('takes the load of the reps rows where an entry mixes them with a distance', () => {
    const entry = { id: '0025', sets: [done(50), { w: 90, m: 25, done: true }] }
    expect(bestWeightForEntry(entry)).toBe(50)
    expect(bestLoad({}, { entries: [entry] }, '0025')).toBe(50)
  })
})
