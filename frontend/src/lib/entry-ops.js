// The changes a described edit makes to the exercises and sets of a workout: "the third set was
// 57.5", "that was the seated machine, not the standing one", "take the last set out". One list of
// operations for a workout that is over (lib/workout-patch.js) and for the one running on the phone,
// so the MCP server and the app cannot come to different results.
//
// What an operation names, it names by id (lib/session-ids.js), never by place. What it writes is
// what the workout screen's own controls write: sides go through setSideField, a set turned into a
// warm-up through makeWarmupAt, a swap in a running session through swapActiveExercise.
//
// All or nothing. Every operation is tried on a copy and every problem is reported at once; the
// session is only written when there is none.
import { resolveExercise, LOG_LIMITS } from './log-workout.js'
import { EXIDX, isCardio, isCustomEx, isDistanceEx } from './exercises.js'
import {
  EFFORT, NOTE_MAX, modeOf, isPerSide, repStep, bestWeightForEntry, cleanupSg, supersetUnits, unitOf as superUnitOf,
  copyRowAt, copySpanAt, setSpanAt, makeWarmupAt, makeWorkAt, canBeWarmup, insertWarmupRow, pickedExerciseConfig, freestyleConfig, barFloor,
} from './history.js'
import {
  modeForSet, modeForEntry, isSideSet, isWarmupRow, makeSideSet, setSideField, clustersOf, markWarmupEdited, syncSideAggregate,
  hasCompletedWork, WEIGHT_ORIGIN_MANUAL,
} from './workout-model.js'
import { withMeaning, dbLoadOf, isBellEx } from './dumbbells.js'
import { loadTypesFor } from './load-type.js'
import { isGymSplit, brandAt } from './gym-split.js'
import { exerciseMuscleSnapshot } from './muscles.js'
import { fromSpeed, toSpeed, speedUnitOf } from './speed.js'
import { settleSpeed } from './distance.js'
import { clampIncline, inclineFits } from './incline.js'
import { swapActiveExercise } from './active-exercise-swap.js'
import { buildSessionEntry, builtOutOfProgression, plannedConfigOf } from './session-start.js'
import { backupSlotConfig } from './routine-backups.js'
import { joinSessionNoProg } from './session-noprog.js'
import { defaultIncrement } from './progression.js'
import { ensureIds, findEntry } from './session-ids.js'
import { givenWeight } from './units.js'

const LB_TO_KG = 0.45359237
export const ENTRY_OPS = ['set_update', 'set_add', 'set_remove', 'set_move', 'exercise_replace', 'exercise_add', 'exercise_remove', 'exercise_move', 'exercise_update']
const SET_FIELDS = ['weight', 'reps', 'seconds', 'metres', 'minutes', 'speed', 'incline', 'done', 'type', 'rir', 'rpe']
// What a set of each mode is made of, besides done and type.
const MODE_FIELDS = {
  reps: ['weight', 'reps', 'rir', 'rpe'],
  time: ['weight', 'seconds'],
  distance: ['weight', 'metres'],
  cardio: ['minutes', 'speed', 'incline', 'rpe'],
}
const MODE_SAYS = { reps: 'weight and reps', time: 'seconds and weight', distance: 'metres and weight', cardio: 'minutes, speed and incline' }

const clone = v => JSON.parse(JSON.stringify(v))
const list = v => (Array.isArray(v) ? v : [])
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const profileUnit = S => (S?.unit === 'lb' ? 'lb' : 'kg')
const exerciseOf = (S, id) => list(S?.customEx).find(c => c?.id === id) || EXIDX[id] || null
const nameOf = (S, id) => exerciseOf(S, id)?.n || String(id)
const isCardioEx = (S, id) => isCardio(id) || exerciseOf(S, id)?.bp === 'cardio'

/** Weights between the unit an edit is written in and the profile's, to the tenth log_workout keeps;
 *  `store` with the exercise keeps one pinned to the other unit exact (units.js givenWeight). */
export function weightUnits(S, unit) {
  const own = profileUnit(S)
  const from = unit === 'lb' || unit === 'kg' ? unit : own
  const turn = (w, a, b) => (a === b ? w : Math.round((a === 'lb' ? w * LB_TO_KG : w / LB_TO_KG) * 10) / 10)
  return { unit: from, store: (w, exId) => givenWeight(S, exId, w, from), show: w => (w == null ? null : turn(Number(w) || 0, own, from)), kg: w => (from === 'lb' ? w * LB_TO_KG : w) }
}

/** The mode one row was logged in; the exercise's own for an entry without rows. */
const rowMode = (entry, row) => modeForSet(row, entry.target || {})
const entryMode = (S, entry) => modeForEntry(entry) || (list(entry.sets).length ? rowMode(entry, entry.sets[0]) : modeOf({ ...(entry.target || {}), id: entry.id }))

// "set 2" and "warm-up 1", the way the workout screen numbers them (a hold's two sides are one set).
function setName(entry, sid) {
  let work = 0, warm = 0
  const rows = list(entry.sets)
  for (let i = 0; i < rows.length; i++) {
    const second = setSpanAt(rows, i)[0] !== i
    if (!second) { if (isWarmupRow(rows[i])) warm++; else work++ }
    if (rows[i].sid === sid) return (isWarmupRow(rows[i]) ? `warm-up ${warm}` : `set ${work}`) + (rows[i].side ? ` ${rows[i].side}` : '')
  }
  return 'set'
}

