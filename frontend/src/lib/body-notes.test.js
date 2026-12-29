import { describe, expect, it } from 'vitest'
import { bodyNotesOf, openBodyNotes, withBodyNote, bodyNoteOf, bodyNoteLine, readBodyNote, newBodyNoteId } from './body-notes.js'
import { mergeStates, stampChange, resetIdsOf } from './sync-merge.js'
import { excusedOn } from './day-notes.js'
import { dropBrokenRows } from './backup-sane.js'
import { stampPut } from '../../../api/sync-stamps.js'

const clone = v => JSON.parse(JSON.stringify(v))
const NOTE = { d: '2026-12-28', text: 'Aches on overhead work', areas: ['left shoulder'], level: 4 }

describe('a note about how you feel', () => {
  it('is open until it is resolved, and can be opened again', () => {
    let m = withBodyNote({}, 'a', NOTE, 100)
    expect(m.a).toEqual({ ...NOTE, _ts: 100 })
    expect(openBodyNotes({ bodyNotes: m }).map(n => n.id)).toEqual(['a'])
    m = withBodyNote(m, 'a', { resolved: true }, 200)
    expect(m.a).toEqual({ ...NOTE, resolvedAt: 200, _ts: 200 })
    expect(openBodyNotes({ bodyNotes: m })).toEqual([])
    expect(bodyNotesOf({ bodyNotes: m })).toHaveLength(1)
    expect(withBodyNote(m, 'a', { resolved: false }, 300).a).toEqual({ ...NOTE, _ts: 300 })
  })
  it('a patch changes only what it names; null clears, no text takes the note back', () => {
    const m = withBodyNote({}, 'a', NOTE, 100)
    expect(withBodyNote(m, 'a', { level: 2 }, 200).a).toEqual({ ...NOTE, level: 2, _ts: 200 })
    expect(withBodyNote(m, 'a', { level: null, areas: null }, 200).a).toEqual({ d: NOTE.d, text: NOTE.text, _ts: 200 })
    expect(withBodyNote(m, 'a', { text: ' ' }, 200).a).toEqual({ _ts: 200 })
    expect(bodyNoteOf({ bodyNotes: { a: { _ts: 200 } } }, 'a')).toBeNull()
    // Written by a device whose clock runs behind: still later than what it changes.
    expect(withBodyNote(m, 'a', { level: 1 }, 50).a._ts).toBe(101)
  })
  it('level 0 is an answer, junk is not', () => {
    expect(readBodyNote('a', { d: NOTE.d, text: 'fine', level: 0 }).level).toBe(0)
    expect(readBodyNote('a', { d: NOTE.d, text: 'x', level: 'bad', areas: ['Knee', 'knee', 5, ''] })).toMatchObject({ level: null, areas: ['Knee'] })
    for (const v of [null, 'x', { text: 'no day' }, { d: NOTE.d }]) expect(readBodyNote('a', v)).toBeNull()
    expect(bodyNotesOf({ bodyNotes: 'x' })).toEqual([])
    expect(bodyNoteOf({ bodyNotes: {} }, 'constructor')).toBeNull()
  })
  it('newest first, and one line to read', () => {
    const m = withBodyNote(withBodyNote({}, 'a', NOTE, 1), 'b', { d: '2026-12-29', text: 'Slept badly' }, 2)
    expect(bodyNotesOf({ bodyNotes: m }).map(bodyNoteLine)).toEqual(['Slept badly', 'left shoulder 4/10: Aches on overhead work'])
    expect(newBodyNoteId(1)).not.toBe(newBodyNoteId(1))
  })
  it('does not excuse the day the way a day note does', () => {
    expect(excusedOn({ bodyNotes: withBodyNote({}, 'a', NOTE, 1) }, NOTE.d)).toBe(false)
  })
  it('a backup with a broken map or a broken note still brings the rest back', () => {
    const good = withBodyNote({}, 'a', NOTE, 1)
    expect(dropBrokenRows({ bodyNotes: { ...good, x: null, y: 5 } }).state.bodyNotes).toEqual(good)
    expect(dropBrokenRows({ bodyNotes: [1] }).state.bodyNotes).toEqual({})
    const s = { bodyNotes: good }
    expect(dropBrokenRows(s).state).toBe(s)
  })
})

describe('on two devices', () => {
  const T = 1_800_000_000_000
  const base = () => ({ _ts: T, unit: 'kg', workouts: [], routines: [], bodyNotes: withBodyNote({}, 'a', NOTE, T) })
  const change = (prev, wall, fn) => { const n = clone(prev); fn(n); n._ts = stampChange(prev, n, wall); return n }
  it('a note written on one and one resolved on the other both hold', () => {
    const phone = change(base(), T + 10, s => { s.bodyNotes = withBodyNote(s.bodyNotes, 'a', { resolved: true }, T + 10) })
    const desk = change(base(), T + 20, s => { s.bodyNotes = withBodyNote(s.bodyNotes, 'b', { d: NOTE.d, text: 'Knee' }, T + 20) })
    for (const m of [mergeStates(phone, desk), mergeStates(desk, phone)]) expect(openBodyNotes(m).map(n => n.id)).toEqual(['b'])
  })
  it('a reset takes the notes with it', () => {
    const before = base(), stale = { ...clone(before), _ts: T + 2 }
    const reset = { _ts: T + 1, resetAt: T + 1, resetIds: resetIdsOf(before), workouts: [], routines: [] }
    for (const m of [mergeStates(reset, stale), mergeStates(stale, reset)]) expect(bodyNotesOf(m)).toEqual([])
  })
  it('an app from before the notes that kept its own older copy loses none of them on the server', () => {
    const cur = change(base(), T + 10, s => { s.bodyNotes = withBodyNote(withBodyNote(s.bodyNotes, 'b', { d: NOTE.d, text: 'Knee' }, T + 10), 'a', { resolved: true }, T + 10) })
    for (const sent of [clone(base()), { ...clone(base()), bodyNotes: undefined }]) {
      sent._ts = T + 99
      sent.restSec = 60
      stampPut(cur, sent, { overRead: true, stamped: true, now: T + 99 })
      expect(sent.bodyNotes).toEqual(cur.bodyNotes)
      expect(sent.restSec).toBe(60)
    }
    // A newer entry goes through as sent, and a reset really empties them.
    const newer = change(cur, T + 200, s => { s.bodyNotes = withBodyNote(s.bodyNotes, 'b', { level: 3 }, T + 200) }), kept = clone(newer.bodyNotes)
    stampPut(cur, newer, { overRead: true, stamped: true, now: T + 200 })
    expect(newer.bodyNotes).toEqual(kept)
    const reset = { _ts: T + 300, resetAt: T + 300, bodyNotes: {} }
    stampPut(cur, reset, { overRead: true, stamped: true, now: T + 300 })
    expect(reset.bodyNotes).toEqual({})
  })
})
