// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { openBodyNotes, withBodyNote } from '../lib/body-notes.js'
import BodyNotesLine, { bodyNotesSheet } from './BodyNotes.jsx'
import Home from '../views/Home.jsx'
import Workout from '../views/Workout.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const DAY = '2026-12-28'
let host, root
const show = async el => { await act(async () => { root.render(<MemoryRouter>{el}</MemoryRouter>) }) }
const click = async el => { await act(async () => { el.click() }) }
const put = extra => act(() => { useStore.getState().update(s => {
  s.bodyNotes = withBodyNote(withBodyNote({}, 'a', { d: '2026-12-20', text: 'Slept badly' }, 1), 'b', { d: DAY, text: 'Aches on overhead work', areas: ['left shoulder'], level: 4 }, 2)
  Object.assign(s, extra)
}) })
const open = () => openBodyNotes(useStore.getState().S).map(n => n.id)
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); act(() => { useStore.getState().update(s => { s.bodyNotes = {}; s.active = null }); useUI.setState({ sheet: null }) }) })

describe('the open notes in the app', () => {
  it('nothing open, nothing shown', async () => {
    await show(<BodyNotesLine />)
    expect(host.textContent).toBe('')
  })
  it('one line: the newest and how many more; the button puts it away and Undo brings it back', async () => {
    put()
    await show(<BodyNotesLine />)
    expect(host.querySelector('.bnote-line').textContent).toBe('left shoulder 4/10: Aches on overhead work')
    expect(host.querySelector('.bnote-n').textContent).toBe('+1')
    let undo = null
    const was = useUI.getState().toast
    useUI.setState({ toast: (msg, o) => { undo = o.onAction } })
    await click(host.querySelector('.bnote-x'))
    expect(open()).toEqual(['a'])
    expect(host.querySelector('.bnote-line').textContent).toBe('Slept badly')
    expect(host.querySelector('.bnote-n')).toBeNull()
    await act(async () => undo())
    expect(open()).toEqual(['b', 'a'])
    useUI.setState({ toast: was })
  })
  it('the sheet has every open note whole, each with its button', async () => {
    put()
    let made = null
    const was = useUI.getState().openSheet
    useUI.setState({ openSheet: fn => { made = fn(() => {}) } })
    bodyNotesSheet()
    useUI.setState({ openSheet: was })
    await show(made)
    const items = [...host.querySelectorAll('.bnote-item')]
    expect(items).toHaveLength(2)
    await click(items[1].querySelector('button'))
    expect(open()).toEqual(['b'])
  })
  it('is on Home and in the running workout, not in the editor of a saved one', async () => {
    put()
    await show(<Home />)
    expect(host.querySelectorAll('.bnote')).toHaveLength(1)
    const active = { id: 'x', d: DAY, start: Date.now(), name: 'Push', routineIds: [], cur: 0, entries: [{ id: '0025', target: { id: '0025', sets: 1, reps: 5, mode: 'reps' }, sets: [{ w: 50, r: 5, done: false }] }] }
    put({ active })
    await show(<Workout />)
    expect(host.querySelectorAll('.bnote')).toHaveLength(1)
    put({ active: { ...active, editingWorkoutId: 'w9' } })
    await show(<Workout />)
    expect(host.querySelectorAll('.bnote')).toHaveLength(0)
  })
})
