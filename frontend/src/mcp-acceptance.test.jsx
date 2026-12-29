// @vitest-environment happy-dom
// What the assistant's tools were built to do, criterion by criterion: the whole app, the real
// api/server.js on a temp data directory, and the real MCP server with a scoped token (mcp-e2e.js).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./lib/sound.js', () => ({
  setPlayOnSilent: vi.fn(), setVibrate: vi.fn(), setAlarmBuzzer: vi.fn(), setNativeBuzzer: vi.fn(),
  beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(),
}))

import App from './App.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { workoutDetailSheet } from './sheets.jsx'
import { isoOf } from './lib/format.js'
import { readingsOf } from './lib/weigh-ins.js'
import { effectiveRoutineIds } from './lib/history.js'
import { act, HAVE_SERVERS, net, openApp, plainFetch, until, usePageNetwork } from './mcp-e2e.js'

const CAT_COW = '4580', BENCH = '0025', CURL = '0294', PRESS = '0426', ROW = '2265', PLATE_ROW = '2664'
const clone = v => JSON.parse(JSON.stringify(v))
const day = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return isoOf(d) }
const TODAY = day(0), TOMORROW = day(1)
const at = (iso, hh) => new Date(iso + 'T' + hh + ':00').getTime()
const done = (w, r) => ({ w, r, done: true })
const target = (id, weight, sets = 3, reps = 5) => ({ id, mode: 'reps', sets, reps, weight })
// As the app before these tools saved them: no eid, no sid.
const workout = (id, iso, entries, prs) => ({ id, d: iso, start: at(iso, '18:00'), end: at(iso, '19:00'), name: 'Pull', routineIds: ['pull'], prs, vol: entries.flatMap(e => e[1]).reduce((n, s) => n + s.w * s.r, 0),
  entries: entries.map(([ex, sets]) => ({ id: ex, sets, topW: Math.max(...sets.map(s => s.w)), target: target(ex, sets[0].w, sets.length, sets[0].r) })) })
