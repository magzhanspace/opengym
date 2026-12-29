// Carries and sleds where the metres meet the rest: several workouts in one batch, and what to do instead of
// an exercise that is done by the metre.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const CARRY = '2917', SLED = 'cx-sled', T = Date.parse('2026-12-01T10:00:00Z')
const bells = { kg: { weights: [10, 20, 25], _ts: T } }
const DOC = () => ({
  unit: 'kg', tz: 'UTC', exWeights: {}, week: {}, dayPlan: {}, bodyweight: [], routines: [], deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  customEx: [{ id: SLED, n: 'Own sled push', bp: 'upper legs', tg: 'quads', eq: 'sled machine', custom: true, ds: 1 }],
  equipProfiles: [{ id: 'g1', name: 'Gym', accV: 3, equipment: ['dumbbell', 'sled machine'], dumbbells: bells, plates: {}, barDefaults: {}, stackWeights: {} }], activeEquipId: 'g1', invGym: 'g1', dumbbells: bells,
  workouts: [{ id: 'w1', d: '2026-12-01', start: T, end: T + 36e5, name: 'Carries', prs: [CARRY], vol: 0, _ts: T, entries: [{ id: CARRY, eid: 'e1', topW: 30, target: { id: CARRY, mode: 'distance', m: 40 }, sets: [{ sid: 's1', w: 30, m: 40, done: true }] }] }],
})
const bare = v => (Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_') && !['id', 'eid', 'sid', 'edited', 'wAt'].includes(k)).map(([k, x]) => [k, bare(x)])) : v)
const OPS = [
  ['log_workout', { name: 'Sled', date: '2026-12-03', start: '10:00', duration_min: 30, exercises: [{ exercise: 'Own sled push', sets: [{ metres: 40, weight: 80 }, { metres: 20, weight: 100 }] }] }],
  ['update_workout', { workout_id: 'w1', operations: [{ op: 'set_update', eid: 'e1', sid: 's1', metres: 60 }, { op: 'set_add', eid: 'e1', metres: 15, weight: 40 }] }],
  ['log_workout', { name: 'Prowler', date: '2026-12-04', start: '10:00', duration_min: 30, exercises: [{ exercise: 'Prowler of our gym', create_custom: true, body_part: 'upper legs', sets: [{ metres: 30, weight: 60 }] }] }],
  ['create_routine', { name: 'Carry day', exercises: [{ id: CARRY, sets: 3, metres: 40, weight: 30 }] }],
]

describe.skipIf(!HAVE_API)('metres in a batch and among substitutes', () => {
  let srv, ai, one
  beforeAll(async () => {
    srv = await startServer({ u_batch: DOC(), u_one: DOC(), u_lb: { ...DOC(), exUnit: { [CARRY]: { unit: 'lb', _ts: 1 } } } })
    ai = await srv.assistant((await srv.token('u_batch', ALL)).token)
    one = await srv.assistant((await srv.token('u_one', ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const batch = (ops, extra) => ai('batch', { operations: ops.map(([tool, params]) => ({ tool, params })), ...extra })

  test('several workouts in metres are one save, as the single calls leave them, and one undo', async () => {
    const start = srv.stored('u_batch')
    expect(await batch(OPS, { dry_run: true })).toMatchObject({ dry_run: true, saved: false })
    const r = await batch(OPS)
    expect(r, JSON.stringify(r)).toMatchObject({ saved: true, revision: start._rev + 1 })
    const now = srv.stored('u_batch'), of = (S, name) => S.workouts.find(w => w.name === name).entries[0]
    expect(of(now, 'Sled')).toMatchObject({ target: { mode: 'distance' }, sets: [{ m: 40, w: 80 }, { m: 20, w: 100 }] })
    expect(of(now, 'Carries').sets.map(s => [s.m, s.w])).toEqual([[60, 30], [15, 40]])
    expect(now.customEx.find(c => c.n === 'Prowler of our gym')).toMatchObject({ ds: 1 })
    expect(now.routines[0].ex[0]).toMatchObject({ mode: 'distance', m: 40, weight: 30 })
    for (const [tool, params] of OPS) expect(await one(tool, params), tool).toMatchObject({ saved: true })
    const same = S => bare([S.workouts, S.routines, S.customEx, S.exWeights && Object.values(S.exWeights)])
    expect(same(now)).toEqual(same(srv.stored('u_one')))
    // The same workouts said again are there already, and make no new revision.
    expect((await batch([OPS[0]])).saved).toBe(false)
    expect(srv.stored('u_batch')._rev).toBe(now._rev)
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true, undone: r.change_id })
    expect(bare(srv.stored('u_batch').workouts)).toEqual(bare(start.workouts))
  })
  test('one that mixes metres and reps stops the whole batch', async () => {
    const start = srv.stored('u_batch')
    const r = await batch([OPS[1], ['log_workout', { date: '2026-12-05', exercises: [{ exercise: SLED, sets: [{ reps: 10, weight: 80 }] }] }]])
    expect(r.problems).toEqual([expect.objectContaining({ operation: 2, problem: expect.stringMatching(/metres/) })])
    expect(srv.stored('u_batch')).toEqual(start)
  })

  test('find_substitutes says what is done by the metre, and holds its weight against the rack', async () => {
    const carry = await ai('find_substitutes', { exercise_id: CARRY, limit: 10 })
    expect(carry.exercise).toMatchObject({ mode: 'distance', working_weight: 30, weight_from: 'last_time', max_load: 25, fits: false, nearest: 25 })
    const curl = carry.substitutes.find(x => /curl/.test(x.name))
    expect(curl).toBeTruthy()
    expect(curl).not.toHaveProperty('mode')
    const sled = await ai('find_substitutes', { exercise_id: SLED })
    expect(sled.exercise).toMatchObject({ mode: 'distance' })
    expect(sled.substitutes.filter(x => /sled/.test(x.name)).map(x => x.mode)).toEqual(expect.arrayContaining(['distance']))
  })
  // The undo works the kept weight out of the workouts again (api/kept-weights.js), beside the day of weigh-ins.
  test('a carry and a weigh-in taken back together: the kept weight is that of the lighter carry since', async () => {
    const date = new Date().toISOString().slice(0, 10), log = (name, weight, metres) => ['log_workout', { name, date, exercises: [{ exercise: CARRY, sets: [{ metres, weight }] }] }]
    const kept = () => srv.stored('u_batch').exWeights[CARRY]?.w, days = () => srv.stored('u_batch').bodyweight
    const day = '2026-12-02', weigh = weight => ['log_bodyweight', { date: day, time: '08:00', weight }]
    expect(await batch([weigh(80)])).toMatchObject({ saved: true })
    const heavy = await batch([log('Heavy', 90, 20), weigh(82)])
    expect(heavy, JSON.stringify(heavy)).toMatchObject({ saved: true })
    expect(kept()).toBe(90)
    expect(await batch([log('Light', 70, 60)])).toMatchObject({ saved: true })
    expect(kept()).toBe(90)
    expect(await ai('undo_last_change', { confirm: true, change_id: heavy.change_id })).toMatchObject({ saved: true })
    expect(kept()).toBe(70)
    expect(days().find(b => b.d === day)).toMatchObject({ w: 80, ins: [{ at: '08:00', w: 80 }] })
    expect(srv.stored('u_batch').workouts.map(w => w.name)).not.toContain('Heavy')
  })
  test('a carry logged in pounds is stored exactly, and there and back in pounds is no change', async () => {
    const lb = await srv.assistant((await srv.token('u_lb', ALL)).token), set = weight => ({ tool: 'update_workout', params: { workout_id: 'w1', unit: 'lb', operations: [{ op: 'set_update', eid: 'e1', sid: 's1', weight }] } })
    expect(await lb('log_workout', { name: 'Pounds', date: '2026-12-03', unit: 'lb', exercises: [{ exercise: CARRY, sets: [{ metres: 40, weight: 45 }] }] })).toMatchObject({ saved: true })
    expect(srv.stored('u_lb').workouts.find(w => w.name === 'Pounds').entries[0].sets).toEqual([expect.objectContaining({ m: 40, w: 20.4117 })])
    expect(await lb('batch', { operations: [set(45)] })).toMatchObject({ saved: true })
    expect(srv.stored('u_lb').workouts.find(w => w.id === 'w1').entries[0].sets[0]).toMatchObject({ m: 40, w: 20.4117 })
    expect(await lb('batch', { operations: [set(50), set(45)] })).toMatchObject({ saved: false, unchanged: true })
  })
})
