// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import os from 'node:os'
import path from 'node:path'
import { createActiveStore } from '../../../api/active-session.js'
import { startLiveSession, focusedPlaces, noticeFor } from './live-session.js'
import { settleActiveIds } from './session-ids.js'

// The phone's half against the server's real half (api/active-session.js), with the network, the
// clock and the app between them made up here.
const BENCH = '0025', PRESS = '0426', CURL = '0294'
const DEVICE = 'device-one-1234', UID = 'u1'
const clone = v => JSON.parse(JSON.stringify(v))
const row = (w, r, done = false) => ({ w, r, done })
const session = (extra = {}) => ({
  id: 'live1', d: '2026-12-29', start: 1000, name: 'Push', routineIds: ['r1'], bw: null, cur: 0,
  entries: [
    { eid: 'eb', id: BENCH, target: { mode: 'reps', sets: 3, reps: 8, weight: 60 }, sets: [{ sid: 'b1', ...row(60, 8, true) }, { sid: 'b2', ...row(60, 8) }, { sid: 'b3', ...row(60, 8) }] },
    { eid: 'ep', id: PRESS, target: { mode: 'reps', sets: 2, reps: 10, weight: 30 }, sets: [{ sid: 'p1', ...row(30, 10) }, { sid: 'p2', ...row(30, 10) }] },
  ],
  ...extra,
})
const mapStorage = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }

let server, calls, net, live
const user = { id: UID }
const ops = (list, extra = {}) => server.enqueue(UID, { ops: [].concat(list), ...extra }, { by: { kind: 'mcp', name: 'Claude', id: 't1' } })
const view = () => server.view(UID)
const result = async r => (await server.waitResult(UID, r.body.id)).body
const settle = (ms = 50) => vi.advanceTimersByTimeAsync(ms)

function app({ active = session(), storage = mapStorage(), device = DEVICE, who = user, doc = { hidden: false, addEventListener() {}, removeEventListener() {} }, win = null, mobile = true, uiState = {} } = {}) {
  const useStore = create((set, get) => ({
    S: { unit: 'kg', restSec: 90, workouts: [], customEx: [], exWeights: {}, bodyweight: [], routines: [{ id: 'r1', name: 'Push', ex: [] }], active: active && clone(active) },
    user: who, sync: { held: false }, tourSandbox: false,
    update(mut) { const S = clone(get().S); mut(S); settleActiveIds(get().S, S); set({ S }) },
  }))
  const useUI = create((set, get) => ({
    sheets: [], timer: null, work: null, countIn: null, toasts: [], log: [],
    toast: m => set({ toasts: [...get().toasts, m] }),
    moveOwners: vi.fn(), startRest: vi.fn(), skipRest: vi.fn(), stopRest: vi.fn(), pauseRest: vi.fn(), resumeRest: vi.fn(), addRest: vi.fn(),
    ...uiState,
  }))
  const useCircuit = create(() => ({ run: null }))
  const S = () => useStore.getState().S
  const actions = {
    start: vi.fn((ids, { id }) => { if (!S().active) useStore.getState().update(s => { s.active = session({ id }) }) }),
    finish: vi.fn(() => useStore.getState().update(s => { s.workouts.push({ id: s.active.id, entries: s.active.entries }); s.active = null })),
    discard: vi.fn(() => useStore.getState().update(s => { s.active = null })),
    restore: vi.fn(x => useStore.getState().update(s => { s.active = x })),
  }
  const request = async (p, o = {}) => {
    const put = o.method === 'PUT', body = put ? JSON.parse(o.body) : null
    calls.push({ at: Date.now(), put, path: p, body, device })
    if (net.fail) throw typeof net.fail === 'function' ? net.fail(p) : net.fail
    const q = new URLSearchParams(p.split('?')[1] || '')
    const r = put ? server.putSnapshot(UID, body) : await server.wait(UID, { device: q.get('device'), srev: +q.get('srev') })
    if (net.lose?.(put, r)) throw new Error('network')
    if (r.status === 204) throw Object.assign(new Error('no json'), { status: 204, code: 'bad-response' })
    if (r.status !== 200) throw Object.assign(new Error(r.body.error), { status: r.status, code: r.body.code })
    return clone(r.body)
  }
  const a = { useStore, useUI, useCircuit, actions, storage, S, sets: (i = 0) => S().active.entries[i].sets, toasts: () => useUI.getState().toasts,
    start() { a.stop = startLiveSession({ useStore, useUI, useCircuit, actions, request, device: () => device, storage, mobile, win, doc }); live.push(a.stop); return a } }
  return a
}
const weight = (sid, w, was = 60, eid = 'eb') => ({ op: 'set_update', eid, sid, weight: w, base: { weight: was, done: false } })
const puts = () => calls.filter(c => c.put), waits = () => calls.filter(c => !c.put)

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  calls = []; net = { fail: null, lose: null }; live = []
  server = createActiveStore({ fileOf: () => path.join(os.tmpdir(), 'no-such-live-session-file'), write: () => {} })
})
afterEach(() => { live.forEach(stop => stop()); server.close(); vi.useRealTimers() })

