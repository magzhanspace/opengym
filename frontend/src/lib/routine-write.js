// A routine described rather than built in the editor ("squat 3 × 8 at 60 kg, plank 3 × 45 s,
// Mondays and Thursdays"), for the MCP server's create_routine, update_routine and delete_routine
// tools. Pure and beside its test, like log-workout.js, because it decides what lands in the plan.
//
// It builds what the routine editor would have built: an exercise starts the way picking it in the
// editor starts it (pickedExerciseConfig: the profile's own defaults, a hold as a hold, per side
// for a one-arm lift), and only what the description says is set on top. An edit keeps everything
// a slot already had that the description does not mention (rest, warm-ups, progression, notes),
// slot by slot, and a routine's place on the weekdays is changed only when weekdays are given.
// The fields beyond sets and reps (warm-ups, per-set targets, sides, groups, tempo, effort, cardio,
// progression) are the editor's own, stored exactly as sheets.jsx stores them; slotFields reads
// them back under the same names, so what was read can be passed back and changes nothing.
// Names resolve like log_workout's (resolveExercise): a name the library spells twice, or one it
// does not have, comes back as a problem with candidates instead of a guess.
import { resolveExercise } from './log-workout.js'
import { pickedExerciseConfig, cleanupSg, modeOf, isPerSide, isBw, repStep, lastEntryFor, MAX_PLANNED_WARMUPS } from './history.js'
import { deleteRoutine } from './routines.js'
import { isArchived } from './routine-archive.js'
import { isCardio } from './exercises.js'
import { POLICIES_FOR } from './progression.js'
import { normalizeRepRange } from './rep-range.js'
import { normalizeTempo } from './tempo.js'
import { isPyramid, normalizePyramid, normalizePyramidRest, normalizePyramidWeight, flatFromPyramid, MAX_PYRAMID_SETS, PYRAMID_MAX } from './pyramid.js'
import { fromSpeed, speedUnitOf } from './speed.js'
import { clampIncline, clampLevel, INCLINE_MAX, LEVEL_MAX } from './incline.js'
import { MAX_OWN_WARMUPS, OWN_REPS_MAX, OWN_PCT_MIN, OWN_PCT_MAX, ownRowsOf, warmupModeOf, exactWarmupWeight, warmupPct, workLoadOf } from './warmup-ramp.js'
import { supersetMeta, setSupersetMeta, SG_NAME_MAX } from './superset-meta.js'
import { circuitOf, setCircuit, defaultCircuit } from './circuit.js'
import { isWarmupRow } from './workout-model.js'
import { effortFields } from './target-effort.js'
import { convertStep, exUnitPin, givenWeight } from './units.js'

const LB_TO_KG = 0.45359237
// `readSets` and `readReps` are the most the app itself stores (an EMOM's count, the editor's
// Reps): above the limit for a new number, and taken back only where the slot has it already.
export const ROUTINE_LIMITS = { maxExercises: 40, maxSets: 20, maxReps: 100, readSets: 99, readReps: 1000, maxSec: 3600, maxMetres: 100000, maxRestSec: 900, maxKg: 2000, maxName: 80, maxNote: 500, maxMinutes: 360, maxKmh: 60, maxIncline: INCLINE_MAX, maxLevel: LEVEL_MAX, maxTargets: MAX_PYRAMID_SETS, maxWarmups: MAX_OWN_WARMUPS, maxWarmupReps: OWN_REPS_MAX, maxRounds: 50, maxGapSec: 300, maxGroupName: SG_NAME_MAX }
// What a group of neighbours can be described as; the timed kinds are only read back (set in the app).
export const GROUP_TYPES = ['superset', 'circuit', 'amrap', 'emom', 'intervals']
// JS getDay() order, the state's own (S.week is keyed 0 Sunday … 6 Saturday).
export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '')

/** The weekday indexes a description names ('monday' or 1), or a problem. */
export function weekdaysOf(list) {
  if (!Array.isArray(list)) return { problem: 'weekdays must be a list' }
  const out = new Set()
  for (const d of list) {
    const i = typeof d === 'number' ? d : WEEKDAYS.indexOf(String(d).toLowerCase().trim())
    if (!Number.isInteger(i) || i < 0 || i > 6) return { problem: `not a weekday: ${JSON.stringify(d)}` }
    out.add(i)
  }
  return { days: [...out].sort() }
}

const given = v => v !== undefined
// What a server from before the exercise fields lets a write leave out of a routine's exercise
// (its sync-stamps.js V139_DROPS): any other key that is missing it takes for one the writer does
// not know, and puts back. So where the slot had such a key and the write takes it off, it stays
// as null, which every reader here takes for absent.
const CAN_GO_MISSING = new Set(['id', 'sg', 'sets', 'min', 'speed', 'mode', 'sec', 'weight', 'bodyweight', 'prog', 'inc', 'deloadFactor', 'note', 'warmupSets', 'restSec', 'reps', 'side', 'repsMin', 'repsMax', 'intensifier'])
// The slot as it goes into the document: the null above, and everything in the order it stood in,
// so that a slot nothing changed in is the same text and no new revision is written for it.
function asStored(was, slot) {
  const out = {}
  for (const k of Object.keys(was)) {
    if (k in slot) out[k] = alike(was[k], slot[k]) ? was[k] : slot[k]
    else if (was[k] !== undefined && !CAN_GO_MISSING.has(k)) out[k] = null
  }
  return { ...out, ...Object.fromEntries(Object.entries(slot).filter(([k]) => !(k in out))) }
}
// The same value, whatever order its keys are in.
function alike(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => k in b && alike(a[k], b[k]))
}
const profileUnitOf = S => (S.unit === 'lb' ? 'lb' : 'kg')
// A step in the call's unit as the profile stores it: for an exercise pinned to that unit as the app does.
const stepToProfile = (S, id, inc, unit) => (unit === profileUnitOf(S) ? inc : exUnitPin(S, id) === unit ? convertStep(inc, unit, profileUnitOf(S)) : Math.round(toProfileExact(inc, unit) * 100) / 100)