/** One set in the words of an operation: the fields its mode has, weights and speeds in the edit's units. */
export function readSet(S, entry, row, ctx = {}) {
  const U = weightUnits(S, ctx.unit), su = ctx.speedUnit || speedUnitOf(S)
  const mode = rowMode(entry, row)
  const side = v => ({ weight: U.show(v.w), reps: v.r ?? null, ...(v.rir != null ? { rir: v.rir } : {}), ...(v.rpe != null ? { rpe: v.rpe } : {}), done: v.done === true })
  const out = {}
  if (isSideSet(row)) Object.assign(out, { L: side(row.sides.L), R: side(row.sides.R) })
  else if (mode === 'cardio') Object.assign(out, { minutes: row.min ?? null, speed: toSpeed(row.speed || 0, su), ...(row.incline ? { incline: row.incline } : {}) })
  else if (mode === 'time') Object.assign(out, { seconds: row.sec ?? null, weight: U.show(row.w) })
  else if (mode === 'distance') Object.assign(out, { metres: row.m ?? null, weight: U.show(row.w) })
  else Object.assign(out, { weight: U.show(row.w), reps: row.r ?? null })
  if (!isSideSet(row)) for (const k of ['rir', 'rpe']) if (row[k] != null) out[k] = row[k]
  out.type = isWarmupRow(row) ? 'warmup' : 'work'
  out.done = isSideSet(row) ? row.sides.L.done === true && row.sides.R.done === true : row.done === true
  return out
}

/**
 * Applies `ops` to `session` (a copy the caller owns: a saved workout's, or the store draft's
 * S.active) against the profile `S`. Returns { changes, problems }; with any problem the session is
 * as it was and `changes` is empty.
 *
 * ctx: `unit` ('kg' | 'lb', the unit weights are given in; the profile's when absent), `speedUnit`,
 * `now`, and `past`: whether the workout is over, which a saved one says itself by its `end`. A set
 * added to a workout that is over was done; one added to a running session waits to be ticked.
 *
 * A change is { op, eid, sid?, what, before, after }: `what` in words, the values as given.
 */
export function applyEntryOps(S, session, ops, ctx = {}) {
  const problems = []
  const changes = []
  const steps = Array.isArray(ops) ? ops : []
  if (!steps.length) problems.push({ code: 'invalid', field: 'operations', problem: 'no operations given', hint: `a list of { op, … }, op one of ${ENTRY_OPS.join(', ')}` })
  const work = { ...session, entries: clone(list(session?.entries)) }
  ensureIds(work, { derived: true })
  const env = {
    S, work, changes, U: weightUnits(S, ctx.unit), speedUnit: ctx.speedUnit || speedUnitOf(S), now: ctx.now ?? Date.now(),
    past: ctx.past ?? (session?.end != null), touched: new Set(), at: '',
    // The exercise whose turn it is on the phone, followed by identity through every move.
    curEntry: Number.isInteger(session?.cur) ? work.entries[session.cur] || null : null,
    show(entry, row) { return readSet(S, entry, row, { unit: this.U.unit, speedUnit: this.speedUnit }) },
    bad(code, field, problem, hint, extra = {}) {
      problems.push({ code, field: field ? `${this.at}.${field}` : this.at, problem, ...(hint ? { hint } : {}), ...extra })
      return null
    },
  }
  steps.forEach((op, i) => {
    env.at = `operations[${i}]`
    const run = op && Object.hasOwn(RUN, op.op) ? RUN[op.op] : null
    if (!run) { env.bad('invalid', 'op', `unknown operation ${JSON.stringify(op?.op ?? null)}`, `one of ${ENTRY_OPS.join(', ')}`); return }
    run(env, op)
  })
  // Judged at the end, so taking every set out and adding new ones in one go is fine.
  env.at = 'operations'
  for (const e of work.entries) {
    if (env.touched.has(e) && !list(e.sets).length) env.bad('empty', '', `${nameOf(S, e.id)} would be left without a set`, 'remove the exercise with exercise_remove instead', { eid: e.eid })
  }
  if (problems.length) return { changes: [], problems }
  for (const e of work.entries) if (env.touched.has(e)) e.topW = bestWeightForEntry(e) || null
  session.entries = work.entries
  if (Number.isInteger(session.cur)) {
    const at = work.entries.indexOf(env.curEntry)
    session.cur = Math.max(0, Math.min(at >= 0 ? at : session.cur, work.entries.length - 1))
  }
  return { changes, problems: [] }
}

/* ---------- finding what an operation names ---------- */

function entryFor(env, op) {
  const e = findEntry(env.work, op.eid)
  if (e) return e
  return env.bad('not-found', 'eid', op.eid == null ? 'eid is missing' : `no exercise with the id ${JSON.stringify(op.eid)} in this workout`, 'read the workout again and use an eid from it', {
    candidates: env.work.entries.map(x => ({ eid: x.eid, id: x.id, name: nameOf(env.S, x.id) })),
  })
}
function setFor(env, entry, sid, field = 'sid') {
  const i = list(entry.sets).findIndex(s => s?.sid === sid)
  if (sid != null && i >= 0) return i
  env.bad('not-found', field, sid == null ? `${field} is missing` : `no set with the id ${JSON.stringify(sid)} in ${nameOf(env.S, entry.id)}`, 'read the workout again and use a sid of this exercise', {
    candidates: list(entry.sets).map(s => ({ sid: s.sid, set: setName(entry, s.sid), ...env.show(entry, s) })),
  })
  return -1
}
function exerciseFor(env, ref, field) {
  const hit = resolveExercise(env.S, ref)
  if (!hit.problem) return hit
  const many = hit.candidates?.length > 0
  return env.bad(many && !hit.problem.startsWith('no exercise') ? 'ambiguous' : 'not-found', field, hit.problem, many ? 'pass the id of the right candidate' : 'find the exercise first and pass its id', many ? { candidates: hit.candidates } : {})
}
const say = (env, op, entry, what, before, after, extra = {}) =>
  env.changes.push({ op: op.op, eid: entry.eid, ...extra, what: `${nameOf(env.S, entry.id)}${what ? `, ${what}` : ''}`, before, after })