describe('telling the server', () => {
  it('says what is on the screen, and what changed, not more often than every second or so', async () => {
    const a = app().start()
    await settle()
    expect(view()).toMatchObject({ state: 'active', sessionId: 'live1' })
    for (let i = 0; i < 10; i++) { a.useStore.getState().update(s => { s.active.entries[0].sets[1].w = 61 + i }); await settle(50) }
    await settle(1500)
    expect(view().session.entries[0].sets[1].w).toBe(70)
    expect(puts().length).toBeLessThanOrEqual(3)
  })
  it('says so when there is no workout, at the start and when one ends', async () => {
    const a = app({ active: null }).start()
    await settle()
    expect(puts()[0].body).toMatchObject({ device: DEVICE, sessionId: null, session: null })
    expect(view().state).toBe('none')
    a.useStore.getState().update(s => { s.active = session() })
    await settle(1500)
    expect(view().state).toBe('active')
    a.useStore.getState().update(s => { s.active = null })
    await settle(1500)
    expect(view().state).toBe('none')
  })
  it('says what the rest does: started, held, going on, changed and over, but not each second', async () => {
    const a = app().start(), timer = async v => { a.useUI.setState({ timer: v }); await settle(1500); return view().session.timer }
    await settle()
    expect(view().session.timer).toBe(null)
    const endsAt = Date.now() + 90000, tm = { left: 90, total: 90, endsAt, forIdx: 1 }
    expect(await timer(tm)).toEqual({ eid: 'ep', running: true, ends_at: endsAt, total_sec: 90 })
    const n = puts().length
    for (let left = 88; left > 80; left--) await timer({ ...tm, left })
    expect(puts()).toHaveLength(n)
    expect(await timer({ ...tm, left: 80, paused: true })).toEqual({ eid: 'ep', running: false, remaining_sec: 80, total_sec: 90 })
    expect(await timer({ ...tm, left: 80, endsAt: endsAt + 5000 })).toMatchObject({ running: true, ends_at: endsAt + 5000 })
    expect(await timer({ ...tm, left: 95, total: 95, endsAt: endsAt + 20000 })).toMatchObject({ ends_at: endsAt + 20000, total_sec: 95 })
    expect(await timer({ ...tm, left: 0, ready: true })).toBe(null)
  })
  it('never sends the editor of a past workout, nor lets a change into it', async () => {
    const a = app({ active: session({ id: 'edit:w7', editingWorkoutId: 'w7' }) }).start()
    await settle()
    expect(puts()[0].body.session).toBe(null)
    const was = JSON.stringify(a.S().active)
    const r = ops({ op: 'start', routineIds: ['r1'] })
    await settle()
    expect(await result(r)).toMatchObject({ status: 'rejected', parts: [{ reason: 'editing' }] })
    expect(JSON.stringify(a.S().active)).toBe(was)
    // In quotes: a batch's random id may hold these letters.
    for (const id of ['"edit:w7"', '"w7"']) expect(JSON.stringify(calls)).not.toContain(id)
  })
  it('sends the workout again to a server that lost it', async () => {
    app().start()
    await settle()
    server = createActiveStore({ fileOf: () => path.join(os.tmpdir(), 'no-such-live-session-file'), write: () => {}, now: () => Date.now() + 5e9 })
    await settle(28000)
    expect(view().session?.id).toBe('live1')
  })
  it('costs one held request while the app is open without a workout, and none in the background', async () => {
    app({ active: null }).start()
    await settle(100000)
    expect(puts()).toHaveLength(1)
    expect(waits().length).toBeLessThanOrEqual(5)
    live.forEach(stop => stop()); calls = []
    app({ active: null, doc: { hidden: true, addEventListener() {}, removeEventListener() {} } }).start()
    await settle(100000)
    expect(waits()).toHaveLength(0)
  })
})