// What the exercise's work sets weigh: the plan's, its first set's own, else what was last lifted.
function plannedLoad(S, slot) {
  if (isPyramid(slot) && slot.pyramidWeight?.[0] > 0) return Number(slot.pyramidWeight[0])
  if (Number(slot.weight) > 0) return Number(slot.weight)
  return workLoadOf((lastEntryFor(S, slot.id)?.sets || []).filter(r => !isWarmupRow(r)))
}

// warmup_sets: 0 none, a number of ramp sets, 'auto', or rows of their own ({ weight, reps }, or
// { percent, reps } and { bar: true, reps } as the editor's own rows are).
function setWarmups(S, slot, v, unit, at, put) {
  const none = () => { delete slot.warmup; delete slot.warmupRows; delete slot.warmupSets }
  if (v === null) return none()
  if (v === 'auto') { if (modeOf(slot) !== 'reps') return put(at, 'automatic warm-ups are for exercises done in reps'); none(); slot.warmup = 'auto'; return }
  if (typeof v === 'number') {
    if (!Number.isInteger(v) || v < 0 || v > MAX_PLANNED_WARMUPS) return put(at, `must be 0 to ${MAX_PLANNED_WARMUPS}, or a list of { weight, reps }`)
    none()
    if (v) slot.warmupSets = v; else slot.warmup = 'none'
    return
  }
  if (!Array.isArray(v) || !v.length || v.length > MAX_OWN_WARMUPS) return put(at, `give a number (0 for none) or 1 to ${MAX_OWN_WARMUPS} rows of { weight, reps }`)
  if (modeOf(slot) !== 'reps') return put(at, 'warm-up rows with a weight are for exercises done in reps; pass a number for a hold')
  const work = plannedLoad(S, slot)
  const profile = profileUnitOf(S)
  const rows = v.map((row, i) => {
    const r = num(row?.reps)
    if (!Number.isInteger(r) || r < 1 || r > OWN_REPS_MAX) { put(`${at}[${i}].reps`, `must be 1 to ${OWN_REPS_MAX}`); return null }
    if (row.bar === true) return { wb: true, r }
    if (row.percent != null) {
      const p = num(row.percent)
      if (p == null || (p !== 0 && (p < OWN_PCT_MIN || p > OWN_PCT_MAX))) { put(`${at}[${i}].percent`, `must be ${OWN_PCT_MIN} to ${OWN_PCT_MAX}`); return null }
      return { wp: Math.round(p), r }
    }
    const w = num(row?.weight)
    if (w == null || w < 0 || (unit === 'lb' ? w * LB_TO_KG : w) > ROUTINE_LIMITS.maxKg) { put(`${at}[${i}].weight`, `must be 0 to ${ROUTINE_LIMITS.maxKg} kg`); return null }
    const own = givenWeight(S, slot.id, w, unit)
    return { wp: warmupPct(own, work), r, w: own, u: profile }
  })
  if (rows.some(x => !x)) return
  none()
  slot.warmup = 'own'
  slot.warmupRows = rows
}

// set_targets: every set's own weight, reps and rest, stored as the editor's pyramid.
function setTargets(S, slot, list, unit, at, put) {
  if (list === null) {
    if (!isPyramid(slot)) return
    Object.assign(slot, flatFromPyramid(slot.pyramid))
    delete slot.pyramid; delete slot.pyramidWeight; delete slot.pyramidRest
    return
  }
  if (!Array.isArray(list) || !list.length || list.length > MAX_PYRAMID_SETS) return put(at, `1 to ${MAX_PYRAMID_SETS} sets`)
  const times = isPerSide(slot) ? 2 : 1
  let ok = true
  const bad = (f, p) => { ok = false; put(`${at}${f}`, p) }
  const reps = list.map((x, i) => {
    if (x?.reps === PYRAMID_MAX) return PYRAMID_MAX
    const r = num(x?.reps)
    if (!Number.isInteger(r) || r < 1 || r > ROUTINE_LIMITS.maxReps) { bad(`[${i}].reps`, `must be 1 to ${ROUTINE_LIMITS.maxReps}, or "max"`); return 1 }
    return r * times
  })
  const rests = list.map((x, i) => {
    if (x?.rest_sec == null) return 0
    const s = num(x.rest_sec)
    if (s == null || s < 0 || s > ROUTINE_LIMITS.maxRestSec) { bad(`[${i}].rest_sec`, `must be 0 to ${ROUTINE_LIMITS.maxRestSec}`); return 0 }
    return s
  })
  const weights = list.map((x, i) => {
    if (x?.weight == null) return 0
    const w = num(x.weight)
    if (w == null || w < 0 || (unit === 'lb' ? w * LB_TO_KG : w) > ROUTINE_LIMITS.maxKg) { bad(`[${i}].weight`, `must be 0 to ${ROUTINE_LIMITS.maxKg} kg`); return 0 }
    return givenWeight(S, slot.id, w, unit)
  })
  if (weights.some(w => w > 0) && isBw(slot)) bad('', 'this is a bodyweight exercise: leave weight out of the sets (the exercise\'s own weight is the added load)')
  if (!ok) return
  const pyramid = normalizePyramid(reps, repStep(slot))
  Object.assign(slot, flatFromPyramid(pyramid), { pyramid })
  // Rounded to the hundredth, but not for an exercise in a unit of its own: 45 lb is 20.4117 kg.
  const w = normalizePyramidWeight(weights, pyramid.length).map((x, i) => (x && exUnitPin(S, slot.id) ? weights[i] : x))
  if (w.length) slot.pyramidWeight = w; else delete slot.pyramidWeight
  const rest = normalizePyramidRest(rests, pyramid.length)
  if (rest.length) slot.pyramidRest = rest; else delete slot.pyramidRest
  // What the editor leaves out of an exercise with per-set targets: they would fight over the sets.
  for (const k of ['repsMin', 'setsMax', 'intensifier', 'backoff', 'lastToFailure']) delete slot[k]
}

