import { describe, expect, it } from 'vitest'
import { activateGym, createGym, gymDetail, putGym, updateGym, weightsOf } from './gym-write.js'
import { gymView, syncGymInventory } from './gym-inventory.js'
import { exAvailable } from './equipment.js'
import { dropGrid } from './plates.js'
import { maxLoadFor } from './max-load.js'
import { EXIDX } from './exercises.js'

const T = 1_800_000_000_000
const clone = v => JSON.parse(JSON.stringify(v))
const base = (extra = {}) => ({ unit: 'kg', customEx: [], equipProfiles: [], activeEquipId: null, plates: {}, dumbbells: {}, stackWeights: {}, ...extra })
const big = () => syncGymInventory(base({
  equipProfiles: [{ id: 'big', name: 'Big gym', equipment: ['barbell', 'cable', 'dumbbell', 'bench', 'adjustable bench', 'leverage machine'], accV: 3 }],
  activeEquipId: 'big', plates: { kg: { 20: 4, 10: 2, _ts: T - 9 } }, dumbbells: { kg: { weights: [10, 20, 30, 40], _ts: T - 9 } }, barDefaults: { kg: { barbell: 15 } },
}), null, T - 5)
const PRESS = '0289', CURL_BB = '0031'

describe('a home with adjustable dumbbells up to 15 kg is one gym', () => {
  it('and everything that reads a gym knows the 15', () => {
    const S = big()
    const { gym, changes, warnings } = createGym(S, { name: 'Home', equipment: ['bench'], dumbbells: { min: 2.5, max: 15, step: 2.5 } }, { now: T })
    expect(gym).toMatchObject({ name: 'Home', active: false, equipment: ['bench', 'dumbbell'], bench: 'flat', dumbbells: { weights: [2.5, 5, 7.5, 10, 12.5, 15], max: 15 }, bars: [] })
    expect(changes).toEqual([{ field: 'gym', gym_id: gym.gym_id, before: null, after: 'Home' }])
    expect(warnings).toEqual([])
    // The gym in use is as it was.
    expect(S.activeEquipId).toBe('big')
    expect(S.dumbbells.kg.weights).toEqual([10, 20, 30, 40])
    const H = { ...gymView(S, gym.gym_id), equipFilterOn: true, activeEquipId: gym.gym_id }
    expect(maxLoadFor(H, PRESS)).toBe(15)
    expect(dropGrid(H, { id: PRESS })(22)).toBe(15)
    expect(exAvailable(H, EXIDX[PRESS])).toBe(true)
    expect(exAvailable(H, EXIDX[CURL_BB])).toBe(false)
  })
  it('only a maximum given: the steps are assumed and said to be', () => {
    const S = base()
    const { gym, warnings } = createGym(S, { name: 'Home', dumbbells: { max: 15 } }, { now: T })
    expect(gym.dumbbells.weights).toEqual([2, 4, 6, 8, 10, 12, 14, 15])
    expect(warnings.map(w => w.code)).toEqual(['assumed_step'])
    // The first gym is the active one, and its lists are the ones in use.
    expect(S.activeEquipId).toBe(gym.gym_id)
    expect(S.invGym).toBe(gym.gym_id)
    expect(S.dumbbells.kg.weights.at(-1)).toBe(15)
    // What the app does on its next change alters nothing.
    const again = clone(S)
    syncGymInventory(again, clone(S), T + 1)
    expect(again).toEqual(S)
  })
})

