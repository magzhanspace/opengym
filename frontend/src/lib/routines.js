import { todayISO, uid } from './format.js'
import { overrideIds, overrideWithout, pinState, queueOf } from './queue.js'
import { REST, isSimpleSequence, loopAt, saveRotation, sequenceOf, settlePass, stopPass } from './rotation.js'
import { programmeRoutineIds, programmeStatus } from './programmes.js'
import { activeRoutines, isArchived, movedKeys, planByKey } from './routine-archive.js'
import { FOLLOWS, chosenAt } from './sync-merge.js'
import { defaultConfig, isBw, modeOf, MAX_PLANNED_WARMUPS, NOTE_MAX } from './history.js'
import { isAssisted, isBodyweightEq, isCardio } from './exercises.js'
import { sessionsFor } from './progression.js'
import { isWarmupRow } from './workout-model.js'
import { ownExerciseRest } from './supersetFlow.js'
import { warmupModeOf, ownRowsOf, ownRowsFromSession, sameOwnRows } from './warmup-ramp.js'
import { isRungRow } from './warmup-snap.js'

/**
 * Create a deep copy of a routine with a new id and a "(Copy)" suffix.
 * All exercises and their configuration are preserved independently.
 */
export function copyRoutine(routine, suffix = 'Copy') {
  const copy = structuredClone(routine)
  copy.id = uid()
  // A copy of an archived routine is one to use.
  delete copy.archivedAt
  // "Push (Copy)" copied again becomes "Push (Copy 2)", not "Push (Copy) (Copy)".
  const esc = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp('^(.*) \\(' + esc + '(?: (\\d+))?\\)$').exec(routine.name || '')
  copy.name = m ? m[1] + ' (' + suffix + ' ' + ((Number(m[2]) || 1) + 1) + ')' : routine.name + ' (' + suffix + ')'
  return copy
}

/**
 * Plan's "Duplicate" and the MCP server's duplicate_routine: a copy of routine `id` right below it,
 * in place on a store draft, on no weekday. `name` names it, otherwise copyRoutine does with
 * `suffix`, counting on past a copy that is there already. Returns the copy, or null without such a
 * routine.
 */
export function duplicateRoutine(s, id, { name, suffix } = {}) {
  const at = (s.routines || []).findIndex(r => r?.id === id)
  if (at < 0) return null
  let copy = copyRoutine(s.routines[at], suffix)
  while (s.routines.some(r => r?.name === copy.name)) copy = { ...copyRoutine(copy, suffix), id: copy.id }
  if (name) copy.name = name
  s.routines = [...s.routines.slice(0, at + 1), copy, ...s.routines.slice(at + 1)]
  return copy
}

const noRoutine = (s, field, id) => ({ code: 'unknown-routine', field, problem: `There is no routine with id ${JSON.stringify(id ?? null)}.`,
  hint: 'Use one of the candidate ids.', candidates: activeRoutines(s).slice(0, 30).map(r => ({ id: r.id, name: r.name })) })

/** Why routine `id` cannot go to the archive, as a problem, or null when it can. */
export function archiveProblem(s, id, today = todayISO()) {
  const r = (s.routines || []).find(x => x?.id === id)
  if (!r) return noRoutine(s, 'routine_id', id)
  const running = programmeStatus(s, today)?.programme
  if (!running || !programmeRoutineIds(s, running).includes(id)) return null
  return { code: 'in-programme', field: 'routine_id', problem: `"${r.name}" is part of the running programme "${running.name || 'Programme'}", so it cannot be archived now.`,
    hint: 'End the programme first (Plan, Programmes in the app), or take the routine out of it.' }
}

/**
 * Puts a routine in the archive, in place on a store draft. It keeps everything it has, and so do
 * its workouts, but nothing plans it any more: it comes off every weekday, off the dates from
 * `today` on, out of the loop or coach week, and out of the plan a running programme puts back when
 * it ends. A past date keeps what it said, and so does every date of another routine. Answers
 * { problems } or { routine, changed, weekdays: [0..6], dates: [iso], loop, saved } with what
 * changed; `saved` is the plan behind a running programme.
 */