// How many stored reps one said rep is. On a per-side exercise the model keeps both sides together
// and a person says one side ("10 per side"). reps_per_side always is one side. Two cases say
// both sides together: reps read back with its reps_per_side (get_routine gives both), and an
// exercise sent again in update_routine's whole list without a word about sides, which is how that
// list has always read its reps.
function repsScale(ex, slot, base, whole, at, put) {
  if (!isPerSide(slot)) return 1
  const one = num(ex?.reps_per_side)
  if (one != null && ex?.reps != null) {
    if (ex.reps === one) return 2
    if (ex.reps === one * 2) return 1
    put(at + '.reps', 'reps and reps_per_side disagree; give one of them')
    return 2
  }
  return one == null && whole && isPerSide(base) && ex?.side == null ? 1 : 2
}

// The metres a set of it opens at (history.js buildSets).
const metresOf = slot => (slot.m > 0 ? slot.m : 20)

const NOT_CARDIO = ['side', 'reps_min', 'reps_min_per_side', 'reps_per_side', 'set_targets', 'warmup_sets', 'target_rir', 'target_rpe', 'tempo', 'increment']
const CARDIO_ONLY = ['minutes', 'speed', 'incline', 'level']
const REPS_ONLY = ['reps_min', 'reps_min_per_side', 'reps_per_side', 'set_targets', 'tempo']

