// Finding an exercise and reading about it: search_exercises in Russian and with the user's own
// names, get_exercise, get_exercise_history, and what list_workouts tells of what was not done.
import { describe, test, expect, beforeAll, afterAll, vi } from 'vitest'
import { withProfile } from '../src/state.js'
import { searchExercises, listWorkouts } from '../src/tools.js'
import { getExercise, getExerciseHistory, appAddress } from '../src/exercise-read.js'
import { startServer, phone, HAVE_API, ALL } from './real-server.mjs'

const BENCH = '0025', PLANK = '0463', SQUAT = '0043', PULLDOWN_REV = '0245', ROW = '0027'
const TODAY = '2026-10-21'   // a Wednesday
const done = (w, r, more) => ({ w, r, done: true, ...more })
const doc = extra => ({
  unit: 'kg', lang: 'ru', tz: 'UTC', _rev: 7, customEx: [], routines: [], week: {}, dayPlan: {}, bodyweight: [],
  workouts: [], exWeights: {}, ...extra,
})
const as = (S, fn, scopes) => withProfile({ state: S, user: { id: 'u', name: '' }, ...(scopes ? { scopes } : {}) }, fn)
const find = (S, p, scopes) => as(S, () => searchExercises.handler(p), scopes)
const ids = r => r.exercises.map(e => e.id)

beforeAll(() => { vi.useFakeTimers({ now: new Date(TODAY + 'T12:00:00Z'), toFake: ['Date'] }) })
afterAll(() => { vi.useRealTimers() })

describe('search_exercises', () => {
  test('in Russian, by part of the words, with a typo', () => {
    for (const q of ['жим штанги лёжа', 'жим штанги лежа', 'жим штанг леж', 'жим штанги лжеа']) expect(ids(find(doc(), { query: q, limit: 10 })), q).toContain(BENCH)
    const r = find(doc({ lang: 'en' }), { query: 'жим штанги лёжа' })
    expect(r.exercises.find(e => e.id === BENCH).name_ru).toMatch(/жим/i)   // a Russian question in an English profile
    expect(find(doc({ lang: 'en' }), { query: 'bench press' }).exercises[0]).not.toHaveProperty('name_ru')
    expect(find(doc(), { equipment: 'гантели', limit: 20 }).exercises.every(e => e.equipment === 'dumbbell')).toBe(true)
  })

  test('the reverse grip pulldown is in the first five', () => {
    const first = ids(find(doc(), { query: 'reverse grip lat pulldown underhand' })).slice(0, 5)
    expect(first).toEqual(expect.arrayContaining(['5123', PULLDOWN_REV]))
  })

  test('nothing exact gives the nearest and what each lacks; nonsense gives nothing', () => {
    const r = find(doc(), { query: 'barbell bench press trampoline' })
    expect(r).toMatchObject({ total: 0, exercises: [], exact: [] })
    expect(r.similar.length).toBeGreaterThan(0)
    expect(r.similar[0].missing_words).toEqual(['trampoline'])
    expect(r.message).toMatch(/ask the user/)
    expect(find(doc(), { query: 'qzxv wkjq' })).toMatchObject({ total: 0, exact: [], similar: [] })
  })

  test('done first with its date, then favourites; a done one never above a better match', () => {
    const plain = find(doc(), { query: 'curl', limit: 50 }), a = ids(plain).at(-1), b = ids(plain).at(-2)
    const S = doc({ favEx: [b], workouts: [{ id: 'w1', d: '2026-10-01', entries: [{ id: a, sets: [done(20, 10)] }] }] })
    const first = find(S, { query: 'curl', limit: 50 })
    const at = id => ids(first).indexOf(id)
    expect(at(a)).toBeLessThan(at(b))
    expect(at(b)).toBeLessThan(ids(plain).indexOf(b))
    expect(first.exercises[at(a)].last_done).toBe('2026-10-01')
    expect(first.exercises[at(b)].favourite).toBe(true)
    const incline = doc({ workouts: [{ id: 'w1', d: '2026-10-01', entries: [{ id: '0047', sets: [done(20, 10)] }] }] })
    expect(ids(find(incline, { query: 'barbell bench press' }))[0]).toBe(BENCH)
    expect(find(S, { favourites: true }).exercises.map(e => e.id)).toEqual([b])
  })

  test('by the user\'s own name, which no other profile can find or see', () => {
    const S = doc({ exAliases: { [ROW]: ['Зюзя'] }, exShownName: { [ROW]: 'Зюзя' } })
    const r = find(S, { query: 'зюзя' })
    expect(r.exercises[0]).toMatchObject({ id: ROW, shown_name: 'Зюзя' })
    expect(JSON.stringify(find(doc(), { query: 'зюзя' }))).not.toMatch(/Зюзя|0027/)
    const mine = doc({ customEx: [{ id: 'c1', n: 'Zorbl press', bp: 'chest', tg: 'pectorals', eq: 'barbell', custom: true }] })
    expect(find(mine, { query: 'zorbl' }).exercises[0]).toMatchObject({ id: 'c1', own: true })
    expect(find(doc(), { query: 'zorbl' }).total).toBe(0)
  })
})