describe('changes from the assistant', () => {
  it('a weight and the next exercise arrive at once, are said, and are acknowledged', async () => {
    const a = app().start()
    await settle()
    const r = ops([weight('b3', 65), { op: 'exercise_replace', eid: 'ep', exercise: CURL, base: { exercise: PRESS } }])
    await settle()
    expect(a.sets().map(s => [s.w, s.done])).toEqual([[60, true], [60, false], [65, false]])
    expect(a.S().active.entries.map(e => e.id)).toEqual([BENCH, CURL])
    expect(a.S().active.cur).toBe(0)
    expect(await result(r)).toMatchObject({ status: 'applied' })
    expect(a.toasts()).toEqual(['Assistant made 2 changes.'])
    expect(view().session.entries[0].sets[2].w).toBe(65)
    expect(a.useUI.getState().moveOwners).toHaveBeenCalledOnce()
  })
  it('two batches in a row are applied in order, each once', async () => {
    const a = app().start()
    await settle()
    const r1 = ops({ op: 'set_add', eid: 'eb' }), r2 = ops({ op: 'set_add', eid: 'ep' })
    await settle(30000)
    expect([a.sets(0).length, a.sets(1).length]).toEqual([4, 3])
    expect([(await result(r1)).status, (await result(r2)).status]).toEqual(['applied', 'applied'])
  })
  it('a set being typed in stays the person’s, the other exercise changes', async () => {
    document.body.innerHTML = '<div data-eid="eb"><div data-sid="b2"><input></div></div>'
    document.querySelector('input').focus()
    expect(focusedPlaces(document)).toEqual([{ eid: 'eb', sid: 'b2' }])
    const a = app({ doc: document }).start()
    await settle()
    const r = ops([weight('b2', 80), { op: 'set_update', eid: 'ep', sid: 'p1', weight: 35, base: { weight: 30, done: false } }])
    await settle()
    expect(await result(r)).toMatchObject({ status: 'partial', parts: [{ reason: 'kept_user_value' }, { status: 'applied' }] })
    expect([a.sets()[1].w, a.sets(1)[0].w]).toEqual([60, 35])
    document.body.innerHTML = ''
  })
  it('reads old values as overtaken: what the person logged meanwhile stays', async () => {
    const a = app().start()
    await settle()
    net.fail = new Error('offline')
    a.useStore.getState().update(s => { Object.assign(s.active.entries[0].sets[1], { r: 6, done: true }) })
    const r = ops([weight('b2', 80), weight('b3', 65)])
    await settle(3000)
    net.fail = null
    await settle(70000)
    expect(await result(r)).toMatchObject({ status: 'partial', parts: [{ reason: 'kept_user_value' }, { status: 'applied' }] })
    expect(a.sets().map(s => [s.w, s.r, s.done])).toEqual([[60, 8, true], [60, 6, true], [65, 8, false]])
  })
  it('waits with a swap while a sheet is open or a hold runs, and says it was delivered', async () => {
    const a = app().start()
    await settle()
    a.useUI.setState({ sheets: [{}] })
    const r = ops({ op: 'exercise_remove', eid: 'ep' })
    await settle(100)
    expect(await result(r)).toMatchObject({ status: 'delivered' })
    a.useUI.setState({ sheets: [], work: { owner: { idx: 0, i: 1 } } })
    await settle(100)
    expect(a.S().active.entries).toHaveLength(2)
    a.useUI.setState({ work: null })
    await settle(100)
    expect(a.S().active.entries).toHaveLength(1)
    expect(await result(r)).toMatchObject({ status: 'applied' })
  })
  it('does the timer with the app’s own', async () => {
    const a = app({ uiState: { timer: { left: 30, forIdx: 0 } } }).start()
    await settle()
    ops([{ op: 'timer', action: 'add', seconds: 30 }, { op: 'timer', action: 'start' }])
    await settle()
    expect(a.useUI.getState().addRest).toHaveBeenCalledWith(30)
    expect(a.useUI.getState().startRest).toHaveBeenCalledWith(90, 0)
  })
  it('says what happened while the app was away once it is back', async () => {
    let look = null
    const doc = { hidden: true, addEventListener: (type, fn) => { look = fn }, removeEventListener() {} }
    const a = app({ doc }).start()
    await settle()
    ops(weight('b3', 65))
    await settle()
    expect(a.sets()[2].w).toBe(65)
    expect(a.toasts()).toEqual([])
    doc.hidden = false
    look()
    expect(a.toasts()).toEqual(['Assistant: Barbell bench press, set 3 is now 65×8.'.replace('Barbell bench press', a.toasts()[0].match(/: (.*), set/)[1])])
  })
})