// One described exercise as a slot. `base` is the slot it edits (its settings stay), else a fresh
// pick. `whole`: it is one of the whole list update_routine was given. Weight is in `unit` and stored
// in the profile's. A field that is absent changes nothing; null takes the setting off.
function slotOf(S, ex, base, unit, at, problems, { whole = false, groups = null } = {}) {
  const put = (field, problem) => { problems.push({ field, problem }) }
  const want = ex?.exercise ?? ex?.id
  let hit
  if (base && (want == null || want === base.id)) hit = { id: base.id }
  else {
    hit = resolveExercise(S, want)
    if (hit.problem) { problems.push({ field: at + '.exercise', input: want ?? null, problem: hit.problem, ...(hit.candidates ? { candidates: hit.candidates } : {}) }); return null }
  }
  const timed = ex?.seconds != null
  const inReps = ex?.reps != null || ex?.reps_per_side != null || Array.isArray(ex?.set_targets)
  const metred = ex?.metres != null
  if (timed && inReps && !metred) { put(at, 'give reps or seconds, not both'); return null }
  if (metred && (timed || inReps)) { put(at, 'give reps, seconds or metres, only one of them'); return null }
  if (isCardio(hit.id) && (inReps || timed || metred)) { put(at, 'a cardio exercise is planned in minutes (and speed, incline, level); leave reps, seconds and metres out'); return null }
  const slot = base && base.id === hit.id ? { ...base } : { id: hit.id, ...pickedExerciseConfig(hit.id, timed ? 'time' : metred ? 'distance' : undefined, S) }
  if (timed && slot.mode !== 'time') { slot.mode = 'time'; delete slot.reps; delete slot.repsMin; delete slot.m }
  if (inReps && (slot.mode === 'time' || slot.mode === 'distance')) { slot.mode = 'reps'; delete slot.sec; delete slot.m }
  if (metred && slot.mode !== 'distance') { slot.mode = 'distance'; delete slot.reps; delete slot.repsMin; delete slot.sec }
  const mode = modeOf(slot)
  // Metres are not split into sides: a one-arm exercise picked by the metre, or changed to it.
  if (mode === 'distance' && !(base && base.id === hit.id && modeOf(base) === 'distance')) delete slot.side
  const refuse = (keys, why) => { for (const k of keys) if (ex?.[k] != null && ex[k] !== false) put(`${at}.${k}`, why) }
  if (mode === 'cardio') refuse(NOT_CARDIO, 'not for a cardio exercise; it takes sets, minutes, speed, incline and level')
  else refuse(CARDIO_ONLY, 'for cardio exercises only')
  if (mode === 'time' || mode === 'distance') refuse(REPS_ONLY, 'for exercises done in reps')
  const check = (k, v, lo, hi) => {
    if (v == null) return undefined
    const n = num(v)
    if (n == null || n < lo || n > hi) { put(`${at}.${k}`, `must be ${lo} to ${hi}`); return undefined }
    return n
  }
  // Sides first: they decide what the reps below mean.
  if (given(ex?.side) && mode !== 'cardio') {
    const on = ex.side === true
    if (on && mode === 'distance') put(at + '.side', 'an exercise measured in metres is not split into sides')
    else if (on !== isPerSide(slot)) {
      // "10 reps" stays 10: of each side once it has sides, of the set once it has not.
      const move = v => (on ? v * 2 : Math.max(1, Math.round(v / 2)))
      if (mode === 'reps') {
        for (const k of ['reps', 'repsMin', 'repsMax']) if (slot[k] > 0) slot[k] = move(slot[k])
        if (isPyramid(slot)) slot.pyramid = slot.pyramid.map(v => (typeof v === 'number' ? move(v) : v))
      }
      if (on) slot.side = true; else delete slot.side
    }
  }
  // A group's rounds are the sets of its members, so in one the limit is that of the rounds.
  const grouped = ex?.group != null || (!given(ex?.group) && !!base?.sg)
  const sets = ex?.sets != null && ex.sets === slot.sets ? slot.sets : check('sets', ex?.sets, 1, grouped ? ROUTINE_LIMITS.maxRounds : ROUTINE_LIMITS.maxSets)
  const times = repsScale(ex, slot, base && base.id === hit.id ? base : null, whole, at, put)
  const said = ex?.reps != null ? 'reps' : 'reps_per_side'
  const reps = ex?.[said] != null && ex[said] * times === slot.reps ? ex[said] : check(said, ex?.[said], 1, ROUTINE_LIMITS.maxReps * (times === 1 && isPerSide(slot) ? 2 : 1))
  if (given(ex?.set_targets) && mode === 'reps') setTargets(S, slot, ex.set_targets, unit, at + '.set_targets', put)
  const perSet = isPyramid(slot)
  if (perSet && (Array.isArray(ex?.set_targets) || !whole)) {
    // The list is the prescription: a sets or reps beside it may only repeat it (a routine read back).
    const flat = flatFromPyramid(slot.pyramid)
    if ((sets != null && sets !== flat.sets) || (reps != null && reps * times !== flat.reps)) {
      put(at + '.set_targets', 'this exercise has a target for every set: change them with set_targets, or pass set_targets: null first to go back to sets × reps')
    }
  } else {
    if (sets != null) slot.sets = Math.round(sets)
    if (reps != null) { slot.reps = Math.round(reps * times); if (slot.repsMin >= slot.reps) delete slot.repsMin }
  }
  const low = ex?.reps_min_per_side != null || !given(ex?.reps_min) ? 'reps_min_per_side' : 'reps_min'
  if (given(ex?.[low]) && mode === 'reps') {
    const one = ex.reps_min_per_side
    // Of one side always; reps_min counts as reps does. Beside reps_per_side alone it may be the
    // number get_routine read, both sides together: it is when it cannot be of one side, and where
    // it could be either (4 to 12 per side is stored as 8 to 24), the call has to say which.
    const asRead = low === 'reps_min' && ex.reps == null && ex.reps_per_side != null && ex.reps_min === base?.repsMin && isPerSide(base) && isPerSide(slot)
    const readBack = asRead && ex.reps_min >= ex.reps_per_side
    const by = low === 'reps_min' ? (readBack ? 1 : times) : isPerSide(slot) ? 2 : 1
    if (ex[low] === null) delete slot.repsMin
    else if (asRead && !readBack && !perSet) put(at + '.reps_min', `${base.repsMin} is what get_routine reads for both sides together (it is ${base.repsMin / 2} to ${base.reps / 2} per side now), so it could be meant either way: pass reps_min_per_side instead, ${base.repsMin} for ${base.repsMin} of each side or ${base.repsMin / 2} to leave the bottom as it is`)
    else if (perSet) put(`${at}.${low}`, 'not with a target for every set (set_targets)')
    else if (one != null && ex.reps_min != null && ex.reps_min !== one && ex.reps_min !== one * 2) put(at + '.reps_min', 'reps_min and reps_min_per_side disagree; give one of them')
    else {
      const lo = ex[low] * by === slot.repsMin ? ex[low] : check(low, ex[low], 1, ROUTINE_LIMITS.maxReps * 2)
      if (lo != null && Math.round(lo * by) >= slot.reps) put(`${at}.${low}`, 'must be below reps, the top of the range' + (low === 'reps_min' && by === 2 ? ' (counted for one side here, like reps_min_per_side)' : ''))
      else if (lo != null) Object.assign(slot, normalizeRepRange(slot.reps, Math.round(lo * by), repStep(slot)))
    }
  }
  const sec = check('seconds', ex?.seconds, 1, ROUTINE_LIMITS.maxSec)
  if (sec != null) slot.sec = Math.round(sec)
  // Read back as it stands (a slot that says no metres opens at 20, and is read so), it stays.
  const metres = metred && !(modeOf(base || {}) === 'distance' && ex.metres === metresOf(slot)) ? check('metres', ex.metres, 1, ROUTINE_LIMITS.maxMetres) : null
  if (metres != null) slot.m = Math.round(metres)
  const rest = check('rest_sec', ex?.rest_sec, 0, ROUTINE_LIMITS.maxRestSec)
  if (rest != null) { if (rest > 0) { slot.restSec = Math.round(rest); delete slot.restOff } else delete slot.restSec }
  else if (ex?.rest_sec === null) delete slot.restSec
  if (ex?.weight === null) { if (slot.weight) slot.weight = 0; delete slot.wAt }
  else if (ex?.weight != null) {
    const w = num(ex.weight)
    const kg = w == null ? null : unit === 'lb' ? w * LB_TO_KG : w
    if (w == null || w < 0 || kg > ROUTINE_LIMITS.maxKg) put(`${at}.weight`, `must be 0 to ${ROUTINE_LIMITS.maxKg} kg`)
    else {
      slot.weight = givenWeight(S, slot.id, w, unit)
      // When the plan's weight was set (this fork): newer than the last session, it is the weight
      // the next one opens at (progression.js nextPrescription). Re-sending the same weight keeps
      // the old stamp, so an edit of something else does not pull history back to the plan.
      if (slot.weight > 0 && !(base && Math.abs((Number(base.weight) || 0) - slot.weight) < 0.05)) slot.wAt = Date.now()
    }
  }
  if (mode === 'cardio') {
    const min = check('minutes', ex?.minutes, 1, ROUTINE_LIMITS.maxMinutes)
    if (min != null) slot.min = min
    const speedUnit = ex?.speed_unit === 'mph' || ex?.speed_unit === 'kmh' ? ex.speed_unit : speedUnitOf(S)
    if (ex?.speed != null) {
      const kmh = num(ex.speed) == null ? null : fromSpeed(ex.speed, speedUnit)
      if (kmh == null || kmh <= 0 || kmh > ROUTINE_LIMITS.maxKmh) put(at + '.speed', `must be over 0 and at most ${ROUTINE_LIMITS.maxKmh} km/h`)
      else slot.speed = kmh
    }
    const fresh = ex?.minutes === null || ex?.speed === null ? pickedExerciseConfig(hit.id, undefined, S) : {}
    if (ex?.minutes === null) slot.min = fresh.min
    if (ex?.speed === null) slot.speed = fresh.speed
    const inc = check('incline', ex?.incline, 0, ROUTINE_LIMITS.maxIncline)
    if (inc > 0) slot.incline = clampIncline(inc); else if (inc === 0 || ex?.incline === null) delete slot.incline
    const lvl = check('level', ex?.level, 0, ROUTINE_LIMITS.maxLevel)
    if (lvl > 0) slot.level = clampLevel(lvl); else if (lvl === 0 || ex?.level === null) delete slot.level
  } else {
    // The effort aimed for. It is a goal on the plan, never a set's own logged RIR or RPE.
    if (ex?.target_rir != null && ex?.target_rpe != null) put(at + '.target_rir', 'give target_rir or target_rpe, not both')
    else {
      if (ex?.target_rir === null) delete slot.tRir
      if (ex?.target_rpe === null) { delete slot.rpeMin; delete slot.rpeMax }
      const rir = check('target_rir', ex?.target_rir, 0, 10)
      if (rir != null) { slot.tRir = rir; delete slot.rpeMin; delete slot.rpeMax }
      const rpe = check('target_rpe', ex?.target_rpe, 1, 10)
      if (rpe != null) { if (rpe !== slot.rpeMin) delete slot.rpeMax; slot.rpeMin = rpe; delete slot.tRir }
    }
    if (given(ex?.tempo) && mode === 'reps') {
      if (ex.tempo === null || ex.tempo === '') delete slot.tempo
      else {
        const tempo = normalizeTempo(ex.tempo)
        if (tempo) slot.tempo = tempo; else put(at + '.tempo', 'four counts: down, bottom, up, top, each 0 to 9 or X, e.g. "3-1-1-0"')
      }
    }
    if (ex?.increment === null) delete slot.inc
    else if (ex?.increment != null && !(ex.increment === base?.inc && unit === profileUnitOf(S))) {
      const inc = mode === 'time' ? check('increment', ex.increment, 1, 600) : check('increment', ex.increment, 0.1, 100)
      if (inc != null) slot.inc = mode === 'time' ? Math.round(inc) : stepToProfile(S, slot.id, inc, unit)
    }
    // Read back as it stands, it stays, also where it could not be given anew: "auto" or weights on
    // a hold that was done in reps before.
    const sameWarmups = base && ex?.warmup_sets != null && unit === profileUnitOf(S) && alike(slotFields(S, base).warmup_sets, ex.warmup_sets)
    if (given(ex?.warmup_sets) && !sameWarmups) setWarmups(S, slot, ex.warmup_sets, unit, at + '.warmup_sets', put)
    // An older app reads only the percent of an exact row, so it follows the work weight.
    else if (base && ownRowsOf(slot).some(r => r.w != null) && plannedLoad(S, slot) !== plannedLoad(S, base)) {
      const work = plannedLoad(S, slot)
      slot.warmupRows = slot.warmupRows.map(r => (r.w != null ? { ...r, wp: warmupPct(exactWarmupWeight(r, profileUnitOf(S)), work) } : r))
    }
  }
  // policy_override is how get_routine names the exercise's own rule (its policy is the one in
  // force, its own or inherited), so a routine passed back keeps following what it followed. Where
  // nothing progresses anyway (cardio, metres) "off" is what get_routine says and nothing to store.
  const rule = given(ex?.policy_override) ? ex.policy_override : ex?.policy
  const allowed = POLICIES_FOR[mode] || ['off']
  if (rule === null) delete slot.prog
  else if (rule != null && rule !== slot.prog && !(rule === 'off' && allowed.length === 1)) {
    if (!allowed.includes(rule)) put(at + '.policy', `must be one of ${allowed.join(', ')} for this exercise, or null to follow the routine`)
    else if (isPyramid(slot) && rule !== 'off') put(at + '.policy', 'an exercise with a target for every set does not progress on its own')
    else slot.prog = rule
  }
  if (ex?.note === null) delete slot.note
  else if (ex?.note != null && ex.note !== slot.note) { const n = clean(ex.note, ROUTINE_LIMITS.maxNote); if (n) slot.note = n; else delete slot.note }
  const out = base && base.id === hit.id ? asStored(base, slot) : slot
  if (given(ex?.group) && groups) groups.set(out, { g: ex.group, at: at + '.group' })
  return out
}
const toProfileExact = (w, unit) => (unit === 'lb' ? w * LB_TO_KG : w / LB_TO_KG)

