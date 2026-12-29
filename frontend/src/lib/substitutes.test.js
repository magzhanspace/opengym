import { afterEach, describe, expect, it } from 'vitest'
import { closestSubstitutes, doneBefore, findSubstitutes, missingFor, placeOf } from './substitutes.js'
import { suggestedSubstitutes, relatedSubstitutes } from './exercise-substitutes.js'
import { CATALOGUE, EXIDX, registerCustom } from './exercises.js'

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
