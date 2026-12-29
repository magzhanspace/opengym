// A batch that ends where it began saves nothing: no revision, no entry in the journal that the next undo
// would take back instead of the user's change. What differs by then is only when a record was touched,
// at whatever depth the sync writes that down. A change of anything the user said is still one.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const UID = 'u_back', T = Date.now() - 1e7, day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
const CARRY = '2917', D = day(-3), L = day(-4), BENCH = '0025'
const kg = weights => ({ kg: { weights, _ts: T } })
const DOC = () => ({
  unit: 'kg', tz: 'UTC', exWeights: { [BENCH]: { w: 60, d: D } }, week: { 1: ['r1'] }, dayPlan: { [day(2)]: ['r2'] }, favEx: [], deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: T,
  customEx: [{ id: 'c1', n: 'Attic press', bp: 'chest', tg: 'pectorals', eq: 'dumbbell', custom: true, _ts: T }],
  routines: [...['r1', 'r2', 'r3'].map(id => ({ id, name: 'Legs ' + id, _ts: T, ex: [{ id: BENCH, sets: 3, reps: 10, weight: 44, mode: 'reps' }] })), { id: 'r4', name: 'Carries', _ts: T, ex: [{ id: CARRY, sets: 3, m: 40, weight: 30, mode: 'distance' }] },
    { id: 'r5', name: 'Old', _ts: T, archivedAt: T, ex: [{ id: BENCH, sets: 3, reps: 10, weight: 44, mode: 'reps' }] }],
  equipProfiles: ['g1', 'g2'].map(id => ({ id, name: 'Gym ' + id, equipment: ['dumbbell', 'barbell'], accV: 3, _ts: T, plates: {}, dumbbells: kg([5, 10]), barDefaults: {}, stackWeights: {} })), activeEquipId: 'g1', invGym: 'g1', dumbbells: kg([5, 10]), plates: {}, stackWeights: {},
  loadType: { [BENCH]: { mode: 'total', _ts: T } }, barWeights: { [BENCH]: 20 },
  bodyNotes: { n1: { d: D, text: 'Aches on overhead work', areas: ['left shoulder'], level: 4, _ts: T }, n2: { d: L, text: 'Sore knee', areas: ['left knee'], level: 2, resolvedAt: T, _ts: T } },
  bodyweight: [{ d: L, w: 81, t: Date.parse(L + 'T07:05:00Z') }, { d: D, w: 80, t: T, ins: [{ id: 'a', at: '06:00', w: 80, t: T }, { id: 'h', at: '20:00', w: 82, t: T, src: 'health', sid: 'x' }] }],
  measurements: [{ d: D, waist: 90, hips: 100, t: T }],
  workouts: [{ id: 'w3', edited: true, d: day(-6), start: T - 5e8, end: T - 49e7, name: 'Carries', prs: [CARRY], vol: 0, _ts: T, entries: [{ id: CARRY, eid: 'e1', topW: 30, target: { id: CARRY, mode: 'distance', m: 40 }, sets: [{ sid: 's1', w: 30, m: 40, done: true }] }] },
    { id: 'w2', d: L, start: T - 3e8, end: T - 29e7, name: 'Carries', prs: [], vol: 0, _ts: T, entries: [{ id: CARRY, eid: 'e1', topW: 30, target: { id: CARRY, mode: 'distance', m: 40 }, sets: [{ sid: 's1', w: 30, m: 40, done: true }] }] },
    { id: 'w1', d: D, start: T, end: T + 36e5, name: 'Push', prs: [BENCH], vol: 480, _ts: T, entries: [{ id: BENCH, eid: 'e1', topW: 60, target: { id: BENCH, mode: 'reps' }, sets: [{ sid: 's1', w: 60, r: 8, done: true }] }] }],
})
const carry = x => ({ workout_id: 'w2', operations: [{ op: 'set_update', eid: 'e1', sid: 's1', ...x }] })
const slot = x => ({ routine_id: 'r4', exercises: [{ id: CARRY, sets: 3, weight: 30, ...x }] })
const set = x => ({ workout_id: 'w1', operations: [{ op: 'set_update', eid: 'e1', sid: 's1', ...x }] })
// [tool, what changes it, what brings it back]
const PAIRS = {
  'a weigh-in': ['log_bodyweight', { date: D, time: '06:00', weight: 79 }, { date: D, time: '06:00', weight: 80 }],
  'a weigh-in from before they had times': ['log_bodyweight', { date: L, time: '07:05', weight: 79 }, { date: L, time: '07:05', weight: 81 }],
  measurements: ['log_measurements', { date: D, values: { waist: 84 } }, { date: D, values: { waist: 90 } }],
  'a wellbeing note': ['update_wellbeing_note', { note_id: 'n1', level: 1 }, { note_id: 'n1', level: 4 }],
  'a note resolved and open again': ['update_wellbeing_note', { note_id: 'n1', resolved: true }, { note_id: 'n1', resolved: false }],
  'a gym': ['update_gym', { gym_id: 'g2', patch: { dumbbells: { weights: [5] } } }, { gym_id: 'g2', patch: { dumbbells: { weights: [5, 10] } } }],
  'the gym in use': ['update_gym', { gym_id: 'g1', patch: { dumbbells: { weights: [5] } } }, { gym_id: 'g1', patch: { dumbbells: { weights: [5, 10] } } }],
  'another gym': ['set_active_gym', { gym_id: 'g2' }, { gym_id: 'g1' }],
  'exercise settings': ['set_exercise_settings', { exercise_id: BENCH, load_type: 'per_hand', favourite: true }, { exercise_id: BENCH, load_type: 'total', favourite: false }],
  'an own exercise': ['update_exercise', { exercise: 'c1', name: 'Loft press' }, { exercise: 'c1', name: 'Attic press' }],
  'a routine': ['update_routine', { routine_id: 'r1', name: 'X' }, { routine_id: 'r1', name: 'Legs r1' }],
  'a routine in the archive and out': ['archive_routine', { routine_id: 'r3', archived: true }, { routine_id: 'r3', archived: false }],
  'the order': ['reorder_routines', { routine_ids: ['r2', 'r1', 'r3', 'r4'] }, { routine_ids: ['r1', 'r2', 'r3', 'r4'] }],
  'a day of the plan': ['set_day_plan', { date: day(2), routine_ids: ['r1'] }, { date: day(2), routine_ids: ['r2'] }],
  'the week': ['update_week_plan', { days: { monday: ['r2'] } }, { days: { monday: ['r1'] } }],
  'a set in metres': ['update_workout', carry({ metres: 60 }), carry({ metres: 40 })],
  'the weight of a routine': ['update_routine', { routine_id: 'r1', exercises: [{ id: BENCH, sets: 3, reps: 10, weight: 50 }] }, { routine_id: 'r1', exercises: [{ id: BENCH, sets: 3, reps: 10, weight: 44 }] }],
  'an archived routine out and in again': ['archive_routine', { routine_id: 'r5', archived: false }, { routine_id: 'r5', archived: true }],
  'a settled note open and settled again': ['update_wellbeing_note', { note_id: 'n2', resolved: false }, { note_id: 'n2', resolved: true }],
  'a workout corrected before': ['update_workout', { ...carry({ metres: 60 }), workout_id: 'w3' }, { ...carry({ metres: 40 }), workout_id: 'w3' }],
  'the note of a workout': ['update_workout', { workout_id: 'w2', note: 'Heavy' }, { workout_id: 'w2', note: '' }],
  'a routine in metres': ['update_routine', slot({ metres: 60 }), slot({ metres: 40 })],
  'a routine in metres, then reps, then metres': ['update_routine', slot({ reps: 10 }), slot({ metres: 40 })],
  'a set': ['update_workout', set({ weight: 50 }), set({ weight: 60 })],
}

