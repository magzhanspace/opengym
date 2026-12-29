// Labels the MCP tools hand to an LLM: they read a plan the way the app shows it.
import { describe, test, expect } from 'vitest'
import { exLine, policyName } from '../src/labels.js'

describe('labels', () => {
  test('triple progression has its name and reads its set range', () => {
    expect(policyName('triple')).toBe('Triple progression')
    expect(exLine({ id: '0025', sets: 3, setsMax: 5, reps: 12, repsMin: 8, mode: 'reps', weight: 60 }, 'kg')).toBe('3–5 × 8–12 · 60 kg')
    // Without a set range above the sets it reads as it always did.
    expect(exLine({ id: '0025', sets: 3, reps: 12, repsMin: 8, mode: 'reps' }, 'kg')).toBe('3 × 8–12')
  })
  test('every kind of set reads its own number', () => {
    expect(exLine({ id: 'c1', sets: 4, m: 40, weight: 80, mode: 'distance' }, 'kg')).toBe('4 × 40 m · 80 kg')
    expect(exLine({ id: 'c1', sets: 1, m: 1500, mode: 'distance' }, 'kg')).toBe('1 × 1.5 km')
    expect(exLine({ id: 'c1', sets: 4, weight: 80, mode: 'distance' }, 'kg')).toBe('4 × 20 m · 80 kg')
    expect(exLine({ id: 'c1', sets: 2, sec: 30, mode: 'time' }, 'kg')).toBe('2 × 0:30')
    expect(exLine({ id: 'c1', sets: 1, min: 20, speed: 8, mode: 'cardio' }, 'kg')).toBe('1 × 20 min @ 8 km/h')
  })
})
