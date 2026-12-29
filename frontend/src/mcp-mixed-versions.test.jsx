// @vitest-environment happy-dom
// Versions that meet once this is released: the server goes first, the phones follow days later, and
// a server may be rolled back. The other version is its real code, commit 933fb38f9 unpacked with git
// archive: its api/server.js on a real data directory, and its store against the new server.
import { execFileSync } from 'node:child_process'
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
import { liveSessionActions } from './sheets.jsx'
import { isoOf } from './lib/format.js'
import { setLoadType } from './lib/load-type.js'
import { targetEffort } from './lib/target-effort.js'
import { warmupModeOf } from './lib/warmup-ramp.js'
import { normalizeTempo } from './lib/tempo.js'
import { isPyramid } from './lib/pyramid.js'
import { act, HAVE_SERVERS, net, openApp, plainFetch, until, usePageNetwork } from './mcp-e2e.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const FRONTEND = path.resolve(import.meta.dirname, '..'), REPO = path.dirname(FRONTEND)
const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true } catch { return false } })()
const clone = v => JSON.parse(JSON.stringify(v))
const day = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return isoOf(d) }
const TODAY = day(0), TOMORROW = day(1)
const BENCH = '0025', PRESS = '0426', ROW = '2265', PLATE_ROW = '2664', SQUAT = '0043', CAT_COW = '4580', PLANK = '0463', RUN = '3666', LEVER = '1029'
const ALL = { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', session: 'apply', delete: 'apply' }
const DOC = () => ({
  ...clone(DEF), active: undefined, _rev: 5, _wid: 'w-seed', _ts: 1000, lang: 'en', unit: 'kg', sound: false, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  routines: ['push', 'pull', 'legs'].map(id => ({ id, name: id, ex: [{ id: BENCH, sets: 3, reps: 5, weight: 60, mode: 'reps' }] })),
  week: { 1: ['legs'], 4: ['legs'] }, queue: { ids: ['push', 'pull', 'legs'], since: Date.now() - 9e5, startsOn: TODAY, label: 'W1' },
  exWeights: { [ROW]: { w: 55, d: day(-7) } },
  workouts: [{ id: 'w1', d: day(-7), start: Date.now() - 7 * 864e5 - 4e6, end: Date.now() - 7 * 864e5, name: 'Pull', routineIds: ['pull'], prs: [ROW], vol: 935, entries: [{ id: ROW, topW: 55, target: { id: ROW }, sets: [[55, 5], [55, 8], [55, 4]].map(([w, r]) => ({ w, r, done: true })) }] }],
})

describe.skipIf(!HAVE_SERVERS || !has)('two versions around one profile, end to end', () => {
  let dir, oldApi, old, startServer, srv, ai, app, original
  beforeAll(async () => {
    // In the repository, under an ignored folder: vite loads nothing from outside it.
    fs.mkdirSync(path.join(REPO, 'dist'), { recursive: true })
    dir = fs.mkdtempSync(path.join(REPO, 'dist/old-e2e-'))
    execFileSync('git', ['archive', '--format=tar', '-o', path.join(dir, 'old.tar'), OLD, 'frontend/src', 'frontend/package.json', 'api', ':(exclude,glob)**/*.test.*'], { cwd: REPO })
    execFileSync('tar', ['-xf', path.join(dir, 'old.tar'), '-C', dir])
    fs.symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(dir, 'frontend/node_modules'), 'dir')
    fs.symlinkSync(path.join(REPO, 'api/node_modules'), path.join(dir, 'api/node_modules'), 'dir')
    oldApi = path.join(dir, 'api')
    old = await import(/* @vite-ignore */ path.join(dir, 'frontend/src/store/useStore.js'))
    startServer = (await import('../../mcp/test/real-server.mjs')).startServer
    original = useStore.getState()
    usePageNetwork()
  }, 60000)
  afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }) })
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('gym_owner', 'me')
    Object.assign(net, { uid: 'me', online: true, calls: [] })
    useUI.setState({ sheets: [], work: null, timer: null, toastMsg: '' })
    useStore.setState({ S: clone(DEF), user: null, ready: false })
  })
  afterEach(async () => {
    app?.close(); app = null
    useUI.getState().stopRest(); useUI.getState().stopWork()
    useStore.setState({ ...original, user: null, ready: false })
    old.useStore.setState({ user: null, ready: false })
    net.server = null
    await srv?.stop(); srv = null
    localStorage.clear()
  })
  const S = () => useStore.getState().S
  const stored = () => srv.stored('me')
  const serve = async (opts = {}) => { srv = await startServer(opts.dir ? null : { me: DOC() }, {}, opts); net.server = srv }
  const save = async fn => { await act(() => useStore.getState().update(fn)); await act(() => useStore.getState().pushState()) }
  const plan = [ 'push', 'legs' ]

  it('a new app and a new assistant on the server of before: saving works, the live channel asks once and stays quiet', async () => {
    await serve({ api: oldApi })
    const made = await srv.token('me', { workouts: 'apply', plans: 'apply', bodyweight: 'view' })
    ai = await srv.assistant(made.token)
    app = await openApp({ App, useStore })
    await act(() => liveSessionActions.start(['push'], { id: 'run-1' }))
    await act(() => useStore.getState().update(s => { s.active.entries[0].sets[0].done = true }))
    await until(() => net.calls.some(c => c.path.startsWith('/api/live-session')))
    await new Promise(r => setTimeout(r, 2500))
    expect(net.calls.filter(c => c.path.startsWith('/api/live-session'))).toHaveLength(1)
    // The assistant says it cannot see it, not that there is none.
    const live = await ai('get_active_session')
    expect(live.error?.code ?? live.error).toMatch(/EUNSUPPORTED|ESCOPE/)
    expect(JSON.stringify(live)).not.toMatch(/No workout is in progress/)
    // History and plan are saved the old way, without a journal, and that is said.
    const [e] = (await ai('get_workout', { workout_id: 'w1' })).entries
    expect(await ai('replace_exercise', { workout_id: 'w1', eid: e.eid, exercise: PLATE_ROW })).toMatchObject({ saved: true })
    expect((await ai('set_day_plan', { date: TOMORROW, routine_ids: plan })).saved).toBe(true)
    expect(JSON.stringify(await ai('list_changes', {}))).toMatch(/does not|update the server|UNSUPPORTED/i)
    await act(() => useStore.getState().pullState())
    await save(s => { s.restSec = 77 })
    expect(stored()).toMatchObject({ restSec: 77, dayPlan: { [TOMORROW]: plan } })
    expect(stored().workouts[0].entries[0].id).toBe(PLATE_ROW)
    expect(S().active.entries[0].sets[0].done).toBe(true)
  }, 40000)

  it('the server rolled back and brought forward again: nothing written meanwhile or before is lost', async () => {
    await serve()
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    app = await openApp({ App, useStore })
    const [e] = (await ai('get_workout', { workout_id: 'w1' })).entries
    const swap = await ai('replace_exercise', { workout_id: 'w1', eid: e.eid, exercise: PLATE_ROW })
    expect((await ai('set_day_plan', { date: TOMORROW, routine_ids: plan })).saved).toBe(true)
    expect((await ai('skip_session', { routine_id: 'pull' })).saved).toBe(true)
    await act(() => useStore.getState().pullState())
    await act(() => liveSessionActions.start(['push'], { id: 'run-1' }))
    await until(async () => (await ai('get_active_session')).state === 'active')
    const kept = d => [d.workouts[0], d.dayPlan, d.queue]
    const was = kept(stored()), data = srv.dir
    // Back to the old server, on the same data.
    await srv.stop({ keep: true })
    await serve({ api: oldApi, dir: data })
    expect(kept(stored())).toEqual(was)
    await save(s => { s.restSec = 77; s.bodyweight.push({ d: TODAY, w: 81, t: Date.now() }) })
    expect(stored()).toMatchObject({ restSec: 77, bodyweight: [{ w: 81 }] })
    expect(kept(stored())).toEqual(was)
    expect(S().active?.id).toBe('run-1')
    // Forward again.
    await srv.stop({ keep: true })
    await serve({ dir: data })
    await save(s => { s.restSec = 78 })
    expect(kept(stored())).toEqual(was)
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    // The journal survived; what the old server let through in between is no reason to undo blindly.
    const u = await ai('undo_last_change', { confirm: true, change_id: swap.change_id })
    expect(u, JSON.stringify(u)).toMatchObject({ saved: true })
    expect(stored().workouts[0].entries[0].id).toBe(ROW)
    expect(stored()).toMatchObject({ restSec: 78, dayPlan: { [TOMORROW]: plan }, bodyweight: [{ w: 81 }] })
  }, 40000)

  it('the server is rolled back while a workout is being deleted: the answer says no copy is kept, and holds the workout to log it again', async () => {
    await serve()
    const { token } = await srv.token('me', ALL)
    const before = await startServer(null, {}, { api: oldApi, dir: srv.dir })
    try {
      const { deleteWorkout } = await import('../../mcp/src/workout-tools.js')
      const was = stored().workouts[0]
      // Everything is read from the new server; the save lands on the old one, which knows no journal.
      const r = await deleteWorkout.handler({ workout_id: 'w1', confirm: true }, {
        env: { OPENGYM_URL: srv.base, OPENGYM_TOKEN: token },
        fetchImpl: (url, o) => plainFetch(o?.method === 'PUT' ? String(url).replace(srv.base, before.base) : url, o),
      })
      expect(r).toMatchObject({ saved: true, change_id: null, undoable: false, warning: expect.stringMatching(/no copy/), deleted_workout: { id: 'w1', entries: [{ id: ROW }] } })
      expect(r.restore).toBeUndefined()
      expect(stored().workouts).toEqual([])
      ai = await before.assistant(token)
      const again = await ai('log_workout', r.log_again)
      expect(again.saved, JSON.stringify(again)).toBe(true)
      const [now] = stored().workouts
      expect([now.d, now.name, now.end - now.start, now.vol, now.entries.map(e => [e.id, e.sets.map(s => [s.w, s.r])])])
        .toEqual([was.d, was.name, Math.round((was.end - was.start) / 6e4) * 6e4, was.vol, [[ROW, [[55, 5], [55, 8], [55, 4]]]]])
    } finally { await before.stop({ keep: true }) }
  }, 40000)

  it('the app of before on the new server, next to an assistant: its saves keep what the assistant wrote, its workout is not called absent', async () => {
    await serve()
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    const O = () => old.useStore.getState().S
    const oldSave = async fn => { old.useStore.getState().update(fn, false); await old.useStore.getState().pushState() }
    old.useStore.setState({ S: clone(old.DEF), user: { id: 'me', name: 'me' }, ready: true })
    await old.useStore.getState().pullState()
    expect(O().workouts).toHaveLength(1)
    // It trains, which its server never hears of.
    old.useStore.getState().update(s => { s.active = { id: 'old-run', d: TODAY, start: Date.now(), name: 'push', routineIds: ['push'], cur: 0, entries: [{ id: BENCH, target: { id: BENCH }, sets: [{ w: 60, r: 5, done: true }] }] } }, false)
    const live = await ai('get_active_session')
    expect(live).toMatchObject({ state: 'unknown' })
    expect(live.message).toMatch(/may be going on/)
    const start = await ai('start_session', { routine_ids: ['pull'] })
    expect(start).toMatchObject({ saved: false, applied_on_phone: false, status: 'queued' })
    // The assistant writes while the old app holds the copy from before: a conflict, and its merge.
    const [e] = (await ai('get_workout', { workout_id: 'w1' })).entries
    await ai('update_workout', { workout_id: 'w1', operations: [{ op: 'set_update', eid: e.eid, sid: e.sets[0].sid, weight: 50 }], note: 'fixed' })
    await ai('set_day_plan', { date: TOMORROW, routine_ids: plan })
    await ai('skip_session', { routine_id: 'pull' })
    const written = stored()
    expect(written.workouts[0].entries[0].sets.every(s => s.sid)).toBe(true)
    await oldSave(s => { s.restSec = 77; s.dayPlan[day(3)] = 'legs' })
    expect(stored().restSec).toBe(77)
    const kept = d => [d.workouts[0], d.dayPlan[TOMORROW], d.queue]
    expect(kept(stored())).toEqual(kept(written))
    // It ends its workout, as the old app does.
    await oldSave(s => { s.workouts.push({ ...s.active, end: Date.now(), prs: [], vol: 300 }); s.active = null })
    expect(stored().workouts.map(w => w.id)).toEqual(['w1', 'old-run'])
    expect(kept(stored())).toEqual(kept(written))
    const now = await ai('get_active_session')
    expect(now.state).toBe('unknown')
    expect(now.waiting.map(b => b.status)).toEqual(['queued'])
  }, 40000)

  /* What an exercise can be told since: exact warm-ups, a target per set, per side, a circuit, effort, how its weight counts. */
  const FULL = { name: 'Full', exercises: [
    { exercise: SQUAT, sets: 3, reps: 8, reps_min: 6, weight: 100, warmup_sets: [{ weight: 42.5, reps: 10 }], target_rir: 2, tempo: '3110', rest_sec: 120, increment: 5, policy: 'double' },
    { exercise: BENCH, set_targets: [{ weight: 30, reps: 10 }, { weight: 50, reps: 10, rest_sec: 90 }, { weight: 70, reps: 10 }] },
    { exercise: CAT_COW, seconds: 30, side: true, group: { id: 'a', type: 'circuit', rounds: 3, rest_sec: 60, gap_sec: 5 } },
    { exercise: PLANK, seconds: 30, group: { id: 'a' } },
    { exercise: RUN, minutes: 20, speed: 9, incline: 2 },
  ] }
  const full = d => d.routines.find(r => /^Full/.test(r.name))
  const makeFull = async () => {
    const r = await ai('create_routine', FULL)
    expect(r.saved, JSON.stringify(r)).toBe(true)
    const [squat, bench, cow] = full(stored()).ex
    expect(squat).toMatchObject({ warmupRows: [{ w: 42.5 }], tRir: 2, tempo: '3-1-1-0', repsMin: 6 })
    expect([bench.pyramidWeight, cow.sgCircuit.rounds]).toEqual([[30, 50, 70], 3])
  }

  it('the app of before opens and edits a routine with settings it does not know, and keeps them', async () => {
    await serve()
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    await makeFull()
    await srv.appSave('me', s => { setLoadType(s, LEVER, 'per_side') })
    const was = stored()
    expect(was.loadType[LEVER].mode).toBe('per_side')
    const O = () => old.useStore.getState().S
    const oldSave = async fn => { old.useStore.getState().update(fn, false); await old.useStore.getState().pushState() }
    old.useStore.setState({ S: clone(old.DEF), user: { id: 'me', name: 'me' }, ready: true })
    await old.useStore.getState().pullState()
    // It trains it: the warm-up opens close to the exact weight, the sets as they were targeted.
    const { buildSessionEntries } = await import(/* @vite-ignore */ path.join(dir, 'frontend/src/lib/session-start.js'))
    const entries = buildSessionEntries(O(), full(O()))
    const [warm, work] = entries[0].sets
    expect(Math.abs(warm.w - 42.5)).toBeLessThanOrEqual(2.5)
    expect([warm.phase, work.w]).toEqual(['warmup', 100])
    expect(entries[1].sets.map(s => [s.w, s.r])).toEqual([[30, 10], [50, 10], [70, 10]])
    // It edits another exercise of the same routine, while the assistant changed the first one.
    expect((await ai('update_routine', { routine_id: full(was).id, edit_exercises: [{ position: 1, target_rir: 1 }] })).saved).toBe(true)
    const theirs = stored()
    await oldSave(s => { s.restSec = 77 })
    expect(stored().restSec).toBe(77)
    expect(full(stored())).toEqual(full(theirs))
    await oldSave(s => { const r = full(s); r.name = 'Full body'; r.ex[3].sec = 45 })
    const now = full(stored())
    expect([now.name, now.ex[3].sec]).toEqual(['Full body', 45])
    expect(now.ex.map((x, i) => (i === 3 ? { ...x, sec: 30 } : x))).toEqual(full(theirs).ex)
    expect(stored().loadType).toEqual(was.loadType)
  }, 40000)

  it('the server rolled back with such a routine: the new app and the assistant go on, forward again nothing is gone', async () => {
    await serve()
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    await makeFull()
    app = await openApp({ App, useStore })
    await save(s => { setLoadType(s, LEVER, 'per_side') })
    const kept = d => [full(d).ex.slice(1), d.loadType[LEVER].mode], was = kept(stored()), data = srv.dir
    await srv.stop({ keep: true })
    await serve({ api: oldApi, dir: data })
    ai = await srv.assistant((await srv.token('me', { workouts: 'apply', plans: 'apply' })).token)
    await save(s => { s.restSec = 77 })
    // An assistant on the old server sees and writes the plan; what it cannot see there stays.
    const e = await ai('update_routine', { routine_id: full(stored()).id, edit_exercises: [{ position: 1, tempo: '2-0-1-0' }] })
    expect(e.saved, JSON.stringify(e)).toBe(true)
    expect(full(stored()).ex[0]).toMatchObject({ tempo: '2-0-1-0', tRir: 2, warmupRows: [{ w: 42.5 }] })
    expect(kept(stored())).toEqual(was)
    await srv.stop({ keep: true })
    await serve({ dir: data })
    await act(() => useStore.getState().pullState())
    await save(s => { s.restSec = 78 })
    expect(stored().restSec).toBe(78)
    expect(kept(stored())).toEqual(was)
    expect(full(S()).ex[0]).toMatchObject({ tempo: '2-0-1-0', tRir: 2, warmupRows: [{ w: 42.5 }] })
  }, 40000)

  it('a routine in the archive and a first day back after a break keep their marks through the app and the server of before', async () => {
    await serve()
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    app = await openApp({ App, useStore })
    // Bench again after 40 days: it opens lighter, and the workout says so (target.comeback).
    await save(s => { s.workouts.unshift({ id: 'w0', d: day(-40), start: Date.now() - 40 * 864e5, end: Date.now() - 40 * 864e5 + 36e5, name: 'push', routineIds: ['push'], prs: [], vol: 900, entries: [{ id: BENCH, rid: 'push', topW: 60, target: { id: BENCH, sets: 3, reps: 5, weight: 60, mode: 'reps' }, sets: [1, 2, 3].map(() => ({ w: 60, r: 5, done: true })) }] }) })
    await act(() => liveSessionActions.start(['push'], { id: 'back' }))
    expect(S().active.entries[0].target).toMatchObject({ weight: 50, comeback: 15 })
    await save(s => { s.workouts.push({ ...s.active, end: s.active.start + 36e5, prs: [], vol: 750, entries: s.active.entries.map(e => ({ ...e, sets: e.sets.map(x => ({ ...x, done: true })) })) }); s.active = null })
    expect((await ai('archive_routine', { routine_id: 'pull', archived: true })).saved).toBe(true)
    await act(() => useStore.getState().pullState())
    const marks = d => [d.routines.map(r => [r.id, r.archivedAt || 0]), d.workouts.find(w => w.id === 'back')?.entries[0].target.comeback]
    const was = marks(stored())
    expect(was).toEqual([[['push', 0], ['pull', expect.any(Number)], ['legs', 0]], 15])
    expect(was[0][1][1]).toBeGreaterThan(0)
    // The two apps are two devices here: each has a storage of its own.
    const shelf = { new: null, old: { gym_owner: 'me' } }
    const device = (to, from) => { shelf[from] = { ...localStorage }; localStorage.clear(); for (const [k, v] of Object.entries(shelf[to])) localStorage.setItem(k, v) }
    device('old', 'new')
    // The old app has it all, edits the archived routine and the workout itself, and merges over a conflict.
    const O = () => old.useStore.getState().S
    const oldSave = async fn => { old.useStore.getState().update(fn, false); await old.useStore.getState().pushState() }
    old.useStore.setState({ S: clone(old.DEF), user: { id: 'me', name: 'me' }, ready: true })
    await old.useStore.getState().pullState()
    expect(marks(O())).toEqual(was)
    await ai('update_routine', { routine_id: 'legs', name: 'Legs B' })
    await oldSave(s => { s.routines.find(r => r.id === 'pull').ex[0].reps = 8; const w = s.workouts.find(x => x.id === 'back'); w.note = 'easy'; w._ts = Date.now() })
    expect(stored().routines.map(r => [r.name, r.ex[0].reps])).toEqual([['push', 5], ['pull', 8], ['Legs B', 5]])
    expect(stored().workouts.find(w => w.id === 'back').note).toBe('easy')
    expect(marks(stored())).toEqual(was)
    // The new app takes that in, and so does the server of before.
    device('new', 'old')
    await save(s => { s.restSec = 77 })
    expect(marks(S())).toEqual(was)
    const data = srv.dir
    await srv.stop({ keep: true })
    await serve({ api: oldApi, dir: data })
    await save(s => { s.restSec = 78 })
    expect(stored().restSec).toBe(78)
    expect(marks(stored())).toEqual(was)
    await srv.stop({ keep: true })
    await serve({ dir: data })
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    expect((await ai('list_routines')).routines.map(r => r.id)).toEqual(['push', 'legs'])
    expect((await ai('archive_routine', { routine_id: 'pull', archived: false })).saved).toBe(true)
    // Taken out of the archive it stays out: the old copy, which had it there, does not put it back.
    device('old', 'new')
    await oldSave(s => { s.restSec = 79 })
    expect('archivedAt' in stored().routines.find(r => r.id === 'pull')).toBe(false)
  }, 40000)

  it('a setting the assistant replaces or takes off while the server is rolled back stays so, there and forward again', async () => {
    await serve()
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    await makeFull()
    const data = srv.dir
    await srv.stop({ keep: true })
    await serve({ api: oldApi, dir: data })
    ai = await srv.assistant((await srv.token('me', { workouts: 'apply', plans: 'apply' })).token)
    const e = await ai('update_routine', { routine_id: full(stored()).id, edit_exercises: [
      { position: 1, target_rpe: 8, warmup_sets: 2, tempo: null }, { position: 2, set_targets: null },
      { position: 3, group: null }, { position: 4, group: null }, { position: 5, incline: null },
    ] })
    expect(e.saved, JSON.stringify(e)).toBe(true)
    const check = async () => {
      const [squat, bench, cow, plank, run] = full(stored()).ex
      expect([targetEffort(squat), warmupModeOf(squat), squat.warmupSets, normalizeTempo(squat.tempo)]).toEqual(['RPE 8', null, 2, null])
      expect([isPyramid(bench), bench.sets, bench.reps]).toEqual([false, 3, 10])
      for (const x of [cow, plank]) expect([x.sg, x.sgRest, x.sgCircuit].filter(Boolean)).toEqual([])
      expect(run.incline || 0).toBe(0)
      const [a, b, c, , r] = (await ai('get_routine', { routine_id: full(stored()).id })).exercises
      expect(a).toMatchObject({ target_rpe: 8, warmup_sets: 2 })
      for (const [x, gone] of [[a, ['target_rir', 'tempo']], [b, ['set_targets', 'pyramid']], [c, ['group']], [r, ['incline']]]) for (const k of gone) expect(x).not.toHaveProperty(k)
    }
    await check()
    // The app of before reads a setting taken off as one that is not there.
    const [{ buildSessionEntries }, { exLine }] = await Promise.all(['session-start.js', 'history.js'].map(f => import(/* @vite-ignore */ path.join(dir, 'frontend/src/lib', f))))
    const bare = v => JSON.parse(JSON.stringify(v), (k, x) => (x === null ? undefined : x)), now = stored(), seen = d => bare([full(d).ex.map(x => exLine(x, 'kg')), buildSessionEntries(d, full(d))])
    const without = clone(now)
    full(without).ex = full(without).ex.map(bare)
    expect(Object.values(full(now).ex[0])).toContain(null)
    expect(seen(now)).toEqual(seen(without))
    await srv.stop({ keep: true })
    await serve({ dir: data })
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    app = await openApp({ App, useStore })
    await save(s => { s.restSec = 78 })
    await check()
    expect(targetEffort(full(S()).ex[0])).toBe('RPE 8')
  }, 40000)

  it('an update of the app takes over from the old one: the same profile, and the live channel begins', async () => {
    await serve()
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    old.useStore.setState({ S: clone(old.DEF), user: { id: 'me', name: 'me' }, ready: true })
    await old.useStore.getState().pullState()
    // In the middle of a workout begun in the old version, which had no ids for its sets.
    old.useStore.getState().update(s => { s.active = { id: 'old-run', d: TODAY, start: Date.now(), name: 'push', routineIds: ['push'], cur: 0, entries: [{ id: BENCH, target: { id: BENCH, mode: 'reps', sets: 2, reps: 5, weight: 60 }, sets: [{ w: 60, r: 5, done: true }, { w: 60, r: 5 }] }, { id: PRESS, target: { id: PRESS, mode: 'reps', sets: 1, reps: 5, weight: 30 }, sets: [{ w: 30, r: 5 }] }] } })
    // The new version starts from what the old one left in this browser.
    vi.resetModules()
    const e2e = await import('./mcp-e2e.js'), { useStore: fresh } = await import('./store/useStore.js'), { default: Fresh } = await import('./App.jsx')
    Object.assign(e2e.net, { server: srv, uid: 'me' })
    e2e.usePageNetwork()
    expect(fresh.getState().S.active?.id).toBe('old-run')
    app = await e2e.openApp({ App: Fresh, useStore: fresh, hash: '#/workout' })
    const seen = await until(async () => { const r = await ai('get_active_session'); return r.state === 'active' && r })
    const [bench, press] = seen.workout.exercises
    const r = await ai('update_active_session', { operations: [{ op: 'set_update', eid: bench.eid, sid: bench.sets[1].sid, weight: 65 }, { op: 'exercise_remove', eid: press.eid }] })
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'applied' })
    fresh.setState({ user: null })
    expect(fresh.getState().S.active.entries.map(e => [e.id, e.sets.map(s => [s.w, !!s.done])])).toEqual([[BENCH, [[60, true], [65, false]]]])
  }, 40000)
})
