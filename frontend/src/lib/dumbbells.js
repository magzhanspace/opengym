// Dumbbells and kettlebells: what a logged weight means (issue #474).
//
// A dumbbell bench press logged at 20 kg can mean one 20 kg bell in each hand or two 10s. The
// app never asked, and everything that reads weights took the number at face value: volume is
// weight × reps, the 1RM is estimated from it, records and progression compare it as it stands.
// So the default, 'as', is exactly that and nothing more: "as entered", counted once, the way
// every set logged before this file existed was counted. Nothing in history is reinterpreted.
//
// An exercise can say what it means instead:
//   'each'  — the weight of one bell. Volume counts both (× 2), unless the exercise is done one
//             arm at a time (per side, or "one arm" / "single arm" in its name): then one bell
//             is all there is, and it counts once.
//   'total' — both bells together. Counted once, as today; the label says so.
// The choice lives on the routine's exercise (cfg.dbLoad, routine-specific) or as the exercise's
// own default (S.dbLoad[exId] = { mode, _ts }, stamped like S.loadKind so a sync keeps the last
// choice). A session stamps the meaning it was logged with on the entry's target, so changing
// the setting later applies from then on and never rewrites what a past set meant.
//
// Records, the 1RM and progression compare like with like: a session logged as 'total' read by
// an exercise that is now 'each' is halved first (and the other way round). Sets logged as
// entered are never converted — nothing says which they meant — so they compare as they always
// did.
//
// The dumbbell inventory (issue #376) is here too: the weights you own, per unit like the plate
// inventory (S.dumbbells[unit] = { weights, _ts }). With one, a dumbbell exercise's progression,
// deloads, warm-ups, drops and stepper land on bells you have instead of on the increment's grid;
// without one nothing changes.
//
// A machine's own weight stack (issue #688) works the same way, per exercise: the weights a
// LifeFitness fly really has (5, 11.3, 18.1 …), as S.stackWeights[exId] = { unit, weights, _ts }.
// It wins over the rack on that one exercise, since it is what that machine really has.
//
// Everything else that is loaded can say what its weight means too (lib/load-type.js): S.loadType
// [exId] = { mode, _ts }, 'total' | 'per_side' | 'per_hand' | 'bodyweight_plus'. A session stamps it
// on the target the same way (target.loadType, target.loadBase, the empty bar, sled or frame, for per
// side, and target.loadUnit, the unit of that profile then: units.js basesInUnit), and it reads here as one more meaning: 'per_hand' is 'each', 'total' is 'total', and
// 'per_side' is the plates on one side, so the load is that twice plus the base once.
//
// Only lib/exercises.js and lib/bar.js are imported, so history.js, progression.js and plates.js can
// all use this file without a cycle.

import { exerciseOf as exOf, isBodyweightEq, isAssisted } from './exercises.js'
import { usesBar, barWeightFor, hasBarOverride } from './bar.js'
import { convertExact, exUnitPin, EXACT_STORE } from './units.js'

const unitOf = S => (S?.unit === 'lb' ? 'lb' : 'kg')
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const tidy = w => Math.round(w * 1000) / 1000

/** Equipment you hold one of in each hand. */
export const BELL_EQ = new Set(['dumbbell', 'kettlebell'])
/** Whether the meaning of the weight is worth asking about for this exercise (object or id). */
export const isBellEx = exOrId => BELL_EQ.has(exOf(exOrId)?.eq)

/** A stored meaning ('as' | 'each' | 'total'), or null when there is none. S.dbLoad holds `{ mode, _ts }`. */
export function dbLoadOf(value) {
  const m = isMap(value) ? value.mode : value
  return m === 'each' || m === 'total' || m === 'as' ? m : null
}

// The load types as meanings, and back.
const MEANS = new Map([['total', 'total'], ['per_hand', 'each'], ['per_side', 'per_side'], ['bodyweight_plus', 'as']])
const TYPE_OF = new Map([['total', 'total'], ['each', 'per_hand'], ['per_side', 'per_side']])
/** The load type stored for an exercise that is no dumbbell lift ('total', 'per_side', 'per_hand', 'bodyweight_plus'), or null. */
export function storedLoadType(S, exId) {
  const v = isMap(S?.loadType) && Object.hasOwn(S.loadType, exId) ? S.loadType[exId] : null
  return MEANS.has(v?.mode) ? v.mode : null
}
/**
 * The stored load type as far as it says anything for `cfg`: a bell has S.dbLoad, an assistance
 * machine's number is help, and the weight of a bodyweight slot is on top of the body already.
 */