export function archiveRoutine(s, id, { today = todayISO(), now = Date.now() } = {}) {
  const problem = archiveProblem(s, id, today)
  if (problem) return { problems: [problem] }
  const r = s.routines.find(x => x?.id === id)
  const out = { routine: r, changed: false, weekdays: [], dates: [], loop: false, saved: false }
  if (isArchived(r)) return out
  const was = planByKey(s)
  Object.assign(out, offThePlan(s, id, { today, now }), { changed: true })
  r.archivedAt = now
  markFollowing(s, was)
  return out
}

/** Whether anything from `today` on still plans routine `id`: the raw plan, whatever the readers make of it. */
const isPlanned = (s, id, today, may = () => true) =>
  Object.keys(s.week || {}).some(d => [].concat(s.week[d]).includes(id) && may(`week.${d}`))
  || Object.keys(s.dayPlan || {}).some(iso => iso >= today && overrideIds(s.dayPlan[iso]).includes(id) && may(`dayPlan.${iso}`))
  || (inLoop(s, id) && may('queue', 'rotation'))
  || (JSON.stringify(s.programme?.saved ?? null).includes(JSON.stringify(id)) && may('programme'))
const inLoop = (s, id) => [s.rotation?.sequence, s.queue?.ids].some(ids => Array.isArray(ids) && ids.includes(id))

/**
 * Takes a routine off everything that plans it from `today` on: every weekday, the dates, the loop
 * or coach week, and the plan a running programme puts back. The one way out, for the archive, for
 * the way back from it and for a merge. `may(...keys)` limits it to parts of the plan, by their sync
 * keys. Answers { weekdays, dates, loop, saved }.
 */
function offThePlan(s, id, { today, now, may = () => true }) {
  const out = { weekdays: [], dates: [], loop: false, saved: false }
  out.weekdays = offWeekdays(s.week, id, may)
  // A save of the loop sweeps the dates of what its pass no longer holds. That is an edit's rule:
  // here only this routine goes, so the others get theirs back, but for a date already used up.
  const planned = Object.entries(s.dayPlan || {}).filter(([iso, v]) => iso >= today && overrideIds(v).length).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([iso, v]) => [iso, v, overrideIds(v).filter(x => ['done', 'skipped'].includes(pinState(s, x, today)))])
  out.loop = inLoop(s, id) && may('queue', 'rotation') && leaveLoop(s, id, today, now)
  for (const [iso, v, used] of planned) {
    const swept = used.filter(x => !overrideIds(s.dayPlan[iso]).includes(x))
    const left = overrideWithout(v, may(`dayPlan.${iso}`) ? [id, ...swept] : swept)
    if (left === undefined) delete s.dayPlan[iso]; else s.dayPlan[iso] = left
    if (left !== v) out.dates.push(iso)
  }
  const saved = s.programme?.saved
  if (saved && may('programme')) {
    const kept = structuredClone(saved)
    offWeekdays(kept.week, id)
    if (Array.isArray(kept.rotation?.sequence)) kept.rotation = loopWithout(kept.rotation, id)
    out.saved = JSON.stringify(kept) !== JSON.stringify(saved)
    if (out.saved) s.programme = { ...s.programme, saved: kept }
  }
  return out
}

/**
 * Back into the list, where it was. On no day: that is planned again by hand, so what an app without
 * the archive left planning it goes first. A past date keeps what it said. Answers { problems } or
 * { routine, changed, weekdays, dates, loop, saved }, as archiveRoutine does.
 */
export function unarchiveRoutine(s, id, { today = todayISO(), now = Date.now() } = {}) {
  const r = (s.routines || []).find(x => x?.id === id)
  if (!r) return { problems: [noRoutine(s, 'routine_id', id)] }
  const out = { routine: r, changed: r.archivedAt !== undefined, weekdays: [], dates: [], loop: false, saved: false }
  const hidden = isArchived(r)
  delete r.archivedAt
  if (!hidden || !isPlanned(s, id, today)) return out
  const was = planByKey(s)
  Object.assign(out, offThePlan(s, id, { today, now }))
  markFollowing(s, was)
  return out
}

/**
 * Brings a copy's plan in line with its archive, the way archiving does it: after a merge
 * (sync-merge.js), and for a copy from an app that does not know the archive (store/useStore.js).
 * One device archived a routine while another planned it, so the plan still names it: off it comes.
 * `back` is the merge's own list of routines that came back from the archive on one of the copies
 * (sync-merge.js cameBack): each loses what the other copy had it planned on before that.
 *
 * The same copy gives the same result on every device: the loop's clock is the plan's own stamps,
 * not this device's. What changed is stamped one past what it replaces, so it wins over the copy
 * still naming the routine, loses to any later change, and a second merge finds nothing to do.
 * Returns the sync keys it changed. Mutates `s`.
 */