/* ---------- a set's fields ---------- */

// The given fields of one set, checked for `mode` and in the units they are stored in, or null when
// one of them is wrong (each said once).
function fieldsOf(env, op, mode, entry) {
  const out = {}
  let ok = true
  const bad = (...a) => { ok = false; env.bad(...a) }
  const given = SET_FIELDS.filter(k => op[k] !== undefined)
  for (const k of given) {
    if (k === 'done' || k === 'type' || MODE_FIELDS[mode].includes(k)) continue
    // One measured in metres that an older log_workout filed in reps or seconds: a set cannot change its kind.
    const refile = k === 'metres' && isDistanceEx(exerciseOf(env.S, entry.id)) ? '; if it was done in metres, take the exercise out and add it again with metres' : ''
    bad('wrong-mode', k, `${nameOf(env.S, entry.id)} is not logged in ${k}`, `its sets take ${MODE_SAYS[mode]}${refile}`)
  }
  const has = k => given.includes(k) && MODE_FIELDS[mode].includes(k)
  if (has('weight')) {
    const v = num(op.weight)
    if (v == null || v < 0) bad('invalid', 'weight', 'must be a number of 0 or more', 'leave it out to keep it; 0 is no added weight')
    else if (env.U.kg(v) > LOG_LIMITS.maxKg) bad('invalid', 'weight', `over ${LOG_LIMITS.maxKg} kg`, 'check the number and the unit')
    else out.w = env.U.store(v, entry.id)
  }
  if (has('reps')) {
    const v = num(op.reps)
    if (!Number.isInteger(v) || v < 0 || v > LOG_LIMITS.maxReps) bad('invalid', 'reps', `must be a whole number 0 to ${LOG_LIMITS.maxReps}`)
    else out.r = v
  }
  if (has('seconds')) {
    const v = num(op.seconds)
    if (v == null || v < 1 || v > LOG_LIMITS.maxSec) bad('invalid', 'seconds', `must be 1 to ${LOG_LIMITS.maxSec}`)
    else out.sec = Math.round(v)
  }
  if (has('metres')) {
    const v = num(op.metres)
    if (v == null || v < 1 || v > LOG_LIMITS.maxMetres) bad('invalid', 'metres', `must be 1 to ${LOG_LIMITS.maxMetres}`)
    else out.m = Math.round(v)
  }
  if (has('minutes')) {
    const v = num(op.minutes)
    if (!Number.isInteger(v) || v < 1 || v > LOG_LIMITS.maxCardioMin) bad('invalid', 'minutes', `must be whole minutes, 1 to ${LOG_LIMITS.maxCardioMin}`)
    else out.min = v
  }
  if (has('speed')) {
    const v = num(op.speed)
    const kmh = v == null ? null : fromSpeed(v, env.speedUnit)
    if (kmh == null || kmh < 0 || kmh > LOG_LIMITS.maxKmh) bad('invalid', 'speed', `must be 0 to ${LOG_LIMITS.maxKmh} km/h`, `speeds are read in ${env.speedUnit === 'mph' ? 'mph' : 'km/h'}`)
    else out.speed = kmh
  }
  if (has('incline')) {
    const v = op.incline === null ? 0 : num(op.incline)
    if (v == null || v < 0 || v > LOG_LIMITS.maxIncline) bad('invalid', 'incline', `must be 0 to ${LOG_LIMITS.maxIncline} percent`)
    else if (v > 0 && !inclineFits(exerciseOf(env.S, entry.id))) bad('wrong-mode', 'incline', 'this exercise has no incline', 'a bike or a rower has none')
    else out.incline = clampIncline(v)
  }
  for (const k of ['rir', 'rpe']) {
    if (!has(k)) continue
    const e = EFFORT[k], v = num(op[k])
    if (op[k] !== null && (v == null || v < e.min || v > e.max)) bad('invalid', k, `${e.hd} must be ${e.min} to ${e.max}`, 'null clears it')
    else out[k] = op[k] === null ? null : v
  }
  if (out.rir != null && out.rpe != null) bad('invalid', 'rpe', 'give RIR or RPE, not both')
  if (given.includes('done')) {
    if (typeof op.done !== 'boolean') bad('invalid', 'done', 'must be true or false')
    else out.done = op.done
  }
  if (given.includes('type')) {
    if (op.type !== 'warmup' && op.type !== 'work') bad('invalid', 'type', "must be 'warmup' or 'work'")
    else out.type = op.type
  }
  if (op.side !== undefined && op.side !== 'L' && op.side !== 'R') bad('invalid', 'side', "must be 'L' or 'R'")
  return ok ? out : null
}

