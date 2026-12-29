// @vitest-environment happy-dom
// S.tz: the zone the device that changed the profile last keeps its days in. It rides along with a
// change the user makes and is never a reason to write or push by itself, or two devices in two
// zones would answer each other for ever.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const zone = vi.hoisted(() => ({ now: 'Asia/Almaty' }))
vi.mock('../lib/format.js', async orig => ({ ...(await orig()), localTZ: () => zone.now }))
vi.mock('../lib/api.js', () => ({ api: vi.fn() }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: vi.fn() }) } }))

import { api } from '../lib/api.js'
import { DEF, useStore } from './useStore.js'
import { mergeStates, stampChange } from '../lib/sync-merge.js'
import { stampPut } from '../../../api/sync-stamps.js'

const clone = v => JSON.parse(JSON.stringify(v))
const S = () => useStore.getState().S
const puts = () => api.mock.calls.filter(([, o]) => o?.method === 'PUT').map(([, o]) => JSON.parse(o.body))
const edit = (prev, wall, fn) => { const n = clone(prev); fn(n); n._ts = stampChange(prev, n, wall); return n }

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); api.mockReset(); zone.now = 'Asia/Almaty' })
afterEach(async () => {
  // The push a test left waiting runs into nobody signed in, not into the next test.
  useStore.setState({ S: clone(DEF), user: null, ready: false })
  await vi.advanceTimersByTimeAsync(5000)
  vi.useRealTimers()
  localStorage.clear()
})
const install = (over = {}, rev = 1) => {
  useStore.setState({ S: { ...clone(DEF), _ts: 100, ...over }, user: { id: 'user-1' }, ready: true })
  localStorage.setItem('gym_sync', JSON.stringify({ rev, ts: 100 }))
}

describe('the profile\'s time zone', () => {
  it('is not in a new profile, and one without it opens as it is', () => {
    expect('tz' in DEF).toBe(false)
    install()
    expect(S().tz).toBeUndefined()
  })
  it('goes with the first change, stamped like any setting, and stays quiet after that', () => {
    install()
    useStore.getState().update(s => { s.restSec = 75 })
    expect(S().tz).toBe('Asia/Almaty')
    const at = S().edited.tz
    expect(at).toBe(S()._ts)
    vi.advanceTimersByTime(5000)
    useStore.getState().update(s => { s.restSec = 80 })
    expect(S().edited.tz).toBe(at)
    expect(S().edited.restSec).toBeGreaterThan(at)
  })
  it('a new zone alone writes and sends nothing; the next change takes it along in its own push', async () => {
    install({ tz: 'Asia/Almaty' })
    api.mockImplementation(async (_p, o) => (o?.method === 'PUT' ? { ok: true, rev: 2 } : { state: { ...clone(DEF), _ts: 100, tz: 'Asia/Almaty', _rev: 1 }, rev: 1 }))
    // In step with the server first, whatever the store still owed.
    await useStore.getState().pullState()
    await vi.advanceTimersByTimeAsync(5000)
    api.mockClear()
    zone.now = 'Europe/London'
    await useStore.getState().pullState()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(puts()).toHaveLength(0)
    expect(S().tz).toBe('Asia/Almaty')
    useStore.getState().update(s => { s.restSec = 75 })
    await vi.advanceTimersByTimeAsync(5000)
    expect(puts()).toHaveLength(1)
    expect(puts()[0].state).toMatchObject({ restSec: 75, tz: 'Europe/London' })
  })
  it('a device that reads the other one\'s zone does not write its own back', async () => {
    install({ tz: 'Asia/Almaty' })
    api.mockImplementation(async (_p, o) => (o?.method === 'PUT' ? { ok: true, rev: 9 } : { state: { ...clone(DEF), _ts: 200, tz: 'Europe/London', edited: { tz: 200 }, _rev: 2 }, rev: 2 }))
    for (let i = 0; i < 3; i++) { await useStore.getState().pullState(); await vi.advanceTimersByTimeAsync(20_000) }
    expect(S().tz).toBe('Europe/London')
    expect(puts()).toHaveLength(0)
  })
  it('a change of the running workout alone does not write it, and it is never counted as a change of its own', async () => {
    install()
    api.mockImplementation(async (_p, o) => (o?.method === 'PUT' ? { ok: true, rev: 2 } : { state: { ...clone(DEF), _ts: 100, _rev: 1 }, rev: 1 }))
    await useStore.getState().pullState()
    useStore.getState().update(s => { s.active = { id: 'run', start: 5, entries: [] } })
    expect(S().tz).toBeUndefined()
    await vi.advanceTimersByTimeAsync(5000)
    api.mockRejectedValue(new Error('offline'))
    useStore.getState().update(s => { s.workouts = [{ id: 'w1', d: '2026-12-29', start: 1, entries: [] }] })
    expect(S().tz).toBe('Asia/Almaty')
    expect(useStore.getState().unsyncedChanges()).toEqual({ owed: true, count: 1 })
  })
  it('a change that is not to be sent does not write it', () => {
    install()
    useStore.getState().update(s => { s.restSec = 75 }, false)
    expect(S().tz).toBeUndefined()
  })
  it('two devices that changed the profile apart settle on the zone of the later change, both ways round', () => {
    const base = { ...clone(DEF), _ts: 100, tz: 'Asia/Almaty', edited: { tz: 100 } }
    const almaty = edit(base, 1000, s => { s.restSec = 75 })
    const london = edit(base, 900, s => { s.sound = false; s.tz = 'Europe/London' })
    for (const m of [mergeStates(clone(almaty), clone(london)), mergeStates(clone(london), clone(almaty))]) {
      expect(m).toMatchObject({ tz: 'Europe/London', restSec: 75, sound: false })
    }
  })
  it('an older app that does not know it neither loses it nor changes it', () => {
    const cur = { ...clone(DEF), _ts: 500, _rev: 4, tz: 'Europe/London', edited: { tz: 500 } }
    const old = { ...clone(DEF), _ts: 600, restSec: 75 }
    expect(stampPut(clone(cur), clone(old), { overRead: true, stamped: false, now: 700 })).toMatchObject({ tz: 'Europe/London', restSec: 75 })
    const m = mergeStates({ ...clone(DEF), _ts: 600, restSec: 75 }, clone(cur))
    expect(m.tz).toBe('Europe/London')
  })
})