export function settleArchive(s, { today = todayISO(), back = [] } = {}) {
  const stamps = s?.edited && typeof s.edited === 'object' ? s.edited : {}
  const at = k => Number(stamps[k]) || 0
  const jobs = (Array.isArray(s?.routines) ? s.routines : []).flatMap(r => {
    if (!r) return []
    if (isArchived(r)) return isPlanned(s, r.id, today) ? [{ r, since: r.archivedAt }] : []
    const { since, may } = back.find(x => x.id === r.id) || {}
    return may && isPlanned(s, r.id, today, may) ? [{ r, since, may }] : []
  }).sort((a, b) => a.since - b.since || (a.r.id < b.r.id ? -1 : 1))
  if (!jobs.length) return []
  const was = planByKey(s)
  // The plan as it was given, then one after the other out of it.
  const flags = jobs.map(({ r }) => r.archivedAt)
  for (const { r, may } of jobs) if (!may) r.archivedAt = undefined
  const clock = since => Math.max(since, at('queue'), at('rotation'))
  settlePass(s, today, clock(jobs[0].since))
  jobs.forEach(({ r, since, may }, i) => {
    offThePlan(s, r.id, { today, now: clock(since), may })
    if (!may) r.archivedAt = flags[i]
  })
  return stampSettled(s, movedKeys(was, planByKey(s)))
}

/**
 * Stamps what a merge settled by itself: one past the change it follows from, and marked as following
 * from it (FOLLOWS), so a choice only a third copy holds is not taken for an older one. Returns `keys`.
 */
export function stampSettled(s, keys) {
  if (!keys.length) return keys
  const marks = keys.map(k => [k, [chosenAt(s, k) || 0, FOLLOWS, (Number(s.edited?.[k]) || 0) + 1]])
  s.edited = { ...s.edited, ...Object.fromEntries(marks.map(([k, m]) => [k, m[2]])) }
  s.undone = { ...s.undone, ...Object.fromEntries(marks) }
  return keys
}

// What the archive took out of the plan follows from the archive, not from a choice of its own: a
// day another device planned before it, unseen here, is the later word on that day, and only the
// routine comes off it (settleArchive). The marker is an Undo's (sync-merge.js "Undo", FOLLOWS), open
// at the end; the save stamps it (stampEdits), unless something else changed the same key in it.
function markFollowing(s, was) {
  const undone = { ...s.undone }, is = planByKey(s)
  for (const k of movedKeys(was, is)) {
    const m = undone[k], more = Array.isArray(m) && m.length === 4 && m[3] === was[k]
    undone[k] = more ? [m[0], FOLLOWS, m[2], is[k]] : [chosenAt(s, k) || 0, FOLLOWS, was[k], is[k]]
  }
  if (Object.keys(undone).length) s.undone = undone
}

function offWeekdays(week, id, may = () => true) {
  const days = Object.keys(week || {}).filter(d => [].concat(week[d]).includes(id) && may(`week.${d}`))
  for (const d of days) {
    const left = [].concat(week[d]).filter(x => x !== id)
    if (left.length) week[d] = left; else delete week[d]
  }
  return days.map(Number)
}

// A loop with nothing left to train is an empty one, its rest days too.
const without = (seq, id) => { const left = seq.filter(x => x !== id); return left.some(x => x !== REST) ? left : [] }

// A saved loop without a routine, at the segment it was at, or the next one when that is gone
// whole (rotation.js: `at` counts the sequence). One left with neither rest nor repeat is a single
// pass and has no `at`: it begins with the session that was next.
function loopWithout(rotation, id) {
  const seq = rotation.sequence, left = without(seq, id)
  if (!left.length || !Number.isInteger(rotation.at) || isSimpleSequence(seq)) return { ...rotation, sequence: left }
  let at = (rotation.at - seq.slice(0, rotation.at).filter(x => x === id).length) % left.length
  while (left[at] === REST) at = (at + 1) % left.length
  if (!isSimpleSequence(left)) return { ...rotation, sequence: left, at }
  const { at: _at, ...simple } = rotation
  return { ...simple, sequence: [...left.slice(at), ...left.slice(0, at)] }
}