export function ownLoadType(S, cfg) {
  if (!cfg?.id || isBellEx(cfg.id) || isAssisted(cfg)) return null
  if (cfg.bodyweight != null ? cfg.bodyweight : isBodyweightEq(cfg.id)) return null
  return storedLoadType(S, cfg.id)
}
/** What a stamped target (or a slot) says its weight means, or null when it says nothing. */
export const meaningOf = cfg => MEANS.get(cfg?.loadType) || dbLoadOf(cfg?.dbLoad)
/** The stamp a target carries, to put on another one: any of dbLoad, loadType, loadBase and loadUnit. */
export const stampOf = target => Object.fromEntries(['dbLoad', 'loadType', 'loadBase', 'loadUnit'].filter(k => target?.[k] != null).map(k => [k, target[k]]))
/** `target` with the stamp `from` carries in place of its own. */
export function withStampOf(target, from) {
  const { dbLoad: _d, loadType: _t, loadBase: _b, loadUnit: _u, ...rest } = target || {}
  return { ...rest, ...stampOf(from) }
}
/** The empty bar, sled or frame of an exercise in the profile's unit, or null when nobody has said:
 *  S.barWeights, the base the plate line counts from (lib/plates.js), else the bar's own default. An exercise in a
 *  unit of its own is on that unit's bar, stored as its weights are (ex-unit.js): 45 lb is 20.4117 kg. */
export function loadBaseOf(S, exId) {
  if (usesBar(exId)) {
    const unit = exUnitPin(S, exId)
    if (!unit || unit === unitOf(S) || hasBarOverride(S, exId)) return barWeightFor(S, exId)
    return convertExact(barWeightFor({ ...S, unit }, exId), unit, unitOf(S), EXACT_STORE)
  }
  const own = S?.barWeights?.[exId]
  return typeof own === 'number' && Number.isFinite(own) && own >= 0 ? own : null
}

/**
 * What a weight means for this exercise right now: a session's own stamp or the routine's own choice
 * (cfg.dbLoad), else the exercise's default (S.loadType, S.dbLoad), else 'as' (as entered, today's
 * behaviour).
 */
export function dbLoadFor(S, cfgOrId) {
  const cfg = typeof cfgOrId === 'string' ? { id: cfgOrId } : (cfgOrId || {})
  return meaningOf(cfg) || MEANS.get(ownLoadType(S, cfg)) || dbLoadOf(S?.dbLoad?.[cfg.id]) || 'as'
}

/**
 * S.dbLoad with the exercise's default set to `mode`. Going back to "as entered" is a stamped
 * null rather than a deleted key, so it wins a sync against the other device's older choice.
 */
export const withDbLoad = (map, exId, mode, now = Date.now()) =>
  ({ ...(isMap(map) ? map : {}), [exId]: { mode: mode === 'each' || mode === 'total' ? mode : null, _ts: now } })

// One arm at a time means one bell, whatever the setting says. "Alternating" curls still hold
// two, so only the words that say a single arm or hand count.
const ONE_ARM = /\b(one|single)[- ]?(arm|hand|handed)\b/i

/** Whether this exercise uses a single bell: logged per side, or named one-arm. */
export const isOneArm = cfg => !!cfg?.side || ONE_ARM.test(exOf(cfg?.id)?.n || '')
/** How many bells are lifted at once: 1 for one-arm work, else 2. */
export const bellsIn = cfg => (isOneArm(cfg) ? 1 : 2)
/** How many loaded sides are lifted at once: both on a bar or a sled, even on one leg; one on a
 *  lever machine worked one arm at a time, whose arms move on their own. */
export const sidesIn = cfg => (isOneArm(cfg) && exOf(cfg?.id)?.eq === 'leverage machine' ? 1 : 2)

/**
 * A freestyle entry's target with the meaning it is logged in stamped on it, as buildPlannedEntry
 * stamps a planned one: `cfg` as it is when the exercise is "as entered".
 */
