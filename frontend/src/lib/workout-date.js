// Moving a workout that is already in history to another date or start time.
//
// Nothing about what was lifted changes here: the sets, the volume and the notes are the
// record. What changes is when it happened — which means the history has to be re-filed in
// date order, the session has to keep the length it had, and the PR badges have to be
// re-derived, because "this was a personal record" is a claim about what came before it.
//
// Kept pure and separate from backfill.js (which is about logging a session that never
// existed) so the date arithmetic and the badge surgery are testable without the UI.
import { insertChronological, backfillStart } from './backfill.js'
import { bestWeightForEntry } from './history.js'
import { beatsWeight } from './exercises.js'
import { entryAs, entryReading } from './dumbbells.js'
import { stampWorkout } from './sync-merge.js'

// Before ids existed a workout was keyed for sync by its day and start time
// (`workoutKey` in sync-merge.js). That is exactly what this edit changes, so moving such a
// record would give it a new key and the other device's untouched copy would come back from
// the merge as a second workout. Freezing the old key as the id keeps both sides agreeing on
// which record this is, and the union-by-id then lets the newer copy win.
export const legacySyncKey = w => `${w?.d}|${w?.start}`

// `<input type="time">` wants the wall-clock start in the browser's zone — the same zone
// backfillStart() writes it in, so this round-trips.
export const startTimeOf = w => {
  const d = new Date(w?.start || 0)
  const pad = n => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// Which workout an edit is about. Ids are the identity everywhere else, but a legacy record
// has none and `x.id === undefined` would happily match the wrong one, so it is compared by the
// key the sync gives it (`workoutKey` in sync-merge.js). That is also what a move or an edit
// freezes as its id — so a sheet still holding the copy from before that (the detail sheet, when
// a sync brings the frozen record in while it is open) still finds its workout.
export const syncKeyOf = w => (w?.id != null ? w.id : legacySyncKey(w))
export const sameWorkout = (a, b) => syncKeyOf(a) === syncKeyOf(b)

// The workout as it is after the move: same session, new position in time. The duration is
// carried rather than recomputed, so a session that ran 47 minutes still ran 47 minutes.
// `time` is the wall clock ('HH:MM') here, or the moment itself (a number) from a caller whose own
// clock is not the person's: the MCP server runs in UTC (lib/workout-patch.js).
export function retimeWorkout(w, iso, time) {
  const duration = Math.max(0, (w.end ?? w.start) - w.start || 0)
  const start = typeof time === 'number' ? time : backfillStart(iso, time)
  const moved = { ...w, d: iso, start, end: start + duration }
  if (w.id == null) moved.id = legacySyncKey(w)
  return moved
}

// `prs` is written once, at finish, against the all-time best (bestWeightFor) — which reads as
// chronological only because history normally grows forwards. Once a session moves, a badge it
// was given may no longer be true.
//
// The rule is deliberately asymmetric: a move can take a badge away from any session whose
// claim the new order breaks, but only the session that moved can gain one. Imported and
// backfilled history is filed with `prs: []` for every session on purpose, so awarding badges
// by pure chronology would make a year of imported workouts sprout trophies the user never
// earned the first time one date was nudged. Revoking a claim the order has falsified is a
// correction; handing out new ones is an invention.
//
// A session deleted, put back, or with its sets corrected is judged against the history `before`
// that (the list as it was). Nothing but the change is corrected then: a badge goes only from a
// session that led and no longer does, so what a delete did, putting the session back undoes
// exactly. And there is one badge to hand on: a `gone` session (deleted, or as it was before its
// correction) that held it stood in front of somebody. Taking a typed 200 away makes the 100 after
// it the record it always was. Imported history holds no badge, so it still gets none. The corrected
// session itself (`moved`) earns one only by the correction: at an exercise it did not lead at
// before, or with a better best set than it had.
//
// With `now`, a session whose badges changed is stamped as edited then (stampWorkout), or a device
// with an older copy and a newer change of its own would bring its old badges back in a merge.
//
// Loads are held against each other the way finishing a workout does (finish-workout.js isWeightPr):
// what came before is read in what this session's weight means, on its bar or machine.
//
// Only `exerciseIds` are reconsidered — every other badge in history is left exactly as it was.
export function rebuildPrHistory(workouts, exerciseIds, moved = null, { before = null, gone = null, now = null } = {}) {
  const ids = new Set(exerciseIds || [])
  if (!ids.size) return workouts
  const led = before ? leadersOf(before, ids) : null
  const freed = new Set(gone?.prs || [])
  const earns = x => !led || !gone || !led.get(gone)?.has(x.id) ||
    !(gone.entries || []).some(e => e.id === x.id && !beatsWeight(x.id, bestWeightForEntry(x), bestWeightForEntry(entryAs(e, entryReading(x)))))
  const leadsAll = runningBest()
  return workouts.map(w => {
    const had = w.prs || []
    const kept = []
    let trains = false
    for (const e of w.entries || []) {
      if (!ids.has(e.id)) continue
      trains = true
      // Leads everything dated before it. The running best grows whether or not a badge is
      // written, so a session that cannot gain one still raises the bar for the next. "Leads"
      // is the finish sheet's own test (beatsWeight): on an assistance machine the record is the
      // least help, so there a lighter load leads (issue #232).
      const leads = leadsAll(e)
      const was = led?.get(w)
      if (leads && ((w === moved && earns(e)) || had.includes(e.id) || (was && freed.has(e.id) && !was.has(e.id)))) kept.push(e.id)
      else if (!leads && was && !was.has(e.id) && had.includes(e.id)) kept.push(e.id)
    }
    if (!trains) return w
    const prs = [...new Set([...had.filter(id => !ids.has(id) || kept.includes(id)), ...kept])]
    // The same badges in another order are the same badges: the record is not written again for that.
    if (prs.length === had.length && prs.every(id => had.includes(id))) return w
    return now != null && w.id != null ? stampWorkout({ ...w, prs }, now) : { ...w, prs }
  })
}

// Asks entry after entry, in order, whether each one's load beats every one asked before it. One best
// is kept per reading (dumbbells.js entryReading): nearly always a single one per exercise.
function runningBest() {
  const seen = new Map()
  return e => {
    let ex = seen.get(e.id)
    if (!ex) seen.set(e.id, ex = { entries: [], bests: new Map() })
    const reading = entryReading(e), key = reading.as + '|' + reading.base
    const better = (r, best, x) => { const w = bestWeightForEntry(entryAs(x, r)); return beatsWeight(e.id, w, best) ? w : best }
    if (!ex.bests.has(key)) ex.bests.set(key, { reading, best: ex.entries.reduce((b, x) => better(reading, b, x), 0) })
    const leads = beatsWeight(e.id, bestWeightForEntry(e), ex.bests.get(key).best)
    ex.entries.push(e)
    for (const b of ex.bests.values()) b.best = better(b.reading, b.best, e)
    return leads
  }
}

// Which sessions lead at which of `ids`, by the rule above: session → the exercises it leads at.
function leadersOf(workouts, ids) {
  const leadsAll = runningBest()
  return new Map(workouts.map(w => {
    const leads = new Set()
    for (const e of w.entries || []) {
      if (ids.has(e.id) && leadsAll(e)) leads.add(e.id)
    }
    return [w, leads]
  }))
}

// The history after a workout has been moved: the old copy is gone, the moved one sits where
// its new date and start time put it, and every exercise it touches has its badges rebuilt.
// Returns the new array, or `null` when there is nothing to move. The caller stores it.
//
// The moved workout carries the time of the move (stampWorkout): a conflict with a copy that
// still holds it where it was keeps the version edited last, not whichever copy is newer as a
// whole — a phone that logged a weigh-in since would otherwise put it back.
export function moveWorkout(workouts, ref, iso, time, now = Date.now()) {
  const list = Array.isArray(workouts) ? workouts : []
  const current = list.find(w => sameWorkout(w, ref))
  if (!current) return null
  const moved = stampWorkout(retimeWorkout(current, iso, time), now)
  const filed = insertChronological(list.filter(w => w !== current), moved)
  return rebuildPrHistory(filed, (current.entries || []).map(e => e.id), moved)
}

// The longest a session can be said to have run: a day. Past that it is a typo (99999 read as
// 1666 hours), and a session ending weeks from now throws off every stat that sums time.
export const MAX_DURATION_MIN = 24 * 60

// Whether a session started on `iso` at `time` and running `minutes` would still be going on at
// `now`. Today's date with a later time passed the date check and filed the workout hours ahead.
export const endsInFuture = (iso, time, minutes, now = Date.now()) =>
  backfillStart(iso, time) + Math.max(0, Number(minutes) || 0) * 60000 > now

// How long a saved session ran, in whole minutes — what the duration row starts from. At least a
// minute, the way a logged past session is at least one (backfillEnd).
export const durationMinOf = w => Math.max(1, Math.round(Math.max(0, (w?.end ?? w?.start ?? 0) - (w?.start ?? 0)) / 60000))

// The history after a session's length is corrected — the workout nobody ended until they got
// home, and that now reads three hours. The start stays where it was and the end follows it;
// nothing else changes, since neither the order of history nor any badge depends on the length.
// Stamped like every edit of a saved workout (stampWorkout), for a conflict to keep it. Returns
// the new array, or `null` when the workout is not there or already runs that long.
export function setWorkoutDuration(workouts, ref, minutes, now = Date.now()) {
  const list = Array.isArray(workouts) ? workouts : []
  const current = list.find(w => sameWorkout(w, ref))
  const min = Math.min(MAX_DURATION_MIN, Math.max(1, Math.round(Number(minutes) || 0)))
  if (!current || !Number.isFinite(current.start) || (current.end != null && min === durationMinOf(current))) return null
  // A record from before ids is keyed by its day and start, and neither moves here.
  const edited = stampWorkout({ ...current, end: current.start + min * 60000 }, now)
  return list.map(w => (w === current ? edited : w))
}