// Out of the loop as Plan's editor takes it out (saveRotation: the round goes on), out of a saved
// loop that is not running, and out of a coach's week.
function leaveLoop(s, id, today, now) {
  const q = queueOf(s)
  const seq = Array.isArray(s.rotation?.sequence) ? s.rotation.sequence : []
  const inPass = !!q?.ids.includes(id)
  if (!seq.includes(id) && !inPass) return false
  if (q && s.rotation && q.rotationId === s.rotation.id) {
    const full = sequenceOf(s)
    const looped = full.length > 0 && !isSimpleSequence(full)
    const next = loopWithout(looped ? { ...s.rotation, sequence: full, at: loopAt(s) ?? 0 } : { ...s.rotation, sequence: q.ids }, id)
    if (next.sequence.length) {
      if (looped) s.rotation = next
      saveRotation(s, next.sequence, q.label || s.rotation.label || '', today, now)
      return true
    }
    stopPass(s, today)
    s.rotation = { ...s.rotation, sequence: [] }
    s.scheduleMode = 'rotation'
    return true
  }
  if (seq.includes(id)) s.rotation = loopWithout(s.rotation, id)
  if (inPass) {
    const ids = s.queue.ids.filter(x => x !== id)
    s.queue = ids.length ? { ...s.queue, ids } : null
  }
  return true
}

/**
 * The order of the list, in place on a store draft: the routines named first, as named, the others
 * after them in the order they had. The order syncs as a choice of its own (sync-merge.js ORDER_KEY).
 * Answers { problems } or { before, after } as lists of ids.
 */
export function reorderRoutines(s, ids) {
  const named = [...new Set(Array.isArray(ids) ? ids : [])]
  const all = (s.routines || []).filter(Boolean)
  if (!named.length) return { problems: [{ code: 'no-routines', field: 'routine_ids', problem: 'No routine is named.', hint: 'Name the ones to put first, in order.' }] }
  const problems = named.map((id, i) => (all.some(r => r.id === id) ? null : noRoutine(s, `routine_ids[${i}]`, id))).filter(Boolean)
  if (problems.length) return { problems }
  const before = all.map(r => r.id)
  const next = [...named.map(id => all.find(r => r.id === id)), ...all.filter(r => !named.includes(r.id))]
  const after = next.map(r => r.id)
  if (!same(before, after)) s.routines = next
  return { before, after }
}

/**
 * Delete a routine and every pointer to it, in place on a store draft. A weekday holds a list of
 * routine ids, so the deleted one is pulled from each day and the key dropped when it empties
 * (never store []); a day that never named it is left exactly as it was. A per-date reschedule
 * (dayPlan) naming it goes too: left behind, the day still counts as overridden and wears a
 * "rescheduled" badge for good with no way to clear it. A date that holds other routines too keeps
 * those.
 *
 * Plan's swipe, RoutineEdit's button and the Coach's remove-routine all delete through here, so
 * the next thing that learns to point at a routine is cleaned up in one place, not three.
 * Returns the dates it was dropped from ({ iso: id }), which the Coach records so a revert can put
 * them back.
 */
export function deleteRoutine(s, id) {
  s.routines = s.routines.filter(r => r.id !== id)
  Object.keys(s.week || {}).forEach(d => {
    const ids = [].concat(s.week[d])
    if (!ids.includes(id)) return
    const next = ids.filter(rid => rid !== id)
    if (next.length) s.week[d] = next; else delete s.week[d]
  })
  const dropped = {}
  Object.keys(s.dayPlan || {}).forEach(iso => {
    if (!overrideIds(s.dayPlan[iso]).includes(id)) return
    dropped[iso] = id
    const left = overrideWithout(s.dayPlan[iso], [id])
    if (left === undefined) delete s.dayPlan[iso]; else s.dayPlan[iso] = left
  })
  return dropped
}

/**
 * Everything deleteRoutine is about to take away, so an Undo can put the routine back where it
 * was (Plan's swipe and minus, v1.3.11): the routine itself and its place in the list, its place
 * on each weekday that holds it, the reschedules that name it (a date with several routines whole,
 * so it can go back in its place), and its places in the saved loop
 * and the live queue. deleteRoutine leaves the last two alone (an id that no longer resolves is
 * skipped where they are read), but a save in between may have dropped it, so they are kept too.
 * Null when there is no such routine.
 */
