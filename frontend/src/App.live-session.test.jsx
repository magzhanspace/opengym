// @vitest-environment happy-dom
// The whole app and the live channel (lib/live-session.js): App starts it once the store is ready,
// against the server's own half (api/active-session.js). Only the network is made up, so what a
// guest, a sign-out, an effect run twice and a dead line ask for is what the app would ask for.
import React, { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ api: null, forgotten: null }))
// Only the phones look after forgotten workouts; what App hands over for it is the same everywhere.
vi.mock('./lib/forgotten-phone.js', async importOriginal => ({ ...await importOriginal(), startForgotten: vi.fn(o => { net.forgotten = o; return () => {} }) }))
vi.mock('./lib/sound.js', () => ({
  setPlayOnSilent: vi.fn(), setVibrate: vi.fn(), setAlarmBuzzer: vi.fn(), setNativeBuzzer: vi.fn(),
  beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(),
}))
vi.mock('./lib/api.js', async importOriginal => ({ ...await importOriginal(), api: vi.fn((...a) => net.api(...a)), beacon: vi.fn() }))

import App from './App.jsx'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { discardWorkoutNow } from './sheets.jsx'
import { discardedFor } from './lib/watch-sync.js'
import { createActiveStore } from '../../api/active-session.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const BENCH = '0025', CURL = '0294', PRESS = '0426'
const clone = v => JSON.parse(JSON.stringify(v))
const USER = { id: 'u1', name: 'Test' }
const session = () => ({ id: 'run1', d: '2026-12-29', name: 'Push', routineIds: [], bw: null, start: Date.now(), cur: 0, workoutView: 'list', entries: [
  { eid: 'e1', id: BENCH, target: { mode: 'reps', sets: 3, reps: 8, weight: 60 }, sets: [1, 2, 3].map(n => ({ sid: 'b' + n, w: 60, r: 8, done: n === 1 })) },
  { eid: 'e2', id: PRESS, target: { mode: 'reps', sets: 1, reps: 10, weight: 30 }, sets: [{ sid: 'p1', w: 30, r: 10, done: false }] },
] })

let host, root, original, server, live, state
const settle = (ms = 50) => act(() => vi.advanceTimersByTimeAsync(ms))
const puts = () => live.filter(c => c.put)
const ops = (list, uid = USER.id) => server.enqueue(uid, { ops: [].concat(list) }, { by: { kind: 'mcp', name: 'Claude', id: 't1' } }).body
const answer = async id => (await server.waitResult(USER.id, id)).body
const S = () => useStore.getState().S
const mount = (ui = <App />) => act(async () => root.render(ui))

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  original = useStore.getState()
  live = []
  state = { online: true, signedIn: true, old: false }
  server = createActiveStore({ fileOf: () => path.join(os.tmpdir(), 'no-such-live-app-file'), write: () => {} })
  net.api = async (p, o = {}) => {
    const put = o.method === 'PUT', body = o.body ? JSON.parse(o.body) : null
    if (p.startsWith('/api/live-session')) live.push({ put, path: p, body })
    if (!state.online) throw new Error('Failed to fetch')
    if (p.startsWith('/api/live-session')) {
      if (state.old) throw Object.assign(new Error('not found'), { status: 404 })
      if (!state.signedIn) throw Object.assign(new Error('not signed in'), { status: 401 })
      const q = new URLSearchParams(p.split('?')[1] || '')
      const r = put ? server.putSnapshot(USER.id, body) : await server.wait(USER.id, { device: q.get('device'), srev: +q.get('srev') })
      if (r.status === 204) throw Object.assign(new Error('no json'), { status: 204, code: 'bad-response' })
      if (r.status !== 200) throw Object.assign(new Error(r.body.error), { status: r.status })
      return clone(r.body)
    }
    if (p === '/api/logout') { state.signedIn = false; return { ok: true } }
    if (p === '/api/data') return put ? { ok: true, rev: 2 } : { state: { ...clone(DEF), _ts: 1, _rev: 1 }, rev: 1 }
    if (p === '/api/me') return { user: USER }
    return {}
  }
  window.location.hash = '#/workout'
  window.scrollTo = vi.fn()
  useUI.setState({ sheets: [], work: null, timer: null, toastMsg: '' })
  localStorage.setItem('gym_owner', USER.id)
  useStore.setState({ S: { ...clone(DEF), sound: false, active: session() }, user: USER, ready: true, boot: vi.fn() })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) act(() => root.unmount())
  host.remove()
  server.close()
  useUI.getState().stopRest(); useUI.getState().stopWork()
  useStore.setState({ ...original, user: null })
  await vi.advanceTimersByTimeAsync(5000)
  vi.useRealTimers()
  localStorage.clear()
})
const third = () => host.querySelector('.setrow[data-sid="b3"] input')