describe('the machine stacks a new gym starts with', () => {
  const PULLDOWN = '0198'
  const withStacks = () => { const S = big(); updateGym(S, 'big', { stacks: [{ exercise_id: PULLDOWN, weights: [10, 30, 50] }] }, { now: T - 1 }); return S }
  it('are none where there is no such machine', () => {
    const S = withStacks()
    const { gym, warnings } = createGym(S, { name: 'Home', equipment: ['dumbbell', 'bench'], dumbbells: { min: 2.5, max: 15, step: 2.5 } }, { now: T })
    expect(gym.stacks).toEqual([])
    expect(warnings).toEqual([])
    // Written down as empty, so the app does not fill them in from the active gym.
    expect(S.equipProfiles[1].stackWeights).toEqual({})
    syncGymInventory(S, clone(S), T + 1)
    expect(S.equipProfiles[1].stackWeights).toEqual({})
    expect(S.stackWeights[PULLDOWN].weights).toEqual([10, 30, 50])
  })
  it('are the active gym\'s where the machine is there, and the answer says which', () => {
    const { gym, warnings } = createGym(withStacks(), { name: 'Hotel', equipment: ['cable'] }, { now: T })
    expect(gym.stacks.map(s => s.exercise_id)).toEqual([PULLDOWN])
    expect(warnings).toEqual([expect.objectContaining({ code: 'copied', field: 'stacks', exercise_ids: [PULLDOWN] })])
    const own = createGym(withStacks(), { name: 'Hotel', equipment: ['cable'], stacks: [{ exercise_id: PULLDOWN, weights: [5] }] }, { now: T })
    expect(own.gym.stacks[0].weights).toEqual([5])
    expect(own.warnings).toEqual([])
  })
  it('of a profile without gyms stay with its first one: no other gym holds them', () => {
    const S = base({ stackWeights: { [PULLDOWN]: { unit: 'kg', weights: [10, 50], _ts: T - 5 } } })
    const { warnings } = createGym(S, { name: 'Home', equipment: ['dumbbell'] }, { now: T })
    expect(S.stackWeights[PULLDOWN].weights).toEqual([10, 50])
    expect(warnings.map(w => w.field)).toEqual(['stacks'])
  })
  it('copied bar weights are said too', () => {
    const { gym, warnings } = createGym(big(), { name: 'Garage', equipment: ['barbell'], plates: null }, { now: T })
    expect(gym.bars[0]).toMatchObject({ weight: 15, own: true })
    expect(warnings.map(w => [w.code, w.field])).toEqual([['copied', 'bars']])
  })
})

describe('changing a gym', () => {
  it('changes what is named and nothing else, the working copy with it', () => {
    const S = big(), was = clone(S)
    const r = updateGym(S, 'big', { dumbbells: { weights: [5, 10] }, bars: [{ type: 'barbell', weight: 20 }], add_equipment: ['kettlebells'] }, { now: T })
    expect(r.changes.map(c => c.field)).toEqual(['equipment', 'dumbbells', 'bars'])
    expect(r.gym.dumbbells).toEqual({ weights: [5, 10], max: 10 })
    expect(S.dumbbells).toEqual(S.equipProfiles[0].dumbbells)
    expect(S.plates).toEqual(was.plates)
    // The built-in weight again: written down as an empty map, never as a missing key.
    expect(S.barDefaults).toEqual({})
    expect(S.equipProfiles[0].equipment).toEqual([...was.equipProfiles[0].equipment, 'kettlebell'])
  })
  it('of a gym that is not the active one leaves the lists in use alone', () => {
    const S = big()
    const { gym } = createGym(S, { name: 'Home' }, { now: T })
    const top = clone([S.plates, S.dumbbells, S.barDefaults])
    updateGym(S, gym.gym_id, { plates: [{ weight: 5, pairs: 2 }], bars: [{ type: 'ez barbell', weight: 8 }] }, { now: T + 1 })
    expect([S.plates, S.dumbbells, S.barDefaults]).toEqual(top)
    expect(gymDetail(S, S.equipProfiles[1])).toMatchObject({ plates: [{ weight: 5, pairs: 2 }], bars: [{ type: 'ez barbell', weight: 8, own: true, max_loaded: 28 }] })
  })
  it('a stamp always lies after the one it replaces, and saying the same is no change', () => {
    const S = big()
    updateGym(S, 'big', { dumbbells: { weights: [5] } }, { now: 5 })
    expect(S.dumbbells.kg._ts).toBe(T - 8)
    expect(updateGym(S, 'big', { dumbbells: { weights: [5] }, name: 'Big gym' }, { now: T }).changes).toEqual([])
  })
  it('null takes a list away, an empty plate list means no plates', () => {
    const S = big()
    expect(updateGym(S, 'big', { dumbbells: null, plates: null }, { now: T }).gym).toMatchObject({ dumbbells: { weights: null, max: null }, plates: null })
    updateGym(S, 'big', { plates: [] }, { now: T })
    expect(maxLoadFor(S, CURL_BB)).toBe(15)
  })
  it('a machine stack is per exercise', () => {
    const S = big()
    const r = updateGym(S, 'big', { stacks: [{ exercise_id: '0198', max: 50, min: 5, step: 5 }] }, { now: T })
    expect(r.gym.stacks).toMatchObject([{ exercise_id: '0198', max: 50 }])
    expect(updateGym(S, 'big', { stacks: [{ exercise_id: PRESS, max: 50 }] }, { now: T }).problems[0].code).toBe('no_stack')
    expect(updateGym(S, 'big', { stacks: [{ exercise_id: '0198', weights: null }] }, { now: T }).gym.stacks).toEqual([])
  })
  it('machines by kind decide, and equipment cannot contradict them', () => {
    const S = big()
    const r = updateGym(S, 'big', { machines: ['leg-press'] }, { now: T })
    expect(r.gym.machines).toEqual(['leg-press'])
    expect(updateGym(S, 'big', { add_equipment: ['smith machine'] }, { now: T }).problems[0].code).toBe('machines_listed')
  })
  it('naming dumbbells in a gym that said it has none turns that off', () => {
    const S = big()
    S.dumbbells = { ...S.dumbbells, none: { on: true, _ts: T + 50 } }
    const { gym } = createGym(S, { name: 'Home', dumbbells: { weights: [5] } }, { now: T })
    expect(gym.dumbbells).toEqual({ weights: [5], max: 5 })
    expect(S.dumbbells.none.on).toBe(true)
  })
})