const DOC = () => ({
  ...clone(DEF), _rev: 5, _wid: 'w-seed', _ts: 1000, lang: 'en', unit: 'kg', sound: false, onboarded: true, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  active: undefined, bodyweight: [{ d: day(-20), w: 80, t: at(day(-20), '08:00') }],
  routines: [
    { id: 'push', name: 'Push', ex: [{ id: BENCH, sets: 3, reps: 5, weight: 60, mode: 'reps' }, { id: CURL, sets: 2, reps: 12, weight: 12, mode: 'reps' }] },
    { id: 'pull', name: 'Pull', ex: [{ id: ROW, sets: 3, reps: 5, weight: 50, mode: 'reps' }, { id: PLATE_ROW, sets: 3, reps: 5, weight: 40, mode: 'reps' }] },
    { id: 'legs', name: 'Legs', ex: [{ id: '0043', sets: 3, reps: 5, weight: 80, mode: 'reps' }] },
  ],
  week: { 0: ['legs'], 1: ['legs'], 2: ['legs'], 3: ['legs'], 4: ['legs'], 5: ['legs'], 6: ['legs'] },
  exWeights: { [ROW]: { w: 55, d: day(-7) }, [PLATE_ROW]: { w: 40, d: day(-14) } },
  workouts: [
    workout('w0', day(-14), [[ROW, [done(50, 5), done(50, 5)]], [PLATE_ROW, [done(40, 5)]]], [ROW, PLATE_ROW]),
    workout('w1', day(-7), [[ROW, [done(55, 5), done(55, 8), done(55, 4)]]], [ROW]),
  ],
})
const ALL = { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', notes: 'apply', session: 'apply', setup: 'apply', delete: 'apply' }
// A check-in, an exercise of one's own, a note on how it feels and two gyms, for the tools of those.
const withBody = s => {
  s.measurements = [{ d: day(-20), t: at(day(-20), '08:00'), waist: 85, chest: 102 }]
  s.customEx = [{ id: 'c1', n: 'Garage press', bp: 'chest', eq: 'barbell', custom: true, desc: '', tg: 'chest', sm: [], muscleGroups: ['chest'], primaries: ['chest'], secondaries: [], mv: 2, aliases: [] }]
  s.bodyNotes = { n1: { d: day(-3), text: 'Aches on overhead work', areas: ['left shoulder'], level: 4, _ts: 1000 } }
  s.equipProfiles = [{ id: 'big', name: 'Big gym', equipment: ['barbell', 'dumbbell', 'bench'], accV: 3 }, { id: 'home', name: 'Home', equipment: ['dumbbell'], accV: 3, dumbbells: { kg: { weights: [5, 10], _ts: 1000 } }, plates: {}, barDefaults: {}, stackWeights: {} }]
  Object.assign(s, { activeEquipId: 'big', invGym: 'big', dumbbells: { kg: { weights: [10, 20], _ts: 1000 } } })
}
const HISTORY = ['log_workout', 'update_workout', 'replace_exercise', 'delete_workout', 'restore_workout']

describe.skipIf(!HAVE_SERVERS)('the acceptance criteria, app and assistant together', () => {
  let startServer, srv, ai, app, original
  beforeAll(async () => {
    startServer = (await import('../../mcp/test/real-server.mjs')).startServer
    original = useStore.getState()
    usePageNetwork()
  }, 30000)
  beforeEach(async () => {
    srv = await startServer({ me: DOC(), other: DOC() })
    Object.assign(net, { server: srv, uid: 'me', online: true, calls: [] })
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    localStorage.clear()
    localStorage.setItem('gym_owner', 'me')
    useUI.setState({ sheets: [], work: null, timer: null, toastMsg: '' })
    useStore.setState({ S: clone(DEF), user: null, ready: false })
  }, 30000)
  afterEach(async () => {
    app?.close(); app = null
    useUI.getState().stopRest(); useUI.getState().stopWork()
    useStore.setState({ ...original, user: null, ready: false })
    net.server = null
    await srv.stop()
    localStorage.clear()
  })
  const S = () => useStore.getState().S
  const change = fn => act(async () => useStore.getState().update(fn))
  const pull = () => act(async () => { await useStore.getState().pullState() })
  const push = () => act(async () => { await useStore.getState().pushState() })
  const open = async hash => { app = await openApp({ App, useStore, hash }); return app }
  const stored = () => srv.stored('me')
  const w = (id, doc = S()) => doc.workouts.find(x => x.id === id)
  const numbers = e => e.sets.map(s => [s.w, s.r])
  const setInput = (sid, n = 0) => app.host.querySelectorAll(`[data-sid="${sid}"] input`)[n]
  // The files of the server that hold the profile.
  const onDisk = () => Object.fromEntries(fs.readdirSync(srv.dir).filter(f => /^(state|changes|active)-/.test(f)).sort().map(f => [f, fs.readFileSync(path.join(srv.dir, f), 'utf8')]))
  // A workout on this phone's screen, begun by the assistant with the app's own start.
  async function training() {
    if (!app) await open()
    const r = await answer(ai('start_session', { routine_ids: ['push'] }))
    expect(r).toMatchObject({ status: 'applied', applied_on_phone: true })
    await until(() => S().active?.entries.length === 2 && window.location.hash.startsWith('#/workout') && !!app.host.querySelector('.setrow'))
    const [bench] = S().active.entries
    await change(s => { for (const row of s.active.entries[0].sets.slice(0, 2)) row.done = true })
    await until(async () => (await ai('get_active_session')).workout?.exercises[0].sets_done === 2)
    return bench
  }
  // The assistant's call, with the app drawing meanwhile.
  const answer = async p => { let r; await act(async () => { r = await p }); return r }

  it('criterion 1: the wrong machine in a past workout. The sets stay, both histories, records and next weights follow', async () => {
    await open()
    const seen = await ai('get_workout', { workout_id: 'w1' })
    const r = await ai('replace_exercise', { workout_id: 'w1', eid: seen.entries[0].eid, exercise: PLATE_ROW, expected_revision: seen.revision })
    expect(r).toMatchObject({ saved: true, revision: 6 })
    await pull()
    expect(w('w1').entries.map(e => [e.id, numbers(e)])).toEqual([[PLATE_ROW, [[55, 5], [55, 8], [55, 4]]]])
    expect(w('w0').entries.map(e => [e.id, numbers(e)])).toEqual([[ROW, [[50, 5], [50, 5]]], [PLATE_ROW, [[40, 5]]]])
    // The record of 55 moved with the sets; the 50 before it is the first machine's record again.
    expect([w('w0').prs, w('w1').prs]).toEqual([[ROW, PLATE_ROW], [PLATE_ROW]])
    expect(S().exWeights).toMatchObject({ [ROW]: { w: 50 }, [PLATE_ROW]: { w: 55 } })
    const best = async id => (await ai('estimate_1rm', { exercise_id: id })).best
    expect([await best(ROW), await best(PLATE_ROW)]).toMatchObject([{ w: 50, r: 5, date: day(-14) }, { w: 55, r: 8, date: day(-7) }])
    const next = Object.fromEntries((await ai('preview_session', { routine_id: 'pull' })).exercises.map(e => [e.id, e.prescription]))
    expect(next[ROW]).toMatchObject({ kind: 'comeback', weight: 45 })      // 50 went well, but two weeks ago: 10 % less (lib/layoff.js)
    expect(next[PLATE_ROW]).toMatchObject({ kind: 'hold', weight: 55 })    // 55 x 4 fell short of 5
    // The muscles were trained as before: both are rows.
    expect(JSON.stringify(await ai('muscle_balance', { period: 'all' }))).toMatch(/back|lats/i)
  }, 30000)

  it('criterion 1: a mistyped record goes when its set is corrected, the workout after it gets it, and undo puts all back', async () => {
    await open()
    await change(s => {
      s.workouts.push(workout('typo', day(-5), [[BENCH, [done(200, 5)]]], [BENCH]), workout('next', day(-3), [[BENCH, [done(100, 5)]]], []))
      s.exWeights[BENCH] = { w: 200, d: day(-5) }
    })
    await push()
    const was = stored(), records = doc => Object.fromEntries(doc.workouts.map(x => [x.id, x.prs]))
    const seen = await ai('get_workout', { workout_id: 'typo' }), [e] = seen.entries
    const r = await ai('update_workout', { workout_id: 'typo', operations: [{ op: 'set_update', eid: e.eid, sid: e.sets[0].sid, weight: 20 }] })
    expect(r.saved).toBe(true)
    await pull()
    expect(numbers(w('typo').entries[0])).toEqual([[20, 5]])
    expect(w('next').prs).toEqual([BENCH])
    expect(S().exWeights[BENCH].w).toBe(100)
    expect((await ai('undo_last_change', { confirm: true, change_id: r.change_id })).saved).toBe(true)
    await pull()
    for (const doc of [stored(), S()]) {
      expect(records(doc)).toEqual(records(was))
      expect(doc.exWeights).toEqual(was.exWeights)
      expect(numbers(w('typo', doc).entries[0])).toEqual([[200, 5]])
    }
  }, 30000)

  it('criterion 2: the third set and the next exercise change on the screen, without a restart', async () => {
    const bench = await training()
    await change(s => { s.active.workoutView = 'list' })
    await act(() => useUI.getState().startRest(90, 0))
    await until(() => app.host.querySelectorAll('.setrow[data-sid]').length === 5)
    const third = app.host.querySelector(`[data-sid="${bench.sets[2].sid}"]`), before = clone(S().active), rest = clone(useUI.getState().timer)
    expect(setInput(bench.sets[2].sid).value).toBe('60')
    const seen = await ai('get_active_session')
    const r = await answer(ai('update_active_session', { expected_revision: seen.session_revision, operations: [
      { op: 'set_update', eid: bench.eid, sid: bench.sets[2].sid, weight: 55 }, { op: 'exercise_replace', eid: seen.workout.exercises[1].eid, exercise: PRESS },
    ] }))
    expect(r).toMatchObject({ saved: true, status: 'applied', applied_on_phone: true })
    // On the screen, in the very rows that were there: nothing was opened again.
    expect(app.host.querySelector(`[data-sid="${bench.sets[2].sid}"]`)).toBe(third)
    expect(setInput(bench.sets[2].sid).value).toBe('55')
    expect(app.host.textContent).toMatch(/Barbell Bench Press/i)
    expect(app.host.textContent).not.toMatch(/Dumbbell Biceps Curl/i)
    expect(S().active.entries.map(e => e.id)).toEqual([BENCH, PRESS])
    expect(S().active.entries[0].sets.slice(0, 2)).toEqual(before.entries[0].sets.slice(0, 2))
    expect(S().active).toMatchObject({ id: before.id, start: before.start, cur: before.cur })
    expect(useUI.getState().timer).toMatchObject({ forIdx: rest.forIdx, endsAt: rest.endsAt })
    expect(S().routines).toEqual(stored().routines)
    expect(stored().routines[0].ex.map(e => e.id)).toEqual([BENCH, CURL])
  }, 30000)

  it('criterion 3: a set being typed while the assistant changes another exercise is not lost, nor overwritten', async () => {
    const bench = await training()
    await change(s => { s.active.workoutView = 'list' })
    await until(() => app.host.querySelectorAll('.setrow[data-sid]').length === 5)
    const input = setInput(bench.sets[2].sid)
    // Typed, not left yet: the store does not hold it.
    await act(async () => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '62.5')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const seen = await ai('get_active_session')
    const r = await answer(ai('update_active_session', { operations: [
      { op: 'exercise_replace', eid: seen.workout.exercises[1].eid, exercise: PRESS }, { op: 'set_update', eid: bench.eid, sid: bench.sets[2].sid, weight: 50 },
    ] }))
    expect(r).toMatchObject({ status: 'partial', left_alone: [expect.objectContaining({ reason: 'kept_user_value' })] })
    expect(S().active.entries.map(e => e.id)).toEqual([BENCH, PRESS])
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('62.5')
    await act(async () => { input.blur() })
    await until(() => S().active.entries[0].sets[2].w === 62.5)
    expect(S().active.entries[0].sets.map(s => [s.w, s.done])).toEqual([[60, true], [60, true], [62.5, false]])
    await until(async () => (await ai('get_active_session')).workout.exercises[0].sets[2].w === 62.5)
  }, 30000)

  it('criterion 4: a stale revision writes nothing and answers with what is there now', async () => {
    const bench = await training()
    const old = await ai('get_workout', { workout_id: 'w1' }), oldLive = await ai('get_active_session')
    await change(s => { s.restSec = 77; s.active.entries[0].sets[2].w = 61 })
    await push()
    await until(async () => (await ai('get_active_session')).session_revision !== oldLive.session_revision)
    const disk = onDisk(), active = clone(S().active)
    const doc = [
      ['update_workout', { workout_id: 'w1', name: 'X' }], ['replace_exercise', { workout_id: 'w1', eid: old.entries[0].eid, exercise: PLATE_ROW }],
      ['delete_workout', { workout_id: 'w1', confirm: true }], ['log_workout', { exercises: [{ exercise: BENCH, sets: [{ reps: 5, weight: 50 }] }] }],
      ['set_day_plan', { date: TODAY, rest: true }], ['update_week_plan', { days: { monday: [] } }], ['delete_routine', { routine_id: 'legs', confirm: true }], ['update_routine', { routine_id: 'legs', name: 'X' }],
    ]
    for (const [tool, args] of doc) {
      const r = await ai(tool, { ...args, expected_revision: old.revision })
      expect(r, tool).toMatchObject({ saved: false, conflict: true, code: 'CONFLICT', expected_revision: old.revision, revision: old.revision + 1 })
      expect(r.current, tool).toBeTruthy()
    }
    const live = await ai('update_active_session', { expected_revision: oldLive.session_revision, operations: [{ op: 'set_update', eid: bench.eid, sid: bench.sets[2].sid, weight: 50 }] })
    expect(live).toMatchObject({ saved: false, conflict: true, code: 'CONFLICT' })
    expect(JSON.stringify(live.current)).toContain('61')
    const now = onDisk()
    expect(now['state-me.json']).toBe(disk['state-me.json'])
    expect(now['changes-me.json']).toBe(disk['changes-me.json'])
    expect((await ai('get_active_session')).waiting).toEqual([])
    expect(S().active).toEqual(active)
  }, 30000)

  it('criterion 5: another plan for today leaves tomorrow, the week and the templates as they were', async () => {
    await open()
    const was = clone(S())
    expect(app.host.textContent).toContain('Legs')
    const r = await ai('set_day_plan', { date: TODAY, routine_ids: ['push', 'pull'] })
    expect(r.saved).toBe(true)
    await pull()
    expect(effectiveRoutineIds(S(), TODAY)).toEqual(['push', 'pull'])
    expect(app.host.textContent).toMatch(/Push/)
    for (let n = 1; n < 8; n++) expect(effectiveRoutineIds(S(), day(n)), day(n)).toEqual(effectiveRoutineIds(was, day(n)))
    expect([S().routines, S().week]).toEqual([was.routines, was.week])
    const days = (await ai('get_week_plan')).days
    expect(days.slice(0, 2).map(d => [d.date, d.planned_by])).toEqual([[TODAY, 'override'], [TOMORROW, 'weekday']])
  }, 30000)

  it('criterion 6: a yoga circuit per side opens a week later as it was planned, rule named or not; the lift beside it grows', async () => {
    await open()
    const opened = () => S().active.entries.map(e => e.sets.map(s => (s.sides ? [s.sides.L.r, s.sides.R.r] : [s.side || '', s.sec ?? s.r])))
    const load = () => S().active.entries[2].sets[0].w
    for (const [name, rule] of [['Yoga', {}], ['Yoga, off', { policy: 'off' }]]) {
      const made = await ai('create_routine', { name, verbose: true, exercises: [
        { exercise: CAT_COW, reps: 8, side: true, ...rule, group: { id: 'flow', type: 'circuit', rounds: 3, rest_sec: 60, gap_sec: 5 } },
        { exercise: CAT_COW, seconds: 30, side: true, ...rule, group: { id: 'flow' } },
        { exercise: BENCH, sets: 3, reps: 5, weight: 60, policy: 'linear' },
      ] })
      expect(made.saved, JSON.stringify(made)).toBe(true)
      const id = stored().routines.at(-1).id
      await pull()
      // Written three weeks ago: a weight planned after the last session is the one that opens.
      await change(s => { for (const x of s.routines.at(-1).ex) if (x.wAt) x.wAt -= 21 * 864e5 })
      const start = async () => {
        const r = await answer(ai('start_session', { routine_ids: [id] }))
        expect(r, JSON.stringify(r)).toMatchObject({ status: 'applied' })
        await until(() => S().active?.routineIds?.[0] === id && !!app.host.querySelector('.setrow, .circuit, [data-sid]'))
      }
      let first, from
      const own = new Set()
      for (const week of [2, 1, 0]) {
        await start()
        if (!first) { first = opened(); from = load() }
        expect(opened(), name).toEqual(first)
        if (week === 0) { expect(load()).toBeGreaterThan(from); break }
        // Every side of every round done, and more than was asked.
        await change(s => { for (const e of s.active.entries) for (const row of e.sets) {
          if (row.sides) for (const x of Object.values(row.sides)) { x.r += 3; x.done = true }
          else if (row.sec) row.sec += 15
          row.done = true
        } })
        await until(async () => (await ai('finish_session', { confirm: true, dry_run: true })).would_finish?.sets_left === 0)
        const r = await answer(ai('finish_session', { confirm: true }))
        await until(async () => (await ai('get_active_session', { operation_id: r.operation_id })).status === 'applied')
        expect(S().active).toBeNull()
        // The summary is closed: while a sheet is open, the next start would wait for it.
        await act(() => useUI.setState({ sheets: [] }))
        // A week goes by: this one was a week ago now, the one before it two. More than that between
        // two of them is a break, which opens lighter (lib/layoff.js).
        own.add(S().workouts.at(-1).id)
        await change(s => { for (const x of s.workouts) if (own.has(x.id)) { x.d = day(-7 * (3 - week - [...own].indexOf(x.id))); x.start -= 7 * 864e5; x.end -= 7 * 864e5 } })
        await push()
      }
      expect(first).toEqual([[[8, 8], [8, 8], [8, 8]], [0, 1, 2].flatMap(() => [['L', 30], ['R', 30]]), [['', 5], ['', 5], ['', 5]]])
      await answer(ai('discard_session', { confirm: true }))
      await until(() => !S().active)
      await change(s => { s.workouts = s.workouts.filter(x => x.routineIds[0] !== id) ; delete s.exWeights[BENCH] })
      await push()
    }
  }, 60000)

  it('criterion 7: dry_run of every writing tool changes nothing, on the server or on the phone', async () => {
    await srv.appSave('me', s => { s.queue = { ids: ['push', 'pull'], since: Date.now() - 1000, startsOn: TODAY }; withBody(s) })
    await ai('delete_workout', { workout_id: 'w0', confirm: true })
    const seen = await ai('get_workout', { workout_id: 'w1' }), [e] = seen.entries
    const row = { eid: e.eid, sid: e.sets[0].sid }
    const idle = { start_session: { routine_ids: ['push'] } }
    const running = {
      log_workout: { exercises: [{ exercise: BENCH, sets: [{ reps: 5, weight: 50 }] }] },
      update_workout: { workout_id: 'w1', note: 'x', operations: [{ op: 'set_update', ...row, weight: 50 }] },
      replace_exercise: { workout_id: 'w1', eid: e.eid, exercise: PLATE_ROW },
      delete_workout: { workout_id: 'w1', confirm: true }, restore_workout: { workout_id: 'w0' },
      create_routine: { name: 'New', exercises: [{ exercise: BENCH, sets: 3, reps: 5 }] }, update_routine: { routine_id: 'legs', name: 'X' },
      delete_routine: { routine_id: 'legs', confirm: true, expected_revision: seen.revision },
      set_day_plan: { date: TOMORROW, rest: true }, pin_session: { routine_id: 'pull', date: TOMORROW }, skip_session: { routine_id: 'pull' },
      move_day_plan: { from: TOMORROW, to: day(2) }, update_week_plan: { days: { monday: ['push'] } },
      log_bodyweight: { weight: 81 }, delete_bodyweight: { date: day(-20), confirm: true },
      log_measurements: { values: { waist: 84 } }, delete_measurements: { date: day(-20), confirm: true },
      create_exercise: { name: 'Belt squat of our gym', body_part: 'upper legs', equipment: 'leverage machine' }, update_exercise: { exercise: 'c1', name: 'Attic press' },
      set_exercise_settings: { exercise_id: BENCH, load_type: 'per_side', base_weight: 15, favourite: true, aliases: ['Flat bench'] },
      create_gym: { name: 'Hotel', dumbbells: { weights: [5] } }, update_gym: { gym_id: 'big', patch: { dumbbells: { weights: [10, 20, 30] } } }, set_active_gym: { gym_id: 'home' },
      log_wellbeing_note: { text: 'Slept badly' }, update_wellbeing_note: { note_id: 'n1', resolved: true },
      batch: { operations: [{ tool: 'log_bodyweight', params: { weight: 81 } }, { tool: 'update_routine', params: { routine_id: 'legs', name: 'X' } }] },
      duplicate_routine: { routine_id: 'push' }, archive_routine: { routine_id: 'pull', archived: true }, reorder_routines: { routine_ids: ['pull'] },
      undo_last_change: { confirm: true }, finish_session: { confirm: true }, discard_session: { confirm: true },
    }
    const names = (await ai.client.listTools()).tools.filter(x => x.inputSchema.properties?.dry_run).map(x => x.name)
    expect([...Object.keys(idle), ...Object.keys(running), 'update_active_session'].sort()).toEqual(names.sort())
    await open()
    const check = async (tool, args) => {
      const disk = onDisk(), phone = clone(S())
      const r = await ai(tool, { ...args, dry_run: true, idempotency_key: 'dry-run-' + tool })
      expect(r, tool + ' ' + JSON.stringify(r)).toMatchObject({ saved: false, dry_run: true })
      const now = onDisk()
      expect(now['state-me.json'], tool).toBe(disk['state-me.json'])
      expect(now['changes-me.json'], tool).toBe(disk['changes-me.json'])
      expect((await ai('get_active_session')).waiting, tool).toEqual([])
      expect(S(), tool).toEqual(phone)
    }
    for (const [tool, args] of Object.entries(idle)) await check(tool, args)
    const bench = await training()
    await check('update_active_session', { operations: [{ op: 'set_update', eid: bench.eid, sid: bench.sets[2].sid, weight: 50 }] })
    for (const [tool, args] of Object.entries(running)) await check(tool, args)
  }, 60000)

  // The profile without what only the sync and the journal count: revisions and stamps (`t` is a day's own).
  // A day's weigh-ins count as they are read, with their times, whichever way the day holds them; an
  // entry with nothing but its time is one taken back. Nor the month's challenges: Home picks
  // them and ticks them off on its own, and saves that 1.5 s later, between a change and its undo.
  const kept = m => Object.fromEntries(Object.entries(m).filter(([, x]) => Object.keys(x).some(k => k !== '_ts' && x[k] != null)))
  const plain = v => JSON.parse(JSON.stringify(v, (k, x) => (/^_/.test(k) || k === 't' || k === 'edited' || k === 'deleted' || k === 'challenges' ? undefined
    : k === 'bodyweight' && Array.isArray(x) ? x.map(e => ({ d: e.d, w: e.w, readings: readingsOf(e) }))
      : ['bodyNotes', 'loadType'].includes(k) && x ? kept(x) : x)))
  it('criterion 8: undo_last_change brings back what was there before the change', async () => {
    await srv.appSave('me', withBody)
    await open()
    const [e] = (await ai('get_workout', { workout_id: 'w1' })).entries
    const changes = {
      update_workout: { workout_id: 'w1', date: day(-6), note: 'x', operations: [{ op: 'set_update', eid: e.eid, sid: e.sets[1].sid, weight: 70, reps: 3 }] },
      replace_exercise: { workout_id: 'w1', eid: e.eid, exercise: PLATE_ROW },
      delete_workout: { workout_id: 'w1', confirm: true },
      log_workout: { date: day(-1), exercises: [{ exercise: BENCH, sets: [{ reps: 5, weight: 90 }] }] },
      create_routine: { name: 'New', exercises: [{ exercise: BENCH, sets: 3, reps: 5 }], weekdays: ['monday'] },
      update_routine: { routine_id: 'push', name: 'Push heavy' },
      delete_routine: { routine_id: 'legs', confirm: true },
      set_day_plan: { date: TODAY, routine_ids: ['push', 'pull'] },
      update_week_plan: { days: { monday: ['push'], friday: [] } },
      log_bodyweight: { date: day(-20), weight: 81 }, delete_bodyweight: { date: day(-20), confirm: true },
      log_measurements: { date: day(-20), values: { waist: 84, chest: null } }, delete_measurements: { date: day(-20), confirm: true },
      create_exercise: { name: 'Belt squat of our gym', body_part: 'upper legs', equipment: 'leverage machine' }, update_exercise: { exercise: 'c1', name: 'Attic press', mode: 'time' },
      set_exercise_settings: { exercise_id: BENCH, load_type: 'per_side', base_weight: 15, favourite: true, aliases: ['Flat bench'] },
      create_gym: { name: 'Hotel', dumbbells: { weights: [5] } }, update_gym: { gym_id: 'big', patch: { name: 'Bigger', dumbbells: { weights: [10, 20, 30] } } }, set_active_gym: { gym_id: 'home' },
      log_wellbeing_note: { text: 'Slept badly' }, update_wellbeing_note: { note_id: 'n1', level: 1, resolved: true },
      duplicate_routine: { routine_id: 'push' }, archive_routine: { routine_id: 'legs', archived: true }, reorder_routines: { routine_ids: ['pull'] },
      batch: { operations: [{ tool: 'delete_measurements', params: { date: day(-20), confirm: true } }, { tool: 'update_routine', params: { routine_id: 'push', name: 'Push heavy' } }] },
    }
    // The page's first save gives a gym from before the inventories a copy of them (lib/gym-inventory.js).
    await change(() => {})
    await push()
    const was = stored()
    for (const [tool, args] of Object.entries(changes)) {
      const r = await ai(tool, { ...args, ...(tool === 'delete_routine' ? { expected_revision: stored()._rev } : {}) })
      expect(r.saved, tool + ' ' + JSON.stringify(r)).toBe(true)
      expect(plain(stored()), tool).not.toEqual(plain(was))
      // The page takes it in and saves its copy (mcp-undo-synced.test.jsx).
      await pull()
      await change(() => {})
      await push()
      const u = await ai('undo_last_change', { confirm: true })
      expect(u, tool + ' ' + JSON.stringify(u)).toMatchObject({ saved: true, undone: r.change_id })
      expect(plain(stored()), tool).toEqual(plain(was))
    }
    // And it stays so on the phone, through a save of its own.
    await pull()
    await change(s => { s.restSec = 77 })
    await push()
    const training = d => plain([d.workouts, d.exWeights, d.routines, d.week, d.dayPlan])
    expect(training(stored())).toEqual(training(was))
    expect(stored().restSec).toBe(77)
  }, 60000)

  it('criterion 9: workouts and routines from before open as they did, and are saved back untouched', async () => {
    const doc = stored(), raw = JSON.stringify(doc.workouts)
    expect(raw).not.toMatch(/"eid"|"sid"/)
    await open('#/history')
    await until(() => /Pull/.test(app.host.textContent))
    for (const x of S().workouts) {
      await act(async () => { workoutDetailSheet(x) })
      await until(() => /Lever Seated Row/i.test(document.body.textContent) && document.body.textContent.includes(String(x.entries[0].sets[0].w)))
      await act(() => useUI.setState({ sheets: [] }))
    }
    expect((await ai('get_workout', { workout_id: 'w1' })).entries[0].sets.map(s => [s.w, s.r])).toEqual([[55, 5], [55, 8], [55, 4]])
    expect((await ai('get_routine', { routine_id: 'pull' })).exercises.map(e => e.id)).toEqual([ROW, PLATE_ROW])
    await change(s => { s.restSec = 77 })
    await push()
    expect(stored().restSec).toBe(77)
    expect(JSON.stringify(stored().workouts)).toBe(raw)
    expect(stored().routines).toEqual(doc.routines)
    // The same sets described again are the workout that is there, not a second one.
    const again = await ai('log_workout', { date: day(-7), exercises: [{ exercise: ROW, sets: [{ reps: 5, weight: 55 }, { reps: 8, weight: 55 }, { reps: 4, weight: 55 }] }] })
    expect(again).toMatchObject({ logged: false, duplicate: true, workout_id: 'w1' })
  }, 30000)

  it('criterion 10: without the right to the history every tool says what is missing and where to allow it, and the api refuses too', async () => {
    const made = await srv.token('me', { workouts: 'view', plans: 'apply', bodyweight: 'view' })
    const some = await srv.assistant(made.token), disk = onDisk()
    const [e] = (await some('get_workout', { workout_id: 'w1' })).entries
    const args = { log_workout: { exercises: [{ exercise: BENCH, sets: [{ reps: 5, weight: 50 }] }] }, update_workout: { workout_id: 'w1', name: 'X' }, replace_exercise: { workout_id: 'w1', eid: e.eid, exercise: PLATE_ROW }, delete_workout: { workout_id: 'w1', confirm: true }, restore_workout: { workout_id: 'w1' } }
    expect(Object.keys(args)).toEqual(HISTORY)
    for (const tool of HISTORY) {
      const { error } = await some(tool, args[tool])
      expect(error, tool).toMatchObject({ code: 'ESCOPE', needs: expect.arrayContaining([{ category: 'workouts', level: 'apply' }]) })
      expect(error.error, tool).toContain('Workouts')
      expect(error.hint, tool).toMatch(/Settings/)
    }
    const auth = { Authorization: 'Bearer ' + made.token, 'Content-Type': 'application/json' }
    const got = await (await plainFetch(srv.base + '/api/token/data', { headers: auth })).json()
    got.state.workouts[0].name = 'X'
    const res = await plainFetch(srv.base + '/api/token/data', { method: 'PUT', headers: auth, body: JSON.stringify({ state: got.state, baseRev: got.rev }) })
    expect([res.status, await res.json()]).toMatchObject([403, { code: 'scope', category: 'workouts', level: 'apply' }])
    expect(onDisk()).toEqual(disk)
    // Allowed in Settings, the same connection may from its next call on.
    expect((await srv.app('me', 'POST', '/api/tokens/scopes', { id: made.id, scopes: { workouts: 'apply', plans: 'apply' } })).status).toBe(200)
    expect((await some('update_workout', args.update_workout)).saved).toBe(true)
  }, 30000)

  /* Where two halves meet. */

  it('a discard is taken back: the whole workout is on the phone again, its pictures too', async () => {
    const bench = await training()
    await change(s => { s.active.entries[0].sets[0].video = { id: 'v1' }; s.active.note = 'left knee' })
    const was = clone(S().active)
    const r = await answer(ai('discard_session', { confirm: true }))
    expect(r).toMatchObject({ status: 'applied' })
    expect(S().active).toBeNull()
    await until(async () => (await ai('get_active_session')).state === 'none')
    const list = (await ai('list_changes', { limit: 1 })).changes
    expect(list[0]).toMatchObject({ undoable: true })
    const u = await answer(ai('undo_last_change', { confirm: true }))
    expect(u.operation_id, JSON.stringify(u)).toBeTruthy()
    await until(() => S().active?.id === was.id)
    expect(S().active.entries).toEqual(was.entries)
    expect(S().active).toMatchObject({ note: 'left knee', start: was.start })
    await until(async () => (await ai('get_active_session')).workout?.exercises[0].sets[0].sid === bench.sets[0].sid)
    expect((await ai('get_active_session', { operation_id: u.operation_id })).status).toBe('applied')
  }, 30000)

  it('a change of the running workout is taken back through the phone, but not over what the user did since', async () => {
    const bench = await training(), curl = S().active.entries[1]
    const swap = await answer(ai('update_active_session', { operations: [{ op: 'exercise_replace', eid: curl.eid, exercise: PRESS }, { op: 'set_update', eid: bench.eid, sid: bench.sets[2].sid, weight: 50 }] }))
    expect(swap.status, JSON.stringify(swap)).toBe('applied')
    await answer(ai('undo_last_change', { confirm: true }))
    await until(() => S().active.entries[1].id === CURL && S().active.entries[0].sets[2].w === 60)
    expect(S().active.entries[1].sets).toEqual(curl.sets)
    await answer(ai('update_active_session', { operations: [{ op: 'set_update', eid: bench.eid, sid: bench.sets[2].sid, weight: 50 }] }))
    await change(s => { s.active.entries[0].sets[2].w = 65 })
    const u = await answer(ai('undo_last_change', { confirm: true }))
    await until(async () => /applied|partial|rejected/.test((await ai('get_active_session', { operation_id: u.operation_id })).status))
    expect(S().active.entries[0].sets[2].w).toBe(65)
  }, 40000)

  it('a deleted workout comes back with its records and kept weights, while the app saved in between', async () => {
    await open()
    const was = stored()
    expect((await ai('delete_workout', { workout_id: 'w1', confirm: true })).saved).toBe(true)
    expect(stored().exWeights[ROW]?.w).toBe(50)
    await pull()
    expect(w('w1')).toBeUndefined()
    await change(s => { s.restSec = 77 })
    await push()
    expect((await ai('restore_workout', { workout_id: 'w1' })).saved).toBe(true)
    await pull()
    await change(s => { s.restSec = 78 })
    await push()
    expect(stored().exWeights).toEqual(was.exWeights)
    expect(plain(stored().workouts)).toEqual(plain(was.workouts))
    expect(stored().restSec).toBe(78)
  }, 30000)

  it('a dry run does not use up its idempotency key; the save after it counts once', async () => {
    await open()
    const args = { workout_id: 'w1', name: 'Rows', idempotency_key: 'rows-0001' }
    expect((await ai('update_workout', { ...args, dry_run: true })).dry_run).toBe(true)
    const first = await ai('update_workout', args), rev = stored()._rev
    expect(first).toMatchObject({ saved: true })
    expect(first.replayed).toBeUndefined()
    await srv.appSave('me', s => { s.restSec = 77 })
    expect(await ai('update_workout', args)).toMatchObject({ replayed: true, change_id: first.change_id })
    expect(stored()._rev).toBe(rev + 1)
    const bench = await training()
    const live = { operations: [{ op: 'set_add', eid: bench.eid, weight: 60, reps: 5 }], idempotency_key: 'one-more' }
    expect((await ai('update_active_session', { ...live, dry_run: true })).dry_run).toBe(true)
    expect(await answer(ai('update_active_session', live))).toMatchObject({ status: 'applied' })
    await answer(ai('update_active_session', live))
    expect(S().active.entries[0].sets).toHaveLength(4)
  }, 30000)

  it('one profile never sees or changes another', async () => {
    const theirs = await srv.assistant((await srv.token('other', ALL)).token)
    const bench = await training()
    expect((await theirs('get_active_session')).state).toBe('unknown')
    await theirs('update_workout', { workout_id: 'w1', name: 'Theirs' })
    expect(srv.stored('other').workouts.find(x => x.id === 'w1').name).toBe('Theirs')
    expect(stored().workouts.find(x => x.id === 'w1').name).toBe('Pull')
    expect((await ai('list_changes', {})).changes.filter(c => c.what === 'x' || /Theirs/.test(JSON.stringify(c)))).toEqual([])
    expect(S().active.entries[0].eid).toBe(bench.eid)
  }, 30000)
})