// Whether the fields fit this row, for what depends on how the row was logged. Null when they do.
function rowProblem(env, row, f, side) {
  if (side && !isSideSet(row) && row.side !== side) {
    return row.side ? env.bad('not-found', 'side', `this row is the ${row.side} side`, 'the other side is a set of its own, with its own sid') || true
      : env.bad('wrong-mode', 'side', 'this set is not logged per side', 'leave side out') || true
  }
  if (isSideSet(row) && !side && f.r !== undefined) {
    return env.bad('needs-side', 'side', 'this set is logged per side, so its reps belong to one side', "give side 'L' or 'R', one operation each") || true
  }
  const phase = f.type || (isWarmupRow(row) ? 'warmup' : 'work')
  if (phase === 'warmup' && (f.rir != null || f.rpe != null)) return env.bad('invalid', f.rir != null ? 'rir' : 'rpe', 'a warm-up set has no effort') || true
  if (f.type === 'warmup' && !isWarmupRow(row) && !canBeWarmup(row)) {
    return env.bad('wrong-mode', 'type', 'a drop set or a rest-pause set cannot be a warm-up', 'add a warm-up set instead') || true
  }
  // A rest-pause set's reps are the total, its bursts included (workout-model.js).
  if (f.r !== undefined) {
    const bursts = clustersOf(isSideSet(row) ? row.sides[side] : row).reduce((n, c) => n + (Number(c?.r) || 0), 0)
    if (f.r < bursts) return env.bad('invalid', 'reps', `the bursts of this set alone are ${bursts} reps`, 'reps is the total with the bursts in it') || true
  }
  return null
}

// The fields written onto one row, as the workout screen writes them. Returns the new row.
function writeRow(env, row, f, side) {
  let out = row
  const setup = Object.keys(f).some(k => ['w', 'r', 'sec', 'm', 'min', 'speed', 'incline'].includes(k))
  if (isSideSet(row)) {
    for (const sd of side ? [side] : ['L', 'R']) {
      for (const k of ['w', 'r', 'rir', 'rpe', 'done']) {
        if (f[k] === undefined) continue
        // One effort scale per set: a new RIR takes an old RPE out.
        if (f[k] != null && (k === 'rir' || k === 'rpe')) out = setSideField(out, sd, k === 'rir' ? 'rpe' : 'rir', null)
        out = setSideField(out, sd, k, f[k])
      }
      if (f.w !== undefined && !env.past) out.sides[sd].weightOrigin = WEIGHT_ORIGIN_MANUAL
    }
  } else {
    out = { ...row }
    for (const k of ['w', 'r', 'sec', 'm', 'min', 'speed', 'done']) if (f[k] !== undefined) out[k] = f[k]
    if (f.incline !== undefined) { if (f.incline) out.incline = f.incline; else delete out.incline }
    for (const k of ['rir', 'rpe']) {
      if (f[k] === undefined) continue
      // One effort scale per set, here too; null clears its own scale only.
      delete out[k]
      if (f[k] != null) { delete out[k === 'rir' ? 'rpe' : 'rir']; out[k] = f[k] }
    }
    // A distance typed in belongs to the speed it gave: new minutes keep it, a new speed replaces it.
    if (f.speed !== undefined) delete out.km
    else if (f.min !== undefined && Number(out.km) > 0) settleSpeed(out)
    // Typed by hand, so a later edit of an earlier set does not run over it (history.js cascadeWeight).
    if (f.w !== undefined && !env.past) out.weightOrigin = WEIGHT_ORIGIN_MANUAL
  }
  if (setup && !env.past) out = markWarmupEdited(out)
  // When the work happened, for the session's own end (finish-workout.js sessionEnd). A workout that
  // is over has its times, and an edit made later says nothing about them.
  if (f.done === true && !env.past) { out.at = env.now; delete out.planSec }
  return out
}

// makeWarmupAt builds a weight and a rep count; a hold or a cardio block keeps its own shape.
const asWarmup = ({ rir: _rir, rpe: _rpe, failure: _failure, ...kept }) => ({ ...kept, phase: 'warmup', warmup: true, edited: true })

// A row turned into a warm-up or a work set, at the edge of the warm-ups where the screen puts it.
function setPhase(entry, i, type) {
  const row = entry.sets[i]
  if (type === (isWarmupRow(row) ? 'warmup' : 'work')) return
  const [start, count] = setSpanAt(entry.sets, i)
  if (count > 1) {   // a hold per side: both its rows are the one set
    const rows = entry.sets.slice()
    const own = rows.splice(start, count).map(type === 'warmup' ? asWarmup : ({ phase: _phase, warmup: _warmup, edited: _edited, ...work }) => work)
    const at = rows.findIndex(s => !isWarmupRow(s))
    rows.splice(at < 0 ? rows.length : at, 0, ...own)
    entry.sets = rows
    return
  }
  if (type === 'work') { entry.sets = makeWorkAt(entry.sets, i); return }
  if (rowMode(entry, row) === 'reps') { entry.sets = makeWarmupAt(entry.sets, i); return }
  const rows = entry.sets.filter((_, j) => j !== i)
  const at = rows.findIndex(s => !isWarmupRow(s))
  rows.splice(at < 0 ? rows.length : at, 0, asWarmup(row))
  entry.sets = rows
}

// Warm-ups come first in an exercise (the ramp, the numbering and the rest all read them so). An
// order that already broke that is left to whoever made it.
const warmupsFirst = rows => { const at = rows.findIndex(s => !isWarmupRow(s)); return at < 0 || !rows.slice(at).some(isWarmupRow) }

