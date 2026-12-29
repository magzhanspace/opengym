import { afterEach, describe, expect, it } from 'vitest'
import { closestSubstitutes, doneBefore, findSubstitutes, missingFor, placeOf } from './substitutes.js'
import { suggestedSubstitutes, relatedSubstitutes } from './exercise-substitutes.js'
import { CATALOGUE, EXIDX, isAssisted, registerCustom } from './exercises.js'
import { storedEntry } from './ex-unit.js'
import { withMeaning } from './dumbbells.js'

// Barbell bench press, dumbbell bench press, push-up family neighbours.
const BENCH = '0025', DB_BENCH = '0289', DB_FLOOR = '0662'
const entry = (id, w, extra = {}) => ({ id, target: { id }, sets: [{ w: 5, r: 10, done: true, phase: 'warmup' }, { w, r: 8, done: true, ...extra }, { w: w + 50, r: 8, done: false }] })
const S = (extra = {}) => ({
  unit: 'kg', customEx: [], exMerged: {}, favEx: [], plates: {}, dumbbells: {}, stackWeights: {}, equipFilterOn: false, activeEquipId: 'big',
  equipProfiles: [
    { id: 'big', name: 'Big', equipment: ['barbell', 'dumbbell', 'cable', 'bench', 'adjustable bench'], accV: 3, dumbbells: {}, plates: {}, barDefaults: {}, stackWeights: {} },
    { id: 'home', name: 'Home', equipment: ['dumbbell', 'bench'], accV: 3, dumbbells: { kg: { weights: [5, 10, 12.5, 15], _ts: 1 } }, plates: {}, barDefaults: {}, stackWeights: {} },
  ],
  workouts: [{ id: 'w1', d: '2026-12-01', entries: [entry(BENCH, 80), entry(DB_BENCH, 22)] }, { id: 'w2', d: '2026-12-08', entries: [entry(DB_BENCH, 24)] }],
  ...extra,
})
afterEach(() => registerCustom([]))

