// @vitest-environment happy-dom
// The archive in Plan's Routines view (lib/routines.js archiveRoutine): to it from Edit with an
// Undo, and back out of the Archive section.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import Plan from './Plan.jsx'

vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('../sheets.jsx', () => ({
  dayAssignSheet: vi.fn(), starterPlanSheet: vi.fn(), confirmSheet: vi.fn(), menuSheet: vi.fn(),
  planHasRoutines: () => true, exportPlanFile: vi.fn(), printWholePlan: vi.fn(), importPlanFile: vi.fn(),
}))

const routine = (id, name) => ({ id, name, emoji: null, ex: [{ id: '0025' }] })
let host, root
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.setItem('gym_plan_view', 'routines')
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  useUI.setState({ toastMsg: '' })
  useStore.setState(s => ({ S: { ...s.S, routines: [routine('a', 'Push'), routine('b', 'Pull'), routine('c', 'Legs')], week: { 1: ['b'], 3: ['a', 'b'] }, dayPlan: {}, queue: null, rotation: null, programme: null, programmes: {} }, user: null }))
  act(() => root.render(<Plan />))
})
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.removeItem('gym_plan_view') })

const S = () => useStore.getState().S
const click = el => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const button = label => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === label)
const listed = () => [...host.querySelectorAll('.plan-routines .plan-routine .tt')].map(e => e.textContent)
const toArchive = name => { if (button('Edit')) click(button('Edit')); click(button('Move “' + name + '” to the archive')) }

describe('Plan: archived routines', () => {
  it('no Archive section until something is in it', () => {
    expect(host.querySelector('.plan-archive')).toBeNull()
  })

  it('Edit takes a routine to the archive and off its days, and Undo puts both back', () => {
    toArchive('Pull')
    expect(listed()).toEqual(['Push', 'Legs'])
    expect(S().week).toEqual({ 3: ['a'] })
    expect(S().routines).toHaveLength(3)
    expect(useUI.getState().toastMsg).toBe('“Pull” is in the archive.')
    act(() => useUI.getState().runToastAction())
    expect(listed()).toEqual(['Push', 'Pull', 'Legs'])
    expect(S().week).toEqual({ 1: ['b'], 3: ['a', 'b'] })
  })

  it('the Archive section brings it back to the list, on no day', () => {
    toArchive('Pull')
    const head = host.querySelector('.plan-archive .plan-folder')
    expect(head.textContent).toBe('Archive1')
    expect(head.getAttribute('aria-expanded')).toBe('false')
    click(head)
    expect(host.querySelector('.plan-archive .item .tt').textContent).toBe('Pull')
    click(button('Bring back Pull'))
    expect(host.querySelector('.plan-archive')).toBeNull()
    expect(listed()).toEqual(['Push', 'Pull', 'Legs'])
    expect(S().week).toEqual({ 3: ['a'] })
  })

  it('says why a routine of the running programme cannot go', () => {
    act(() => useStore.getState().update(s => {
      s.programmes = { P: { id: 'P', name: 'Block', at: 1, days: { 1: ['a'] }, weeks: [{}] } }
      s.programme = { id: 'P', startedOn: '2026-01-05', cycle: 1, bump: 0 }
    }))
    toArchive('Push')
    expect(listed()).toEqual(['Push', 'Pull', 'Legs'])
    expect(useUI.getState().toastMsg).toBe('“Push” is part of the running programme. End the programme first.')
  })
})