// The slots a list of described exercises stands for. With `old` (an edit), each exercise named
// again takes the next unused slot of that exercise, so repeated slots keep their own settings.
function slotsOf(S, list, old, unit, field, problems, groups) {
  if (!Array.isArray(list) || !list.length) { problems.push({ field, problem: 'at least one exercise' }); return [] }
  if (list.length > ROUTINE_LIMITS.maxExercises) { problems.push({ field, problem: `at most ${ROUTINE_LIMITS.maxExercises}` }); return [] }
  const used = new Set()
  return list.map((ex, i) => {
    let base = null
    if (old) {
      const ref = ex?.exercise ?? ex?.id
      const id = ref == null ? null : (old.find((s, j) => !used.has(j) && s.id === ref) ? ref : resolveExercise(S, ref).id)
      const j = old.findIndex((s, k) => !used.has(k) && s.id === id)
      if (j >= 0) { used.add(j); base = old[j] }
    }
    return slotOf(S, ex, base, unit, `${field}[${i}]`, problems, { whole: !!old, groups })
  }).filter(Boolean)
}

// Single exercises of a routine changed where they stand: each edit names its exercise by position
// (from 1, as get_routine counts) or by exercise. The same exercise twice needs the position.
function editedSlots(S, list, old, unit, field, problems, groups) {
  if (!Array.isArray(list) || !list.length) { problems.push({ field, problem: 'at least one exercise' }); return old }
  const out = [...old]
  list.forEach((ex, i) => {
    const at = `${field}[${i}]`
    const ref = ex?.exercise ?? ex?.id
    const id = ref == null ? null : old.some(s => s.id === ref) ? ref : resolveExercise(S, ref).id
    let k
    if (ex?.position != null) {
      k = Number(ex.position) - 1
      if (!Number.isInteger(k) || !old[k]) { problems.push({ field: at + '.position', problem: `the routine has positions 1 to ${old.length}` }); return }
      if (ref != null && old[k].id !== id) { problems.push({ field: at + '.position', problem: 'another exercise stands at this position; read the routine again' , candidates: placesOf(S, old, s => s === old[k] || s.id === id) }); return }
    } else {
      if (ref == null) { problems.push({ field: at, problem: 'say which exercise: position (from get_routine) or exercise' }); return }
      const hits = old.map((s, j) => (s.id === id ? j : -1)).filter(j => j >= 0)
      if (hits.length !== 1) {
        problems.push({ field: at + '.exercise', input: ref, problem: hits.length ? 'the routine has this exercise more than once; pass position' : 'not in this routine; add it with add_exercises, or pass a position', candidates: placesOf(S, old, s => !hits.length || s.id === id) })
        return
      }
      k = hits[0]
    }
    const was = groups.get(out[k])
    const slot = slotOf(S, { ...ex, exercise: undefined, id: undefined }, out[k], unit, at, problems, { groups })
    if (!slot) return
    if (was && !groups.has(slot)) groups.set(slot, was)
    out[k] = slot
  })
  return out
}
const placesOf = (S, list, keep) => list.map((s, i) => ({ s, position: i + 1 })).filter(x => keep(x.s))
  .map(({ s, position }) => ({ position, id: s.id, name: resolveExercise(S, s.id).name || s.id }))