export function routineSnapshot(S, id) {
  const index = (S.routines || []).findIndex(r => r.id === id)
  if (index < 0) return null
  const week = {}
  Object.keys(S.week || {}).forEach(d => {
    const at = [].concat(S.week[d]).indexOf(id)
    if (at >= 0) week[d] = at
  })
  const dayPlan = {}
  Object.keys(S.dayPlan || {}).forEach(iso => { if (overrideIds(S.dayPlan[iso]).includes(id)) dayPlan[iso] = clone(S.dayPlan[iso]) })
  const seqAt = Array.isArray(S.rotation?.sequence) ? S.rotation.sequence.indexOf(id) : -1
  const queueAt = Array.isArray(S.queue?.ids) ? S.queue.ids.indexOf(id) : -1
  return { routine: structuredClone(S.routines[index]), index, week, dayPlan, seqAt, queueAt }
}

const clone = v => (Array.isArray(v) ? v.slice() : v)
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const putBack = (list, at, id) => {
  if (list.includes(id)) return list
  const next = list.slice()
  next.splice(Math.min(at, next.length), 0, id)
  return next
}

/**
 * Undo for deleteRoutine, in place on a store draft, from a routineSnapshot taken just before it.
 * Each pointer goes back to its old position, or to the end of a list that has since got
 * shorter; a reschedule only where that date still is what the removal left. False, and nothing
 * changed, when a routine with that id exists again (another device put it back first).
 */
export function restoreRoutine(s, snap) {
  if (!snap?.routine || !Array.isArray(s.routines)) return false
  const id = snap.routine.id
  if (s.routines.some(r => r.id === id)) return false
  s.routines.splice(Math.min(snap.index, s.routines.length), 0, structuredClone(snap.routine))
  if (Object.keys(snap.week).length) s.week = s.week || {}
  Object.entries(snap.week).forEach(([d, at]) => {
    s.week[d] = putBack(s.week[d] == null ? [] : [].concat(s.week[d]), at, id)
  })
  if (Object.keys(snap.dayPlan).length) s.dayPlan = s.dayPlan || {}
  Object.entries(snap.dayPlan).forEach(([iso, was]) => {
    const cur = s.dayPlan[iso]
    // Another routine of that date deleted since stays out: only what is there now, and this one.
    const back = overrideIds(was).filter(x => x === id || s.routines.some(r => r.id === x))
    const left = back.filter(x => x !== id)
    if (cur == null || (left.length && same(overrideIds(cur), left))) s.dayPlan[iso] = Array.isArray(was) ? back : back[0]
  })
  if (snap.seqAt >= 0 && Array.isArray(s.rotation?.sequence)) {
    s.rotation = { ...s.rotation, sequence: putBack(s.rotation.sequence, snap.seqAt, id) }
  }
  if (snap.queueAt >= 0 && Array.isArray(s.queue?.ids)) s.queue = { ...s.queue, ids: putBack(s.queue.ids, snap.queueAt, id) }
  return true
}

/**
 * A routine slot with another exercise in it (#110): the machine you planned around is gone, or
 * a variation takes over the lift for a block. The slot keeps its place and what was set up for
 * it — sets, reps, weight, rest, warm-ups, the progression rule, the note, its superset — and only
 * the exercise changes. The old way (remove, add, configure again) lost all of that.
 *
 * Some things cannot come along. A cardio slot is minutes at a speed and a lifting slot is sets
 * of reps at a load, so between the two only the note, the rest and the superset carry over and
 * the rest starts from the new exercise's defaults. A load means something else once the new
 * exercise is bodyweight where the old one was not, or the other way round: 60 kg on a bench is
 * not 60 kg added to a push-up. The same goes for an assistance machine, where the number is
 * help rather than load: 40 kg off a pull-up is not 40 kg on a pulldown. There the weight goes
 * back to 0. The bodyweight, assisted and per-side flags describe the movement, not the
 * prescription, so they are dropped and the new exercise follows its own, the way the Coach's
 * swap does (lib/coach.js): a split squat's "per side" would split a back squat's reps into L/R.
 *
 * What is not carried is history. Progress belongs to a routine and an exercise together (#216),
 * so the new exercise starts on its own line — its own sessions in this routine, and until there
 * are any, the slot's numbers — and the old exercise keeps its sessions, ready if it comes back.
 * That is also why the old exercise's weight gives way to the new one's own wherever the new one
 * has been logged (`S`, and the routine `rid` the slot is in): the next session reads a slot
 * weight that differs from the one its last session was planned at as a deliberate edit, and
 * opens there (#275, nextPrescription). An 80 kg barbell bench carried onto dumbbells trained at
 * 30 would open the dumbbells at 80 — and only when the two rep schemes differed, because a
 * plan whose sets and reps match just carries on. With the new exercise's own planned weight in
 * the slot, its history decides either way. One never logged keeps the slot's weight, since
 * there is nothing better to start from.
 *
 * Picking the exercise that is already in the slot replaces nothing, and changes nothing.
 */