describe.skipIf(!HAVE_API)('there and back in one batch', () => {
  let srv, ai
  beforeAll(async () => { srv = await startServer({ [UID]: DOC(), u_coach: { ...DOC(), week: { [new Date(day(2) + 'T12:00:00Z').getUTCDay()]: ['r3'] }, queue: { ids: ['r1', 'r2'], since: Date.now() - 1000, startsOn: day(0), label: 'W1' }, dayPlan: { [day(2)]: 'r2' } } }); ai = await srv.assistant((await srv.token(UID, { ...ALL, notes: 'apply' })).token) }, 30000)
  afterAll(() => srv?.stop())
  const batch = (...ops) => ai('batch', { operations: ops.map(([tool, params]) => ({ tool, params })) })

  for (const [what, [tool, there, back]] of Object.entries(PAIRS)) test(what, async () => {
    const before = srv.stored(UID)
    const r = await batch([tool, there], [tool, back])
    expect(r, JSON.stringify(r)).toMatchObject({ saved: false, unchanged: true, change_id: null, revision: before._rev })
    expect(srv.stored(UID)).toEqual(before)
  })
  // One id alone may have the weekday's own routines beside it, a list of one is the whole day (queue.js overrideOn).
  test('a coach session alone on its day is not the session with the weekday beside it', async () => {
    const on = day(2), coach = await srv.assistant((await srv.token('u_coach', ALL)).token), one = () => coach('set_day_plan', { date: on, routine_ids: ['r2'] })
    expect(await one()).toMatchObject({ saved: true, change_id: expect.any(String) })
    expect(srv.stored('u_coach').dayPlan[on]).toEqual(['r2'])
    expect(await one()).toMatchObject({ saved: false, unchanged: true })
    // Any other routine is stored as itself.
    expect(await coach('set_day_plan', { date: on, routine_ids: ['r3'] })).toMatchObject({ saved: true })
    expect(srv.stored('u_coach').dayPlan[on]).toBe('r3')
    expect(await coach('pin_session', { routine_id: 'r1', date: day(4) })).toMatchObject({ saved: true })
    expect(srv.stored('u_coach').dayPlan[day(4)]).toBe('r1')
  })
  test('a planned routine in the archive and out is off its days, and that is saved', async () => {
    const { dayPlan } = srv.stored(UID)
    expect(dayPlan[day(2)]).toEqual(['r2'])
    expect(await batch(['archive_routine', { routine_id: 'r2', archived: true }], ['archive_routine', { routine_id: 'r2', archived: false }])).toMatchObject({ saved: true })
    expect(srv.stored(UID).dayPlan).toEqual({})
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true })
    expect(srv.stored(UID).dayPlan).toEqual(dayPlan)
  })
  test('a weigh-in deleted and logged again as it was', async () => {
    const before = srv.stored(UID)
    expect(await batch(['delete_bodyweight', { date: D, time: '06:00', confirm: true }], ['log_bodyweight', { date: D, time: '06:00', weight: 80 }])).toMatchObject({ saved: false, unchanged: true })
    expect(srv.stored(UID)).toEqual(before)
  })
  test('one that ends anywhere else is saved: its weight, its time of day, one more, one less, one no longer from the scale', async () => {
    const ops = {
      weight: [['log_bodyweight', { date: D, time: '06:00', weight: 79 }], ['log_bodyweight', { date: D, time: '06:00', weight: 79.5 }]],
      time: [['delete_bodyweight', { date: D, time: '06:00', confirm: true }], ['log_bodyweight', { date: D, time: '06:01', weight: 79.5 }]],
      more: [['log_bodyweight', { date: D, time: '09:00', weight: 79.5 }]],
      less: [['delete_bodyweight', { date: D, time: '09:00', confirm: true }]],
      'the scale': [['delete_bodyweight', { date: D, time: '20:00', confirm: true }], ['log_bodyweight', { date: D, time: '20:00', weight: 82 }]],
    }
    ops.metres = [['update_workout', carry({ metres: 60 })], ['update_workout', carry({ metres: 41 })]]
    ops['metres of a routine'] = [['update_routine', slot({ metres: 41 })]]
    for (const [what, list] of Object.entries(ops)) {
      const { _rev } = srv.stored(UID), r = await batch(...list)
      expect(r, what + ' ' + JSON.stringify(r)).toMatchObject({ saved: true, change_id: expect.any(String) })
      expect(srv.stored(UID)._rev, what).toBeGreaterThan(_rev)
    }
  })
})
