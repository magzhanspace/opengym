// Corrections to a workout that is already in the history, described rather than tapped: the MCP
// server's edit, delete and restore, built from the same functions the app's own screens use. The
// sets go through the workout editor (lib/session-edit.js), the day, the start and the length
// through the detail sheet's rows (lib/workout-date.js), so volume, records, kept weights and the
// edit stamp come out the same whichever way a correction was made.
//
// Everything here works on the profile `S` it is given and touches it only when there is nothing
// wrong: a call with a problem in it leaves S as it was and says every problem at once.
import { applyEntryOps, entryHasWork, weightUnits } from './entry-ops.js'
import { bodyweightProblem, resolveGym } from './log-workout.js'
import { editCompletedSession, saveWorkoutEdit, lowerKeptWeights } from './session-edit.js'
import { moveWorkout, setWorkoutDuration, rebuildPrHistory, legacySyncKey, durationMinOf, MAX_DURATION_MIN } from './workout-date.js'
import { insertChronological } from './backfill.js'
import { zoneOf, wallOf, momentOf } from './wall-clock.js'
import { EXIDX, beatsWeight } from './exercises.js'
import { NOTE_MAX, bestWeightForEntry } from './history.js'
import { stampWorkout, inUnitOf } from './sync-merge.js'
import { basesInUnit } from './units.js'

export const PATCH_FIELDS = ['date', 'start', 'duration_min', 'name', 'note', 'bodyweight', 'gym', 'operations']
const NAME_MAX = 80
const DAY_MS = 86400000
const ISO = /^\d{4}-\d{2}-\d{2}$/
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

const list = v => (Array.isArray(v) ? v : [])
const clone = v => JSON.parse(JSON.stringify(v))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// The key the sync names a workout by; one from before ids has its day and start.
const keyOf = w => (w?.id != null ? String(w.id) : legacySyncKey(w))
const findWorkout = (S, id) => (id == null ? null : list(S?.workouts).find(w => w && keyOf(w) === String(id)) || null)
/** The workouts `id` names, one as a rule. Two from before ids can share their day and start, and then
 *  nothing says which is meant: all of them. Copies that have ids are one record, as for the sync. */
export const workoutsNamed = (workouts, id) => {
  const hits = id == null ? [] : list(workouts).filter(w => w && keyOf(w) === String(id))
  return hits.some(w => w.id == null) ? hits : hits.slice(0, 1)
}
const nameOf = (S, id) => list(S?.customEx).find(c => c?.id === id)?.n || EXIDX[id]?.n || String(id)
const exerciseIds = w => [...new Set(list(w?.entries).map(e => e?.id).filter(id => id != null))]
const several = hits => ({ problems: [{
  code: 'ambiguous', field: 'id', problem: `${hits.length} workouts from before workouts had ids share this day and start`,
  candidates: hits.map(w => ({ name: w.name || null, exercises: list(w.entries).length })),
}] })
const gone = id => ({ problems: [{ code: 'not-found', field: 'id', problem: `no workout with the id ${JSON.stringify(id ?? null)}`, hint: 'list the workouts again; it may have been deleted' }] })

/**
 * Corrects one saved workout. `patch`: { date?, start?, duration_min?, name?, note?, bodyweight?,
 * gym?, operations? } with the operations of lib/entry-ops.js. A field that is absent stays as it
 * is; null clears the note, the body weight and the gym, and puts the name back to "Workout".
 *
 * `unit` is the one the weights are given in (the profile's when absent), `speedUnit` the same for
 * speeds. `tz` is the person's time zone, for the clock of `start` and for which day is today; the
 * process's own when absent.
 *
 * Returns { workout, changes } with S changed, or { problems } with S as it was. A call that changes
 * nothing returns the record untouched, unstamped, with no changes.
 */