describe('applied once', () => {
  it('when the answer was lost on the way', async () => {
    const a = app().start()
    await settle()
    let lost = 0
    net.lose = put => put && lost++ < 3
    const r = ops({ op: 'set_add', eid: 'eb' })
    await settle(120000)
    expect(lost).toBeGreaterThan(3)
    expect(a.sets()).toHaveLength(4)
    expect(await result(r)).toMatchObject({ status: 'applied', parts: [{ op: 'set_add', status: 'applied' }] })
    expect(a.toasts()).toHaveLength(1)
  })
  it('when the app was killed between the change and the answer', async () => {
    const a = app().start()
    await settle()
    net.lose = put => put
    const r = ops({ op: 'set_add', eid: 'eb' })
    await settle(100)
    a.stop()
    expect(a.sets()).toHaveLength(4)
    net.lose = null
    // The session was written; this device's own list was not (the worst moment to be killed at).
    const b = app({ active: a.S().active, storage: mapStorage() }).start()
    await settle(15000)
    expect(b.sets()).toHaveLength(4)
    expect(await result(r)).toMatchObject({ status: 'applied', parts: [{ op: 'set_add', status: 'applied' }] })
  })
  it('when a second device is open: only the one with the workout', async () => {
    const a = app().start()
    const b = app({ active: null, device: 'device-two-5678' }).start()
    await settle()
    const r = ops({ op: 'set_add', eid: 'eb' })
    await settle(30000)
    expect(a.sets()).toHaveLength(4)
    expect(b.S().active).toBe(null)
    expect(await result(r)).toMatchObject({ status: 'applied' })
    expect(view().state).toBe('active')
  })
  it('when two tabs share the workout: the one looked at last has the channel', async () => {
    const storage = mapStorage()
    const windows = [new EventTarget(), new EventTarget()]
    const setItem = storage.setItem
    storage.setItem = (k, v) => { setItem(k, v) }
    const a = app({ storage, mobile: false, win: windows[0] }).start()
    await settle()
    const b = app({ storage, mobile: false, win: windows[1] }).start()
    windows[0].dispatchEvent(Object.assign(new Event('storage'), { key: 'gym_live_tab' }))
    await settle()
    const r = ops({ op: 'set_add', eid: 'eb' })
    await settle(30000)
    expect([a.sets().length, b.sets().length]).toEqual([3, 4])
    expect(await result(r)).toMatchObject({ status: 'applied' })
    // The second is closed: the first has it again.
    b.stop()
    windows[0].dispatchEvent(Object.assign(new Event('storage'), { key: 'gym_live_tab' }))
    a.useStore.getState().update(s => { s.active = clone(b.S().active) })
    const r2 = ops({ op: 'set_add', eid: 'eb' })
    await settle(30000)
    expect(a.sets()).toHaveLength(5)
    expect(await result(r2)).toMatchObject({ status: 'applied' })
  })
})

