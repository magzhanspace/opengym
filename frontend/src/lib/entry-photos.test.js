// Machine photos of an exercise (lib/entry-photos.js, this fork): attaching and removing them in
// the session in progress and on a saved workout, that they survive Finish, that every walk of the
// state keeps and uploads their files, and that an imported backup is checked.
import { describe, it, expect } from 'vitest'
import {
  entryPhotosOf, workoutEntryPhotos, attachEntryPhoto, detachEntryPhoto, addSavedEntryPhoto, removeSavedEntryPhoto,
  ENTRY_PHOTOS_MAX
} from './entry-photos.js'
import { referencedHashes, keptHashes, uploadableFiles } from './media-refs.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { sanitizeCustomMedia } from './backup-media.js'

const hex = c => c.repeat(64)
const A = hex('a'), B = hex('b'), C = hex('c'), D = hex('d'), P = hex('e')
const photo = (hash, over = {}) => ({ kind: 'image', hash, mime: 'image/webp', size: 1000, width: 800, height: 600, at: 1, ...over })
const video = hash => ({ kind: 'video', hash, mime: 'video/mp4', size: 3000, width: 720, height: 1280, dur: 5, at: 1 })

const activeState = () => ({
  unit: 'kg',
  workouts: [],
  active: { id: 'live', d: '2026-11-30', start: 1, name: 'Push', entries: [
    { id: '0743', target: { sets: 3, reps: 8 }, sets: [{ w: 110, r: 8, done: true }] },
    { id: '0025', target: { sets: 3, reps: 6 }, sets: [{ w: 77.5, r: 6, done: false }] },
  ] },
})
const savedState = () => ({
  unit: 'kg',
  workouts: [{ id: 'w1', d: '2026-11-28', start: 5, end: 9, name: 'Legs', entries: [{ id: '0043', sets: [{ w: 80, r: 6, done: true }] }] }],
})

describe('a machine photo in the session in progress', () => {
  it('attaches to the exercise and comes off again', () => {
    const S = activeState()
    expect(attachEntryPhoto(S, 0, photo(A))).toBe('added')
    expect(entryPhotosOf(S.active.entries[0]).map(m => m.hash)).toEqual([A])
    expect(attachEntryPhoto(S, 0, photo(A))).toBe('dup')
    expect(detachEntryPhoto(S, 0, B)).toBe(false)
    expect(detachEntryPhoto(S, 0, A)).toBe(true)
    expect('media' in S.active.entries[0]).toBe(false)
  })
  it('refuses a video, a broken ref, an exercise that is gone, and more than the cap', () => {
    const S = activeState()
    expect(attachEntryPhoto(S, 0, video(A))).toBe('invalid')
    expect(attachEntryPhoto(S, 0, { ...photo(A), hash: 'nope' })).toBe('invalid')
    expect(attachEntryPhoto(S, 5, photo(A))).toBe('gone')
    expect(attachEntryPhoto({ active: null }, 0, photo(A))).toBe('gone')
    const hashes = [A, B, C, D].slice(0, ENTRY_PHOTOS_MAX)
    for (const h of hashes) expect(attachEntryPhoto(S, 1, photo(h))).toBe('added')
    expect(attachEntryPhoto(S, 1, photo(P))).toBe('full')
    expect(workoutEntryPhotos(S.active).map(x => [x.entry, x.exId])).toEqual(hashes.map(() => [1, '0025']))
  })
  it('keeps its file on this device while the session runs, and carries it into the saved workout', () => {
    const S = activeState()
    attachEntryPhoto(S, 0, photo(A, { poster: { hash: P, mime: 'image/webp', size: 10, width: 8, height: 6 } }))
    expect(referencedHashes(S).has(A)).toBe(false)
    expect([...keptHashes(S)].sort()).toEqual([A, P].sort())
    const w = buildCompletedWorkout(S.active, { end: 10 })
    expect(w.entries[0].media.map(m => m.hash)).toEqual([A])
    expect('media' in w.entries[0].sets[0]).toBe(false)
    const after = { ...S, active: null, workouts: [w] }
    expect([...referencedHashes(after)].sort()).toEqual([A, P].sort())
    expect(uploadableFiles(after, { sets: false }).map(f => f.hash).sort()).toEqual([A, P].sort())
  })
})

describe('a machine photo on a saved workout', () => {
  it('is added and removed afterwards, stamped so the sync keeps the edit', () => {
    const S = savedState()
    const w = S.workouts[0]
    expect(addSavedEntryPhoto(S, w, 0, photo(A), 100)).toBe('added')
    expect(S.workouts[0]._ts).toBe(100)
    expect(addSavedEntryPhoto(S, w, 3, photo(B), 101)).toBe('gone')
    expect(addSavedEntryPhoto(S, { id: 'other', d: '2026-01-01', start: 0 }, 0, photo(B))).toBe('gone')
    expect(removeSavedEntryPhoto(S, w, 0, B, 102)).toBe(false)
    expect(S.workouts[0]._ts).toBe(100)
    expect(removeSavedEntryPhoto(S, w, 0, A, 103)).toBe(true)
    expect(S.workouts[0]._ts).toBe(103)
    expect('media' in S.workouts[0].entries[0]).toBe(false)
  })
  it('an imported backup keeps photos that pass and drops the rest', () => {
    const S = savedState()
    S.workouts[0].entries[0].media = [photo(A), video(B), photo(A), { hash: 'x' }]
    sanitizeCustomMedia(S)
    expect(S.workouts[0].entries[0].media.map(m => m.hash)).toEqual([A])
    S.workouts[0].entries[0].media = [video(B)]
    sanitizeCustomMedia(S)
    expect('media' in S.workouts[0].entries[0]).toBe(false)
  })
})
