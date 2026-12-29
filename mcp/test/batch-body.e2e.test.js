// A batch of body weight, measurements and own exercises, next to the tools it was first written for:
// one save, one undo, and the document the same calls leave when they are made one by one.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const TZ = 'Asia/Almaty', D = '2026-10-13', E = '2026-10-14', F = '2026-10-15'
const DOC = () => ({
  unit: 'kg', tz: TZ, workouts: [], week: {}, dayPlan: {}, exWeights: {}, deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: 'c1', sets: 3, reps: 8, mode: 'reps' }] }],
  customEx: [{ id: 'c1', n: 'Garage press', bp: 'chest', eq: 'barbell', custom: true, desc: '', tg: 'chest', sm: [], muscleGroups: ['chest'], primaries: ['chest'], secondaries: [], mv: 2, aliases: [] }],
  bodyweight: [{ d: D, w: 82, t: Date.parse(D + 'T07:05:00+05:00') }, { d: E, w: 81.5, t: Date.parse(E + 'T07:05:00+05:00') }],
  measurements: [{ d: D, t: 1000, waist: 86 }, { d: E, t: 1000, waist: 85.5, chest: 102 }],
  customMeasurements: [{ id: 'm1', name: 'Muscle ratio', enabled: true, unit: '%' }],
})
// Without the sync's notes and what every save makes anew: stamps and ids.
const bare = v => (Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_') && !['edited', 'deleted', 't', 'id', 'gone'].includes(k)).map(([k, x]) => [k, bare(x)])) : v)
const OPS = [
  { tool: 'log_bodyweight', params: { date: F, time: '07:10', weight: 81 } },
  { tool: 'log_bodyweight', params: { date: F, time: '21:00', weight: 81.9 } },
  { tool: 'delete_bodyweight', params: { date: E, confirm: true } },
  { tool: 'log_measurements', params: { date: D, values: { waist: 85, 'Muscle ratio': 41 }, note: 'fixed' } },
  { tool: 'delete_measurements', params: { date: E, confirm: true } },
  { tool: 'create_exercise', params: { name: 'Belt squat of our gym', body_part: 'upper legs', equipment: 'leverage machine', primary_muscles: ['quads'] } },
  // The new exercise has no id to name yet: its name is enough, once it is there.
  { tool: 'create_routine', params: { name: 'Legs', exercises: [{ exercise: 'Belt squat of our gym', sets: 3, reps: 8 }] } },
  { tool: 'update_exercise', params: { exercise: 'c1', name: 'Attic press', mode: 'time' } },
]

describe.skipIf(!HAVE_API)('a batch with body weight, measurements and own exercises', () => {
  let srv, ai, one, some
  beforeAll(async () => {
    srv = await startServer({ u_batch: DOC(), u_one: DOC(), u_some: DOC() })
    ai = await srv.assistant((await srv.token('u_batch', ALL)).token)
    one = await srv.assistant((await srv.token('u_one', ALL)).token)
    some = await srv.assistant((await srv.token('u_some', { bodyweight: 'apply', measurements: 'view', delete: 'off' })).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const stored = (uid = 'u_batch') => srv.stored(uid)

  test('one save, as the single calls would leave it, and one undo', async () => {
    const start = stored(), { revision } = await ai('get_measurements')
    const dry = await ai('batch', { operations: OPS, expected_revision: revision, dry_run: true })
    expect(dry, JSON.stringify(dry)).toMatchObject({ dry_run: true, revision })
    expect(stored()).toEqual(start)
    const r = await ai('batch', { operations: OPS, expected_revision: revision, idempotency_key: 'body-batch-1' })
    expect(r, JSON.stringify(r)).toMatchObject({ saved: true, revision: revision + 1, change_id: expect.any(String) })
    expect([...new Set(r.changed.map(c => c.operation))]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(r.operations[5]).toMatchObject({ exercise_id: expect.stringMatching(/^c/), name: 'Belt squat of our gym' })
    expect(stored().routines.at(-1).ex[0].id).toBe(r.operations[5].exercise_id)
    expect(await ai('batch', { operations: OPS, expected_revision: revision, idempotency_key: 'body-batch-1' })).toMatchObject({ replayed: true, change_id: r.change_id })

    for (const { tool, params } of OPS) expect(await one(tool, params), tool).toMatchObject({ saved: true })
    const same = v => bare({ ...v, routines: v.routines.map(x => ({ ...x, ex: x.ex.map(e => ({ ...e, name: v.customEx.find(c => c.id === e.id)?.n })) })) })
    expect(same(stored())).toEqual(same(stored('u_one')))

    expect((await ai('list_changes')).changes).toHaveLength(1)
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true, undone: r.change_id })
    // The deleted day is back with its weigh-in's time written down, which its old stamp said before.
    const day = stored().bodyweight.find(b => b.d === E)
    expect(day.ins).toEqual([{ id: '0', at: '07:05', w: 81.5, t: day.t }])
    const flat = s => bare({ ...s, bodyweight: s.bodyweight.map(({ ins, ...b }) => b) })
    expect(flat(stored())).toEqual(flat(start))
  })

  test('one that cannot be, or lacks its yes or its right, and nothing is saved', async () => {
    const start = stored(), some0 = stored('u_some')
    const bad = await ai('batch', { operations: [OPS[0], { tool: 'delete_bodyweight', params: { date: E } }, { tool: 'log_measurements', params: { date: D, values: { waist: 1 }, unit: 'in' } }] })
    expect(bad.problems.map(p => [p.operation, p.code])).toEqual([[2, 'confirm'], [3, 'invalid']])
    const late = await ai('batch', { operations: [OPS[0], { tool: 'log_measurements', params: { values: { waste: 1 } } }] })
    expect(late.problems).toEqual([expect.objectContaining({ operation: 2, code: 'unknown_field' })])
    expect((await ai('batch', { operations: [{ tool: 'get_measurements', params: {} }] })).saved).toBe(false)
    expect(stored()).toEqual(start)
    const { error } = await some('batch', { operations: OPS.slice(0, 5) })
    expect(error).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'delete', level: 'apply' }, { category: 'measurements', level: 'apply' }] })
    expect(stored('u_some')).toEqual(some0)
    expect((await some('batch', { operations: OPS.slice(0, 2) })).saved).toBe(true)
  })
})