describe('the app and an assistant on the running workout', () => {
  it('a batch reaches the open screen without a restart', async () => {
    await mount()
    await settle()
    expect(server.view(USER.id)).toMatchObject({ state: 'active', sessionId: 'run1' })
    expect(third().value).toBe('60')
    const { id } = ops([{ op: 'set_update', eid: 'e1', sid: 'b3', weight: 65, base: { weight: 60, done: false } }, { op: 'exercise_replace', eid: 'e2', exercise: CURL, base: { exercise: PRESS, sets: [{ sid: 'p1', weight: 30, reps: 10, done: false }] } }])
    await settle(300)
    expect((await answer(id)).status).toBe('applied')
    expect(third().value).toBe('65')
    expect(S().active.entries.map(e => e.id)).toEqual([BENCH, CURL])
    expect(S().active.entries[0].sets[0].done).toBe(true)
    expect(host.textContent).toContain('Assistant made 2 changes.')
  })
  it('a change of the workout alone is saved here at once and sends no profile; a change of the profile still goes', async () => {
    await mount()
    await settle(3000)
    const sent = [], api = net.api
    net.api = (p, o = {}) => { if (p.startsWith('/api/data') && o.method === 'PUT') sent.push(o.body); return api(p, o) }
    const { id } = ops({ op: 'set_update', eid: 'e1', sid: 'b2', weight: 65, base: { weight: 60, done: false } })
    await settle(1000)
    expect((await answer(id)).status).toBe('applied')
    expect(JSON.parse(localStorage.getItem('gym_state_v1')).active.entries[0].sets[1].w).toBe(65)
    await settle(5000)
    expect(sent).toHaveLength(0)
    // The person's own change waits for its push, and a batch in between does not call that off.
    act(() => useStore.getState().update(s => { s.restSec = 75 }))
    ops({ op: 'set_update', eid: 'e1', sid: 'b3', weight: 65, base: { weight: 60, done: false } })
    await settle(5000)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('"restSec":75')
  })
  it('waits for the store: nothing is asked before it is ready', async () => {
    useStore.setState({ ready: false })
    await mount()
    await settle(3000)
    expect(live).toHaveLength(0)
    await act(async () => useStore.setState({ ready: true }))
    await settle()
    expect(puts()).toHaveLength(1)
  })
  it('an effect run twice (StrictMode) leaves one channel, and each change is applied once', async () => {
    await mount(<StrictMode><App /></StrictMode>)
    await settle(2000)
    expect(puts()).toHaveLength(1)
    expect(live.filter(c => !c.put)).toHaveLength(1)
    const { id } = ops({ op: 'set_add', eid: 'e1' })
    await settle(300)
    expect((await answer(id)).status).toBe('applied')
    expect(S().active.entries[0].sets).toHaveLength(4)
  })
  it('stops with the app: nothing is asked or applied after that', async () => {
    await mount()
    await settle()
    act(() => root.unmount()); root = null
    const n = live.length
    ops({ op: 'set_update', eid: 'e1', sid: 'b3', weight: 65 })
    await settle(60_000)
    expect(live).toHaveLength(n)
    expect(S().active.entries[0].sets[2].w).toBe(60)
  })
  it('signing out ends it: no request, and nothing meant for that profile is applied', async () => {
    await mount()
    await settle()
    state.signedIn = false
    act(() => useStore.getState().setUser(null))
    const n = live.length
    ops({ op: 'discard' })
    await settle(120_000)
    expect(live).toHaveLength(n)
    expect(S().active?.id).toBe('run1')
    // Signed in again: told anew, and what still waits arrives.
    state.signedIn = true
    act(() => useStore.getState().setUser(USER))
    await settle(1000)
    expect(live.length).toBeGreaterThan(n)
  })
  it('a guest without a server asks nothing, and the workout works', async () => {
    localStorage.setItem('gym_guest', '1')
    useStore.setState({ user: null })
    await mount()
    await settle(60_000)
    act(() => useStore.getState().update(s => { s.active.entries[0].sets[1].done = true }))
    await settle(60_000)
    expect(live).toHaveLength(0)
    expect(S().active.entries[0].sets[1].done).toBe(true)
  })
  it('without a network it asks rarely, keeps the workout, and catches up once', async () => {
    state.online = false
    await mount()
    await settle(5 * 60_000)
    expect(live.length).toBeLessThanOrEqual(10)
    act(() => useStore.getState().update(s => { s.active.entries[0].sets[1].w = 62.5 }))
    expect(S().active.entries[0].sets[1].w).toBe(62.5)
    state.online = true
    await act(async () => window.dispatchEvent(new Event('online')))
    await settle(2000)
    expect(server.view(USER.id).session.entries[0].sets[1].w).toBe(62.5)
    const { id } = ops({ op: 'set_add', eid: 'e2' })
    await settle(300)
    expect((await answer(id)).status).toBe('applied')
    expect(S().active.entries[1].sets).toHaveLength(2)
  })
  it('Discard on the card of a forgotten workout asks, then ends it and goes home from any screen', async () => {
    window.location.hash = '#/plan'
    await mount()
    await settle()
    act(() => useUI.getState().startRest(90, 0))
    act(() => net.forgotten.discard())
    await settle(500)
    expect(S().active?.id).toBe('run1')
    const yes = [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Discard').at(-1)
    await act(async () => yes.click())
    await settle(500)
    expect(S().active).toBeNull()
    expect(useUI.getState().timer).toBeNull()
    expect(discardedFor()).toContain('run1')
    expect(window.location.hash).toBe('#/home')
    await settle(3000)
    expect(server.view(USER.id).state).toBe('none')
  })
  it('a discard by the assistant leaves the screen you are on, unless it is the workout', async () => {
    window.location.hash = '#/plan'
    await mount()
    await settle()
    const { id } = ops({ op: 'discard' })
    await settle(500)
    expect((await answer(id)).status).toBe('applied')
    expect(window.location.hash).toBe('#/plan')
    act(() => discardWorkoutNow({ home: true }))
    await settle()
    expect(window.location.hash).toBe('#/home')
  })
  it('an older server is asked once', async () => {
    state.old = true
    await mount()
    await settle(10 * 60_000)
    expect(live).toHaveLength(1)
  })
})