const bench = { id: BENCH, eid: 'e1', note: 'grip wider', target: { mode: 'reps' }, sets: [
  { sid: 's0', w: 40, r: 10, warmup: true, done: true }, { sid: 's1', w: 85, r: 5, done: true, rir: 2, note: 'easy' }, { sid: 's2', w: 85, r: 5, done: false },
] }
const LOG = () => [
  { id: 'w1', d: '2026-10-01', name: 'Push', start: 1, entries: [{ id: BENCH, sets: [done(80, 5), done(80, 5)] }] },
  { id: 'w2', d: '2026-10-12', name: 'Push', start: 2, prs: [BENCH], entries: [bench, { id: PLANK, target: { mode: 'time' }, sets: [{ sec: 60, done: false }] }] },
  { id: 'w3', d: '2026-10-13', name: 'Legs', start: 3, entries: [{ id: SQUAT, sets: [done(100, 5)] }] },
]

describe('get_exercise_history', () => {
  const history = (p, S = doc({ workouts: LOG() })) => as(S, () => getExerciseHistory.handler({ exercise_id: BENCH, ...p }))
  test('every set with its ids, rating, note and record, newest first', () => {
    const r = history()
    expect(r).toMatchObject({ unit: 'kg', revision: 7, total_count: 2, matching_count: 2, truncated: false, best_1rm: { w: 85, r: 5, date: '2026-10-12' } })
    expect(r.exercise.name_ru).toBeTruthy()
    const [last, first] = r.history
    expect(last).toMatchObject({ date: '2026-10-12', workout_id: 'w2', eid: 'e1', note: 'grip wider', pr: true, mode: 'reps' })
    expect(last.sets.map(s => [s.sid, s.type, s.done, s.w, s.r])).toEqual([['s0', 'warmup', true, 40, 10], ['s1', 'work', true, 85, 5], ['s2', 'work', false, 85, 5]])
    expect(last.sets[1]).toMatchObject({ rir: 2, note: 'easy' })
    expect(last.sets[1].record).toEqual(expect.arrayContaining(['weight', 'e1rm']))
    expect(last.sets[0]).not.toHaveProperty('record')
    // A workout saved before ids existed gets the ones update_workout will accept.
    expect(first.eid).toBeTruthy()
    expect(first.sets.every(s => s.sid)).toBe(true)
  })
  test('a range and a limit are said; an unknown id is an error, an untrained one an empty list', () => {
    expect(history({ limit: 1 })).toMatchObject({ matching_count: 2, returned_count: 1, truncated: true })
    expect(history({ to: '2026-10-05' }).history.map(h => h.date)).toEqual(['2026-10-01'])
    expect(history({ exercise_id: ROW })).toMatchObject({ total_count: 0, history: [], best_1rm: null })
    expect(() => history({ exercise_id: 'nope' })).toThrow(/search_exercises/)
  })
})