export function withMeaning(S, cfg, id = cfg?.id) {
  // A load type is only ever the exercise's own: one that came along on a copied target is not kept.
  const { loadType: _type, loadBase: _base, loadUnit: _unit, ...rest } = cfg || {}
  const type = ownLoadType(S, { ...rest, id })
  if (type) {
    const base = type === 'per_side' ? loadBaseOf(S, id) : null
    const { dbLoad: _bells, ...own } = rest
    return { ...own, loadType: type, ...(base != null ? { loadBase: base } : {}), ...(type === 'per_side' || type === 'per_hand' ? { loadUnit: unitOf(S) } : {}) }
  }
  const m = dbLoadFor(S, { ...rest, id })
  return m === 'as' ? rest : { ...rest, dbLoad: m }
}

/** The meaning a logged entry was saved with: its target's stamp, 'as' when it has none. */
export const entryDbLoad = entry => meaningOf(entry?.target) || 'as'
const cfgOfEntry = entry => ({ ...(entry?.target || {}), id: entry?.id })

/** What one logged kilo of this entry is worth in volume: 2 for "each" on two bells, else 1. An
 *  entry logged per side has a base to add as well: loadedWeight. */
export const volumeFactor = entry =>
  (entryDbLoad(entry) === 'each' ? bellsIn(cfgOfEntry(entry)) : 1)
const sideLoad = cfg => { const n = sidesIn(cfg), base = Math.max(0, Number(cfg?.loadBase) || 0); return w => w * n + base }
/** For an entry logged per side, what turns the weight on one side into the whole load (both sides
 *  and the base once); null for every other entry. */
export const loadedWeight = entry => (entryDbLoad(entry) === 'per_side' ? sideLoad(cfgOfEntry(entry)) : null)

/**
 * The factor that turns a weight meant as `from` into the same load meant as `to`. Only the two
 * explicit meanings convert; "as entered" is taken at face value both ways, and a one-arm
 * exercise has one bell, so each and total are the same number there.
 */
export function meaningFactor(from, to, cfg) {
  if (from === to || from === 'as' || to === 'as' || !from || !to) return 1
  const n = bellsIn(cfg)
  if (n === 1) return 1
  return from === 'each' ? n : 1 / n
}

const scaleRow = (row, f) => {
  if (!isMap(row)) return row
  const out = { ...row }
  if (Number.isFinite(Number(row.w)) && row.w != null) out.w = f(Number(row.w))
  if (Array.isArray(row.drops)) out.drops = row.drops.map(d => (isMap(d) ? { ...d, w: f(Number(d.w) || 0) } : d))
  if (isMap(row.sides)) out.sides = Object.fromEntries(Object.entries(row.sides).map(([k, s]) => [k, scaleRow(s, f)]))
  return out
}
/** For a weight that is the plates on one side of a known base: what makes the whole load of it, and
 *  the way back. Null for every other weight, where the two are in proportion. */
export function loadParts(cfg) {
  const base = Number(cfg?.loadBase) || 0
  if (meaningOf(cfg) !== 'per_side' || !(base > 0)) return null
  const n = sidesIn(cfg)
  return { whole: w => w * n + base, part: total => (total - base) / n }
}

// What turns a weight of `cfg` meant as `from` into the same load meant as `to` (with `base` under
// it, for per side), or null when nothing converts. Two machines with another frame each are not
// the same plates; a frame nobody has weighed leaves them as they are.
function convertFn(from, to, cfg, base) {
  if (from === 'per_side' && to === 'per_side') {
    const own = cfg.loadBase
    if (own == null || base == null || Math.abs(own - base) < 0.05) return null
    return w => tidy(Math.max(0, w + (own - base) / sidesIn(cfg)))
  }
  if (from !== 'per_side' && to !== 'per_side') {
    const f = meaningFactor(from, to, cfg)
    return f === 1 ? null : w => tidy(w * f)
  }
  if (from === to || from === 'as' || to === 'as' || !from || !to) return null
  const whole = from === 'per_side' ? sideLoad(cfg) : w => w * (from === 'each' ? bellsIn(cfg) : 1)
  const part = to === 'per_side' ? w => Math.max(0, (w - (Number(base) || 0)) / sidesIn(cfg)) : w => w / (to === 'each' ? bellsIn(cfg) : 1)
  return w => tidy(part(whole(w)))
}

/**
 * What a logged entry's weights are compared in: { as, base }, its meaning and, per side, the empty
 * bar or machine it was done on. Everything below that reads weights "as" something takes this, or a
 * meaning alone, which is read on the bar or machine as it is now (readingOf).
 */