/**
 * The groups the call described, put onto the finished list (mutated): neighbours with one id
 * become a superset or a circuit. The name, the rest between rounds and the circuit are written the
 * way the editor writes them, on every member.
 */
function applyGroups(ex, groups, problems) {
  const wants = ex.map(s => groups.get(s))
  const byId = new Map()
  wants.forEach((x, i) => {
    if (!x) return
    if (x.g === null) { for (const k of ['sg', 'sgName', 'sgRest', 'sgCircuit']) delete ex[i][k]; return }
    const id = clean(String(x.g?.id ?? ''), 40)
    if (!id) { problems.push({ field: x.at + '.id', problem: 'exercises of one group share an id, any short word' }); return }
    const g = byId.get(id) || { at: x.at, members: [], said: {} }
    g.members.push(i)
    for (const k of ['type', 'rounds', 'rest_sec', 'gap_sec', 'name']) {
      const v = x.g[k]
      if (v === undefined) continue
      if (k in g.said && g.said[k] !== v) problems.push({ field: `${x.at}.${k}`, problem: 'the exercises of one group say different things here' })
      g.said[k] = v
    }
    byId.set(id, g)
  })
  for (const [id, { at, members, said }] of byId) {
    const put = (k, problem) => problems.push({ field: at + k, problem })
    const range = (k, lo, hi) => { const v = said[k]; if (v == null) return true; if (num(v) != null && v >= lo && v <= hi) return true; put('.' + k, `must be ${lo} to ${hi}`); return false }
    if (said.type != null && !GROUP_TYPES.includes(said.type)) { put('.type', 'superset or circuit'); continue }
    if (![range('rounds', 1, ROUTINE_LIMITS.maxRounds), range('rest_sec', 0, ROUTINE_LIMITS.maxRestSec), range('gap_sec', 0, ROUTINE_LIMITS.maxGapSec)].every(Boolean)) continue
    // The id a stored group is read by is its own; a new word gets a tag no other routine has, or
    // two routines trained on one day would run together.
    const sg = ex.some(e => e.sg === id) ? id : `sg-${id.replace(/[^\w]/g, '').slice(0, 10)}-${Math.random().toString(36).slice(2, 6)}`
    for (const i of members) ex[i].sg = sg
    const unit = ex.map((e, i) => (e.sg === sg ? i : -1)).filter(i => i >= 0)
    if (unit[unit.length - 1] - unit[0] + 1 !== unit.length) { put('', 'the exercises of one group have to stand next to each other in the list'); continue }
    const now = circuitOf(ex, unit)
    const type = said.type || now?.mode || 'superset'
    if (type !== 'superset' && type !== 'circuit' && type !== now?.mode) { put('.type', `${type} is set up in the app; here a group is a superset or a circuit`); continue }
    if (type === 'superset' && unit.length < 2) { put('', 'a superset takes two exercises or more, next to each other, with the same id'); continue }
    const meta = supersetMeta(ex, unit)
    setSupersetMeta(ex, sg, { name: said.name === undefined ? meta.name : said.name, rest: said.rest_sec === undefined ? meta.rest : said.rest_sec })
    let rounds = said.rounds
    if (type === 'circuit') {
      const was = now?.mode === 'circuit' ? now : null
      rounds = said.rounds ?? was?.rounds ?? Math.max(...unit.map(i => Math.round(ex[i].sets) || 1))
      const cfg = { mode: 'circuit', rounds, gap: said.gap_sec ?? was?.gap ?? defaultCircuit('circuit').gap }
      if (!was || was.rounds !== cfg.rounds || was.gap !== cfg.gap) setCircuit(ex, sg, cfg)
      else if (said.rounds == null) rounds = null
    } else if (type === 'superset' && now) setCircuit(ex, sg, null)
    if (rounds != null && (type === 'superset' || type === 'circuit')) {
      for (const i of unit) {
        if (isPyramid(ex[i]) && ex[i].pyramid.length !== rounds) put('.rounds', 'an exercise with a target for every set needs as many set_targets as the group has rounds')
        else ex[i].sets = rounds
      }
    }
  }
}