/* ---------- the operations ---------- */

const RUN = {
  set_update(env, op) {
    const e = entryFor(env, op)
    if (!e) return
    const i = setFor(env, e, op.sid)
    if (i < 0) return
    const f = fieldsOf(env, op, rowMode(e, e.sets[i]), e)
    if (!f) return
    if (!Object.keys(f).length) { env.bad('invalid', '', 'nothing to change', `give one of ${SET_FIELDS.join(', ')}`); return }
    if (rowProblem(env, e.sets[i], f, op.side)) return
    const before = env.show(e, e.sets[i]), name = setName(e, op.sid)
    e.sets[i] = writeRow(env, e.sets[i], f, op.side)
    if (f.type) setPhase(e, i, f.type)
    env.touched.add(e)
    const row = e.sets.find(s => s.sid === op.sid)
    const after = env.show(e, row)
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if ((k === 'L' || k === 'R') && before[k] && after[k]) {
        for (const x of new Set([...Object.keys(before[k]), ...Object.keys(after[k])])) {
          if ((before[k][x] ?? null) !== (after[k][x] ?? null)) say(env, op, e, `${name}, ${k}, ${x}`, before[k][x] ?? null, after[k][x] ?? null, { sid: op.sid })
        }
        // The set's own done follows from its sides.
      } else if (!(k === 'done' && before.L) && (before[k] ?? null) !== (after[k] ?? null)) say(env, op, e, `${name}, ${k}`, before[k] ?? null, after[k] ?? null, { sid: op.sid })
    }
  },

  set_add(env, op) {
    const e = entryFor(env, op)
    if (!e) return
    if (!Array.isArray(e.sets)) e.sets = []
    let after = -1
    if (op.after != null) { after = setFor(env, e, op.after, 'after'); if (after < 0) return }
    if (e.sets.length >= LOG_LIMITS.maxSets) { env.bad('invalid', '', `an exercise takes at most ${LOG_LIMITS.maxSets} sets`); return }
    const mode = after >= 0 ? rowMode(e, e.sets[after]) : entryMode(env.S, e)
    const f = fieldsOf(env, op, mode, e)
    if (!f) return
    if (op.side !== undefined) { env.bad('invalid', 'side', 'a new set has both sides', 'add the set first, then change one side with set_update'); return }
    const warm = f.type ? f.type === 'warmup' : after >= 0 && isWarmupRow(e.sets[after])
    // One more like the set it follows (history.js copyRowAt): the last of its kind when nothing is named.
    const like = after >= 0 ? after : e.sets.findLastIndex(s => isWarmupRow(s) === warm)
    let rows
    if (like >= 0 && isWarmupRow(e.sets[like]) === warm) {
      const { start, end } = copySpanAt(e.sets, like)
      rows = copyRowAt(e.sets, like).slice(end + 1, end + 1 + (end - start + 1)).map(bareCopy)
      after = Math.max(after, end)
    } else {
      const made = freshRows(env, e, mode, f, warm)
      if (!made) return
      rows = made
      if (after < 0) after = warm ? -1 : e.sets.length - 1
    }
    const sideReps = isSideSet(rows[0]) && f.r !== undefined
    if (sideReps && f.r % 2) { env.bad('needs-side', 'reps', 'this exercise is logged per side: reps is both sides together', 'give an even number, then correct one side with set_update'); return }
    const { type: _type, r, ...rest } = f
    rows = rows.map(row => {
      const patch = { done: env.past, ...rest, ...(r !== undefined && !sideReps ? { r } : {}) }
      let out = writeRow(env, row, patch)
      if (sideReps) for (const sd of ['L', 'R']) out = setSideField(out, sd, 'r', r / 2)
      return out
    })
    if (rows.some(row => rowProblem(env, row, { ...rest, type: undefined }, undefined))) return
    if (!complete(env, e, mode, rows)) return
    const next = e.sets.slice()
    next.splice(after + 1, 0, ...rows)
    if (warmupsFirst(e.sets) && !warmupsFirst(next)) { env.bad('invalid', op.after != null ? 'after' : '', 'a warm-up set goes before the working sets', 'leave after out and it goes to the right place'); return }
    e.sets = next
    ensureIds(env.work)
    env.touched.add(e)
    for (const row of rows) say(env, op, e, `${setName(e, row.sid)} added`, null, env.show(e, row), { sid: row.sid })
  },

  set_remove(env, op) {
    const e = entryFor(env, op)
    if (!e) return
    const i = setFor(env, e, op.sid)
    if (i < 0) return
    // A per-side hold is two rows and one set: they go together, as on the phone.
    const [start, count] = setSpanAt(e.sets, i)
    for (const row of e.sets.slice(start, start + count)) say(env, op, e, `${setName(e, row.sid)} removed`, env.show(e, row), null, { sid: row.sid })
    e.sets.splice(start, count)
    env.touched.add(e)
  },

  set_move(env, op) {
    const e = entryFor(env, op)
    if (!e) return
    const i = setFor(env, e, op.sid)
    if (i < 0) return
    const [start, count] = setSpanAt(e.sets, i)
    const last = e.sets.length - count
    if (!Number.isInteger(op.to) || op.to < 0 || op.to > last) { env.bad('invalid', 'to', `must be a place from 0 to ${last}`, 'the first set of the exercise is 0, warm-ups counted'); return }
    const next = e.sets.slice()
    const span = next.splice(start, count)
    let to = op.to
    // Never between the two sides of a hold.
    if (next[to]?.side === 'R' && next[to - 1]?.side === 'L') to += to > start ? 1 : -1
    next.splice(to, 0, ...span)
    if (warmupsFirst(e.sets) && !warmupsFirst(next)) { env.bad('invalid', 'to', 'the warm-up sets come before the working sets', "change what the set is with type 'warmup' or 'work'"); return }
    if (to === start) return
    const name = setName(e, op.sid)
    e.sets = next
    env.touched.add(e)
    say(env, op, e, `${name}, place`, start, to, { sid: op.sid })
  },

  exercise_replace(env, op) {
    const e = entryFor(env, op)
    if (!e) return
    const hit = exerciseFor(env, op.exercise, 'exercise')
    if (!hit || hit.id === e.id) return
    const was = { id: e.id, name: nameOf(env.S, e.id) }
    const mode = entryMode(env.S, e)
    if (env.past) {
      if (isCardioEx(env.S, hit.id) !== (mode === 'cardio')) {
        env.bad('wrong-mode', 'exercise', `the sets of ${was.name} do not fit ${hit.name}: ${mode === 'cardio' ? 'they are cardio' : 'that one is cardio'}`, 'remove the exercise and add the other one with its own sets')
        return
      }
      relabel(env, e, hit.id, mode)
      env.touched.add(e)
      env.changes.push({ op: op.op, eid: e.eid, what: 'exercise', before: was, after: { id: hit.id, name: hit.name } })
      return
    }
    // Running: the phone's own swap. An exercise without a logged set is replaced in place; one that
    // has some keeps them, and the replacement goes in next to it.
    const index = env.work.entries.indexOf(e)
    const routine = e.rid ? list(env.S.routines).find(r => r?.id === e.rid) || null : null
    const cardio = isCardioEx(env.S, hit.id)
    const cfg = !cardio && mode !== 'cardio' && Number(e.target?.sets) > 0
      ? backupSlotConfig({ ...plannedConfigOf(e), id: e.id }, hit.id, env.S, e.rid, id => !!exerciseOf(env.S, id))
      : pickedExerciseConfig(hit.id, undefined, env.S)
    const { deload: _deload, ...built } = buildSessionEntry(env.S, hit.id, cfg, routine, e)
    const active = { entries: env.work.entries, cur: index }
    const done = swapActiveExercise(active, index, { id: hit.id, ...built, ...(e.rid ? { rid: e.rid } : {}), ...(e.noProg === true ? { noProg: true } : {}) }, { loggedConfirmed: true, groupDisposition: 'keep' })
    ensureIds(env.work)
    const put = env.work.entries[done.index]
    if (!done.inserted && env.curEntry === e) env.curEntry = put
    env.touched.add(put)
    env.changes.push({ op: op.op, eid: put.eid, what: done.inserted ? `${was.name}: replaced for the rest of the session, its logged sets stay` : 'exercise', before: was, after: { id: hit.id, name: hit.name, sets: put.sets.map(s => env.show(put, s)) }, ...(done.inserted ? { inserted: true } : {}) })
  },

  exercise_add(env, op) {
    const { S, work } = env
    const hit = exerciseFor(env, op.exercise, 'exercise')
    if (op.at !== undefined && (!Number.isInteger(op.at) || op.at < 0 || op.at > work.entries.length)) env.bad('invalid', 'at', `must be a place from 0 to ${work.entries.length}`, 'leave it out to add at the end')
    if (work.entries.length >= LOG_LIMITS.maxExercises) { env.bad('invalid', '', `a workout takes at most ${LOG_LIMITS.maxExercises} exercises`); return }
    const described = Array.isArray(op.sets) ? op.sets : null
    // A running session can plan the sets itself, as adding an exercise on the phone does.
    if (!described?.length && (env.past || op.sets !== undefined)) { env.bad('invalid', 'sets', 'at least one set', 'a list of sets: { weight, reps }, { seconds }, { metres, weight } or { minutes, speed }'); return }
    if (described?.length > LOG_LIMITS.maxSets) { env.bad('invalid', 'sets', `an exercise takes at most ${LOG_LIMITS.maxSets} sets`); return }
    if (!hit) return
    const cardio = isCardioEx(S, hit.id)
    const metred = isDistanceEx(exerciseOf(S, hit.id)) || described?.some(s => s?.metres != null)
    const mode = cardio ? 'cardio' : metred ? 'distance' : described?.some(s => s?.seconds != null) ? 'time' : 'reps'
    let entry
    if (described) {
      const target = cardio ? { id: hit.id, mode } : withMeaning(S, { id: hit.id, ...(mode !== 'reps' ? { mode } : {}) }, hit.id)
      entry = { id: hit.id, sets: [], target }
      const at = env.at
      let ok = true
      described.forEach((s, j) => {
        env.at = `${at}.sets[${j}]`
        const f = fieldsOf(env, s || {}, mode, entry)
        const rows = f && freshRows(env, entry, mode, f, f.type === 'warmup')
        if (!rows || rows.some(row => rowProblem(env, row, { ...f, type: f.type, r: undefined }, undefined))) { ok = false; return }
        const { type: _type, r: _r, ...rest } = f
        const made = rows.map(row => writeRow(env, row, { done: env.past, ...rest }))
        if (!complete(env, entry, mode, made)) { ok = false; return }
        entry.sets.push(...made)
      })
      env.at = at
      if (!ok) return
      if (!warmupsFirst(entry.sets)) entry.sets = [...entry.sets.filter(isWarmupRow), ...entry.sets.filter(s => !isWarmupRow(s))]
      if (!env.past) Object.assign(entry.target, plannedFrom(mode, entry.sets), { mode })
    }
    // Where it lands: between two blocks, never inside somebody's superset.
    const at = blockBoundary(work.entries, op.at ?? work.entries.length, 1)
    const beside = work.entries[at - 1] || work.entries[at] || null
    if (!env.past) {
      const rid = beside?.rid
      const routine = rid ? list(S.routines).find(r => r?.id === rid) || null : null
      if (!entry) {
        const cfg = routine ? pickedExerciseConfig(hit.id, undefined, S) : freestyleConfig(S, { id: hit.id, ...pickedExerciseConfig(hit.id, undefined, S) })
        const { deload: _deload, ...built } = buildSessionEntry(S, hit.id, cfg, routine, beside)
        entry = { id: hit.id, ...built }
      }
      if (rid) Object.assign(entry, { rid, addedInSession: true })
      if (routine && builtOutOfProgression(beside, routine)) entry.noProg = true
      entry = joinSessionNoProg(work, entry)
    } else {
      // A workout kept out of progression as a whole stays out as a whole.
      if (work.excludeFromProgression === true || (work.entries.length && work.entries.every(x => x.noProg === true))) entry.noProg = true
      snapshotOf(S, entry)
      const brand = isGymSplit(S, hit.id) ? brandAt(S, hit.id, work.gym?.id) : ''
      if (brand) entry.brand = brand
    }
    work.entries.splice(at, 0, entry)
    ensureIds(work)
    env.touched.add(entry)
    env.changes.push({ op: op.op, eid: entry.eid, what: 'exercise added', before: null, after: { id: hit.id, name: hit.name, place: at, sets: entry.sets.map(s => env.show(entry, s)) } })
  },

  exercise_remove(env, op) {
    const e = entryFor(env, op)
    if (!e) return
    const { work } = env
    if (env.past && work.entries.length === 1) { env.bad('empty', '', 'that would leave the workout without an exercise', 'delete the workout instead'); return }
    const i = work.entries.indexOf(e)
    work.entries.splice(i, 1)
    cleanupSg(work.entries)
    // The marker goes to whatever stands there now, as when the exercise is removed on the phone.
    if (env.curEntry === e) env.curEntry = work.entries[Math.min(i, work.entries.length - 1)] || null
    env.changes.push({ op: op.op, eid: e.eid, what: 'exercise removed', before: { id: e.id, name: nameOf(env.S, e.id), sets: list(e.sets).map(s => env.show(e, s)) }, after: null })
  },

  exercise_move(env, op) {
    const e = entryFor(env, op)
    if (!e) return
    const all = env.work.entries, from = all.indexOf(e)
    if (!Number.isInteger(op.to) || op.to < 0 || op.to >= all.length) { env.bad('invalid', 'to', `must be a place from 0 to ${all.length - 1}`, 'the first exercise is 0'); return }
    if (op.to === from) return
    const unit = superUnitOf(supersetUnits(all), from)
    if (unit.includes(op.to)) {
      // Inside its own superset. The round in progress is read from the marker's place, so nobody is
      // carried across it (active-workout-order.js), and the marker keeps its place.
      const cur = env.curEntry ? all.indexOf(env.curEntry) : -1
      if (unit.includes(cur) && Math.min(from, op.to) < cur && Math.max(from, op.to) >= cur) {
        env.bad('busy', 'to', 'the round of this superset is under way', 'finish the round first')
        return
      }
      all.splice(op.to, 0, ...all.splice(from, 1))
      if (unit.includes(cur)) env.curEntry = all[cur]
    } else {
      // A superset moves as one block, and nothing lands inside another one.
      const block = all.splice(unit[0], unit.length)
      const want = op.to > from ? op.to - unit.length + 1 : op.to
      all.splice(blockBoundary(all, want, op.to > from ? 1 : -1), 0, ...block)
    }
    const to = all.indexOf(e)
    if (to !== from) say(env, op, e, 'place', from, to)
  },

  exercise_update(env, op) {
    const e = entryFor(env, op)
    if (!e) return
    if (op.note === undefined) { env.bad('invalid', 'note', 'nothing to change', 'give note; null clears it'); return }
    if (op.note !== null && typeof op.note !== 'string') { env.bad('invalid', 'note', 'must be text, or null to clear it'); return }
    const text = (op.note || '').trim(), was = (e.note || '').trim()
    if (text.length > NOTE_MAX) { env.bad('invalid', 'note', `at most ${NOTE_MAX} characters`); return }
    if (text === was) return
    if (text) e.note = text
    else { delete e.note; delete e.notePin }
    say(env, op, e, 'note', was || null, text || null)
  },
}

