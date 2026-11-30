// Photos of the machine an exercise was done on (this fork): taken during the workout from the
// exercise's menu, kept with that exercise in the session, and looked at afterwards ("which
// machine was this, and is the weight comparable?"). The gyms of one chain have different
// machines under the same name, so a photo settles what a name cannot.
//
// Nothing new under the hood, like a set's form video (lib/set-videos.js): an entry's `media` is
// a list of the same MediaRefs, made by the same ingest, kept in the same local store, uploaded
// by the same sync and swept by the same GCs. media-refs.js stateMediaRefs and keptHashes walk
// entries[].media of the saved workouts and of the session in progress, api/media.js
// referencedHashes walks the saved ones, finish-workout.js carries the list into the saved
// workout, and backup-media.js checks it on import.
import { normalizeMediaRef } from './media-refs.js'
import { sameWorkout } from './workout-date.js'
import { stampWorkout } from './sync-merge.js'

/** Photos one exercise of one workout keeps: the machine, its settings, its weight stack. */
export const ENTRY_PHOTOS_MAX = 3

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const list = v => (Array.isArray(v) ? v : [])

/** The photos of one entry as they may be shown: normalised, stills only, each file once, at
 *  most ENTRY_PHOTOS_MAX. A reading; the entry keeps whatever this leaves out. */
export function entryPhotosOf(entry) {
  const out = []
  const seen = new Set()
  for (const r of list(isObj(entry) ? entry.media : null)) {
    const m = normalizeMediaRef(r)
    if (!m || m.kind !== 'image' || seen.has(m.hash)) continue
    seen.add(m.hash)
    out.push(m)
    if (out.length >= ENTRY_PHOTOS_MAX) break
  }
  return out
}

/** Every entry photo of a workout (saved, or the session in progress), in entry order:
 *  [{ entry, exId, m }]. */
export function workoutEntryPhotos(w) {
  const out = []
  list(isObj(w) ? w.entries : null).forEach((e, ei) => {
    for (const m of entryPhotosOf(e)) out.push({ entry: ei, exId: e.id, m })
  })
  return out
}

function put(entry, ref) {
  const m = normalizeMediaRef(ref)
  if (!m || m.kind !== 'image') return 'invalid'
  delete m.local
  const raw = list(entry.media)
  if (raw.some(x => isObj(x) && x.hash === m.hash)) return 'dup'
  if (entryPhotosOf(entry).length >= ENTRY_PHOTOS_MAX) return 'full'
  entry.media = [...raw, m]
  return 'added'
}

function take(entry, hash) {
  if (!Array.isArray(entry.media)) return false
  const left = entry.media.filter(x => !(isObj(x) && x.hash === hash))
  if (left.length === entry.media.length) return false
  if (left.length) entry.media = left
  else delete entry.media
  return true
}

const activeEntry = (state, entry) => (isObj(state?.active) ? list(state.active.entries)[entry] : null)
const savedEntry = (state, w, entry) => {
  const rec = list(state?.workouts).find(x => isObj(x) && sameWorkout(x, w))
  const e = rec ? list(rec.entries)[entry] : null
  return isObj(e) ? { rec, e } : null
}

/**
 * Puts photo `ref` on entry `entry` of the session in progress (state.active). Returns 'added', or
 * why not: 'gone' (no session, or no such entry), 'invalid' (not a photo normalizeMediaRef
 * accepts), 'dup' (that very file is on it already) or 'full'. Mutates `state`, made for useStore's
 * update().
 */
export function attachEntryPhoto(state, entry, ref) {
  const e = activeEntry(state, entry)
  if (!isObj(e)) return 'gone'
  return put(e, ref)
}

/** Takes the file `hash` off entry `entry` of the session in progress. Whether anything changed. */
export function detachEntryPhoto(state, entry, hash) {
  const e = activeEntry(state, entry)
  return isObj(e) ? take(e, hash) : false
}

/** attachEntryPhoto for a saved workout `w` (the record or a copy of it): a photo added afterwards,
 *  from History. Stamped like any edit of a saved workout, so the sync keeps it. */
export function addSavedEntryPhoto(state, w, entry, ref, now = Date.now()) {
  const hit = savedEntry(state, w, entry)
  if (!hit) return 'gone'
  const res = put(hit.e, ref)
  if (res === 'added') stampWorkout(hit.rec, now)
  return res
}

/** Takes the file `hash` off entry `entry` of the saved workout `w`, stamped. Whether anything changed. */
export function removeSavedEntryPhoto(state, w, entry, hash, now = Date.now()) {
  const hit = savedEntry(state, w, entry)
  if (!hit || !take(hit.e, hash)) return false
  stampWorkout(hit.rec, now)
  return true
}