// The finished list: fresh copies, the described groups on, a tag nobody shares any more off.
function finishedList(list, groups, problems) {
  const ex = list.map(s => { const c = { ...s }; if (groups.has(s)) groups.set(c, groups.get(s)); return c })
  applyGroups(ex, groups, problems)
  if (problems.length) return ex
  cleanupSg(ex)
  return ex.map((s, i) => asStored(list[i], s))
}

/**
 * One slot's settings under the names create_routine and update_routine take, for reading back:
 * everything here can be passed back as it is. reps stays the stored number (both sides together),
 * with reps_per_side and reps_min_per_side beside it; set_targets are per side. `list` is the routine's whole list.
 */
export function slotFields(S, slot, list = []) {
  const mode = modeOf(slot)
  const out = {}
  const side = isPerSide(slot)
  if (side && mode !== 'cardio' && mode !== 'distance') out.side = true
  if (mode === 'reps') {
    if (side && slot.reps > 0) out.reps_per_side = slot.reps / 2
    if (isPyramid(slot)) {
      out.set_targets = slot.pyramid.map((r, i) => ({
        ...(slot.pyramidWeight?.[i] > 0 ? { weight: slot.pyramidWeight[i] } : {}),
        reps: typeof r === 'number' && side ? r / 2 : r,
        ...(slot.pyramidRest?.[i] > 0 ? { rest_sec: slot.pyramidRest[i] } : {}),
      }))
    } else if (slot.repsMin > 0) Object.assign(out, { reps_min: slot.repsMin }, side ? { reps_min_per_side: slot.repsMin / 2 } : {})
    const tempo = normalizeTempo(slot.tempo)
    if (tempo) out.tempo = tempo
  }
  if (mode === 'time' && slot.sec > 0) out.seconds = slot.sec
  if (mode === 'distance') out.metres = metresOf(slot)
  if (mode === 'cardio') {
    if (slot.min > 0) out.minutes = slot.min
    if (slot.speed > 0) Object.assign(out, { speed: slot.speed, speed_unit: 'kmh' })
    if (slot.incline > 0) out.incline = slot.incline
    if (slot.level > 0) out.level = slot.level
  } else {
    const own = warmupModeOf(slot)
    if (own === 'none') out.warmup_sets = 0
    else if (own === 'auto') out.warmup_sets = 'auto'
    else if (own === 'own') {
      const unit = profileUnitOf(S)
      out.warmup_sets = ownRowsOf(slot).map(r => (r.w != null ? { weight: exactWarmupWeight(r, unit), reps: r.r } : r.wb ? { bar: true, reps: r.r } : { percent: r.wp, reps: r.r }))
      if (!out.warmup_sets.length) out.warmup_sets = 0
    } else if (slot.warmupSets > 0) out.warmup_sets = Math.min(MAX_PLANNED_WARMUPS, Math.round(slot.warmupSets))
    const aim = effortFields(slot)
    if (aim.tRir != null) out.target_rir = aim.tRir
    else if (aim.rpeMin) out.target_rpe = aim.rpeMin
    if (slot.inc > 0) out.increment = slot.inc
  }
  if (slot.sg) {
    const unit = list.map((e, i) => (e?.sg === slot.sg ? i : -1)).filter(i => i >= 0)
    const meta = supersetMeta(list, unit), cc = circuitOf(list, unit)
    out.group = {
      id: slot.sg, type: cc?.mode || 'superset',
      ...(cc?.mode === 'circuit' ? { rounds: cc.rounds, gap_sec: cc.gap } : {}),
      ...(meta.rest ? { rest_sec: meta.rest } : {}), ...(meta.name ? { name: meta.name } : {}),
    }
  }
  return out
}