describe('start, finish and discard', () => {
  it('starts with the app’s own start at an open app, once', async () => {
    const a = app({ active: null }).start()
    await settle()
    net.lose = put => put
    const r = ops({ op: 'start', routineIds: ['r1'] })
    await settle(100)
    expect(a.actions.start).toHaveBeenCalledWith(['r1'], { id: r.body.id })
    a.stop()
    net.lose = null
    const b = app({ active: a.S().active, storage: mapStorage() }).start()
    await settle(15000)
    expect(b.actions.start).not.toHaveBeenCalled()
    expect(await result(r)).toMatchObject({ status: 'applied' })
    expect(view().sessionId).toBe(r.body.id)
  })
  it('refuses a start queued while the phone was away with a workout of its own', async () => {
    const r = ops({ op: 'start', routineIds: ['r1'] })
    expect(r).toMatchObject({ status: 202, body: { state: 'unknown' } })
    const a = app().start()
    await settle()
    expect(a.actions.start).not.toHaveBeenCalled()
    expect(a.S().active.id).toBe('live1')
    expect(await result(r)).toMatchObject({ status: 'rejected', parts: [{ reason: 'session_active' }] })
  })
  it('finishes with the app’s own finish, and knows a finish that was not heard of', async () => {
    const a = app().start()
    await settle()
    net.lose = put => put
    const r = ops({ op: 'finish' })
    await settle(100)
    expect(a.actions.finish).toHaveBeenCalledOnce()
    a.stop()
    net.lose = null
    const b = app({ active: null, storage: a.storage })
    b.useStore.getState().update(s => { s.workouts = a.S().workouts })
    b.start()
    await settle(15000)
    expect(b.actions.finish).not.toHaveBeenCalled()
    expect(await result(r)).toMatchObject({ status: 'applied' })
    expect(view().state).toBe('none')
  })
  it('discards, keeps the workout for an undo, and brings it back whole', async () => {
    const act = session()
    act.entries[0].media = [{ hash: 'x' }]
    const results = []
    server = createActiveStore({ fileOf: () => path.join(os.tmpdir(), 'no-such-live-session-file'), write: () => {}, onResult: (uid, r) => results.push(r) })
    const a = app({ active: act }).start()
    await settle()
    const r = ops({ op: 'discard' })
    await settle(100)
    expect(a.actions.discard).toHaveBeenCalledOnce()
    expect(await result(r)).toMatchObject({ status: 'applied' })
    expect(results[0].discarded).toMatchObject({ id: 'live1' })
    const back = server.enqueue(UID, { ops: results[0].inverse }, { by: { kind: 'mcp' }, inverse: true, restore: true })
    await settle(100)
    expect(await result(back)).toMatchObject({ status: 'applied' })
    expect(a.S().active.entries[0]).toMatchObject({ eid: 'eb', media: [{ hash: 'x' }], sets: [{ done: true }, {}, {}] })
  })
  it('takes a start back only while the workout is as it was started', async () => {
    for (const touched of [false, true]) {
      const results = []
      server = createActiveStore({ fileOf: () => path.join(os.tmpdir(), 'no-such-live-session-file'), write: () => {}, onResult: (uid, r) => results.push(r) })
      const a = app({ active: null }).start()
      await settle()
      const r = ops({ op: 'start', routineIds: ['r1'] })
      await settle(100)
      expect(await result(r)).toMatchObject({ status: 'applied' })
      if (touched) a.useStore.getState().update(s => { s.active.entries[1].note = 'elbows in' })
      const back = server.enqueue(UID, { ops: results[0].inverse }, { by: { kind: 'mcp' }, inverse: true })
      await settle(100)
      expect(await result(back)).toMatchObject(touched ? { status: 'rejected', parts: [{ reason: 'kept_user_value' }] } : { status: 'applied' })
      expect(a.actions.discard).toHaveBeenCalledTimes(touched ? 0 : 1)
      a.stop()
    }
  })
  it('a start whose answer was lost is taken back by what was started, not by what is there now', async () => {
    const results = []
    server = createActiveStore({ fileOf: () => path.join(os.tmpdir(), 'no-such-live-session-file'), write: () => {}, onResult: (uid, r) => results.push(r) })
    const a = app({ active: null }).start()
    await settle()
    net.lose = put => put
    ops({ op: 'start', routineIds: ['r1'] })
    await settle(100)
    a.stop()
    net.lose = null
    a.useStore.getState().update(s => { s.active.entries[1].note = 'elbows in' })
    const b = app({ active: a.S().active, storage: mapStorage() }).start()
    await settle(15000)
    const back = server.enqueue(UID, { ops: results[0].inverse }, { by: { kind: 'mcp' }, inverse: true })
    await settle(100)
    expect(await result(back)).toMatchObject({ status: 'rejected', parts: [{ reason: 'kept_user_value' }] })
    expect(b.actions.discard).not.toHaveBeenCalled()
  })
  it('undoes a change through the inverse it gave', async () => {
    const results = []
    server = createActiveStore({ fileOf: () => path.join(os.tmpdir(), 'no-such-live-session-file'), write: () => {}, onResult: (uid, r) => results.push(r) })
    const a = app().start()
    await settle()
    ops([weight('b3', 65), { op: 'exercise_remove', eid: 'ep' }])
    await settle(100)
    server.enqueue(UID, { ops: results[0].inverse }, { by: { kind: 'mcp' }, inverse: true })
    await settle(100)
    expect(a.sets().map(s => s.w)).toEqual([60, 60, 60])
    expect(a.S().active.entries.map(e => e.eid)).toEqual(['eb', 'ep'])
  })
})