export function patchWorkout(S, id, patch, { now = Date.now(), unit, speedUnit, tz } = {}) {
  const hits = workoutsNamed(S?.workouts, id), current = hits[0]
  if (!current) return gone(id)
  if (hits.length > 1) return several(hits)
  const p = patch && typeof patch === 'object' ? patch : {}
  const has = k => p[k] !== undefined
  const zone = zoneOf(tz)
  const U = weightUnits(S, unit)
  const problems = []
  const bad = (code, field, problem, hint, extra = {}) => { problems.push({ code, field, problem, ...(hint ? { hint } : {}), ...extra }) }
  for (const k of Object.keys(p)) if (!PATCH_FIELDS.includes(k)) bad('invalid', k, 'unknown field', `one of ${PATCH_FIELDS.join(', ')}`)
  if (!PATCH_FIELDS.some(has)) bad('invalid', '', 'nothing to change', `give at least one of ${PATCH_FIELDS.join(', ')}`)

  // When it was.
  const timed = Number.isFinite(current.start)
  const wasTime = timed ? wallOf(current.start, zone).t : null
  const today = wallOf(now, zone).d
  let iso = current.d, start = current.start
  if (has('date')) {
    if (typeof p.date !== 'string' || !ISO.test(p.date) || !Number.isFinite(Date.parse(p.date)) || new Date(p.date).toISOString().slice(0, 10) !== p.date) bad('invalid', 'date', 'must be a real YYYY-MM-DD date')
    else if (p.date > today) bad('invalid', 'date', 'is in the future', `today is ${today}`)
    else iso = p.date
  }
  if (has('start') && !HHMM.test(String(p.start))) bad('invalid', 'start', 'must be HH:MM (24 h)')
  else if (has('start') && (p.start !== wasTime || iso !== current.d)) start = momentOf(iso, p.start, zone)
  else if (iso !== current.d) {
    // Only the day changes: the session keeps its clock. Without a zone to read that clock in, it
    // moves by whole days, unless this process shares the person's clock.
    start = !timed ? momentOf(iso, '18:00', zone)
      : zone || wallOf(current.start).d === current.d ? momentOf(iso, wasTime, zone)
        : current.start + Math.round((Date.parse(iso) - Date.parse(current.d)) / DAY_MS) * DAY_MS
  }
  const moves = iso !== current.d || start !== current.start
  let minutes = null
  if (has('duration_min')) {
    if (typeof p.duration_min !== 'number' || !(p.duration_min >= 1 && p.duration_min <= MAX_DURATION_MIN)) bad('invalid', 'duration_min', `must be 1 to ${MAX_DURATION_MIN} minutes`)
    else if (!Number.isFinite(start)) bad('invalid', 'duration_min', 'this workout has no start time', 'give start too')
    else minutes = Math.round(p.duration_min)
  }
  if (!problems.length && (moves || minutes != null)) {
    const end = start + (minutes != null ? minutes * 60000 : Math.max(0, (current.end ?? current.start) - current.start || 0))
    if (end > now) bad('invalid', minutes != null ? 'duration_min' : has('start') ? 'start' : 'date', 'the workout would end later than now', 'an earlier start or a shorter length')
  }

  // What is written on it.
  const fields = {}
  if (has('name')) {
    const name = p.name === null ? 'Workout' : typeof p.name === 'string' ? p.name.trim() || 'Workout' : null
    if (name === null) bad('invalid', 'name', 'must be text, or null to clear it')
    else if (name.length > NAME_MAX) bad('invalid', 'name', `at most ${NAME_MAX} characters`)
    else fields.name = name
  }
  if (has('note')) {
    if (p.note !== null && typeof p.note !== 'string') bad('invalid', 'note', 'must be text, or null to clear it')
    else if ((p.note || '').trim().length > NOTE_MAX) bad('invalid', 'note', `at most ${NOTE_MAX} characters`)
    else fields.note = (p.note || '').trim() || null
  }
  if (has('bodyweight')) {
    const problem = p.bodyweight === null ? null : bodyweightProblem(p.bodyweight, U.unit)
    if (problem) bad('invalid', 'bodyweight', problem, 'null clears it')
    else fields.bw = p.bodyweight === null ? null : U.store(p.bodyweight)
  }
  if (has('gym')) {
    const place = p.gym === null ? { gym: null } : resolveGym(S, p.gym)
    if (place.problem) bad(place.candidates.length > 1 && /several/.test(place.problem) ? 'ambiguous' : 'not-found', 'gym', place.problem, 'null clears it', place.candidates.length ? { candidates: place.candidates } : {})
    else fields.gym = place.gym
  }

  // A throw-away profile the app's own functions work on; S takes its lists at the end. The id of a
  // workout from before ids is frozen first, as any edit in the app freezes it.
  const T = { ...S, active: null, workouts: [...list(S.workouts)], exWeights: { ...(S.exWeights || {}) } }
  const changes = []
  const record = { ...current, id: current.id ?? keyOf(current) }
  const swapIn = w => { T.workouts = T.workouts.map(x => (keyOf(x) === keyOf(current) ? w : x)) }
  for (const [k, value] of Object.entries(fields)) {
    const was = k === 'note' ? (current.note || '').trim() || null : current[k] ?? null
    if (same(was, value)) continue
    if (value === null) delete record[k]
    else record[k] = value
    const say = v => (v == null ? null : k === 'bw' ? U.show(v) : k === 'gym' ? v.name || null : v)
    changes.push({ what: k === 'bw' ? 'bodyweight' : k, before: say(was), after: say(value) })
  }
  if (changes.length) swapIn(stampWorkout(record, now))

  if (has('operations')) {
    const A = editCompletedSession(T, keyOf(current))
    const had = new Set(A.entries.filter(entryHasWork).map(e => e.eid))
    const before = new Set(A.entries.map(e => e.eid))
    const done = applyEntryOps(S, A, p.operations, { unit, speedUnit, now, past: true })
    problems.push(...done.problems)
    // The history keeps no exercise without a set that was done (finish-workout.js), so unticking the
    // last one would take the exercise out without a word.
    if (!done.problems.length) for (const e of A.entries) {
      if (!entryHasWork(e) && (had.has(e.eid) || !before.has(e.eid))) bad('empty', 'operations', `${nameOf(S, e.id)} would be left without a completed set`, 'remove the exercise with exercise_remove instead', { eid: e.eid })
    }
    if (!problems.length && done.changes.length) {
      // Operations that cancel each other out come back as the very same record.
      const was = findWorkout(T, keyOf(current))
      if (saveWorkoutEdit(T, now) !== was) changes.push(...done.changes)
    }
  }
  if (problems.length) return { problems }

  const ref = { id: record.id }
  if (moves) {
    swapIn({ ...findWorkout(T, record.id) || record, id: record.id })
    T.workouts = moveWorkout(T.workouts, ref, iso, start, now)
    if (iso !== current.d) changes.push({ what: 'date', before: current.d ?? null, after: iso })
    const time = wallOf(start, zone).t
    if (time !== wasTime) changes.push({ what: 'start', before: wasTime, after: time })
  }
  if (minutes != null) {
    const wasMin = current.end == null ? null : durationMinOf(current)
    const longer = minutes === wasMin ? null : setWorkoutDuration(T.workouts, current.id == null && !moves && !changes.length ? current : ref, minutes, now)
    if (longer) { T.workouts = longer; changes.push({ what: 'duration_min', before: wasMin, after: minutes }) }
  }
  if (!changes.length) return { workout: current, changes }

  // What followed from it, for the reply: the records it gave or took, here and on other days, and
  // the weights the next session starts from.
  const after = new Map(T.workouts.map(w => [keyOf(w), w]))
  for (const w of list(S.workouts)) {
    const next = after.get(keyOf(w))
    if (!next || same([...list(w.prs)].sort(), [...list(next.prs)].sort())) continue
    const names = x => list(x.prs).map(e => nameOf(S, e))
    changes.push({ what: keyOf(w) === keyOf(current) ? 'records' : `records of ${w.d}`, before: names(w), after: names(next) })
  }
  for (const e of [...new Set([...Object.keys(S.exWeights || {}), ...Object.keys(T.exWeights)])]) {
    const a = S.exWeights?.[e]?.w ?? null, b = T.exWeights[e]?.w ?? null
    if (a !== b) changes.push({ what: `${nameOf(S, e)}, kept weight`, before: U.show(a), after: U.show(b) })
  }
  S.workouts = T.workouts
  // Left out when nothing moved: a key the profile never had would be saved as a change of it.
  if (!same(S.exWeights || {}, T.exWeights)) S.exWeights = T.exWeights
  touch(S, now)
  return { workout: findWorkout(S, record.id), changes }
}

