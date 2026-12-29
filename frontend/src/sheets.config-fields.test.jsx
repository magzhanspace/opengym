// @vitest-environment happy-dom
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { EXIDX } from './lib/exercises.js'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { exConfigSheet } from './sheets.jsx'
import { targetEffort, effortChoices, effortFields, withEffort } from './lib/target-effort.js'

// The settings an assistant can write (routine-write.js) that the editor has to keep: opening an
// exercise and saving it changes nothing it does not show.
const mounted = []
function open(id, cfg) {
  const onSave = vi.fn()
  exConfigSheet(EXIDX[id], cfg, onSave)
  const sheet = useUI.getState().sheets.at(-1)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  const save = () => { act(() => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save').click()); return onSave.mock.calls.at(-1)[0] }
  return { host, save }
}

describe('exercise settings keep what an assistant set', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    useUI.setState({ sheets: [] })
    useStore.setState(s => ({ S: { ...s.S, unit: 'kg', workouts: [] } }))
    document.body.innerHTML = ''
  })
  afterEach(() => { act(() => { mounted.splice(0).forEach(root => root.unmount()) }) })

  it('exact warm-ups and a target effort come out as they went in', () => {
    const slot = { sets: 3, reps: 8, weight: 100, mode: 'reps', warmup: 'own', warmupRows: [{ wp: 41, r: 10, w: 41.3, u: 'kg' }, { wp: 80, r: 3 }], tRir: 2, tempo: '3-1-1-0' }
    const { host, save } = open('0043', slot)
    expect(host.querySelector('.warmup-row input.num').value).toBe('41.3')
    expect(host.textContent).toContain('41.3 × 10')
    expect(host.textContent).toContain('RIR 2')
    expect(save()).toMatchObject(slot)
    const rpe = { sets: 2, sec: 30, weight: 0, mode: 'time', side: true, rpeMin: 7, rpeMax: 8 }
    expect(open('0463', rpe).save()).toMatchObject(rpe)
  })
  it('an exact warm-up shows even with no work weight yet', () => {
    expect(open('0043', { sets: 3, reps: 8, weight: 0, mode: 'reps', warmup: 'own', warmupRows: [{ wp: 50, r: 10, w: 20, u: 'kg' }] }).host.textContent).toContain('20 × 10')
  })
  it('a yoga pose under a routine that progresses says it does not', () => {
    const { save } = open('4580', { sets: 3, reps: 10, weight: 0, mode: 'reps' })
    const out = save()
    expect(out).not.toHaveProperty('prog')
    expect(out).not.toHaveProperty('tRir')
  })
})

describe('target effort', () => {
  it('reads one of the two scales', () => {
    expect([{ tRir: 0 }, { rpeMin: 8 }, { rpeMin: 7, rpeMax: 8.5 }, { tRir: null }, {}].map(targetEffort)).toEqual(['RIR 0', 'RPE 8', 'RPE 7–8.5', '', ''])
  })
  it('offers the scale the profile rates in, the slot\'s own value among them', () => {
    expect(effortChoices({}, 'rpe')[0].label).toBe('RPE 6')
    expect(effortChoices({}, 'none')[0].label).toBe('RIR 0')
    // Both set: a server from before the exercise fields put the replaced one back, behind the new one.
    expect([{ rpeMin: 8, tRir: 2 }, { tRir: 2, rpeMin: 8, rpeMax: 9 }, { tRir: null, rpeMin: 8 }].map(targetEffort)).toEqual(['RPE 8', 'RIR 2', 'RPE 8'])
    expect([{ rpeMin: 8, tRir: 2 }, { tRir: 2, rpeMin: 8 }].map(effortFields)).toEqual([{ rpeMin: 8 }, { tRir: 2 }])
    expect(effortChoices({ tRir: 7 }, 'rpe')[0]).toEqual({ value: 'rir:7', label: 'RIR 7' })
    expect(withEffort({ tRir: 2, reps: 8 }, 'rpe:7-8')).toEqual({ reps: 8, rpeMin: 7, rpeMax: 8 })
    expect(withEffort({ rpeMin: 7, rpeMax: 8, reps: 8 }, '')).toEqual({ reps: 8 })
  })
})
