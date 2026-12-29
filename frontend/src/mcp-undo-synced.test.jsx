// @vitest-environment happy-dom
// Undo after the open app took the assistant's change in: the page pulls it, merges it into its own
// copy and saves that, without anybody touching what was changed. The whole app, the real
// api/server.js on a temp data directory and the real MCP server (mcp-e2e.js).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./lib/sound.js', () => ({
  setPlayOnSilent: vi.fn(), setVibrate: vi.fn(), setAlarmBuzzer: vi.fn(), setNativeBuzzer: vi.fn(),
  beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(),
}))

import App from './App.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { isoOf } from './lib/format.js'
import { act, HAVE_SERVERS, net, openApp, usePageNetwork } from './mcp-e2e.js'

const ROW = '2265', PLATE_ROW = '2664', BENCH = '0025'
const clone = v => JSON.parse(JSON.stringify(v))
const day = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return isoOf(d) }
const at = (iso, hh) => new Date(iso + 'T' + hh + ':00').getTime()
const done = (w, r) => ({ w, r, done: true })
const workout = (id, iso, entries, prs) => ({ id, d: iso, start: at(iso, '18:00'), end: at(iso, '19:00'), name: 'Pull', routineIds: ['pull'], prs, vol: entries.flatMap(e => e[1]).reduce((n, s) => n + s.w * s.r, 0),
  entries: entries.map(([id, sets]) => ({ id, sets, topW: Math.max(...sets.map(s => s.w)), target: { id, mode: 'reps', sets: sets.length, reps: sets[0].r, weight: sets[0].w } })) })