/* ---------- building rows and entries ---------- */

// A copied set takes the load and the reps, not what was measured on the one it was copied from.
function bareCopy(row) {
  const out = { ...row }
  for (const k of ['sid', 'eat', 'hr', 'restHr', 'rir', 'rpe', 'failure', 'restSec']) delete out[k]
  if (isSideSet(out)) for (const sd of ['L', 'R']) { const { rir: _rir, rpe: _rpe, ...side } = out.sides[sd]; out.sides = { ...out.sides, [sd]: side } }
  return isSideSet(out) ? syncSideAggregate(out) : out
}

// A set made from the given fields alone, with the exercise's own shape: two rows for a hold per
// side, two sides for a per-side rep set. The warm-up's load is the ramp's when none was given.
function freshRows(env, entry, mode, f, warm) {
  const target = { ...(entry.target || {}), id: entry.id }
  let row
  if (mode === 'cardio') row = { min: f.min ?? null, speed: f.speed ?? 0 }
  else if (mode === 'time') row = { sec: f.sec ?? null, w: f.w ?? 0 }
  else if (mode === 'distance') row = { m: f.m ?? null, w: f.w ?? 0 }
  else row = { w: f.w ?? 0, r: f.r ?? null }
  row.done = false
  if (warm) {
    if (f.w === undefined && mode !== 'cardio' && list(entry.sets).some(s => !isWarmupRow(s))) {
      const made = insertWarmupRow(entry.sets, mode, target, defaultIncrement(entry.id, profileUnit(env.S)), barFloor(env.S, entry.id)).filter(isWarmupRow).at(-1)
      row = { ...made, ...(f.r !== undefined && !isSideSet(made) ? { r: f.r } : {}), ...(f.sec !== undefined ? { sec: f.sec } : {}), ...(f.m !== undefined ? { m: f.m } : {}) }
    } else Object.assign(row, { phase: 'warmup', warmup: true })
    row.edited = true
  }
  if (isPerSide(target) && !isSideSet(row)) {
    if (mode === 'time') return [{ ...row, side: 'L' }, { ...row, side: 'R' }]
    if (mode === 'reps') {
      if (row.r % repStep(target)) return env.bad('needs-side', 'reps', 'this exercise is logged per side: reps is both sides together', 'give an even number, then correct one side with set_update')
      return [makeSideSet(row)]
    }
  }
  return [row]
}
// A logged set without its reps, seconds, metres or minutes is not a set.
function complete(env, entry, mode, rows) {
  const [key, field] = mode === 'cardio' ? ['min', 'minutes'] : mode === 'time' ? ['sec', 'seconds'] : mode === 'reps' ? ['r', 'reps'] : ['m', 'metres']
  if (rows.every(row => row[key] != null)) return true
  env.bad('invalid', field, `${field} missing`, `a set of ${nameOf(env.S, entry.id)} takes ${MODE_SAYS[mode]}`)
  return false
}
// The target of an exercise added with its sets to a running session, for the card to show.
function plannedFrom(mode, sets) {
  const work = sets.filter(s => !isWarmupRow(s)), one = work[0] || sets[0]
  if (mode === 'cardio') return { sets: work.length || 1, min: one.min, speed: one.speed }
  if (mode === 'time') return { sets: work.length || 1, sec: one.sec, weight: one.w || 0 }
  if (mode === 'distance') return { sets: work.length || 1, m: one.m, weight: one.w || 0 }
  return { sets: work.length || 1, reps: one.r, weight: one.w || 0 }
}

