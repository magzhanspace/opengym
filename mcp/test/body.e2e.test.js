// Body weight, measurements and the user's own exercises, end to end on the real api: what a phone
// finds afterwards, what is refused, and that nothing around it moved.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const UID = 'u_body', TZ = 'Asia/Almaty'
const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date())
const back = n => { const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10) }
const DOC = () => ({
  unit: 'kg', tz: TZ, workouts: [], routines: [], week: {}, dayPlan: {}, exWeights: {}, deleted: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  customEx: [{ id: 'c1', n: 'Garage press', bp: 'chest', eq: 'barbell', custom: true, desc: '', tg: 'chest', sm: [], muscleGroups: ['chest'], primaries: ['chest'], secondaries: [], mv: 2 }],
  // Typed at 07:05 in Almaty, which is another hour (and could be another day) for this server.
  bodyweight: [{ d: back(3), w: 82, t: Date.parse(back(3) + 'T07:05:00+05:00') }],
  measurements: [{ d: back(7), t: 1000, waist: 86, chest: 102 }],
  customMeasurements: [{ id: 'm1', name: 'Muscle ratio', enabled: true, unit: '%' }],
})

describe.skipIf(!HAVE_API)('body and own exercises', () => {
  let srv, ai
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() })
    ai = await srv.assistant((await srv.token(UID, ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const S = () => srv.stored(UID)
  const day = d => S().bodyweight.find(b => b.d === d)

  test('log_bodyweight: a correction, a second weigh-in, a dry run, a repeat', async () => {
    const d = back(3)
    const dry = await ai('log_bodyweight', { date: d, weight: 81, dry_run: true })
    expect(dry).toMatchObject({ dry_run: true, changed: [{ before: 82, after: 81, time: '07:05' }] })
    expect(day(d).w).toBe(82)
    const r = await ai('log_bodyweight', { date: d, weight: 81, expected_revision: dry.revision, idempotency_key: 'weigh-in-1' })
    expect(r).toMatchObject({ saved: true, weight: 81, readings: [{ time: '07:05', weight: 81 }], change_id: expect.anything() })
    expect((await ai('log_bodyweight', { date: d, weight: 81, idempotency_key: 'weigh-in-1' })).replayed).toBe(true)
    expect((await ai('log_bodyweight', { date: d, weight: 81 })).unchanged).toBe(true)
    await ai('log_bodyweight', { date: d, time: '21:10', weight: 81.9 })
    expect(day(d)).toMatchObject({ w: 81, ins: [{ at: '07:05', w: 81 }, { at: '21:10', w: 81.9 }] })
    expect((await ai('log_bodyweight', { date: d, weight: 80 })).problems[0].candidates).toHaveLength(2)
    const stale = await ai('log_bodyweight', { date: d, time: '07:05', weight: 70, expected_revision: 5 })
    expect(stale).toMatchObject({ conflict: true, current: { bodyweight: { weight: 81 } } })
    expect((await ai('log_bodyweight', { weight: 179.5, unit: 'lb' })).changed[0]).toMatchObject({ date: today, after: 81.4 })
  })

  test('delete_bodyweight: a yes, one of several, the day, and back', async () => {
    const d = back(3)
    expect((await ai('delete_bodyweight', { date: d })).error).toMatch(/confirm/)
    expect((await ai('delete_bodyweight', { date: d, confirm: true })).problems[0].code).toBe('several_weigh_ins')
    expect((await ai('delete_bodyweight', { date: d, time: '21:10', confirm: true })).day.readings).toHaveLength(1)
    const gone = await ai('delete_bodyweight', { date: d, confirm: true })
    expect(gone).toMatchObject({ saved: true, day: null, changed: [{ before: 81, after: null }] })
    expect(day(d)).toBeUndefined()
    expect(day(today)).toBeTruthy()
    expect((await ai('undo_last_change', { change_id: gone.change_id, confirm: true })).error).toBeUndefined()
    expect(day(d).w).toBe(81)
  })

  test('measurements: read, patch, clear, delete', async () => {
    const d = back(7)
    const read = await ai('get_measurements')
    expect(read).toMatchObject({ entries: [{ date: d, values: { waist: 86, chest: 102 } }], revision: S()._rev })
    const r = await ai('log_measurements', { date: d, values: { Waist: 85, 'muscle ratio': 41 }, verbose: true })
    expect(r).toMatchObject({ saved: true, measurements: { values: { waist: 85, chest: 102, 'other:m1': 41 } } })
    expect(r.changed).toHaveLength(2)
    await ai('log_measurements', { values: { waist: 84.5 }, note: 'after the holidays' })
    expect((await ai('get_measurements', { keys: ['waist'] })).fields[0]).toMatchObject({ latest: { value: 84.5 }, change: -0.5 })
    const rev = S()._rev
    expect((await ai('log_measurements', { values: { waste: 1 } })).problems[0].candidates.length).toBeGreaterThan(20)
    expect((await ai('log_measurements', { values: { hips: 99 }, dry_run: true })).dry_run).toBe(true)
    expect((await ai('delete_measurements', { date: back(1), confirm: true })).problems[0].code).toBe('not_found')
    expect(S()._rev).toBe(rev)
    expect((await ai('delete_measurements', { date: d, confirm: true })).changed[0].before.values.chest).toBe(102)
    expect(S().measurements.map(e => e.d)).toEqual([today])
  })

  test('create_exercise: a taken name asks, a new one is there for plans and search', async () => {
    const base = { body_part: 'upper legs', equipment: 'leverage machine' }
    expect((await ai('create_exercise', { name: 'Garage Press', ...base })).problems[0]).toMatchObject({ code: 'duplicate', candidates: [{ id: 'c1', own: true }] })
    expect((await ai('create_exercise', { name: 'bench press', ...base })).problems[0].candidates.map(c => c.id)).toContain('0025')
    expect((await ai('create_exercise', { name: 'X press', body_part: 'legs', equipment: 'spoon', primary_muscles: ['tail'] })).problems.map(p => p.code)).toEqual(['body_part', 'equipment', 'muscle'])
    const args = { name: 'Belt squat of our gym', ...base, primary_muscles: ['quads', 'glutes'], secondary_muscles: ['adductors'], category: 'strength', idempotency_key: 'belt-squat-1' }
    const dry = await ai('create_exercise', { ...args, dry_run: true })
    expect(dry.would_save).toMatchObject({ main_muscle: 'Quads', mode: 'reps' })
    expect(dry.exercise_id).toBeUndefined()
    const r = await ai('create_exercise', args)
    expect(r.saved).toBe(true)
    expect((await ai('create_exercise', args))).toMatchObject({ replayed: true, exercise_id: r.exercise_id })
    expect(S().customEx.filter(c => c.n === args.name)).toHaveLength(1)
    const plan = await ai('create_routine', { name: 'Legs', exercises: [{ exercise: r.exercise_id, sets: 3, reps: 8 }] })
    expect(plan.saved).toBe(true)
    expect((await ai('search_exercises', { query: 'belt squat of our gym' })).exercises?.[0] ?? {}).toMatchObject({ id: r.exercise_id, own: true })
    expect((await ai('create_exercise', { name: 'Garage press', ...base, allow_duplicate: true })).saved).toBe(true)
  })

  test('update_exercise: only what is passed, never the library', async () => {
    const before = S().customEx.find(c => c.id === 'c1')
    const r = await ai('update_exercise', { exercise: 'c1', mode: 'time', description: 'Slow' })
    expect(r.changed.map(c => c.what).sort()).toEqual(['description', 'mode'])
    expect(S().customEx.find(c => c.id === 'c1')).toEqual({ ...before, desc: 'Slow', hd: 1, _ts: expect.any(Number), _f: { desc: expect.any(Number), hd: expect.any(Number) } })
    expect((await ai('update_exercise', { exercise: 'c1', description: 'Slow' })).unchanged).toBe(true)
    expect((await ai('update_exercise', { exercise: '0025', name: 'X' })).problems[0]).toMatchObject({ code: 'built_in', hint: expect.stringContaining('set_exercise_settings') })
    expect((await ai('update_exercise', { exercise: 'no such thing at all', name: 'X' })).problems[0].candidates.length).toBeGreaterThan(1)
    expect((await ai('update_exercise', { exercise: 'c1' })).problems[0].code).toBe('nothing')
    expect((await ai('update_exercise', { exercise: 'c1', body_part: 'cardio', mode: 'cardio' })).changed.map(c => c.what)).toEqual(expect.arrayContaining(['body_part', 'mode', 'primary_muscles']))
  })

  test('a right to see is not a right to log', async () => {
    const see = await srv.assistant((await srv.token(UID, { bodyweight: 'view', measurements: 'apply' })).token)
    expect((await see('log_bodyweight', { weight: 80 })).error.code).toBe('ESCOPE')
    expect((await see('create_exercise', { name: 'Q', body_part: 'chest', equipment: 'barbell' })).error.code).toBe('ESCOPE')
    expect((await see('log_measurements', { values: { neck: 39 } })).saved).toBe(true)
    expect((await see('delete_measurements', { date: today, confirm: true })).error.needs).toEqual([{ category: 'delete', level: 'apply' }])
  })
})
