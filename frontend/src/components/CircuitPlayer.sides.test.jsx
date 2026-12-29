// @vitest-environment happy-dom
// The player on a per-side station: which side is on, the turn between them, one round of two.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import CircuitPlayer from './CircuitPlayer.jsx'
import { useStore } from '../store/useStore.js'
import { useCircuit } from '../store/useCircuit.js'
import { buildSessionEntries } from '../lib/session-start.js'
import { createRoutine } from '../lib/routine-write.js'
import { PREP_SEC } from '../lib/circuit.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const original = useStore.getState()

describe('a per-side circuit on the player', () => {
  let host, root
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); useCircuit.getState().reset(); host = document.body.appendChild(document.createElement('div')); root = createRoot(host) })
  afterEach(() => { act(() => root.unmount()); host.remove(); useCircuit.getState().reset(); vi.useRealTimers(); useStore.setState({ S: original.S }) })

  it('left, switch sides, right, and the round counted once', () => {
    const S = { ...original.S, sound: false, workouts: [], routines: [], week: {} }
    const { routine } = createRoutine(S, { name: 'Flow', exercises: [{ exercise: '0463', seconds: 30, side: true, group: { id: 'a', type: 'circuit', rounds: 1, gap_sec: 15 } }, { exercise: '4580', reps: 8, side: true, group: { id: 'a' } }] })
    useStore.setState({ S: { ...S, active: { id: 'w1', routineId: routine.id, name: 'Flow', start: Date.now(), d: '2026-12-29', cur: 0, entries: buildSessionEntries(S, routine) } } })
    act(() => { useCircuit.getState().openAt(0); root.render(<CircuitPlayer />) })
    expect(host.textContent).toContain('0:30 · per side')
    expect(host.textContent).toContain('8 reps · per side')
    const go = sec => act(() => { vi.setSystemTime(Date.now() + sec * 1000); useCircuit.getState().tick() })
    const name = () => host.querySelector('.cp-name').textContent
    const word = () => host.querySelector('.cp-word').textContent
    act(() => useCircuit.getState().start())
    go(PREP_SEC)
    expect(name()).toMatch(/, Left$/)
    go(30)
    expect([word(), name().split(', ').at(-1)]).toEqual(['Switch sides', 'Right'])
    go(10)
    expect([word(), name().split(', ').at(-1)]).toEqual(['Work', 'Right'])
    go(30); go(15)
    expect(name()).toMatch(/, Left$/)
    expect(host.querySelector('.cp-target').textContent).toBe('8 reps')
    act(() => useCircuit.getState().adjust(1, { reps: 9 }))
    act(() => useCircuit.getState().done())
    expect(name()).toMatch(/, Right$/)
    act(() => useCircuit.getState().done())
    const A = useStore.getState().S.active
    expect(A.circuits[0]).toMatchObject({ rounds: 1, ended: 'done' })
    expect(A.entries[0].sets.map(s => [s.side, s.sec, s.done])).toEqual([['L', 30, true], ['R', 30, true]])
    expect(A.entries[1].sets).toHaveLength(1)
    expect(A.entries[1].sets[0]).toMatchObject({ r: 18, done: true, sides: { L: { r: 9, done: true }, R: { r: 9, done: true } } })
    // Yoga and a stretch are not offered a rep more; the plank is.
    expect(host.querySelectorAll('.cp-next-l li')).toHaveLength(1)
  })
})