function placeOnWeekdays(S, id, days) {
  S.week = S.week && typeof S.week === 'object' ? S.week : {}
  for (let d = 0; d < 7; d++) {
    const ids = [].concat(S.week[d] ?? []).filter(x => x != null && x !== '')
    const has = ids.includes(id)
    const want = days.includes(d)
    if (has === want) continue
    const next = want ? [...ids, id] : ids.filter(x => x !== id)
    if (next.length) S.week[d] = next; else delete S.week[d]
  }
}

/**
 * A new routine into `S` (mutated). `input`: { name, exercises: [{ exercise, sets?, reps? | seconds?,
 * weight?, rest_sec?, note?, … }], weekdays?, unit? }: every field of slotOf. → { routine } or { problems } (S untouched).
 */
export function createRoutine(S, input, { id } = {}) {
  const problems = []
  const name = clean(input?.name, ROUTINE_LIMITS.maxName)
  if (!name) problems.push({ field: 'name', problem: 'a routine needs a name' })
  if ((S.routines || []).some(r => r && String(r.name || '').toLowerCase() === name.toLowerCase())) {
    problems.push({ field: 'name', problem: 'a routine with this name exists already; update it, or pick another name' })
  }
  const unit = input?.unit === 'lb' || input?.unit === 'kg' ? input.unit : S.unit === 'lb' ? 'lb' : 'kg'
  const groups = new Map()
  const ex = finishedList(slotsOf(S, input?.exercises, null, unit, 'exercises', problems, groups), groups, problems)
  const days = input?.weekdays == null ? { days: null } : weekdaysOf(input.weekdays)
  if (days.problem) problems.push({ field: 'weekdays', problem: days.problem })
  if (problems.length) return { problems }
  const routine = { id: id || 'mr' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, emoji: 'figureStrength', ex }
  S.routines = [...(S.routines || []), routine]
  if (days.days) placeOnWeekdays(S, routine.id, days.days)
  return { routine }
}

/**
 * An existing routine changed in `S` (mutated). `patch`: { name?, exercises? (the whole new list),
 * edit_exercises? (single ones changed where they stand: { position | exercise, …fields }),
 * add_exercises? (appended), weekdays? (the days it is on, all of them), unit? }.
 */
export function updateRoutine(S, routineId, patch) {
  const i = (S.routines || []).findIndex(r => r && r.id === routineId)
  if (i < 0) return { problems: [{ field: 'routine_id', problem: 'no routine with this id; list_routines has them' }] }
  const old = S.routines[i]
  const problems = []
  const next = { ...old }
  if (patch?.name != null) {
    const name = clean(patch.name, ROUTINE_LIMITS.maxName)
    if (!name) problems.push({ field: 'name', problem: 'a routine needs a name' })
    else if (S.routines.some((r, j) => j !== i && r && String(r.name || '').toLowerCase() === name.toLowerCase())) problems.push({ field: 'name', problem: 'another routine has this name' })
    else next.name = name
  }
  const unit = patch?.unit === 'lb' || patch?.unit === 'kg' ? patch.unit : S.unit === 'lb' ? 'lb' : 'kg'
  const oldEx = Array.isArray(old.ex) ? old.ex : []
  const groups = new Map()
  if (patch?.exercises != null && patch?.edit_exercises != null) problems.push({ field: 'edit_exercises', problem: 'pass the whole new list (exercises) or edits of single exercises (edit_exercises), not both' })
  else if (patch?.exercises != null) next.ex = slotsOf(S, patch.exercises, oldEx, unit, 'exercises', problems, groups)
  else if (patch?.edit_exercises != null) next.ex = editedSlots(S, patch.edit_exercises, oldEx, unit, 'edit_exercises', problems, groups)
  if (patch?.add_exercises != null) next.ex = [...(next.ex || oldEx), ...slotsOf(S, patch.add_exercises, null, unit, 'add_exercises', problems, groups)]
  if ((next.ex || []).length > ROUTINE_LIMITS.maxExercises) problems.push({ field: 'exercises', problem: `at most ${ROUTINE_LIMITS.maxExercises}` })
  const days = patch?.weekdays == null ? { days: null } : weekdaysOf(patch.weekdays)
  if (days.problem) problems.push({ field: 'weekdays', problem: days.problem })
  if (days.days?.length && isArchived(old)) problems.push({ code: 'archived-routine', field: 'weekdays', problem: 'this routine is in the archive, so it cannot be planned; bring it back first' })
  if (next.ex !== old.ex && !problems.length) next.ex = finishedList(next.ex, groups, problems)
  if (problems.length) return { problems }
  const routines = [...S.routines]
  routines[i] = next
  S.routines = routines
  if (days.days) placeOnWeekdays(S, routineId, days.days)
  return { routine: next }
}

/** A routine gone from `S` (mutated), off every weekday and date it was planned on. */
export function removeRoutine(S, routineId) {
  const r = (S.routines || []).find(x => x && x.id === routineId)
  if (!r) return { problems: [{ field: 'routine_id', problem: 'no routine with this id; list_routines has them' }] }
  S.routines = [...S.routines]
  S.week = { ...(S.week || {}) }
  S.dayPlan = { ...(S.dayPlan || {}) }
  const dropped = deleteRoutine(S, routineId)
  return { routine: r, dropped }
}

/** The weekdays a routine is planned on, as names. */
export const routineWeekdays = (S, id) => WEEKDAYS.filter((_, d) => [].concat(S?.week?.[d] ?? []).includes(id))