describe('substitutes at a place', () => {
  it('at home: what is there, whether the usual weight can be made, and whether it was done', () => {
    const r = findSubstitutes(S(), BENCH, { place: { gymId: 'home' } })
    expect(r.exercise).toMatchObject({ id: BENCH, available: false, missing: ['barbell'], working_weight: 80, weight_from: 'last_time', done_before: true })
    expect(r.substitutes).toHaveLength(5)
    expect(r.substitutes.every(x => x.available && !x.missing)).toBe(true)
    const db = r.substitutes.find(x => x.id === DB_BENCH)
    expect(db).toMatchObject({ match: 'same_movement', max_load: 15, working_weight: 24, weight_from: 'last_time', fits: false, nearest: 15, last_done: '2026-12-08', times_done: 2 })
    expect(r.found).toBeGreaterThan(5)
    expect(r.unavailable.length).toBeGreaterThan(0)
    expect(r.unavailable.every(x => x.missing.length)).toBe(true)
  })
  it('the same weight fits where the rack goes on, and is unknown where nothing is listed', () => {
    const st = S()
    st.equipProfiles[1].dumbbells.kg.weights = [10, 24, 30]
    expect(findSubstitutes(st, BENCH, { place: { gymId: 'home' }, limit: 15 }).substitutes.find(x => x.id === DB_BENCH)).toMatchObject({ fits: true, max_load: 30 })
    expect(findSubstitutes(st, BENCH, { limit: 15 }).substitutes.find(x => x.id === DB_BENCH)).toMatchObject({ fits: null, max_load: null, working_weight: 24 })
  })
  // What a gym has listed for one exercise done last at `w`, as findSubstitutes answers for itself.
  const at = (id, w, gym, extra = {}) => {
    const st = S({ workouts: [{ id: 'w1', d: '2026-12-01', entries: [{ ...entry(id, w), target: { id, ...extra.target } }] }], ...extra.state })
    st.equipProfiles = [{ id: 'g', name: 'G', equipment: ['barbell', 'dumbbell', 'cable', 'leverage machine', 'assisted', 'bench', 'adjustable bench', 'pull-up bar'], accV: 3, dumbbells: {}, plates: {}, barDefaults: {}, stackWeights: {}, ...gym }]
    const { fits = null, nearest = null, max_load } = findSubstitutes(st, id, { place: { gymId: 'g' } }).exercise
    return [fits, nearest, max_load]
  }
  it('dumbbells: only a weight on the rack fits', () => {
    const rack = { dumbbells: { kg: { weights: [5, 10, 15], _ts: 1 } } }
    expect(at(DB_BENCH, 12, rack)).toEqual([false, 10, 15])
    expect(at(DB_BENCH, 10, rack)).toEqual([true, null, 15])
    expect(at(DB_BENCH, 3, rack)).toEqual([false, 5, 15])
    expect(at(DB_BENCH, 20, rack)).toEqual([false, 15, 15])
    // Logged as both together: a pair of each.
    const both = { state: { dbLoad: { [DB_BENCH]: { mode: 'total', _ts: 1 } } }, target: { dbLoad: 'total' } }
    expect(at(DB_BENCH, 20, rack, both)).toEqual([true, null, 30])
    expect(at(DB_BENCH, 15, rack, both)).toEqual([false, 10, 30])
  })
  it('a stack: only a pin it has fits', () => {
    const stack = { stackWeights: { '0198': { unit: 'kg', weights: [5, 11.3, 18.1], _ts: 1 } } }
    expect(at('0198', 15, stack)).toEqual([false, 11.3, 18.1])
    expect(at('0198', 18.1, stack)).toEqual([true, null, 18.1])
    expect(at('0198', 15, {})).toEqual([null, null, null])
  })
  it('a bar: only what its plates make fits, the empty bar too and nothing under it', () => {
    const plates = { plates: { kg: { 20: 1, 5: 1, _ts: 1 } } }
    expect(at(BENCH, 70, plates)).toEqual([true, null, 70])
    expect(at(BENCH, 62.5, plates)).toEqual([false, 60, 70])
    expect(at(BENCH, 40, plates)).toEqual([false, 30, 70])
    expect(at(BENCH, 20, plates)).toEqual([true, null, 70])
    expect(at(BENCH, 15, plates)).toEqual([false, 20, 70])
    expect(at(BENCH, 15, { ...plates, barDefaults: { kg: { barbell: 15 } } })).toEqual([true, null, 65])
    // Logged per side the number is one side's plates, the bar apart.
    const side = { state: { loadType: { [BENCH]: { mode: 'per_side', _ts: 1 } } }, target: { loadType: 'per_side', loadBase: 20 } }
    expect(at(BENCH, 25, plates, side)).toEqual([true, null, 25])
    expect(at(BENCH, 22, plates, side)).toEqual([false, 20, 25])
    expect(at(BENCH, 40, plates, side)).toEqual([false, 25, 25])
    // Done on a 20 bar, asked for where the bar is 15: the same 70 is 27.5 on each side there.
    expect(at(BENCH, 25, { ...plates, barDefaults: { kg: { barbell: 15 } } }, side)).toEqual([false, 25, 25])
    const light = { plates: { kg: { 20: 1, 5: 1, 2.5: 1, _ts: 1 } }, barDefaults: { kg: { barbell: 15 } } }
    expect(at(BENCH, 25, light, side)).toEqual([true, null, 27.5])
    expect(at(BENCH, 27.5, light, side)).toEqual([false, 27.5, 27.5])
    // Said to be the whole load since: 25 on each side of a 20 bar is 70.
    expect(at(BENCH, 25, plates, { ...side, state: { loadType: { [BENCH]: { mode: 'total', _ts: 1 } } } })).toEqual([true, null, 70])
  })
  it('assistance is help, not a load: never said to fit, whatever is listed', () => {
    const id = CATALOGUE.find(e => isAssisted(e.id)).id
    const listed = { stackWeights: { [id]: { unit: 'kg', weights: [10, 20], _ts: 1 } }, plates: { kg: { 20: 2, _ts: 1 } }, dumbbells: { kg: { weights: [20], _ts: 1 } } }
    for (const w of [20, 15, 90]) expect(at(id, w, listed)).toEqual([null, null, null])
  })
  it('only the heaviest dumbbell known: under it nobody knows', () => {
    const fits = max => findSubstitutes(S(), BENCH, { place: { equipment: ['dumbbell', 'bench'], dumbbellMax: max }, limit: 15 }).substitutes.find(x => x.id === DB_BENCH)
    expect(fits(40)).toMatchObject({ fits: null, max_load: 40, working_weight: 24 })
    expect(fits(40).nearest).toBeUndefined()
    expect(fits(24).fits).toBe(true)
  })
  describe('the weight of the replaced exercise is told the way the substitute counts it', () => {
    // `id` done last at `w`, `means` what each exercise's weight means; the answer for `other`.
    const carried = (id, w, other, means, { side = false, gym = {}, bars = {} } = {}) => {
      const bells = EXIDX[id].eq === 'dumbbell', key = bells ? 'dbLoad' : 'loadType'
      const target = { id, ...(means[id] ? { [key]: means[id] } : {}), ...(side ? { side: true } : {}), ...(means[id] === 'per_side' ? { loadBase: 20 } : {}) }
      const st = S({ barWeights: bars, [key]: Object.fromEntries(Object.entries(means).map(([k, mode]) => [k, { mode, _ts: 1 }])), workouts: [{ id: 'w1', d: '2026-12-01', entries: [{ ...entry(id, w), target }] }] })
      st.equipProfiles = [{ id: 'g', name: 'G', equipment: ['dumbbell', 'barbell', 'bench', 'adjustable bench'], accV: 3, dumbbells: { kg: { weights: [5, 10, 15], _ts: 1 } }, plates: {}, barDefaults: {}, stackWeights: {}, ...gym }]
      const r = findSubstitutes(st, id, { place: { gymId: 'g' }, limit: 5000 }).substitutes.find(x => x.id === other)
      return [r.working_weight, r.fits, r.nearest ?? null]
    }
    const TWO = CATALOGUE.find(e => e.eq === 'dumbbell' && e.tg === 'pectorals' && e.cat === EXIDX[DB_BENCH].cat && e.id !== DB_BENCH && !/one arm|single/i.test(e.n)).id
    const ONE = CATALOGUE.find(e => e.eq === 'dumbbell' && e.tg === 'pectorals' && e.cat === EXIDX[DB_BENCH].cat && /one arm|single arm/i.test(e.n)).id
    const BAR = CATALOGUE.find(e => e.eq === 'barbell' && e.tg === 'pectorals' && e.cat === EXIDX[BENCH].cat && e.id !== BENCH).id
    it('30 for a pair is 15 in each hand', () => {
      expect(carried(DB_BENCH, 30, TWO, { [DB_BENCH]: 'total' })).toEqual([15, true, null])
      expect(carried(DB_BENCH, 30, TWO, { [DB_BENCH]: 'total', [TWO]: 'each' })).toEqual([15, true, null])
      expect(carried(DB_BENCH, 30, ONE, { [DB_BENCH]: 'total' })).toEqual([15, true, null])
      expect(carried(DB_BENCH, 24, TWO, { [DB_BENCH]: 'total' })).toEqual([12, false, 10])
      expect(carried(DB_BENCH, 30, TWO, { [DB_BENCH]: 'total', [TWO]: 'total' })).toEqual([30, true, null])
    })
    it('15 in each hand is 30 for a pair, and one bell stays one bell', () => {
      expect(carried(DB_BENCH, 15, TWO, { [DB_BENCH]: 'each', [TWO]: 'total' })).toEqual([30, true, null])
      expect(carried(DB_BENCH, 15, TWO, { [DB_BENCH]: 'each' })).toEqual([15, true, null])
      expect(carried(ONE, 15, TWO, { [ONE]: 'total' })).toEqual([15, true, null])
      expect(carried(DB_BENCH, 15, TWO, { [DB_BENCH]: 'total' }, { side: true })).toEqual([15, true, null])
    })
    it('nobody said what the old weight meant: not guessed for one that says', () => {
      expect(carried(DB_BENCH, 15, TWO, {})).toEqual([15, true, null])
      expect(carried(DB_BENCH, 30, TWO, { [TWO]: 'total' })).toEqual([null, null, null])
      expect(carried(DB_BENCH, 30, TWO, { [TWO]: 'each' })).toEqual([null, null, null])
    })
    it('a bar told per side and as a whole', () => {
      const gym = { plates: { kg: { 20: 1, 5: 1, _ts: 1 } } }
      expect(carried(BENCH, 25, BAR, { [BENCH]: 'per_side', [BAR]: 'total' }, { gym })).toEqual([70, true, null])
      expect(carried(BENCH, 70, BAR, { [BENCH]: 'total', [BAR]: 'per_side' }, { gym })).toEqual([25, true, null])
      expect(carried(BENCH, 70, BAR, { [BAR]: 'per_side' }, { gym })).toEqual([null, null, null])
    })
    it('two bars told per side: the plates that make the same load on the other one', () => {
      const both = { [BENCH]: 'per_side', [BAR]: 'per_side' }, gym = { plates: { kg: { 20: 1, 5: 1, _ts: 1 } } }
      expect(carried(BENCH, 25, BAR, both, { gym })).toEqual([25, true, null])
      expect(carried(BENCH, 25, BAR, both, { gym, bars: { [BAR]: 30 } })).toEqual([20, true, null])
      expect(carried(BENCH, 25, BAR, both, { gym, bars: { [BAR]: 80 } })).toEqual([null, null, null])
    })
  })
  it('a weight per side told for another bar than it was done on says so, and nothing is said otherwise', () => {
    const BAR = CATALOGUE.find(e => e.eq === 'barbell' && e.tg === 'pectorals' && e.cat === EXIDX[BENCH].cat && e.id !== BENCH).id
    const ask = ({ bar = 20, own = {}, was = 'per_side', now = 'per_side', loadBase = 20 } = {}) => {
      const target = { id: BENCH, loadType: was, ...(was === 'per_side' && loadBase != null ? { loadBase } : {}) }
      const st = S({ barWeights: own, loadType: { [BENCH]: { mode: now, _ts: 1 }, [BAR]: { mode: now, _ts: 1 } }, workouts: [{ id: 'w1', d: '2026-12-01', entries: [{ ...entry(BENCH, 25), target }] }] })
      st.equipProfiles[1] = { ...st.equipProfiles[1], equipment: ['barbell', 'bench'], barDefaults: { kg: { barbell: bar } } }
      const r = findSubstitutes(st, BENCH, { place: { gymId: 'home' }, limit: 5000 })
      return [r.exercise, r.substitutes.find(x => x.id === BAR)]
    }
    const [bench, other] = ask({ bar: 15 }), from = { from_weight: 25, from_base_weight: 20, to_base_weight: 15 }
    expect(bench).toMatchObject({ working_weight: 27.5, weight_from: 'last_time', recounted: from })
    expect(other).toMatchObject({ working_weight: 27.5, weight_from: 'replaced_exercise', recounted: from })
    // Only the other exercise's bar is another one; and one that is again the bar it was done on.
    const [same, carried] = ask({ own: { [BAR]: 30 } })
    expect(same.recounted).toBeUndefined()
    expect(carried).toMatchObject({ working_weight: 20, recounted: { from_weight: 25, from_base_weight: 20, to_base_weight: 30 } })
    const [, back] = ask({ bar: 15, own: { [BAR]: 20 } })
    expect(back.working_weight).toBe(25)
    expect(back).not.toHaveProperty('recounted')
    // A machine nobody has weighed takes the plates of the one it stands in for, as they are told now,
    // and never its weight: that is the other machine's.
    const [PRESS, NEXT] = CATALOGUE.filter(e => e.eq === 'leverage machine' && e.tg === 'pectorals' && !isAssisted(e.id) && !/one arm|single/i.test(e.n)).map(e => e.id)
    const st = S({ barWeights: { [PRESS]: 30 }, loadType: { [PRESS]: { mode: 'per_side', _ts: 1 }, [NEXT]: { mode: 'per_side', _ts: 1 } }, activeEquipId: null, workouts: [{ id: 'w1', d: '2026-12-01', entries: [{ ...entry(PRESS, 25), target: { id: PRESS, loadType: 'per_side', loadBase: 40 } }] }] })
    expect(findSubstitutes(st, PRESS, { limit: 5000 }).substitutes.find(x => x.id === NEXT)).toMatchObject({ working_weight: 30, recounted: { from_weight: 25, from_base_weight: 40 } })
    const unweighed = findSubstitutes(st, PRESS, { limit: 5000 }).substitutes.find(x => x.id === NEXT)
    expect(unweighed.recounted).not.toHaveProperty('to_base_weight')
    expect(unweighed).not.toHaveProperty('base_weight')
    // The same bar, a bar nobody said, the whole load: the number is what was logged, or no bar decided it.
    for (const how of [{}, { bar: 15, loadBase: null }, { bar: 15, was: 'total', now: 'total' }]) for (const x of ask(how)) expect(x, JSON.stringify(how)).not.toHaveProperty('recounted')
  })
  it('an exercise in pounds of its own is on the 45 lb bar, not on the 20 kg one', () => {
    const pin = { [BENCH]: { unit: 'lb', _ts: 1 } }, perSide = { [BENCH]: { mode: 'per_side', _ts: 1 } }
    const ask = ({ unit = 'kg', to = 'lb', w = 45, bar = 45, bars = {}, place = {} } = {}) => {
      const st = S({ unit, barDefaults: bars, exUnit: { [BENCH]: { ...pin[BENCH], unit: to } }, loadType: perSide })
      st.workouts = [{ id: 'w1', d: '2026-12-01', entries: [storedEntry(st, { ...entry(BENCH, w), target: { id: BENCH, loadType: 'per_side', loadBase: bar, loadUnit: to } })] }]
      return findSubstitutes(st, BENCH, { place }).exercise
    }
    for (const place of [{}, { gymId: 'big' }, { equipment: ['barbell', 'bench'] }]) {
      const same = ask({ place })
      expect(same).toMatchObject({ working_weight: 20.4117, base_weight: 20.4117 })
      expect(same).not.toHaveProperty('recounted')
    }
    const lb = ask({ unit: 'lb', to: 'kg', w: 20, bar: 20 })
    expect(lb).toMatchObject({ working_weight: 44.0925, base_weight: 44.0925 })
    expect(lb).not.toHaveProperty('recounted')
    // What the assistant logs is stamped with the same bar as the phone's.
    expect(withMeaning({ unit: 'kg', exUnit: pin, loadType: perSide }, { id: BENCH })).toMatchObject({ loadBase: 20.4117, loadUnit: 'kg' })
    // A lighter bar there is still another bar.
    const light = ask({ bars: { lb: { barbell: 35 } } })
    expect(light).toMatchObject({ base_weight: 15.8757, recounted: { from_weight: 20.4117, from_base_weight: 20.4117, to_base_weight: 15.8757 } })
    expect(light.working_weight).toBeCloseTo(22.68, 2)
  })
  it('an exercise in a unit of its own is held against what is there in that unit, as on the set screen', () => {
    const ask = (id, w, { unit = 'kg', to = 'lb', load, gym = {}, place = { gymId: 'g' } } = {}) => {
      const st = S({ unit, exUnit: { [id]: { unit: to, _ts: 1 } }, ...(load ? { loadType: { [id]: { mode: load, _ts: 1 } } } : {}) })
      const target = { id, ...(load ? { loadType: load } : {}), ...(load === 'per_side' ? { loadBase: to === 'lb' ? 45 : 20, loadUnit: to } : {}) }
      st.workouts = [{ id: 'w1', d: '2026-12-01', entries: [storedEntry(st, { ...entry(id, w), target })] }]
      st.equipProfiles = [{ id: 'g', name: 'G', equipment: ['barbell', 'dumbbell', 'cable', 'bench'], accV: 3, dumbbells: {}, plates: {}, barDefaults: {}, stackWeights: {}, ...gym }]
      const { fits, nearest = null, max_load } = findSubstitutes(st, id, { place }).exercise
      return [fits, nearest, max_load]
    }
    const both = { plates: { kg: { 20: 1, 5: 1, _ts: 1 }, lb: { 45: 1, 5: 1, _ts: 1 } } }
    // Numbers stay in the profile's unit: 45 lb is 20.4117 kg, 50 lb 22.6796.
    expect(ask(BENCH, 45, { load: 'per_side', gym: both })).toEqual([true, null, 22.6796])
    expect(ask(BENCH, 49, { load: 'per_side', gym: both })).toEqual([false, 20.4117, 22.6796])
    expect(ask(BENCH, 135, { load: 'total', gym: both })).toEqual([true, null, 65.7709])
    expect(ask(BENCH, 20, { load: 'per_side', gym: both, unit: 'lb', to: 'kg' })).toEqual([true, null, 55.1156])
    // Plates counted in the other unit only: for this exercise nobody listed any.
    expect(ask(BENCH, 45, { load: 'per_side', gym: { plates: { kg: { 20: 1, _ts: 1 } } } })).toEqual([null, null, null])
    const rack = { dumbbells: { kg: { weights: [20, 24], _ts: 1 }, lb: { weights: [45, 50], _ts: 1 } } }
    expect(ask(DB_BENCH, 50, { gym: rack })).toEqual([true, null, 22.6796])
    expect(ask(DB_BENCH, 48, { gym: rack })).toEqual([false, 20.4117, 22.6796])
    expect(ask('0198', 75, { gym: { stackWeights: { '0198': { unit: 'lb', weights: [60, 75, 90], _ts: 1 } } } })).toEqual([true, null, 40.8233])
    // A heaviest dumbbell said for a place without a list is in the profile's unit.
    expect(ask(DB_BENCH, 50, { place: { equipment: ['dumbbell', 'bench'], dumbbellMax: 24 } })).toEqual([null, null, 24])
    expect(ask(DB_BENCH, 55, { place: { equipment: ['dumbbell', 'bench'], dumbbellMax: 24 } })).toEqual([false, 24, 24])
  })
  it('a weight recounted to the gram still finds the plates that make it', () => {
    // 65 lb a side on the 45 lb bar is 70 on the 35 lb one, and what is stored is rounded in kg.
    for (let w = 40; w <= 90; w += 5) {
      const st = S({ exUnit: { [BENCH]: { unit: 'lb', _ts: 1 } }, loadType: { [BENCH]: { mode: 'per_side', _ts: 1 } }, barDefaults: { lb: { barbell: 35 } }, plates: { lb: { 45: 2, 25: 1, 10: 2, 5: 1, _ts: 1 } } })
      st.workouts = [{ id: 'w1', d: '2026-12-01', entries: [storedEntry(st, { ...entry(BENCH, w), target: { id: BENCH, loadType: 'per_side', loadBase: 45, loadUnit: 'lb' } })] }]
      expect(findSubstitutes(st, BENCH).exercise, w).toMatchObject({ fits: true })
    }
  })
  it('45 lb once saved to the tenth of a kilo still fits, and nothing else does', () => {
    const ask = (id, w, to = 'lb', extra = {}) => {
      const st = S({ exUnit: { [id]: { unit: to, _ts: 1 } }, dumbbells: { kg: { weights: [20], _ts: 1 }, lb: { weights: [20, 25, 40, 45, 50], _ts: 1 } }, plates: { lb: { 45: 1, 25: 1, 20: 1, _ts: 1 } }, ...extra })
      const target = extra.loadType ? { id, loadType: 'per_side', loadBase: 20.4117, loadUnit: 'kg' } : { id }
      st.workouts = [{ id: 'w1', d: '2026-12-01', entries: [{ ...entry(id, w), target }] }]
      const { fits, nearest = null, working_weight } = findSubstitutes(st, id).exercise
      return [fits, nearest, working_weight]
    }
    expect(ask(DB_BENCH, 20.4)).toEqual([true, null, 20.4])   // 45 lb, rounded down
    expect(ask(DB_BENCH, 9.1)).toEqual([true, null, 9.1])     // 20 lb, rounded up
    expect(ask(DB_BENCH, 20.3)).toEqual([false, 18.1437, 20.3])
    expect(ask(DB_BENCH, 20.5)).toEqual([false, 20.4117, 20.5])
    expect(ask(BENCH, 20.4, 'lb', { loadType: { [BENCH]: { mode: 'per_side', _ts: 1 } } })).toEqual([true, null, 20.4])
    // Not one pinned to pounds: 20.4 is no 20 kg dumbbell.
    expect(ask(DB_BENCH, 20.4, null)).toEqual([false, 20, 20.4])
  })
  it('each weight says what it counts, and the bar or machine when it is known', () => {
    const two = CATALOGUE.find(e => e.eq === 'leverage machine' && e.tg === 'pectorals' && !isAssisted(e.id)).id
    const r = findSubstitutes(S({ loadType: { [BENCH]: { mode: 'per_side', _ts: 1 }, [two]: { mode: 'per_side', _ts: 1 } }, dbLoad: { [DB_BENCH]: { mode: 'total', _ts: 1 } }, activeEquipId: null }), BENCH, { limit: 5000 })
    const of = id => { const x = r.substitutes.find(y => y.id === id); return [x.load_type, x.base_weight ?? null] }
    expect(r.exercise).toMatchObject({ load_type: 'per_side', base_weight: 20 })
    expect(of(DB_BENCH)).toEqual(['total', null])
    expect(of(two)).toEqual(['per_side', null])
    const bar = r.substitutes.find(x => x.equipment === 'barbell')
    expect(bar).toMatchObject({ load_type: 'unknown', base_weight: 20 })
    expect(r.substitutes.find(x => x.equipment === 'body weight').load_type).toBe('bodyweight_plus')
    for (const x of findSubstitutes(S(), BENCH, { place: { equipment: ['dumbbell', 'bench'] } }).unavailable) expect(x).toHaveProperty('load_type')
    const run = CATALOGUE.find(e => e.bp === 'cardio').id
    expect(findSubstitutes(S(), run).exercise).not.toHaveProperty('load_type')
  })
  it('one bell worked a side at a time, logged as the total, is one bell of the rack', () => {
    const rack = { dumbbells: { kg: { weights: [5, 10, 15], _ts: 1 } } }
    expect(at(DB_BENCH, 15, rack, { state: { dbLoad: { [DB_BENCH]: { mode: 'total', _ts: 1 } } }, target: { dbLoad: 'total', side: true } })).toEqual([true, null, 15])
  })
  it('never done, on the same kind of kit: the weight of the exercise it stands in for, said to be that', () => {
    const r = findSubstitutes(S(), DB_BENCH, { place: { gymId: 'home' }, limit: 15 })
    expect(r.substitutes.find(x => x.id === DB_FLOOR)).toMatchObject({ done_before: false, working_weight: null })
    const other = r.substitutes.find(x => x.equipment === 'dumbbell')
    expect(other).toMatchObject({ working_weight: 24, weight_from: 'replaced_exercise', fits: false, nearest: 15 })
  })
  it('a bare list of equipment, with the heaviest dumbbell', () => {
    const r = findSubstitutes(S(), BENCH, { place: { equipment: ['dumbbell', 'bench'], dumbbellMax: 15 }, limit: 15 })
    expect(r.substitutes.every(x => ['dumbbell', 'body weight'].includes(x.equipment))).toBe(true)
    expect(r.substitutes.find(x => x.id === DB_BENCH)).toMatchObject({ max_load: 15, fits: false, nearest: 15 })
    expect(findSubstitutes(S(), BENCH, { place: { equipment: [] }, limit: 15 }).substitutes.every(x => x.equipment === 'body weight')).toBe(true)
  })
  it('what is missing is named, the bench too', () => {
    const P = placeOf(S(), { equipment: ['cable'] })
    expect(missingFor(P, EXIDX[DB_BENCH])).toEqual(['dumbbell', 'bench'])
    expect(missingFor(P, { ...EXIDX[DB_FLOOR], custom: true, kit: ['Sandbag'] })).toEqual(['Sandbag'])
  })
  it('one of your own exercises goes by its muscle', () => {
    const mine = { id: 'c1', n: 'My press', eq: 'dumbbell', tg: 'pectorals', bp: 'chest', custom: true }
    registerCustom([mine])
    const r = findSubstitutes(S({ customEx: [mine] }), 'c1', { place: { gymId: 'home' }, limit: 3 })
    expect(r.substitutes.map(x => x.match)).toEqual(['same_muscle', 'same_muscle', 'same_muscle'])
    expect(r.substitutes[0].id).toBe(DB_BENCH)
    expect(findSubstitutes(S(), 'nope')).toBeNull()
  })
  it('reads junk history without falling over', () => {
    expect(doneBefore({ workouts: [null, { d: 'x' }, { d: '2026-01-01', entries: [null, { id: 'a' }, { id: BENCH, sets: [null, { w: 'x', done: true }] }] }] })).toEqual(new Map([[BENCH, { date: '2026-01-01', times: 1, weight: null }]]))
  })
})

describe('the picker gets the three it always got', () => {
  it('movement first, else the related ones', () => {
    for (const id of [BENCH, '0198', '5055', '5897', '8877', '0031', '1160', '3220']) {
      const ex = EXIDX[id]
      if (!ex) continue
      const close = suggestedSubstitutes(CATALOGUE, ex)
      expect(closestSubstitutes(CATALOGUE, ex), id).toEqual(close.length ? close : relatedSubstitutes(CATALOGUE, ex))
    }
  })
})
