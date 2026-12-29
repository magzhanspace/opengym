// @vitest-environment happy-dom
// "How is the weight counted?" (P1.2, lib/load-type.js) in the exercise's settings: one row, the
// choice behind it, the plate editor in step with it, and nothing where there is only one answer.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRoot } from 'react-dom/client'
import { useStore, DEF } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { barWeightSheet, exerciseHistorySheet } from './sheets.jsx'

const PRESS = '1463', PULLUP = '1367', BELL = '0289', SQUAT = '0043'
const Q = 'How is the weight counted?'
const mounted = []
const S = () => useStore.getState().S
function mount(sheet = useUI.getState().sheets.at(-1)) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}
const open = (id, cfg) => { act(() => barWeightSheet(id, cfg)); return mount() }
const row = (host, text) => [...host.querySelectorAll('.tt, .lrow-t, button, .item')].find(x => x.textContent.trim().startsWith(text))
const pick = (host, label) => {
  act(() => row(host, Q).click())
  const menu = mount()
  act(() => [...menu.querySelectorAll('.menu-item')].find(x => x.querySelector('.tt').textContent === label).click())
}
const segs = host => [...host.querySelectorAll('.seg button')].map(b => b.textContent.trim() + (b.classList.contains('on') ? '*' : ''))

describe('how the weight is counted', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    useUI.setState({ sheets: [], toasts: [] })
    useStore.setState({ S: { ...JSON.parse(JSON.stringify(DEF)), unit: 'kg' }, user: null })
    document.body.innerHTML = ''
  })
  afterEach(() => { act(() => { mounted.splice(0).forEach(r => r.unmount()) }) })

  it('is one row that says it is not set, and stores a stamped choice', () => {
    const host = open(PRESS)
    expect(host.textContent).toContain(Q + 'Not set')
    pick(host, 'Per side')
    expect(S().loadType[PRESS]).toEqual({ mode: 'per_side', _ts: expect.any(Number) })
    expect(host.textContent).toContain(Q + 'Per side')
    expect(host.textContent).toContain('Volume counts both sides and this weight once.')
    expect(segs(host)).toEqual(['Per side*', 'Off'])
    act(() => [...host.querySelectorAll('.seg button')].find(b => b.textContent.trim() === 'Off').click())
    expect(segs(host)).toEqual(['Per side', 'Off*'])
    act(() => [...host.querySelectorAll('.seg button')].find(b => b.textContent.trim() === 'Per side').click())
    expect(S().loadKind[PRESS].kind).toBeNull()
    pick(host, 'Not set')
    expect(S().loadType[PRESS].mode).toBeNull()
    expect(segs(host)).toHaveLength(3)
  })
  it('the base set during a workout counts in it', () => {
    act(() => useStore.getState().update(s => { s.active = { id: 'a', entries: [{ id: PRESS, target: { id: PRESS, mode: 'reps' }, sets: [{ w: 60, r: 8, done: true }] }] } }))
    const host = open(PRESS, { id: PRESS })
    pick(host, 'Per side')
    act(() => [...host.querySelectorAll('.stp-w')].at(-1).querySelector('[aria-label*=": Increase"]').click())
    expect(S().active.entries[0].target).toMatchObject({ loadType: 'per_side', loadBase: S().barWeights[PRESS] })
  })
  it('is not asked where the catalogue or the dumbbell setting answers', () => {
    expect(open(PULLUP).textContent).not.toContain(Q)
    expect(open(BELL).textContent).not.toContain(Q)
    const host = open(PULLUP, { id: PULLUP, bodyweight: false })
    pick(host, 'The whole weight')
    expect(S().loadType[PULLUP].mode).toBe('total')
    expect(open(SQUAT).textContent).toContain(Q)
  })
  it('the history names it, and says nothing when it is unknown', () => {
    const w = { id: 'w', d: '2026-12-01', start: 1, end: 2, entries: [{ id: PRESS, target: { mode: 'reps', loadType: 'per_side' }, sets: [{ w: 60, r: 8, done: true }] }] }
    act(() => useStore.getState().update(s => { s.workouts = [w] }))
    act(() => exerciseHistorySheet(PRESS))
    let host = mount()
    expect(host.textContent).toContain('60 per side × 8')
    expect(host.querySelector('.muted.small').textContent).toBe('Exercise history · 1 session')
    act(() => useStore.getState().update(s => { s.loadType = { [PRESS]: { mode: 'per_side', _ts: 1 } } }))
    act(() => exerciseHistorySheet(PRESS))
    host = mount()
    expect(host.querySelector('.muted.small').textContent).toBe('Exercise history · 1 session · per side')
  })
})
