// The gyms and the substitutes, end to end on the real api: one gym for "home, dumbbells up to 15 kg",
// changed and switched by the assistant, with a phone that wrote in between and an older one.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'
import { mergeStates } from '../../frontend/src/lib/sync-merge.js'
import { syncGymInventory } from '../../frontend/src/lib/gym-inventory.js'

const UID = 'u_gym', T = Date.now() - 1e7
const DOC = () => ({
  unit: 'kg', customEx: [], exWeights: { '0289': { w: 24, d: '2026-12-01' } }, bodyweight: [], week: {}, dayPlan: {}, deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: T,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 5, mode: 'reps' }] }],
  workouts: [{ id: 'w1', d: '2026-12-01', start: T, end: T + 1000, name: 'Push', prs: [], vol: 1, entries: [{ id: '0289', target: { id: '0289' }, sets: [{ w: 24, r: 8, done: true }] }] }],
  equipProfiles: [{ id: 'big', name: 'Big gym', equipment: ['barbell', 'dumbbell', 'bench', 'adjustable bench', 'cable'], accV: 3, plates: { kg: { 20: 4, _ts: T } }, dumbbells: { kg: { weights: [10, 20, 30], _ts: T } }, barDefaults: { kg: { barbell: 15 } }, stackWeights: {} }],
  activeEquipId: 'big', invGym: 'big', equipFilterOn: false,
  plates: { kg: { 20: 4, _ts: T } }, dumbbells: { kg: { weights: [10, 20, 30], _ts: T } }, barDefaults: { kg: { barbell: 15 } }, stackWeights: {},
})
const HOME = { name: 'Home', equipment: ['dumbbells', 'bench'], dumbbells: { min: 2.5, max: 15, step: 2.5 } }

