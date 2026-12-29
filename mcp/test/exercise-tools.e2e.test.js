// set_exercise_settings against the real server: what it stores, what it refuses, undo, and rights.
import { describe, test, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const UID = 'u_ex', PRESS = '1463', BELL = '0289', PULLUP = '1367', SQUAT = '0043', OWN = 'c-mine'
const W = { id: 'w1', d: '2026-12-01', start: 1, end: 2, entries: [{ id: PRESS, target: { id: PRESS, mode: 'reps' }, sets: [{ w: 60, r: 8, done: true }] }] }
const DOC = () => ({
  unit: 'kg', workouts: [W], exWeights: {}, bodyweight: [], dayPlan: {}, week: {}, deleted: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  customEx: [{ id: OWN, n: 'My machine', bp: 'chest', eq: 'leverage machine', custom: true, tg: '', desc: '' }],
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: BELL, sets: 3, reps: 8, mode: 'reps', dbLoad: 'total' }] }],
  exAliases: { [PRESS]: ['Sled'] }, favEx: [SQUAT],
})

describe.skipIf(!HAVE_API)('set_exercise_settings', () => {
  let srv, ai
  const doc = () => srv.stored(UID)
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() })
    ai = await srv.assistant((await srv.token(UID, ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  // The choices are cleared the way the app clears one: a later stamp, not a missing key.
  const cleared = m => Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [k, { mode: null, _ts: Math.max(Date.now(), v._ts + 1) }]))
  beforeEach(async () => { await srv.appSave(UID, S => { Object.assign(S, { loadType: cleared(S.loadType), dbLoad: {}, barWeights: {}, exAliases: { [PRESS]: ['Sled'] }, exShownName: {}, favEx: [SQUAT], unit: 'kg' }); S.customEx[0].aliases = [] }) })

  test('everything at once: what changed, the settings now, and no workout touched', async () => {
    const before = doc().workouts
    const ask = { exercise_id: PRESS, load_type: 'per_side', base_weight: 45, shown_name: 'Leg sled', favourite: true }
    const dry = await ai('set_exercise_settings', { ...ask, dry_run: true })
    expect(dry).toMatchObject({ saved: false, dry_run: true })
    expect(doc().barWeights).toEqual({})
    const r = await ai('set_exercise_settings', ask)
    expect(r.changed).toEqual(dry.changed)
    expect(r).toMatchObject({ saved: true, change_id: expect.anything(), changed: [
      { what: 'load_type', before: 'unknown', after: 'per_side' }, { what: 'base_weight', before: null, after: 45 }, { what: 'shown_name', before: null, after: 'Leg sled' },
      { what: 'aliases', before: ['Sled'], after: ['Sled', 'Leg sled'] }, { what: 'favourite', before: false, after: true }],
    exercise: { exercise_id: PRESS, load_type: 'per_side', load_type_source: 'own', base_weight: 45, unit: 'kg', shown_name: 'Leg sled', favourite: true } })
    expect(doc()).toMatchObject({ loadType: { [PRESS]: { mode: 'per_side', _ts: expect.any(Number) } }, barWeights: { [PRESS]: 45 }, exShownName: { [PRESS]: 'Leg sled' }, favEx: [SQUAT, PRESS] })
    expect(doc().workouts).toEqual(before)
    expect((await ai('set_exercise_settings', ask)).unchanged).toBe(true)
  })

  test('undo takes it all back', async () => {
    const was = doc()
    const r = await ai('set_exercise_settings', { exercise_id: PRESS, load_type: 'per_side', base_weight: 45, aliases: [], favourite: true })
    const u = await ai('undo_last_change', { change_id: r.change_id, confirm: true })
    expect(u).toMatchObject({ saved: true })
    expect(doc().loadType[PRESS]?.mode ?? null).toBeNull()
    expect([doc().barWeights[PRESS], doc().exAliases[PRESS], doc().favEx]).toEqual([undefined, was.exAliases[PRESS], [SQUAT]])
  })

  test('forgetting, taking the star off, its own name and no other names', async () => {
    await ai('set_exercise_settings', { exercise_id: PRESS, load_type: 'total', base_weight: 45, shown_name: 'Sled', favourite: true })
    const r = await ai('set_exercise_settings', { exercise_id: PRESS, load_type: 'unknown', base_weight: null, aliases: [], favourite: false })
    expect(r.exercise).toMatchObject({ load_type: 'unknown', shown_name: null, aliases: [], favourite: false })
    expect(r.exercise.base_weight).toBeUndefined()
    expect([doc().loadType[PRESS].mode, doc().favEx]).toEqual([null, [SQUAT]])
  })

  test('a dumbbell goes to its own setting, and a routine that says otherwise is named', async () => {
    const r = await ai('set_exercise_settings', { exercise_id: BELL, load_type: 'per_hand' })
    expect(r.exercise).toMatchObject({ load_type: 'per_hand', load_type_source: 'dumbbell' })
    expect(r.note).toContain('Push')
    expect([doc().dbLoad[BELL].mode, doc().loadType[BELL], doc().routines[0].ex[0].dbLoad]).toEqual(['each', undefined, 'total'])
  })

  test('an exercise of the user\'s own, by its name; its names stay with it', async () => {
    const r = await ai('set_exercise_settings', { exercise_id: 'my machine', load_type: 'per_hand', aliases: ['Hammer', 'hammer', ' '] })
    expect(r.exercise).toMatchObject({ exercise_id: OWN, load_type: 'per_hand', aliases: ['Hammer'] })
    expect([doc().customEx[0].aliases, doc().exAliases[OWN]]).toEqual([['Hammer'], undefined])
  })

  test('pounds on a kg profile', async () => {
    const r = await ai('set_exercise_settings', { exercise_id: SQUAT, base_weight: 45, unit: 'lb' })
    expect(r.exercise).toMatchObject({ base_weight: 45, unit: 'lb' })
    expect(doc().barWeights[SQUAT]).toBeCloseTo(20.41, 1)
  })

  test('what cannot be is a problem with the way out, and nothing is saved', async () => {
    const rev = doc()._rev
    const bad = async p => (await ai('set_exercise_settings', p)).problems?.[0]
    expect(await bad({ exercise_id: PULLUP, load_type: 'per_side' })).toMatchObject({ field: 'load_type', hint: expect.stringContaining('bodyweight_plus') })
    expect(await bad({ exercise_id: BELL, load_type: 'per_side' })).toMatchObject({ hint: 'one of total, per_hand' })
    expect(await bad({ exercise_id: BELL, base_weight: 5 })).toMatchObject({ field: 'base_weight' })
    expect(await bad({ exercise_id: SQUAT, base_weight: 5000 })).toMatchObject({ field: 'base_weight' })
    expect(await bad({ exercise_id: 'press', favourite: true })).toMatchObject({ field: 'exercise_id' })
    expect(await bad({ exercise_id: SQUAT })).toMatchObject({ problem: expect.stringContaining('nothing to change') })
    expect(await bad({ exercise_id: SQUAT, favourite: false, shown_name: ' ' })).toMatchObject({ field: 'shown_name' })
    expect(doc()._rev).toBe(rev)
  })

  test('an old revision is a conflict that shows what is there; the same key twice is one change', async () => {
    const c = await ai('set_exercise_settings', { exercise_id: PRESS, favourite: true, expected_revision: 1 })
    expect(c).toMatchObject({ conflict: true, current: { exercise: { exercise_id: PRESS, favourite: false } } })
    const ask = { exercise_id: PRESS, favourite: true, idempotency_key: 'star-the-press' }
    await ai('set_exercise_settings', ask)
    expect((await ai('set_exercise_settings', ask)).replayed).toBe(true)
    expect(doc().favEx).toEqual([SQUAT, PRESS])
  })

  test('it needs its own right: a token that may change everything else is refused, and still changes plans', async () => {
    const { setup, ...older } = ALL
    const no = await srv.assistant((await srv.token(UID, older)).token), rev = doc()._rev
    const { error } = await no('set_exercise_settings', { exercise_id: PRESS, favourite: true })
    expect(error).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'setup', level: 'apply' }] })
    expect(error.hint).toContain('Exercise settings & gyms at "Allowed"')
    expect(doc()._rev).toBe(rev)
    expect((await no('update_routine', { routine_id: 'r1', name: 'Push day' })).error).toBeUndefined()
    expect(doc().routines[0].name).toBe('Push day')
    const yes = await srv.assistant((await srv.token(UID, { plans: 'view', setup: 'apply' })).token)
    expect((await yes('set_exercise_settings', { exercise_id: PRESS, load_type: 'total' })).saved).toBe(true)
  })
})
