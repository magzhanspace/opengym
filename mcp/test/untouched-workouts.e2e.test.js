// A change that is not about the workouts leaves them exactly as the server has them, whichever tool
// makes it, alone or in a batch (write-core.js asStored). The profile here is one an older app switched
// from kg to lb, with the machine of its workouts left behind in kg: read right, never rewritten.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const UID = 'u_still', PRESS = '1463', at = Date.now() - 5 * 864e5, day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
const workout = (id, n, w) => ({ id, d: day(n), start: at, end: at + 36e5, name: id, prs: [], vol: w * 10, entries: [{ id: PRESS, topW: w, target: { id: PRESS, mode: 'reps', loadType: 'per_side', loadBase: 45, loadUnit: 'kg' }, sets: [{ w, r: 10, done: true }] }] })
const WORKOUTS = [workout('w1', -5, 44), workout('w2', -4, 55)]
const DOC = () => ({
  unit: 'lb', unitSet: { at: 900, convert: true }, tz: 'UTC', bodyweight: [], exWeights: {}, week: {}, dayPlan: {}, deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  customEx: [{ id: 'c1', n: 'Attic press', bp: 'chest', tg: 'pectorals', eq: 'dumbbell', custom: true }],
  loadType: { [PRESS]: { mode: 'per_side', _ts: 1 } }, barWeights: { [PRESS]: 99 },
  routines: ['r1', 'r2', 'r3'].map(id => ({ id, name: 'Legs ' + id, ex: [{ id: PRESS, sets: 3, reps: 10, weight: 44, mode: 'reps' }] })),
  equipProfiles: ['g1', 'g2'].map(id => ({ id, name: 'Gym ' + id, equipment: ['dumbbell', 'leverage machine'], accV: 3, plates: {}, dumbbells: {}, barDefaults: {}, stackWeights: {} })), activeEquipId: 'g1', invGym: 'g1',
  workouts: structuredClone(WORKOUTS),
})
const CHANGES = {
  create_gym: { name: 'Hotel', dumbbells: { weights: [10] } }, update_gym: { gym_id: 'g2', patch: { name: 'Attic' } }, set_active_gym: { gym_id: 'g2' },
  log_bodyweight: { date: day(-1), weight: 180 }, delete_bodyweight: { date: day(-1), confirm: true },
  log_measurements: { date: day(-1), values: { waist: 84 } }, delete_measurements: { date: day(-1), confirm: true },
  log_wellbeing_note: { text: 'Slept badly' },
  create_exercise: { name: 'Belt squat of our gym', body_part: 'upper legs', equipment: 'leverage machine' }, update_exercise: { exercise: 'c1', name: 'Loft press' },
  set_exercise_settings: { exercise_id: PRESS, favourite: true },
  create_routine: { name: 'New', exercises: [{ exercise: PRESS, sets: 3, reps: 5 }] }, update_routine: { routine_id: 'r1', name: 'Leg day' },
  duplicate_routine: { routine_id: 'r1' }, archive_routine: { routine_id: 'r3', archived: true }, reorder_routines: { routine_ids: ['r2'] },
  set_day_plan: { date: day(1), routine_ids: ['r1'] }, update_week_plan: { days: { friday: ['r1'] } },
}

describe.skipIf(!HAVE_API)('the workouts a change is not about', () => {
  let srv, ai
  const up = async () => { srv = await startServer({ [UID]: DOC() }); ai = await srv.assistant((await srv.token(UID, { ...ALL, notes: 'apply', workouts: 'view' })).token) }
  beforeAll(up, 30000)
  afterAll(() => srv?.stop())
  const still = tool => expect(srv.stored(UID).workouts, tool).toEqual(WORKOUTS)

  test('every tool by itself, with a token that may not write workouts', async () => {
    for (const [tool, params] of Object.entries(CHANGES)) {
      const r = await ai(tool, params)
      expect(r, tool + ' ' + JSON.stringify(r)).toMatchObject({ saved: true })
      still(tool)
    }
  }, 30000)
  test('all of them in one batch, and its undo', async () => {
    await srv.stop()
    await up()
    const r = await ai('batch', { operations: Object.entries(CHANGES).map(([tool, params]) => ({ tool, params })) })
    expect(r, JSON.stringify(r)).toMatchObject({ saved: true })
    still('batch')
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true })
    still('undo')
  }, 30000)
  test('a batch with one workout in it rewrites that one alone', async () => {
    const all = await srv.assistant((await srv.token(UID, ALL)).token)
    expect(await all('batch', { operations: [{ tool: 'update_workout', params: { workout_id: 'w1', name: 'Press day' } }, { tool: 'update_routine', params: { routine_id: 'r1', name: 'Leg day' } }] })).toMatchObject({ saved: true })
    const [w1, w2] = srv.stored(UID).workouts
    expect(w1).toMatchObject({ name: 'Press day', vol: 1870, entries: [{ target: { loadBase: 99, loadUnit: 'lb' } }] })
    expect(w2).toEqual(WORKOUTS[1])
  }, 30000)
})