describe('get_exercise', () => {
  const S = () => doc({ workouts: LOG(), exNotes: { [BENCH]: 'elbows in' }, routines: [{ id: 'r1', name: 'Push', prog: 'linear', ex: [{ id: BENCH, sets: 3, reps: 5, prog: 'double' }] }] })
  const get = (state, p = {}, env = { ORIGIN: 'https://gym.example', BASE_PATH: '' }, scopes) => as(state, () => getExercise.handler({ exercise_id: BENCH, ...p }, { env }), scopes)
  test('names, text in the profile\'s language, last time, rule and links', async () => {
    const r = await get(S())
    expect(r).toMatchObject({
      id: BENCH, name: expect.stringMatching(/bench press/), body_part: 'chest', equipment: 'barbell', mode: 'reps', unit: 'kg', note: 'elbows in',
      steps_language: 'ru', last_done: { date: '2026-10-12', workout_id: 'w2' },
      routines: [{ routine_id: 'r1', position: 1, policy: 'double', policy_override: 'double' }],
    })
    expect(r.routines[0]).not.toHaveProperty('archived')
    const old = S(); old.routines[0].archivedAt = 1000
    expect((await get(old)).routines[0]).toMatchObject({ routine_id: 'r1', archived: true })
    expect(r.name_ru).toBeTruthy()
    expect(r.description).toBeTruthy()
    expect(r.steps.length).toBeGreaterThan(1)
    expect(r.last_done.sets).toHaveLength(1)
    expect(r.image_url).toMatch(/^https:\/\/gym\.example\/exercise-media\/still\/.+\.webp$/)
    expect(r.clip_url).toMatch(/^https:\/\/gym\.example\/exercise-media\/clip\/.+\.mp4$/)
    expect((await get({ ...S(), lang: 'en' })).steps_language).toBe('en')
  })
  test('no address, no link; an own exercise has its own text; an unknown one is an error', async () => {
    expect(await get(S(), {}, {})).toMatchObject({ image_url: null, clip_url: null })
    const own = doc({ customEx: [{ id: 'c1', n: 'Zorbl', bp: 'chest', tg: 'pectorals', eq: 'barbell', desc: 'mine', st: ['one'], custom: true }] })
    expect(await get(own, { exercise_id: 'c1' })).toMatchObject({ own: true, description: 'mine', steps: ['one'], last_done: null, image_url: null })
    await expect(get(S(), { exercise_id: 'nope' })).rejects.toThrow(/search_exercises/)
    expect(appAddress({ ORIGIN: 'https://a.b, https://c.d', BASE_PATH: '/gym/' })).toBe('https://a.b/gym')
    expect(appAddress({ OPENGYM_URL: 'api:3000' })).toBe(null)
  })
  test('a token sees only what it may', async () => {
    const plans = await get(S(), {}, {}, { plans: 'view', workouts: 'off' })
    expect(plans).not.toHaveProperty('last_done')
    expect(plans.routines).toHaveLength(1)
    const log = await get(S(), {}, {}, { plans: 'off', workouts: 'view' })
    expect(log).not.toHaveProperty('routines')
    expect(log.last_done.date).toBe('2026-10-12')
  })
})