export const entryReading = entry => {
  const as = entryDbLoad(entry)
  return { as, base: as === 'per_side' ? entry.target.loadBase ?? null : null }
}
/** `as` (a meaning, a reading, or nothing: the exercise's own) as { as, base }. */
export function readingOf(S, exId, as) {
  if (isMap(as)) return as
  const to = as ?? currentDbLoad(S, exId)
  return { as: to, base: to === 'per_side' ? loadBaseOf(S, exId) : null }
}

/**
 * The entry with its weights read as `to`: a converted copy when the meanings differ (see
 * meaningFactor) or the machines do, the entry itself otherwise. For comparing, never for storing:
 * the one way every record, best and 1RM is held against another. `base` is the empty bar or machine
 * a per-side weight sits on; an entry logged per side brings its own. `to` may be a reading.
 */
export function entryAs(entry, to, base = null) {
  if (isMap(to)) return entryAs(entry, to.as, to.base)
  const f = convertFn(entryDbLoad(entry), to, cfgOfEntry(entry), base)
  if (!f) return entry
  const { dbLoad: _d, loadType: _t, loadBase: _b, loadUnit: _u, ...target } = entry.target || {}
  const stamp = isBellEx(entry.id) ? { dbLoad: to } : { loadType: TYPE_OF.get(to), ...(to === 'per_side' && base != null ? { loadBase: base } : {}) }
  const out = { ...entry, target: { ...target, ...stamp }, sets: (entry.sets || []).map(s => scaleRow(s, f)) }
  if (Number(entry.topW) > 0) out.topW = f(entry.topW)
  return out
}

/** A workout with every entry of `exId` read as `to` (entryAs); the workout itself when nothing changes. */
export function workoutAs(w, exId, to, base = null) {
  if (isMap(to)) return workoutAs(w, exId, to.as, to.base)
  if (!to || to === 'as' || !Array.isArray(w?.entries)) return w
  let changed = false
  const entries = w.entries.map(e => {
    if (e?.id !== exId) return e
    const next = entryAs(e, to, base)
    if (next !== e) changed = true
    return next
  })
  return changed ? { ...w, entries } : w
}

/**
 * The state with one exercise's history read as `to`, for the readers that compare it: records,
 * the 1RM, the progression that builds today's rows. The state itself when nothing converts,
 * which is always the case for an exercise that never chose a meaning.
 */
export function historyAs(S, exId, to) {
  if (!S || !to || (to.as ?? to) === 'as' || !Array.isArray(S.workouts)) return S
  let changed = false
  const reading = readingOf(S, exId, to)
  const workouts = S.workouts.map(w => {
    const next = workoutAs(w, exId, reading)
    if (next !== w) changed = true
    return next
  })
  return changed ? { ...S, workouts } : S
}

/**
 * The meaning an exercise's history is read in when no session is asking: the exercise's own
 * default, else the meaning it was last logged with, else 'as'.
 */
export function currentDbLoad(S, exId) {
  const own = MEANS.get(ownLoadType(S, { id: exId })) || dbLoadOf(S?.dbLoad?.[exId])
  if (own) return own
  const ws = Array.isArray(S?.workouts) ? S.workouts : []
  for (let i = ws.length - 1; i >= 0; i--) {
    const list = Array.isArray(ws[i]?.entries) ? ws[i].entries : []
    for (let j = list.length - 1; j >= 0; j--) if (list[j]?.id === exId && meaningOf(list[j]?.target)) return entryDbLoad(list[j])
  }
  return 'as'
}

// ---- dumbbell inventory (issue #376) ---------------------------------------------------------

/** The quick lists the inventory editor offers, per unit: 2–50 kg in 2s, 5–100 lb in 5s. */
export const DB_PRESETS = { kg: { from: 2, to: 50, step: 2 }, lb: { from: 5, to: 100, step: 5 } }
export const presetWeights = unit => {
  const p = DB_PRESETS[unit === 'lb' ? 'lb' : 'kg']
  const out = []
  for (let w = p.from; w <= p.to + 1e-9; w += p.step) out.push(tidy(w))
  return out
}
/** Sorted, de-duplicated, positive weights out of anything list-shaped. */
export const cleanWeights = list => [...new Set((Array.isArray(list) ? list : [])
  .map(Number).filter(w => Number.isFinite(w) && w > 0 && w < 10000).map(tidy))].sort((a, b) => a - b)