// The slot's planned substitutes stay with the slot (lib/routine-backups.js), less the exercise
// that now fills it: a backup of itself means nothing.
function dropSelfBackup(out) {
  if (!Array.isArray(out.subs)) { delete out.subCfg; return out }
  const subs = out.subs.filter(x => x !== out.id)
  if (subs.length) out.subs = subs
  else delete out.subs
  // A backup's own plan (#978) goes with it: none for the exercise now in the slot.
  if (out.subCfg && typeof out.subCfg === 'object') {
    const left = Object.fromEntries(Object.entries(out.subCfg).filter(([k]) => subs.includes(k)))
    if (Object.keys(left).length) out.subCfg = left
    else delete out.subCfg
  } else delete out.subCfg
  return out
}

export function replaceSlotExercise(slot, id, S, rid) {
  const old = slot || {}
  if (old.id === id) return { ...old }
  if ((modeOf(old) === 'cardio') !== isCardio(id)) {
    const kept = ['sg', 'note', 'restSec', 'restOff', 'subs', 'subCfg'].filter(key => old[key] != null)
    // With the profile: a walk swapped in opens at a round 3 mph where speeds read in mph (lib/cardio-kind.js).
    return dropSelfBackup({ id, ...defaultConfig(id, undefined, S), ...Object.fromEntries(kept.map(key => [key, old[key]])) })
  }
  const { id: _replaced, bodyweight: _flag, assisted: _assisted, side: _side, ...carried } = old
  const out = dropSelfBackup({ id, ...carried })
  if (isCardio(id)) return out
  if (isBw(old) !== isBodyweightEq(id)) {
    out.weight = 0
    // A rep ceiling belongs to bodyweight work: it adds sets where there is no load to add.
    delete out.repsMax
  }
  if (isAssisted(old) !== isAssisted(id)) out.weight = 0
  // The session the next prescription will read for this slot (nextPrescription), so the weight
  // put here is the one that session was planned at: the restart rule then sees no edit and
  // holds at what was lifted, or the plan carries on from it. A session saved before plans were
  // stamped has no planned weight, and what was lifted in it is the nearest thing.
  const mode = modeOf(out)
  const last = S ? sessionsFor(S, id, out, rid).filter(s => s.mode === mode).at(-1) : null
  if (last) out.weight = last.planned?.weight ?? last.weight ?? 0
  return out
}

/**
 * Where a running session's exercise sits in the routine it was built from, as an index into
 * `routine.ex`, or -1 when it does not sit anywhere: a freestyle exercise, one added from
 * another routine, one swapped for something the routine never had.
 *
 * A session entry keeps the routine it came from (`rid`), and a combined day can hold the same
 * exercise twice, so the match is by position among the twins: the second bench press of that
 * routine in the session is the routine's second bench press.
 */
export function routineSlotIndex(routine, entries, idx) {
  const entry = entries?.[idx]
  if (!entry || !routine || !Array.isArray(routine.ex) || entry.rid !== routine.id) return -1
  const twinsBefore = entries.slice(0, idx).filter(e => e && e.rid === routine.id && e.id === entry.id).length
  let seen = 0
  for (let i = 0; i < routine.ex.length; i++) {
    if (routine.ex[i]?.id === entry.id && seen++ === twinsBefore) return i
  }
  return -1
}

// What the exercise config sheet writes into a routine slot that a session can also change: the
// warm-ups added or removed on the exercise, and the rest and the note its settings sheet edits.
// A key that does not apply to the exercise is left out, so it can never overwrite the slot's own:
// a cardio interval has no warm-ups, and rest-pause builds its own warm-up row (ExConfig hides
// the stepper for both).
// A rest reads as one number: its own seconds, 0 for the default, and -1 for "No timer" (restOff).
const restOf = x => { const own = ownExerciseRest(x); return own === 0 ? -1 : own || 0 }

