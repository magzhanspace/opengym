// @vitest-environment happy-dom
// A workout changed from outside while it is on screen: the real screen, store and rest timer, the
// real channel (lib/live-session.js) and the server's own half (api/active-session.js). Only the
// network between them is made up.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { useCircuit } from '../store/useCircuit.js'
import { liveSessionActions } from '../sheets.jsx'
import { startLiveSession } from '../lib/live-session.js'
import { exerciseNameFor } from '../lib/i18n.js'
import { exOr } from '../lib/exercises.js'
import { createActiveStore } from '../../../api/active-session.js'

vi.mock('../lib/sound.js', () => ({ beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), beacon: vi.fn(), appBase: () => '/', webauthnOK: () => false }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = v => JSON.parse(JSON.stringify(v))
const BENCH = '0025', PRESS = '0426', CURL = '0294', SQUAT = '0043'
const DEVICE = 'phone-abc-12345', UID = 'u1'
const name = id => exerciseNameFor(exOr(id))
const entry = (eid, id, sets, extra = {}) => ({ eid, id, target: { mode: 'reps', sets: sets.length, reps: 8, weight: 60 }, sets: sets.map((done, i) => ({ sid: eid + i, w: 60, r: 8, done })), ...extra })

let root, container, server, stop
const active = () => useStore.getState().S.active
const ui = () => useUI.getState()
const settle = (ms = 50) => act(() => vi.advanceTimersByTimeAsync(ms))

async function mount(entries, over = {}, S0 = {}) {
  const S = { ...clone(DEF), ...S0 }
  S.active = { id: 'live-view', d: '2026-12-29', start: Date.now(), routineIds: [], name: 'Push', bw: null, cur: 0, workoutView: 'cards', entries, ...over }
  useStore.setState({ S, user: { id: UID }, ready: false })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter initialEntries={['/workout']}><Workout /></MemoryRouter>))
  connect()
  await settle()
}
function connect() {
  const request = async (p, o = {}) => {
    const q = new URLSearchParams(p.split('?')[1] || '')
    const r = o.method === 'PUT' ? server.putSnapshot(UID, JSON.parse(o.body)) : await server.wait(UID, { device: q.get('device'), srev: +q.get('srev') })
    if (r.status === 204) throw Object.assign(new Error('no json'), { status: 204, code: 'bad-response' })
    if (r.status !== 200) throw Object.assign(new Error(r.body.error), { status: r.status })
    return clone(r.body)
  }
  stop = startLiveSession({ useStore, useUI, useCircuit, actions: liveSessionActions, request, device: () => DEVICE, mobile: true })
}
async function send(...ops) {
  const r = server.enqueue(UID, { ops }, { by: { kind: 'mcp', name: 'Claude', id: 't1' } })
  expect(r.body.error).toBeUndefined()
  await settle(300)
  return (await server.waitResult(UID, r.body.id)).body
}
const card = eid => container.querySelector('[data-eid="' + eid + '"]')
const rowOf = sid => container.querySelector('.setrow[data-sid="' + sid + '"]')
const weightIn = sid => rowOf(sid).querySelector('input')
const setWeight = (sid, weight, was = 60) => ({ op: 'set_update', eid: sid.slice(0, 2), sid, weight, base: { weight: was, done: false } })
const type = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  server = createActiveStore({ fileOf: () => path.join(os.tmpdir(), 'no-such-live-view-file'), write: () => {} })
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  root = container = stop = null
})
afterEach(() => {
  stop?.()
  server.close()
  if (root) act(() => root.unmount())
  container?.remove()
  ui().stopRest(); ui().stopWork()
  useUI.setState({ sheets: [] })
  useStore.setState({ S: clone(DEF), user: null })
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('what an assistant changes shows on the open workout screen', () => {
  it('the weight of the third set and the exercise after this one, with the logged sets as they were', async () => {
    await mount([entry('e1', BENCH, [true, true, false]), entry('e2', PRESS, [false, false])], { workoutView: 'list' })
    const logged = clone(active().entries[0].sets.slice(0, 2))
    act(() => ui().startRest(120, 0, { forSet: 1 }))
    const until = ui().timer.endsAt

    const res = await send(setWeight('e12', 65), { op: 'exercise_replace', eid: 'e2', exercise: CURL, base: { exercise: PRESS } })

    expect(res.status).toBe('applied')
    expect(weightIn('e12').value).toBe('65')
    expect(container.textContent).toContain(name(CURL))
    expect(container.textContent).not.toContain(name(PRESS))
    expect(active().entries[0].sets.slice(0, 2)).toEqual(logged)
    expect(active().cur).toBe(0)
    expect(ui().timer).toMatchObject({ forIdx: 0, forSet: 1 })
    expect(until).toBeGreaterThan(0)
    expect(ui().timer.endsAt).toBe(until)
    expect(ui().toastMsg).toContain('2')
  })

  it('an exercise put before the current one moves the marker, the rest and the superset with it', async () => {
    await mount([entry('e1', BENCH, [true, false], { sg: 'a' }), entry('e2', PRESS, [true, false], { sg: 'a' }), entry('e3', SQUAT, [false])], { cur: 1, workoutView: 'list' })
    act(() => ui().startRest(120, 1, { forSet: 0 }))
    expect((await send({ op: 'exercise_move', eid: 'e3', to: 0 })).status).toBe('applied')
    expect(active().entries.map(e => e.eid)).toEqual(['e3', 'e1', 'e2'])
    expect(active().entries[active().cur].eid).toBe('e2')
    expect(active().entries.map(e => e.sg || null)).toEqual([null, 'a', 'a'])
    expect(ui().timer).toMatchObject({ forIdx: 2, forSet: 0 })
    expect([...container.querySelectorAll('.wl-unit')].map(u => u.dataset.unitKey)).toEqual(['0', '1-2'])
    // Ticking the next set there still starts its rest: its mark came along.
    act(() => ui().stopRest())
    act(() => rowOf('e11').querySelector('.chk').click())
    expect(active().entries[1].sets[1].done).toBe(true)
  })
})

describe('typing while an assistant changes the workout', () => {
  it('keeps a weight being typed, and applies the change to another exercise', async () => {
    await mount([entry('e1', BENCH, [true, false, false]), entry('e2', PRESS, [false])], { workoutView: 'list' })
    const field = weightIn('e11')
    act(() => field.focus())
    type(field, '72.')
    const res = await send(setWeight('e11', 50), setWeight('e20', 45))
    expect(res.status).toBe('partial')
    expect(res.parts.map(p => p.reason || p.status)).toEqual(['kept_user_value', 'applied'])
    expect(document.activeElement).toBe(field)
    expect(field.isConnected).toBe(true)
    expect(field.value).toBe('72.')
    type(field, '72.5')
    act(() => field.blur())
    expect(active().entries[0].sets[1].w).toBe(72.5)
    expect(weightIn('e20').value).toBe('45')
  })

  it('leaves the keyboard in the same set when a set is put before it and an exercise above it', async () => {
    await mount([entry('e1', BENCH, [true, false, false]), entry('e2', PRESS, [false])], { workoutView: 'list' })
    const field = weightIn('e12')
    act(() => field.focus())
    type(field, '81.')
    expect((await send({ op: 'set_add', eid: 'e1', after: 'e10', weight: 55 }, { op: 'exercise_move', eid: 'e2', to: 0 })).status).toBe('applied')
    expect(active().entries.map(e => e.eid)).toEqual(['e2', 'e1'])
    expect(document.activeElement).toBe(weightIn('e12'))
    expect(document.activeElement.value).toBe('81.')
    type(document.activeElement, '81.5')
    const e1 = active().entries[1]
    expect(e1.sets.map(s => s.w)).toEqual([60, 55, 60, 81.5])
    expect(e1.sets[3].sid).toBe('e12')
  })

  it('in Focus the set with the keyboard stays the one on screen', async () => {
    await mount([entry('e1', BENCH, [true, false, false])], { workoutView: 'focus' })
    const set = () => container.querySelector('[data-testid="focus-set"]')
    expect(set().dataset.sid).toBe('e11')
    act(() => set().querySelector('input').focus())
    expect((await send({ op: 'set_add', eid: 'e1', after: 'e10', weight: 55 })).status).toBe('applied')
    expect(set().dataset.sid).toBe('e11')
    expect(active().entries[0].sets).toHaveLength(4)
  })
  it('in Focus a changed weight shows on the set on screen', async () => {
    await mount([entry('e1', BENCH, [true, false, false])], { workoutView: 'focus' })
    await send(setWeight('e11', 62.5))
    expect(container.querySelector('[data-testid="focus-set"] input').value).toBe('62.5')
  })
})

describe('the workout as a whole', () => {
  const routine = { id: 'r1', name: 'Push day', ex: [{ id: BENCH, sets: 3, reps: 8, weight: 60 }] }

  it('finishes it with the workout screen closed, the way the button does', async () => {
    await mount([entry('e1', BENCH, [true, false])])
    act(() => root.unmount()); root = null
    act(() => ui().startRest(90, 0))
    const res = await send({ op: 'finish' })
    expect(res.status).toBe('applied')
    expect(active()).toBeNull()
    const { S } = useStore.getState()
    expect(S.workouts).toHaveLength(1)
    expect(S.workouts[0]).toMatchObject({ id: 'live-view', name: 'Push' })
    expect(S.workouts[0].entries[0].sets.filter(s => s.done)).toHaveLength(1)
    expect(S.workouts[0].applied).toBeUndefined()
    expect(S.exWeights[BENCH].w).toBe(60)
    expect(ui().timer).toBeNull()
    expect(ui().sheets).toHaveLength(1)   // the summary, as after the button
  })
  it('starts a routine, refuses a second start, and discards', async () => {
    await mount([entry('e1', BENCH, [false])], {}, { routines: [routine] })
    act(() => root.unmount()); root = null
    act(() => useStore.getState().update(s => { s.active = null }))
    await settle(3000)
    const res = await send({ op: 'start', routineIds: ['r1'] })
    expect(res.status).toBe('applied')
    expect(active()).toMatchObject({ id: res.id, name: 'Push day' })
    expect(active().entries[0].sets).toHaveLength(3)
    await settle(3000)
    expect(server.view(UID).sessionId).toBe(res.id)
    const again = server.enqueue(UID, { ops: [{ op: 'start', routineIds: ['r1'] }] }, { by: { kind: 'mcp', name: 'Claude', id: 't1' } })
    await settle(300)
    expect(again.status === 409 || (await server.waitResult(UID, again.body.id)).body.status === 'rejected').toBe(true)
    expect(active().id).toBe(res.id)
    expect((await send({ op: 'discard', base: { done: 0 } })).status).toBe('applied')
    expect(active()).toBeNull()
    expect(useStore.getState().S.workouts).toHaveLength(0)
    await settle(3000)
    expect(server.view(UID).state).toBe('none')
  })
})

describe('before a workout', () => {
  it('says "rescheduled" for a plan of several routines, and not for one that only names routines gone', () => {
    const iso = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()
    const show = dayPlan => {
      const S = { ...clone(DEF), routines: [{ id: 'a', name: 'A', ex: [] }, { id: 'b', name: 'B', ex: [] }], dayPlan, active: null }
      S.week = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, ['a']]))
      useStore.setState({ S, user: null })
      const c = document.createElement('div')
      const r = createRoot(c)
      act(() => r.render(<MemoryRouter><Workout /></MemoryRouter>))
      const text = c.textContent
      act(() => r.unmount())
      return text
    }
    expect(show({ [iso]: ['a', 'b'] })).toContain('rescheduled')
    expect(show({ [iso]: ['a', 'b'] })).toContain('A + B')
    expect(show({ [iso]: 'gone' })).not.toContain('rescheduled')
    expect(show({ [iso]: ['gone'] })).not.toContain('rescheduled')
    expect(show({})).not.toContain('rescheduled')
  })
})