describe.skipIf(!HAVE_API)('gyms', () => {
  let srv, ai, home
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() })
    ai = await srv.assistant((await srv.token(UID, ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const rev = () => srv.stored(UID)._rev
  const app = async () => (await srv.app(UID, 'GET', '/api/data')).body.state

  test('list_gyms says what is there and how heavy it goes', async () => {
    const r = await ai('list_gyms')
    expect(r).toMatchObject({ unit: 'kg', active_gym_id: 'big', hides_what_the_gym_lacks: false })
    expect(r.gyms[0]).toMatchObject({ name: 'Big gym', active: true, dumbbells: { max: 30 }, bars: [{ type: 'barbell', weight: 15, own: true, max_loaded: 175 }] })
  })

  test('a connection from before the right existed reads the gyms and changes none, over a tool or the api', async () => {
    const { setup, ...older } = ALL, made = await srv.token(UID, older), was = await srv.assistant(made.token), at = rev()
    expect((await was('list_gyms')).active_gym_id).toBe('big')
    for (const [tool, args] of [['create_gym', HOME], ['update_gym', { gym_id: 'big', patch: { name: 'X' } }], ['set_active_gym', { gym_id: 'big' }]]) {
      expect((await was(tool, args)).error, tool).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'setup', level: 'apply' }], hint: expect.stringContaining('Allowed') })
    }
    const h = { Authorization: 'Bearer ' + made.token, 'Content-Type': 'application/json' }
    const got = await (await fetch(srv.base + '/api/token/data', { headers: h })).json()
    got.state.activeEquipId = null
    expect((await fetch(srv.base + '/api/token/data', { method: 'PUT', headers: h, body: JSON.stringify({ state: got.state, baseRev: got.rev }) })).status).toBe(403)
    expect(rev()).toBe(at)
  })

  test('create_gym: a dry run saves nothing, the same key adds it once, the gym in use stays', async () => {
    const at = rev(), before = srv.stored(UID)
    const dry = await ai('create_gym', { ...HOME, dry_run: true })
    expect(dry).toMatchObject({ saved: false, dry_run: true, would_save: { gym: { equipment: ['dumbbell', 'bench'], dumbbells: { weights: [2.5, 5, 7.5, 10, 12.5, 15], max: 15 } } } })
    expect(rev()).toBe(at)
    const r = await ai('create_gym', { ...HOME, idempotency_key: 'home-gym-1', expected_revision: at })
    expect(r).toMatchObject({ saved: true, change_id: expect.anything(), gym: { name: 'Home', active: false } })
    expect(await ai('create_gym', { ...HOME, idempotency_key: 'home-gym-1' })).toMatchObject({ replayed: true })
    const doc = srv.stored(UID)
    expect(doc.equipProfiles.map(g => g.name)).toEqual(['Big gym', 'Home'])
    for (const k of ['activeEquipId', 'dumbbells', 'plates', 'barDefaults']) expect(doc[k], k).toEqual(before[k])
    home = r.gym.gym_id
  })

  test('an answer to a mistake names it: a taken name, a word that is no equipment, another unit, an old revision', async () => {
    const at = rev()
    expect((await ai('create_gym', { name: 'home' })).problems[0]).toMatchObject({ code: 'name_taken', gym_id: home })
    expect((await ai('create_gym', { name: 'X', equipment: ['adjustable dumbbells'] })).problems[0].candidates).toContain('dumbbell')
    expect((await ai('update_gym', { gym_id: home, patch: { unit: 'lb', dumbbells: { max: 30 } } })).problems[0].code).toBe('unit')
    expect((await ai('update_gym', { gym_id: 'nope', patch: { name: 'x' } })).problems[0].candidates).toHaveLength(2)
    expect(await ai('update_gym', { gym_id: home, patch: { name: 'x' }, expected_revision: 1 })).toMatchObject({ conflict: true, current: { gyms: expect.any(Array) } })
    expect(rev()).toBe(at)
  })

  test('find_substitutes: at home the usual weight does not fit, and it says what does', async () => {
    const r = await ai('find_substitutes', { exercise_id: '0025', gym_id: 'Home' })
    expect(r).toMatchObject({ unit: 'kg', at: { gym_id: home }, exercise: { available: false, missing: ['barbell'] } })
    expect(r.substitutes.find(x => x.id === '0289')).toMatchObject({ match: 'same_movement', available: true, max_load: 15, working_weight: 24, fits: false, nearest: 15, done_before: true, last_done: '2026-12-01' })
    expect((await ai('find_substitutes', { exercise_id: '0025', equipment: ['bench'], dumbbell_max: 24, limit: 15 })).substitutes.find(x => x.id === '0289')).toMatchObject({ fits: true })
    // Under the heaviest dumbbell nobody said what there is.
    expect((await ai('find_substitutes', { exercise_id: '0025', equipment: ['bench'], dumbbell_max: 40, limit: 15 })).substitutes.find(x => x.id === '0289')).toMatchObject({ fits: null, max_load: 40 })
    // 24 is under the heaviest of the big gym, and no dumbbell there weighs that.
    expect((await ai('find_substitutes', { exercise_id: '0025', gym_id: 'big', limit: 15 })).substitutes.find(x => x.id === '0289')).toMatchObject({ fits: false, nearest: 20, max_load: 30 })
    expect((await ai('find_substitutes', { exercise_id: '0025', gym_id: home, equipment: [] })).problems[0].code).toBe('choose_one')
    expect((await ai('find_substitutes', { exercise_id: 'press' })).problems[0].candidates.length).toBeGreaterThan(1)
    // Without Workouts nothing is said about what was done.
    const plans = await srv.assistant((await srv.token(UID, { plans: 'view' })).token)
    const p = await plans('find_substitutes', { exercise_id: '0025', gym_id: home })
    expect(p.history_hidden).toMatch(/Workouts/)
    expect(JSON.stringify(p)).not.toMatch(/done_before|working_weight/)
  })

  test('a pair of dumbbells replaced by an exercise that counts one, and a gym without the machines of another', async () => {
    const pair = { ...DOC(), dbLoad: { '0289': { mode: 'total', _ts: T } }, stackWeights: { '0198': { unit: 'kg', weights: [10, 50], _ts: T } } }
    pair.workouts[0].entries[0] = { id: '0289', target: { id: '0289', dbLoad: 'total' }, sets: [{ w: 30, r: 8, done: true }] }
    pair.equipProfiles[0].stackWeights = pair.stackWeights
    const two = await startServer({ [UID]: pair })
    try {
      const it = await two.assistant((await two.token(UID, { ...ALL, setup: 'apply' })).token)
      const made = await it('create_gym', { name: 'Home', equipment: ['bench'], dumbbells: { weights: [5, 10, 15] } })
      expect(made).toMatchObject({ saved: true, gym: { stacks: [] } })
      expect(made.warnings).toBeUndefined()
      const r = await it('find_substitutes', { exercise_id: '0289', gym_id: 'Home', limit: 15 })
      expect(r.exercise).toMatchObject({ working_weight: 30, max_load: 30, fits: true, load_type: 'total' })
      const bells = r.substitutes.filter(x => x.weight_from === 'replaced_exercise')
      expect(bells.length).toBeGreaterThan(0)
      for (const x of bells) expect(x).toMatchObject({ working_weight: 15, max_load: 15, fits: true })
    } finally { await two.stop() }
  }, 30000)

  test('find_substitutes: plates per side from a 20 bar, told for the 15 one there, with what they were', async () => {
    const doc = { ...DOC(), loadType: { '0025': { mode: 'per_side', _ts: T } } }
    doc.workouts[0].entries[0] = { id: '0025', target: { id: '0025', loadType: 'per_side', loadBase: 20, loadUnit: 'kg' }, sets: [{ w: 25, r: 8, done: true }] }
    const bars = await startServer({ [UID]: doc })
    try {
      const it = await bars.assistant((await bars.token(UID, ALL)).token)
      const { exercise } = await it('find_substitutes', { exercise_id: '0025' })
      expect(exercise).toMatchObject({ load_type: 'per_side', base_weight: 15, working_weight: 27.5, recounted: { from_weight: 25, from_base_weight: 20, to_base_weight: 15 } })
      expect((await it('find_substitutes', { exercise_id: '0025', equipment: ['barbell', 'bench'] })).exercise).not.toHaveProperty('recounted')
      const plans = await bars.assistant((await bars.token(UID, { plans: 'view' })).token)
      expect(JSON.stringify(await plans('find_substitutes', { exercise_id: '0025' }))).not.toMatch(/recounted/)
    } finally { await bars.stop() }
  }, 30000)

  test('find_substitutes: 45 lb a side in a kg profile fits where there are 45 lb plates, told in the unit the answer names', async () => {
    const doc = { ...DOC(), loadType: { '0025': { mode: 'per_side', _ts: T } }, exUnit: { '0025': { unit: 'lb', _ts: T } } }
    doc.workouts[0].entries[0] = { id: '0025', target: { id: '0025', loadType: 'per_side', loadBase: 20.4117, loadUnit: 'kg' }, sets: [{ w: 20.4117, r: 8, done: true }] }
    doc.plates = doc.equipProfiles[0].plates = { kg: { 20: 4, _ts: T }, lb: { 45: 2, _ts: T } }
    const own = await startServer({ [UID]: doc })
    try {
      const it = await own.assistant((await own.token(UID, ALL)).token)
      const r = await it('find_substitutes', { exercise_id: '0025' })
      expect(r).toMatchObject({ unit: 'kg', exercise: { working_weight: 20.4117, base_weight: 20.4117, max_load: 40.8233, fits: true } })
      expect(r.exercise).not.toHaveProperty('nearest')
    } finally { await own.stop() }
  }, 30000)

  test('45 lb told to the assistant is stored as the app stores it for an exercise in pounds, and fits', async () => {
    const doc = { ...DOC(), exUnit: { '0289': { unit: 'lb', _ts: T } } }
    doc.dumbbells = doc.equipProfiles[0].dumbbells = { kg: { weights: [10, 20], _ts: T }, lb: { weights: [40, 45, 50], _ts: T } }
    const own = await startServer({ [UID]: doc })
    try {
      const it = await own.assistant((await own.token(UID, ALL)).token)
      const last = () => own.stored(UID).workouts.at(-1)
      expect((await it('log_workout', { date: '2026-12-05', unit: 'lb', exercises: [{ exercise: '0289', sets: [{ weight: 45, reps: 8 }] }] })).saved).toBe(true)
      expect(last().entries[0].sets[0].w).toBe(20.4117)
      expect((await it('find_substitutes', { exercise_id: '0289' })).exercise).toMatchObject({ working_weight: 20.4117, fits: true })
      const w = await it('get_workout', { workout_id: last().id }), { eid, sets: [{ sid }] } = w.entries[0]
      expect((await it('update_workout', { workout_id: last().id, unit: 'lb', operations: [{ op: 'set_update', eid, sid, weight: 50 }] })).saved).toBe(true)
      expect(last().entries[0].sets[0].w).toBe(22.6796)
    } finally { await own.stop() }
  }, 30000)

  test('update_gym changes only what is named', async () => {
    const before = srv.stored(UID)
    const r = await ai('update_gym', { gym_id: home, patch: { dumbbells: { weights: [5, 10, 15, 20] }, add_equipment: ['kettlebell'] } })
    expect(r.changed.map(c => c.field)).toEqual(['equipment', 'dumbbells'])
    expect(r.gym.dumbbells.max).toBe(20)
    const doc = srv.stored(UID)
    expect(doc.equipProfiles[0]).toEqual(before.equipProfiles[0])
    expect(doc.dumbbells).toEqual(before.dumbbells)
    expect((await ai('update_gym', { gym_id: home, patch: { name: 'Home' } })).unchanged).toBe(true)
  })

  test('set_active_gym: a phone that changed something else meanwhile ends up at the new gym, its bars too', async () => {
    const phone = await app()
    const r = await ai('set_active_gym', { gym_id: home })
    expect(r).toMatchObject({ saved: true, hides_what_the_gym_lacks: false, gym: { active: true, dumbbells: { max: 20 } } })
    const doc = srv.stored(UID)
    expect(doc).toMatchObject({ activeEquipId: home, invGym: home, dumbbells: { kg: { weights: [5, 10, 15, 20] } } })
    // The new gym was made with the active one's bars.
    expect(doc.barDefaults).toEqual({ kg: { barbell: 15 } })
    phone.restSec = 75
    phone.edited = { ...phone.edited, restSec: Date.now() + 5 }
    phone._ts = Date.now() + 5
    const merged = mergeStates(phone, await app())
    syncGymInventory(merged, phone)
    expect(merged).toMatchObject({ activeEquipId: home, invGym: home, restSec: 75, dumbbells: { kg: { weights: [5, 10, 15, 20] } } })
    expect(merged.equipProfiles.find(g => g.id === 'big').dumbbells.kg.weights).toEqual([10, 20, 30])
    expect((await ai('set_active_gym', { gym_id: home })).unchanged).toBe(true)
  })

  test('a gym with the usual bars leaves none of the old gym\'s in use', async () => {
    const { gym } = await ai('create_gym', { name: 'Hotel', bars: [{ type: 'barbell', weight: null }], dumbbells: { weights: [5] } })
    await ai('set_active_gym', { gym_id: gym.gym_id })
    expect(srv.stored(UID).barDefaults).toEqual({})
    await ai('set_active_gym', { gym_id: 'big' })
    expect(srv.stored(UID)).toMatchObject({ barDefaults: { kg: { barbell: 15 } }, dumbbells: { kg: { weights: [10, 20, 30] } } })
  })

  test('an undo puts the gym back', async () => {
    await ai('update_gym', { gym_id: 'big', patch: { dumbbells: { weights: [1] } } })
    expect(srv.stored(UID).dumbbells.kg.weights).toEqual([1])
    const u = await ai('undo_last_change', { confirm: true })
    expect(u.saved ?? u.undone, JSON.stringify(u)).toBeTruthy()
    expect((await ai('list_gyms')).gyms.find(g => g.gym_id === 'big').dumbbells.max).toBe(30)
    expect(srv.stored(UID).dumbbells.kg.weights).toEqual([10, 20, 30])
  })
})