function setupOf(entry, slot, floor) {
  const target = entry.target || {}
  const out = {
    restSec: restOf(target),
    note: String(target.note || '').trim().slice(0, NOTE_MAX),
  }
  if (modeOf({ ...target, id: entry.id }) !== 'cardio' && target.intensifier?.type !== 'restpause') {
    // A slot that chose its warm-ups, or a session whose warm-ups were generated (lib/warmup-ramp.js),
    // keeps them as a block of rows; only the older ramp-set slots count them.
    const rows = ownWarmupsChange(slot, entry, floor)
    if (rows !== undefined) { if (rows) out.warmupRows = rows }
    else out.warmupSets = Math.min(MAX_PLANNED_WARMUPS, (entry.sets || []).filter(isWarmupRow).length)
  }
  return out
}

/**
 * The block of your own a session's warm-ups would save into its slot (#525), or null when there
 * is nothing new to keep, or undefined for an older ramp-set slot (those keep their count). Only
 * warm-ups you touched count as yours: a generated block left alone is the generator's, and
 * saving it would freeze today's rounding. `force` keeps them anyway ("Keep these warm-ups").
 */
export function ownWarmupsChange(slot, entry, floor = 0, { force = false } = {}) {
  const warm = (entry?.sets || []).filter(isWarmupRow)
  const chose = warmupModeOf(slot)
  if (!force && !chose && !warm.some(isRungRow)) return undefined
  const saved = chose === 'own' ? ownRowsOf(slot) : []
  const touched = warm.some(r => r.edited === true) || (chose === 'own' && warm.length !== saved.length)
  if (!force && !touched) return null
  const own = ownRowsFromSession(entry?.sets || [], floor)
  if (!own) return null
  if (chose === 'own' && sameOwnRows(saved, own)) return null
  return own
}

/**
 * What a running session's exercise would change in its routine, or null when there is nothing
 * to change: the exercise has no routine slot, or the slot already says what the session did.
 * `changes` are `{ key, from, to }` for `warmupSets`, `restSec` and `note`.
 *
 * Warm-ups added in a session used to last that session only, and so did anything edited on the
 * exercise's settings sheet from inside it (Progression settings opens the same sheet the routine
 * editor does). Sets, reps and weight are not offered: the progression engine moves those every
 * session, and the routine is the plan it reads them against.
 */
export function routineChangesFromEntry(routine, entries, idx, floor = 0) {
  const at = routineSlotIndex(routine, entries, idx)
  if (at < 0) return null
  const slot = routine.ex[at]
  const now = setupOf(entries[idx], slot, floor)
  const changes = []
  if (now.warmupRows) changes.push({ key: 'warmupRows', from: warmupModeOf(slot) === 'own' ? ownRowsOf(slot) : null, to: now.warmupRows })
  for (const key of ['warmupSets', 'restSec', 'note']) {
    if (now[key] === undefined) continue
    const from = key === 'note' ? String(slot.note || '').trim() : key === 'restSec' ? restOf(slot) : Math.max(0, Math.round(Number(slot[key])) || 0)
    if (from !== now[key]) changes.push({ key, from, to: now[key] })
  }
  return changes.length ? { at, changes } : null
}

/**
 * Write those changes into the routine, in place on a store draft, the way the config sheet
 * does: a key is only stored when it has a value, so "no warm-ups" removes it instead of leaving
 * a 0 that no plan file ever had. Returns the changes it applied, or null.
 */
export function updateRoutineFromEntry(routine, entries, idx, floor = 0) {
  const found = routineChangesFromEntry(routine, entries, idx, floor)
  if (!found) return null
  const slot = routine.ex[found.at]
  for (const { key, to } of found.changes) {
    // A block of your own replaces whatever the slot warmed up with before.
    if (key === 'warmupRows') { keepOwnWarmups(slot, to); continue }
    // "No timer" is stored as restOff, never as a negative rest an older app would misread.
    if (key === 'restSec') delete slot.restOff
    if (key === 'restSec' && to < 0) { delete slot.restSec; slot.restOff = true }
    else if (to) slot[key] = to
    else delete slot[key]
  }
  return found.changes
}

/** The slot warms up with `rows` from now on: its own block, the older count gone. */
export function keepOwnWarmups(slot, rows) {
  slot.warmup = 'own'
  slot.warmupRows = rows
  delete slot.warmupSets
}
