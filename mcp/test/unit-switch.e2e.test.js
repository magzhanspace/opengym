// An app from before the load types switched the profile from kg to lb and left the empty machine of the
// saved workouts in kg (frontend/src/lib/units.js basesInUnit). The tools read it right, and a change
// sends only what it changes: a token that may not write workouts still changes the plan.
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const UID = 'u_unit', PRESS = '1463', at = Date.parse('2026-10-10T18:00:00Z')
const workout = (id, d, w) => ({ id, d, start: at + d * 864e5, end: at + d * 864e5 + 36e5, name: id, prs: [], vol: w * 10, entries: [{ id: PRESS, topW: w, target: { id: PRESS, mode: 'reps', loadType: 'per_side', loadBase: 45, loadUnit: 'kg' }, sets: [{ w, r: 10, done: true }] }] })
const day = w => ({ ...w, d: new Date(w.start).toISOString().slice(0, 10) })
const DOC = convert => ({
  unit: 'lb', unitSet: { at: 900, convert }, tz: 'UTC', customEx: [], bodyweight: [], exWeights: {}, week: {}, dayPlan: {}, deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  loadType: { [PRESS]: { mode: 'per_side', _ts: 1 } }, barWeights: { [PRESS]: convert ? 99 : 45 },
  routines: [{ id: 'r1', name: 'Legs', ex: [{ id: PRESS, sets: 3, reps: 10, weight: 44, mode: 'reps' }] }],
  workouts: [day(workout('w1', 1, 44)), day(workout('w2', 2, 55))],
})

describe.skipIf(!HAVE_API)('a base an older app left in the unit before', () => {
  let srv
  const doc = () => srv.stored(UID), ofId = id => doc().workouts.find(w => w.id === id)
  const as = async scopes => srv.assistant((await srv.token(UID, scopes)).token)
  const up = async convert => { srv = await startServer({ [UID]: DOC(convert) }) }
  beforeEach(() => up(true), 30000)
  afterEach(() => srv?.stop())

  test('a token for the plan changes it, and the workouts stay exactly as stored', async () => {
    const ai = await as({ plans: 'apply', workouts: 'view', setup: 'apply' })
    expect((await ai('get_workout', { workout_id: 'w1' }))).toMatchObject({ volume: 1870, entries: [{ base_weight: 99 }] })
    expect(await ai('update_routine', { routine_id: 'r1', name: 'Leg day' })).toMatchObject({ saved: true })
    expect(await ai('update_week_plan', { days: { friday: ['r1'] } })).toMatchObject({ saved: true })
    expect(await ai('set_exercise_settings', { exercise_id: PRESS, favourite: true })).toMatchObject({ saved: true })
    expect(await ai('update_routine', { routine_id: 'r1', name: 'Leg day' })).toMatchObject({ unchanged: true })
    expect(doc()).toMatchObject({ routines: [{ name: 'Leg day' }], favEx: [PRESS] })
    expect(doc().workouts).toEqual(DOC(true).workouts)
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true })
    expect(doc().workouts).toEqual(DOC(true).workouts)
  })
  test('a workout the tool changes gets its base and volume in one unit, the others stay', async () => {
    const ai = await as(ALL)
    const { entries: [{ eid, sets: [{ sid }] }] } = await ai('get_workout', { workout_id: 'w1' })
    const r = await ai('update_workout', { workout_id: 'w1', operations: [{ op: 'set_update', eid, sid, reps: 5 }], verbose: true })
    expect(r).toMatchObject({ saved: true, workout: { volume: 935, entries: [{ base_weight: 99 }] } })
    expect(ofId('w1')).toMatchObject({ vol: 935, entries: [{ target: { loadBase: 99, loadUnit: 'lb' } }] })
    expect(ofId('w2')).toEqual(DOC(true).workouts[1])
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true })
    expect((await ai('get_workout', { workout_id: 'w1' })).volume).toBe(1870)
  })
  test('logging one, and deleting and restoring one, leaves the rest', async () => {
    const ai = await as(ALL)
    expect(await ai('log_workout', { date: '2026-10-15', exercises: [{ exercise: PRESS, sets: [{ reps: 8, weight: 60 }] }] })).toMatchObject({ saved: true })
    expect(await ai('delete_workout', { workout_id: 'w1', confirm: true })).toMatchObject({ saved: true })
    expect(ofId('w2')).toEqual(DOC(true).workouts[1])
    const back = await ai('restore_workout', { workout_id: 'w1', verbose: true })
    expect(back).toMatchObject({ saved: true, workout: { volume: 1870, entries: [{ base_weight: 99 }] } })
    expect(ofId('w1')).toMatchObject({ entries: [{ target: { loadBase: 99, loadUnit: 'lb' } }] })
    expect(ofId('w2')).toEqual(DOC(true).workouts[1])
  })
  test('where the older app only changed the label, the numbers are read as they are', async () => {
    await srv.stop()
    await up(false)
    const ai = await as({ plans: 'apply', workouts: 'view' })
    expect(await ai('get_workout', { workout_id: 'w1' })).toMatchObject({ volume: 1330, entries: [{ base_weight: 45 }] })
    expect(await ai('update_routine', { routine_id: 'r1', name: 'Leg day' })).toMatchObject({ saved: true })
    expect(doc().workouts).toEqual(DOC(false).workouts)
  }, 30000)
})