describe('when it cannot', () => {
  it.each([[{ status: 404 }], [{ status: 405 }], [{ status: 200, code: 'bad-response' }], [{ status: 401 }]])('an older server (%j) is asked once', async e => {
    net.fail = Object.assign(new Error('no'), e)
    const a = app().start()
    await settle(600000)
    a.useStore.getState().update(s => { s.active.entries[0].sets[1].w = 70 })
    await settle(600000)
    expect(calls).toHaveLength(1)
    expect(a.sets()[1].w).toBe(70)
  })
  it('off line it tries again, further and further apart', async () => {
    net.fail = new Error('network')
    app().start()
    await settle(300000)
    expect(calls.length).toBeGreaterThan(4)
    expect(calls.length).toBeLessThan(12)
    net.fail = null
    await settle(61000)
    expect(view().state).toBe('active')
  })
  it('does not ask in a circle when a proxy answers the wait at once', async () => {
    app({ active: null }).start()
    server.wait = async () => ({ status: 204, body: null })
    await settle(120000)
    expect(calls.length).toBeLessThan(20)
  })
  it('leaves a snapshot the server refuses, without asking again with the same', async () => {
    net.fail = p => (p.includes('wait') ? new Error('network') : Object.assign(new Error('big'), { status: 413 }))
    app().start()
    await settle(600000)
    expect(puts().length).toBeLessThan(15)
  })
  it('is not used by a guest, in the tour, or while a sign-in is undecided; and starts anew for another profile', async () => {
    const a = app({ who: null }).start()
    await settle(60000)
    expect(calls).toHaveLength(0)
    a.useStore.setState({ user, tourSandbox: true })
    await settle(5000)
    a.useStore.setState({ tourSandbox: false, sync: { held: true } })
    await settle(5000)
    expect(calls).toHaveLength(0)
    a.useStore.setState({ sync: { held: false } })
    await settle(100)
    expect(view().state).toBe('active')
    a.useStore.setState({ user: null })
    const n = calls.length
    await settle(60000)
    expect(calls).toHaveLength(n)
  })
  it('stops when told to', async () => {
    app().start()
    await settle()
    live.forEach(stop => stop())
    const n = calls.length
    await settle(120000)
    expect(calls).toHaveLength(n)
  })
})

it('has nothing to say about a change that was refused, unless it was the person’s own set', () => {
  expect(noticeFor({}, {}, { parts: [{ status: 'skipped', reason: 'not_found' }] })).toBe('')
  expect(noticeFor({}, {}, { parts: [{ status: 'skipped', reason: 'kept_user_value' }] })).toMatch(/Yours stayed/)
})
