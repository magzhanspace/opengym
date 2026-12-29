// @vitest-environment happy-dom
// A routine that is one circuit opens on its player, but only before anything was done in it: one
// side of a set per side counts, since the player starts the circuit from its first station.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { useCircuit } from '../store/useCircuit.js'

vi.mock('../lib/sound.js', async load => ({ ...(await load()), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

let root, host

function open(id, left) {
  const S = JSON.parse(JSON.stringify(DEF))
  const side = done => ({ w: 20, r: 5, done })
  S.active = {
    id, d: '2026-08-11', start: Date.now(), routineId: null, name: 'Circuit', bw: null, cur: 0,
    entries: [{
      id: '1001', sg: 'g', target: { mode: 'reps', sets: 1, reps: 10, sg: 'g', sgCircuit: { mode: 'amrap', cap: 600 } },
      sets: [{ w: 20, r: 10, done: false, sides: { L: side(left), R: side(false) } }],
    }],
  }
  useStore.setState({ S, user: null })
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  useUI.setState({ sheets: [], timer: null, work: null })
  useCircuit.getState().reset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useCircuit.getState().reset()
})

it('opens on the player when nothing was done', () => {
  open('circuit-new', false)
  expect(useCircuit.getState().open).toBe(true)
})
it('stays closed when one side of a set was done', () => {
  open('circuit-half', true)
  expect(useCircuit.getState().open).toBe(false)
})