// What a device's own save stamps, as appendLoggedWorkout does (lib/log-workout.js).
const touch = (S, now) => { S._ts = Math.max(now, (Number(S._ts) || 0) + 1) }

/**
 * Takes a workout out of the history: the Delete of the app's detail sheet and of the MCP server.
 * The kept weights that came from it go with it (lib/session-edit.js lowerKeptWeights), and a record
 * it held goes to the session that leads now (rebuildPrHistory). `ref` is the workout or its id; a
 * record from before ids is matched by its day and start, as sameWorkout does; a bare id that names two
 * of those is refused.
 *
 * Returns { workout, exWeights }: the record, and the kept weights as they were before for the
 * exercises whose weight went with it, which putWorkoutBack takes. { problems } when there is no
 * such workout.
 */
export function removeWorkout(S, ref, { now = Date.now() } = {}) {
  const id = ref && typeof ref === 'object' ? keyOf(ref) : ref
  const workout = findWorkout(S, id)
  if (!workout) return gone(id)
  const hits = workoutsNamed(S.workouts, id)
  if (id === ref && hits.length > 1) return several(hits)
  const was = { ...(S.exWeights || {}) }
  const before = list(S.workouts)
  // Every copy under that key, as the sync sees one record in them.
  const rest = before.filter(w => !w || keyOf(w) !== keyOf(workout))
  const T = { workouts: rebuildPrHistory(rest, exerciseIds(workout), null, { before, gone: workout, now }), exWeights: { ...was } }
  lowerKeptWeights(T, exerciseIds(workout), workout, null)
  S.workouts = T.workouts
  if (S.exWeights) S.exWeights = T.exWeights
  touch(S, now)
  const exWeights = Object.fromEntries(exerciseIds(workout).filter(e => was[e] && !same(was[e], T.exWeights[e] ?? null)).map(e => [e, clone(was[e])]))
  return { workout: clone(workout), exWeights }
}