describe('list_workouts include', () => {
  const S = () => doc({
    workouts: LOG(), routines: [{ id: 'r1', name: 'Push', ex: [] }, { id: 'q1', name: 'Week A', ex: [] }, { id: 'q2', name: 'Week B', ex: [] }],
    week: { 1: ['r1'], 5: ['r1'] }, dayNotes: {},
    queue: { startsOn: '2026-10-19', ids: ['q1', 'q2'], label: 'W43', skipped: [{ id: 'q1', at: Date.UTC(2026, 9, 20, 10) }] },
  })
  const noApi = { env: {}, fetchImpl: () => { throw new Error('no api here') } }
  const list = (p, scopes) => as(S(), () => listWorkouts.handler(p, noApi), scopes)
  test('without it, the answer is as it was', () => {
    expect(Object.keys(list({}))).toEqual(['unit', 'revision', 'total_count', 'matching_count', 'returned_count', 'truncated', 'workouts'])
  })
  test('what was left unticked, and that the running workout could not be read', async () => {
    const r = await list({ include: ['unfinished'] })
    expect(r.unfinished_count).toBe(1)
    expect(r.unfinished[0]).toMatchObject({ id: 'w2', sets_done: 2, sets_planned: 4, exercises: [{ eid: 'e1', id: BENCH, sets_left: 1, not_started: false }, { id: PLANK, sets_left: 1, not_started: true }] })
    expect(['unknown', 'unavailable']).toContain(r.in_progress.state)
    expect(r.in_progress.message).toBeTruthy()
    expect((await list({ include: ['unfinished'] }, { workouts: 'view' })).in_progress.state).toBe('not_allowed')
  })
  test('a set with one side done is still one to finish', async () => {
    const side = d => ({ w: 20, r: 20, done: d, sides: { L: { w: 20, r: 10, done: true }, R: { w: 20, r: 10, done: d } } })
    const s = { ...S(), workouts: [{ id: 'w1', d: '2026-10-12', entries: [{ id: ROW, sets: [side(true), side(false)] }] }] }
    expect((await as(s, () => listWorkouts.handler({ include: ['unfinished'] }, noApi))).unfinished[0].exercises[0]).toMatchObject({ sets_left: 1, not_started: false })
  })
  test('sessions let go, and planned days with nothing logged since the first workout', () => {
    const r = list({ include: ['skipped'] })
    expect(r.skipped).toEqual([{ routine_id: 'q1', routine_name: 'Week A', week: 'W43', skipped_on: '2026-10-20' }])
    // Fri 2, Mon 5, Fri 9, Fri 16, Mon 19; Mon 12 was trained and Sep is before the log.
    expect(r.missed_days.map(d => d.date)).toEqual(['2026-10-19', '2026-10-16', '2026-10-09', '2026-10-05', '2026-10-02'])
    expect(r.missed_days[1]).toMatchObject({ weekday_name: 'Friday', routine_names: ['Push'] })
    expect(list({ include: ['skipped'], from: '2026-10-10', to: '2026-10-16' }).missed_days.map(d => d.date)).toEqual(['2026-10-16'])
    expect(list({ include: ['skipped'] }, { workouts: 'view' })).toMatchObject({ skipped: null, missed_days: null, skipped_not_allowed: {} })
  })
})

describe.skipIf(!HAVE_API)('through the real server', () => {
  test('the workout in progress is told apart from the saved ones, and both new tools answer', async () => {
    vi.useRealTimers()
    const S = doc({ workouts: LOG(), routines: [{ id: 'r1', name: 'Push', ex: [{ id: BENCH, sets: 3, reps: 5, weight: 80, mode: 'reps' }] }], _wid: 'w-seed', _ts: 1000 })
    const srv = await startServer({ u_read: S })
    try {
      const ai = await srv.assistant((await srv.token('u_read', ALL)).token)
      const before = await ai('list_workouts', { include: ['unfinished'] })
      expect(before.unfinished.map(w => w.id)).toEqual(['w2'])
      expect(before.in_progress).toMatchObject({ state: 'unknown' })   // no phone has spoken here yet
      const entries = [{ id: BENCH, eid: 'a1', target: { mode: 'reps' }, sets: [done(80, 5, { sid: 'x1' }), { sid: 'x2', w: 80, r: 5, done: false }, { sid: 'x3', w: 80, r: 5, done: false }] }]
      await phone(srv, 'u_read', { ...S, active: { id: 'sess-1', name: 'Push', d: TODAY, start: Date.now() - 6e5, cur: 0, entries } }, { apply: () => ({}) }).report()
      const now = await ai('list_workouts', { include: ['unfinished', 'skipped'] })
      expect(now.in_progress).toMatchObject({ name: 'Push', sets_done: 1, sets_left: 2 })
      expect(now.skipped).toEqual([])
      expect((await ai('get_exercise', { exercise_id: BENCH })).steps_language).toBe('ru')
      expect((await ai('get_exercise_history', { exercise_id: BENCH })).matching_count).toBe(2)
      expect(srv.stored('u_read').workouts).toEqual(S.workouts)
    } finally { await srv.stop() }
  }, 30000)
})