/** The dumbbells this profile owns for its unit, lightest first; [] when it has not said. */
export const dumbbellsOf = S => cleanWeights(S?.dumbbells?.[unitOf(S)]?.weights)
/** Whether this profile has listed its dumbbells for its unit. */
export const ownsDumbbells = S => dumbbellsOf(S).length > 0

/**
 * S.dumbbells with the profile's unit set to `weights`, stamped. An empty list is "no inventory"
 * again, kept as a stamped entry (like the standard plate set) so it wins a sync too. Kept per
 * unit and never converted: a 20 lb bell is not a 9.07 kg one.
 */
export const withDumbbells = (S, weights, now = Date.now()) =>
  ({ ...(isMap(S?.dumbbells) ? S.dumbbells : {}), [unitOf(S)]: { weights: cleanWeights(weights), _ts: now } })

// "I own no dumbbells" (Discord, deamondo): an empty list means any weight, so owning none is a
// switch of its own. It sits in the same stamped map under `none` ({ on, _ts }), not under a unit,
// since no bells is no bells in kg and lb alike; the map's per-key merge keeps the last flip.
// lib/equipment.js then keeps dumbbell lifts out like missing equipment, and the Coach's library
// (api/shared/library.js) reads the same key.
/** Whether this profile said it owns no dumbbells at all. */
export const ownsNoDumbbells = S => S?.dumbbells?.none?.on === true
/** S.dumbbells with the "none" switch set, stamped. Off is kept as a stamped false, so it wins a sync. */
export const withNoDumbbells = (S, on, now = Date.now()) =>
  ({ ...(isMap(S?.dumbbells) ? S.dumbbells : {}), none: { on: !!on, _ts: now } })

/**
 * The loads this exercise can be done at with the bells you own, lightest first, in the unit and
 * meaning the sets are logged in; null when the inventory does not apply and the increment's grid
 * stays in charge. Only dumbbell exercises with a load of their own: an added-weight (bodyweight)
 * entry or a kettlebell keeps its grid. An exercise logged as both bells together on two bells
 * moves in pairs (2 × each weight); every other meaning moves one bell at a time.
 */
export function ownedWeightsFor(S, cfg) {
  const bw = cfg?.bodyweight != null ? !!cfg.bodyweight : isBodyweightEq(cfg?.id)
  if (bw) return null
  // An assistance machine's stack is help, not load, and its progression runs the other way.
  const stack = isAssisted({ ...(cfg || {}) }) ? [] : stackOf(S, cfg?.id)
  if (stack.length) return stack
  const ex = exOf(cfg?.id)
  if (ex?.eq !== 'dumbbell') return null
  const ws = dumbbellsOf(S)
  if (!ws.length) return null
  return dbLoadFor(S, cfg) === 'total' && bellsIn(cfg) === 2 ? ws.map(w => tidy(w * 2)) : ws
}

/** Which list ownedWeightsFor answers from: 'stack', 'dumbbells', or null for the increment. */
export function ownedKindFor(S, cfg) {
  if (!ownedWeightsFor(S, cfg)) return null
  return stackOf(S, cfg?.id).length ? 'stack' : 'dumbbells'
}

// ---- a machine's own weight stack (issue #688) -------------------------------------------------

/** Equipment with a pin-selected stack of its own. Your own exercises can have one too. */
export const STACK_EQ = new Set(['leverage machine', 'cable', 'sled machine'])
/** Whether the exercise (object or id) gets the stack editor: a machine or cable, not assistance. */
export function canHaveStack(exOrId) {
  const ex = typeof exOrId === 'string' ? exOf(exOrId) : exOrId
  if (!ex || isAssisted(ex)) return false
  return STACK_EQ.has(ex.eq) || ex.custom === true
}

/**
 * The weights this exercise's machine has, lightest first, in the profile's unit; [] when none
 * are listed. Kept in the unit they were typed in, so a stack entered in kg and read by a profile
 * now in lb is converted (to the tenth), not reinterpreted: the plates on the machine stay put.
 */
export function stackOf(S, exId) {
  const e = isMap(S?.stackWeights) ? S.stackWeights[exId] : null
  if (!isMap(e)) return []
  const ws = cleanWeights(e.weights)
  const from = e.unit === 'lb' ? 'lb' : 'kg', to = unitOf(S)
  if (from === to) return ws
  return cleanWeights(ws.map(w => Math.round((to === 'lb' ? w / LB_KG : w * LB_KG) * 10) / 10))
}
const LB_KG = 0.45359237