/**
 * Puts a removed workout back where it was in the log. Its records come back where they still hold,
 * and a record set meanwhile that it beats goes. `exWeights` are the ones removeWorkout returned;
 * without them, an exercise the workout is a record of gets its best set back. A kept weight that is
 * better by now stays. `unit` is the one the profile was in when it was removed: where that changed
 * since, the numbers follow it as the rest of the history did (sync-merge.js inUnitOf); without it
 * they are taken as they are. Returns { workout }, the one on file when it is there already.
 */
export function putWorkoutBack(S, workout, { exWeights, unit, now = Date.now() } = {}) {
  if (!workout || typeof workout !== 'object' || !Array.isArray(workout.entries)) return { problems: [{ code: 'invalid', field: 'workout', problem: 'not a workout' }] }
  if (unit === 'kg' || unit === 'lb') {
    // The switch the profile is on is the one it was removed under, where the unit is the same.
    const as = { unit, exUnit: S.exUnit, ...(unit === (S.unit === 'lb' ? 'lb' : 'kg') && S.unitSet ? { unitSet: S.unitSet } : {}), workouts: [workout], ...(exWeights ? { exWeights } : {}) }
    const then = inUnitOf(basesInUnit(as), S)
    workout = then.workouts[0]
    exWeights = then.exWeights
  }
  const key = keyOf(workout)
  const there = findWorkout(S, key)
  if (there) return { workout: there }
  const before = list(S.workouts)
  S.workouts = rebuildPrHistory(insertChronological(before, clone(workout)), exerciseIds(workout), null, { before, now })
  const saved = findWorkout(S, key)
  const back = exWeights && typeof exWeights === 'object' ? exWeights : Object.fromEntries(list(saved.prs).map(e => {
    const best = list(saved.entries).filter(x => x?.id === e).map(bestWeightForEntry).reduce((a, b) => (beatsWeight(e, b, a) ? b : a), 0)
    return [e, { w: best, d: saved.d }]
  }))
  for (const [e, kept] of Object.entries(back)) {
    // The same weight goes back to the day it was first kept on.
    if (kept?.w > 0 && (kept.w === S.exWeights?.[e]?.w || beatsWeight(e, kept.w, S.exWeights?.[e]?.w || 0))) S.exWeights = { ...(S.exWeights || {}), [e]: clone(kept) }
  }
  touch(S, now)
  return { workout: saved }
}