describe('what is refused', () => {
  const codes = (patch, S = big()) => createGym(S, patch, { now: T }).problems?.map(p => p.code)
  it('names the field and what to pick from', () => {
    expect(codes({ name: ' ' })).toEqual(['name'])
    expect(codes({ name: 'big GYM' })).toEqual(['name_taken'])
    expect(codes({ name: 'x', equipment: ['adjustable dumbbells'] })).toEqual(['unknown_equipment'])
    expect(createGym(big(), { name: 'x', equipment: ['adjustable dumbbells'] }).problems[0].candidates).toContain('dumbbell')
    expect(codes({ name: 'x', unit: 'lb', dumbbells: { max: 30 } })).toEqual(['unit'])
    expect(codes({ name: 'x', plates: [{ weight: 5.1, pairs: 1 }] })).toEqual(['bad_plate'])
    expect(codes({ name: 'x', bars: [{ type: 'broom', weight: 1 }] })).toEqual(['unknown_bar'])
    expect(codes({ name: 'x', machines: ['robot'] })).toEqual(['unknown_machine'])
    expect(updateGym(big(), 'big', {}).problems[0].code).toBe('nothing')
    expect(updateGym(big(), 'gone', { name: 'x' }).problems[0].code).toBe('unknown_gym')
  })
  it('weights that make no list', () => {
    const at = spec => { const p = []; weightsOf(spec, 'kg', 'f', p, []); return p.length }
    for (const s of [{}, { max: 0 }, { max: 5, min: 6 }, { max: 5, step: -1 }, { max: 900, step: 0.5 }, { weights: [] }, { weights: [0] }, { weights: [1], max: 2 }]) expect(at(s)).toBe(1)
    expect(at({ max: 15 })).toBe(0)
  })
})

describe('the app sheet and switching', () => {
  it('putGym keeps a machine list it was not given, and takes an emptied kit away', () => {
    const S = base({ equipProfiles: [{ id: 'a', name: 'A', equipment: ['cable'], machines: ['smith'], kit: ['Rings'], accV: 3 }], activeEquipId: 'a' })
    putGym(S, 'a', { name: 'B', equipment: ['cable', 'bench'], machines: null, kit: [] })
    expect(S.equipProfiles[0]).toEqual({ id: 'a', name: 'B', equipment: ['cable', 'bench'], machines: ['smith'], accV: 3 })
    expect(putGym(S, 'gone', { name: 'x', equipment: [] })).toBeNull()
  })
  it('switching to a gym with the usual bars writes that down', () => {
    const S = big()
    const { gym } = createGym(S, { name: 'Home', bars: [{ type: 'barbell', weight: null }], dumbbells: { weights: [5, 15] } }, { now: T })
    expect(activateGym(S, gym.gym_id, { now: T + 1 })).toBe(true)
    expect(S).toMatchObject({ activeEquipId: gym.gym_id, invGym: gym.gym_id, barDefaults: {}, dumbbells: { kg: { weights: [5, 15] } } })
    expect(activateGym(S, gym.gym_id, { now: T + 2 })).toBe(false)
    activateGym(S, 'big', { now: T + 3 })
    expect(S).toMatchObject({ barDefaults: { kg: { barbell: 15 } }, dumbbells: { kg: { weights: [10, 20, 30, 40] } } })
  })
})