/**
 * S.stackWeights with this exercise's list set to `weights` in the profile's unit, stamped. An
 * empty list is "no stack" again, kept as a stamped entry so the clear wins a sync too.
 */
export function withStack(S, exId, weights, now = Date.now()) {
  const ws = cleanWeights(weights)
  return { ...(isMap(S?.stackWeights) ? S.stackWeights : {}), [exId]: ws.length ? { unit: unitOf(S), weights: ws, _ts: now } : { _ts: now } }
}

/** An even stack for the quick fill: `count` weights from `first` (or `step` when 0) up by `step`. */
export function stackFromStep(first, step, count) {
  const a = Number(first) || 0, d = Number(step) || 0, n = Math.min(100, Math.max(0, Math.floor(Number(count) || 0)))
  if (!(d > 0)) return []
  const out = []
  for (let i = 0; i < n; i++) out.push(tidy((a > 0 ? a : d) + d * i))
  return cleanWeights(out)
}

/**
 * Several weights typed or pasted at once (#926): one per line, or separated by commas, semicolons
 * or spaces ("5, 11.3, 18.1" or a column copied from a sheet). `decimalComma` is whether this
 * language writes 2,5 for two and a half; then a comma between two digits is that decimal comma
 * and only a comma with a space after it, a line break, a semicolon or a space separates. Units
 * typed along ("20 kg") are ignored. Returns the clean list: sorted, no duplicates, nothing <= 0.
 */
export function parseWeightList(text, decimalComma = false) {
  let s = String(text || '').replace(/(kg|lbs?)\b/gi, ' ').replace(/[،，、；]/g, ' ')
  s = decimalComma ? s.replace(/,(?=\s|$)/g, ' ') : s.replace(/,/g, ' ')
  return cleanWeights(s.split(/[\s;]+/).filter(Boolean).map(tok => {
    const n = tok.replace(',', '.')
    return /^\d*\.?\d+$/.test(n) ? Number(n) : NaN
  }))
}

const EPS = 1e-6
/** The `n`-th owned weight above `w` (the nearest one for an off-list weight); null past the heaviest. */
export function ownedUp(ws, w, n = 1) {
  const above = (ws || []).filter(x => x > (Number(w) || 0) + EPS)
  if (!above.length) return null
  return above[Math.min(n, above.length) - 1]
}
/** The nearest owned weight below `w`; null under the lightest. */
export function ownedDown(ws, w) {
  const below = (ws || []).filter(x => x < (Number(w) || 0) - EPS)
  return below.length ? below[below.length - 1] : null
}
/** The heaviest owned weight at or under `x`, else the lightest you have. */
export function ownedFloor(ws, x) {
  const list = ws || []
  const under = list.filter(v => v <= x + EPS)
  return under.length ? under[under.length - 1] : (list[0] ?? 0)
}
/** One tap of a stepper over owned weights: the neighbour in that direction, or where it is at either end. */
export function stepOwned(ws, v, dir) {
  const next = dir > 0 ? ownedUp(ws, v) : ownedDown(ws, v)
  return next ?? (Number(v) || 0)
}
/**
 * A deload over owned weights: the owned weight nearest `w × factor` that is lighter than `w`,
 * the heavier of two equally near. With nothing lighter it holds `w`.
 */
export function ownedDeload(ws, w, factor) {
  const below = (ws || []).filter(x => x < w - EPS)
  if (!below.length) return w
  const ideal = w * factor
  return below.reduce((best, x) => (Math.abs(x - ideal) < Math.abs(best - ideal) - EPS || (Math.abs(x - ideal) <= Math.abs(best - ideal) + EPS && x > best) ? x : best), below[0])
}
/**
 * The owned weights either side of an ideal load, for the Epley deload (progression.js
 * selectDeloadCandidate): the nearest at or under it and the nearest at or over it, never above
 * `max` (or at it, when `strict`).
 */
export function ownedAround(ideal, ws, max, strict) {
  if (!(ideal > 0) || !(max > 0)) return []
  const ok = (ws || []).filter(x => x > 0 && x <= max + 1e-9 && (!strict || x < max - 1e-9))
  const low = ok.filter(x => x <= ideal + EPS).pop()
  const high = ok.find(x => x >= ideal - EPS)
  return [...new Set([low, high].filter(x => x != null))].sort((a, b) => a - b)
}