const DOC = () => ({
  ...clone(DEF), _rev: 5, _wid: 'w-seed', _ts: 1000, lang: 'en', unit: 'kg', sound: false, onboarded: true, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  active: undefined, bodyweight: [{ d: day(-20), w: 80, t: at(day(-20), '08:00') }],
  routines: [
    { id: 'push', name: 'Push', ex: [{ id: BENCH, sets: 3, reps: 5, weight: 60, mode: 'reps' }] },
    { id: 'pull', name: 'Pull', ex: [{ id: ROW, sets: 3, reps: 5, weight: 50, mode: 'reps' }, { id: PLATE_ROW, sets: 3, reps: 5, weight: 40, mode: 'reps' }] },
  ],
  week: { 1: ['push'], 4: ['pull'] },
  exWeights: { [ROW]: { w: 55, d: day(-7) }, [PLATE_ROW]: { w: 40, d: day(-14) } },
  workouts: [
    workout('w0', day(-14), [[ROW, [done(50, 5), done(50, 5)]], [PLATE_ROW, [done(40, 5)]]], [ROW, PLATE_ROW]),
    workout('w1', day(-7), [[ROW, [done(55, 5), done(55, 8), done(55, 4)]]], [ROW]),
  ],
})
const ALL = { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', session: 'apply', delete: 'apply' }

describe.skipIf(!HAVE_SERVERS)('undo of a change the open app has taken in', () => {
  let startServer, srv, ai, app, original
  beforeAll(async () => {
    startServer = (await import('../../mcp/test/real-server.mjs')).startServer
    original = useStore.getState()
    usePageNetwork()
  }, 30000)
  beforeEach(async () => {
    srv = await startServer({ me: DOC() })
    Object.assign(net, { server: srv, uid: 'me', online: true, calls: [] })
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    localStorage.clear()
    localStorage.setItem('gym_owner', 'me')
    useUI.setState({ sheets: [], work: null, timer: null, toastMsg: '' })
    useStore.setState({ S: clone(DEF), user: null, ready: false })
    app = await openApp({ App, useStore })
  }, 30000)
  afterEach(async () => {
    app?.close(); app = null
    useStore.setState({ ...original, user: null, ready: false })
    net.server = null
    await srv.stop()
    localStorage.clear()
  })
  const S = () => useStore.getState().S
  const change = fn => act(async () => useStore.getState().update(fn))
  const pull = () => act(async () => { await useStore.getState().pullState() })
  const push = () => act(async () => { await useStore.getState().pushState() })
  const stored = () => srv.stored('me')

  const entryOf = async id => (await ai('get_workout', { workout_id: id })).entries[0]
  const rows = (e, over) => e.sets.map(s => ({ op: 'set_update', eid: e.eid, sid: s.sid, ...over }))
  const CHANGES = {
    'update_workout, a heavier set on another day': async () => { const e = await entryOf('w1'); return ['update_workout', { workout_id: 'w1', date: day(-6), note: 'x', operations: [{ op: 'set_update', eid: e.eid, sid: e.sets[1].sid, weight: 70, reps: 3 }] }] },
    'update_workout, a lighter weight on another day': async () => ['update_workout', { workout_id: 'w1', date: day(-20), operations: rows(await entryOf('w1'), { weight: 50 }) }],
    'update_workout, more reps on another day': async () => ['update_workout', { workout_id: 'w1', date: day(-5), operations: rows(await entryOf('w1'), { reps: 9 }) }],
    'update_workout, a heavier set in an old session': async () => ['update_workout', { workout_id: 'w0', operations: rows(await entryOf('w0'), { weight: 70 }) }],
    replace_exercise: async () => ['replace_exercise', { workout_id: 'w1', eid: (await entryOf('w1')).eid, exercise: PLATE_ROW }],
    delete_workout: () => ['delete_workout', { workout_id: 'w1', confirm: true }],
    'delete_workout, an older one': () => ['delete_workout', { workout_id: 'w0', confirm: true }],
    update_routine: () => ['update_routine', { routine_id: 'pull', name: 'Pull B', exercises: [{ exercise: ROW, sets: 4, reps: 6, weight: 47.5 }] }],
    set_day_plan: () => ['set_day_plan', { date: day(1), routine_ids: ['pull'] }],
  }
  // How the open page gets to it: with nothing of its own to send, with something, or only once its
  // own save is refused.
  const SYNCS = {
    'pulls it and saves': async () => { await push(); await pull(); await change(() => {}); await push() },
    'merges it into a copy of its own': async () => { await change(s => { s.restSec = 77 }); await pull(); await push() },
    'is told by a conflict': async () => { await change(s => { s.restSec = 77 }); await push() },
  }
  // What undo answers for: the training, without the stamps the sync counts.
  const plain = v => JSON.parse(JSON.stringify(v, (k, x) => (/^_/.test(k) ? undefined : x)))
  const training = d => plain([d.workouts, d.exWeights, d.routines, d.week, d.dayPlan || {}])
  async function changed(name) {
    const [tool, args] = await CHANGES[name]()
    const r = await ai(tool, args)
    expect(r.saved, JSON.stringify(r)).toBe(true)
    return r
  }

  for (const [name] of Object.entries(CHANGES)) for (const [how, sync] of Object.entries(SYNCS)) {
    it(`${name}: the page ${how}, and undo brings it back`, async () => {
      const was = training(stored())
      const r = await changed(name), left = training(stored()), rev = stored()._rev
      expect(left).not.toEqual(was)
      await sync()
      expect(stored()._rev).toBeGreaterThan(rev)
      expect(training(stored())).toEqual(left)      // the page changed nothing of it
      expect(training(S())).toEqual(left)
      const u = await ai('undo_last_change', { confirm: true })
      expect(u, JSON.stringify(u)).toMatchObject({ saved: true, undone: r.change_id })
      expect(training(stored())).toEqual(was)
      // And it stays undone through the page's next save.
      await change(s => { s.restSec = 88 })
      await push()
      expect(stored().restSec).toBe(88)
      expect(training(stored())).toEqual(was)
      expect(training(S())).toEqual(was)
    }, 30000)
  }

  // What an app from before correctedExWeight kept the editing copy's date writes back.
  it('an older app that reads the working weight from the history again does not block undo', async () => {
    const was = training(stored())
    await changed('update_workout, a heavier set on another day')
    await srv.appSave('me', s => { s.exWeights[ROW] = { w: 70, d: day(-6) } })
    expect((await ai('undo_last_change', { confirm: true })).saved).toBe(true)
    expect(training(stored())).toEqual(was)
  }, 30000)

  // What the other device logged meanwhile counts for the working weight once the assistant's change
  // is gone, though that change's heavier weight hid it when the two copies were merged.
  const kept = d => d.exWeights[ROW]
  const logged = (id, iso, w) => s => {
    s.workouts.push(workout(id, iso, [[ROW, [done(w, 5)]]], []))
    if (w > (s.exWeights[ROW]?.w || 0)) s.exWeights[ROW] = { w, d: iso }
  }
  const w1To70 = over => async () => { const e = await entryOf('w1'); return ['update_workout', { workout_id: 'w1', ...over, operations: rows({ sets: e.sets.slice(0, over?.sets || 1), eid: e.eid }, { weight: 70 }), sets: undefined }] }
  const HEAVIER = {
    'one set at 70': w1To70(),
    'two sets at 70': w1To70({ sets: 2 }),
    'a set at 70 and another day': w1To70({ date: day(-6) }),
    'a new workout at 70': async () => ['log_workout', { date: day(0), name: 'Pull', exercises: [{ exercise: ROW, sets: [{ weight: 70, reps: 3 }] }] }],
  }
  const conflicting = async mine => { await change(mine); await push(); await pull(); await push() }
  const settle = async () => { await change(s => { s.restSec = 88 }); await push(); await pull(); await push(); expect(stored().restSec).toBe(88) }
  for (const [name, call] of Object.entries(HEAVIER)) {
    it(`${name}, and a workout at 65 logged on the page meanwhile: undo leaves 65`, async () => {
      const w1 = plain(stored().workouts.find(w => w.id === 'w1'))
      const [tool, args] = await call()
      const r = await ai(tool, args)
      expect(r.saved, JSON.stringify(r)).toBe(true)
      expect(kept(stored()).w).toBe(70)
      await conflicting(logged('mine', day(0), 65))
      expect(kept(stored()).w).toBe(70)
      const u = await ai('undo_last_change', { confirm: true })
      expect(u, JSON.stringify(u)).toMatchObject({ saved: true, undone: r.change_id })
      expect(kept(stored())).toEqual({ w: 65, d: day(0) })
      await settle()
      expect(kept(stored())).toEqual({ w: 65, d: day(0) })
      expect(kept(S())).toEqual({ w: 65, d: day(0) })
      expect(stored().workouts.map(w => w.id)).toEqual(['w0', 'w1', 'mine'])
      expect(plain(stored().workouts.find(w => w.id === 'w1'))).toEqual(w1)
    }, 30000)
  }
  it('a workout logged with the change already on the page counts the same', async () => {
    const [tool, args] = await HEAVIER['one set at 70']()
    await ai(tool, args)
    await pull()
    await change(logged('mine', day(0), 65))
    await push()
    expect((await ai('undo_last_change', { confirm: true })).saved).toBe(true)
    await settle()
    expect(kept(stored())).toEqual({ w: 65, d: day(0) })
  }, 30000)
  it('nor does one the assistant logs into the past: 85 for yesterday leaves the working weight as it was', async () => {
    const [tool, args] = await HEAVIER['one set at 70']()
    const r = await ai(tool, args)
    const past = await ai('log_workout', { date: day(-1), name: 'Pull', exercises: [{ exercise: ROW, sets: [{ weight: 85, reps: 3 }] }] })
    expect(past.saved, JSON.stringify(past)).toBe(true)
    expect(kept(stored()).w).toBe(70)
    await conflicting(s => { s.restSec = 77 })
    expect((await ai('undo_last_change', { change_id: r.change_id, confirm: true })).saved).toBe(true)
    await settle()
    expect(kept(stored())).toEqual({ w: 55, d: day(-7) })
  }, 30000)
  it('a lighter workout logged meanwhile leaves the working weight as it was before', async () => {
    const [tool, args] = await HEAVIER['one set at 70']()
    await ai(tool, args)
    await conflicting(logged('mine', day(0), 52.5))
    expect((await ai('undo_last_change', { confirm: true })).saved).toBe(true)
    await settle()
    expect(kept(stored())).toEqual({ w: 55, d: day(-7) })
  }, 30000)
  for (const n of [0, -1]) it(`a workout deleted on the page meanwhile does not come back as the working weight (one logged ${n ? 'for yesterday' : 'today'} undone)`, async () => {
    const [tool, args] = await HEAVIER['a new workout at 70']()
    await ai(tool, { ...args, date: day(n) })
    await conflicting(s => { s.workouts = s.workouts.filter(w => w.id !== 'w1'); s.exWeights[ROW] = { w: 50, d: day(-14) } })
    expect((await ai('undo_last_change', { confirm: true })).saved).toBe(true)
    await settle()
    expect(stored().workouts.map(w => w.id)).toEqual(['w0'])
    expect(kept(stored())).toEqual({ w: 50, d: day(-14) })
  }, 30000)
  it('a heavier workout of the page is never written over: 75 stays', async () => {
    const [tool, args] = await HEAVIER['one set at 70']()
    await ai(tool, args)
    await conflicting(logged('mine', day(0), 75))
    const u = await ai('undo_last_change', { confirm: true })
    expect(u).toMatchObject({ saved: false, conflict: true, code: 'UNDO_CONFLICT' })
    expect(kept(stored())).toEqual({ w: 75, d: day(0) })
  }, 30000)

  const MINE = {
    'a set of the same workout': ['update_workout, a heavier set on another day', s => { const x = s.workouts.find(v => v.id === 'w1'); x.entries[0].sets[0].r = 6; x._ts = Date.now() + 1000 }, 'workouts'],
    'the working weight': ['update_workout, a heavier set on another day', s => { s.exWeights[ROW] = { w: 72.5, d: day(0) } }, 'exWeights'],
    'the same working weight, lifted again on a later day': ['update_workout, a heavier set on another day', s => { s.exWeights[ROW] = { w: 70, d: day(0) } }, 'exWeights'],
    'the plan of that day': ['set_day_plan', s => { s.dayPlan[day(1)] = ['push'] }, 'dayPlan'],
    'the routine': ['update_routine', s => { s.routines.find(x => x.id === 'pull').name = 'Mine' }, 'routines'],
  }
  for (const [what, [name, edit, key]] of Object.entries(MINE)) it('a new edit on the page is never undone: ' + what, async () => {
    await changed(name)
    await push(); await pull()
    await change(edit)
    await push()
    const mine = training(stored())
    const u = await ai('undo_last_change', { confirm: true })
    expect(u).toMatchObject({ saved: false, conflict: true, code: 'UNDO_CONFLICT' })
    expect(u.blocked_by.map(b => b.key)).toContain(key)
    expect(training(stored())).toEqual(mine)
  }, 30000)
})