// The muscles of one of your own exercises go with the entry (finish-workout.js), so the history
// still credits them after the exercise is deleted; a library exercise answers for itself.
function snapshotOf(S, entry) {
  delete entry.muscleSnapshot
  delete entry.n
  const ex = exerciseOf(S, entry.id)
  if (!ex || !(isCustomEx(ex) || list(S?.customEx).includes(ex))) return
  const snap = exerciseMuscleSnapshot(ex)
  if (Object.keys(snap).length) entry.muscleSnapshot = snap
}

// A saved exercise that was really another one: the sets, their ticks and times, the note, the photos
// and the routine it was planned by stay; what belonged to the old exercise goes.
function relabel(env, entry, id, mode) {
  const { S, work } = env
  const old = entry.target || {}
  const { dbLoad, loadType, loadBase, loadUnit, subs: _subs, subCfg: _subCfg, bodyweight: _bodyweight, inc: _inc, ...target } = old
  entry.id = id
  target.id = id
  // The numbers were typed as they were typed: two dumbbell lifts share what "20" meant, two
  // machines what "20 per side" did. Any other exercise starts from its own setting.
  const bell = isBellEx(exerciseOf(S, id)), types = loadType && !bell ? loadTypesFor(id) : []
  entry.target = dbLoadOf(dbLoad) && bell ? { ...target, dbLoad }
    : types.length > 1 && types.includes(loadType) ? { ...target, loadType, ...(loadBase != null ? { loadBase } : {}), ...(loadUnit ? { loadUnit } : {}) }
      : withMeaning(S, target, id)
  if (modeOf(entry.target) !== mode) entry.target.mode = mode
  snapshotOf(S, entry)
  delete entry.brand
  const brand = isGymSplit(S, id) ? brandAt(S, id, work.gym?.id) : ''
  if (brand) entry.brand = brand
}

// `at` moved to the nearest gap between two blocks (a superset, or an exercise on its own).
function blockBoundary(entries, at, direction) {
  let start = 0
  for (const unit of supersetUnits(entries)) {
    const end = start + unit.length
    if (at > start && at < end) return direction > 0 ? end : start
    start = end
  }
  return Math.max(0, Math.min(at, entries.length))
}

/** Whether an entry holds anything that was done: a workout keeps no other (finish-workout.js). */
export const entryHasWork = entry => list(entry?.sets).some(hasCompletedWork)
