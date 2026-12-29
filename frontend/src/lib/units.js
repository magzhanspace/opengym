// Converting a profile between kg and lb. Until now the unit switch only relabelled the numbers
// (60 kg became "60 lb", issue #22); this walks every stored weight once. Rounded to what a gym
// can load: lb to the nearest 0.5, kg to the nearest 0.25 — enough that a value converted there
// and back lands where it started for any plate-loadable number.
import { isSideSet, syncSideAggregate } from './workout-model.js'
import { workoutVolume } from './history.js'
import { EXIDX } from './exercises.js'
import { defaultBarWeight, barTypeWeight } from './bar.js'

const LB_PER_KG = 2.2046226218

export function convertWeight(value, from, to) {
  if (from === to || value == null || value === '' || !Number.isFinite(Number(value))) return value
  const v = Number(value)
  if (to === 'lb') return Math.round(v * LB_PER_KG * 2) / 2
  return Math.round(v / LB_PER_KG * 4) / 4
}

// An exercise with a weight unit of its own (#657, lib/ex-unit.js) is shown and typed in that unit
// while its weights are still stored in the profile's. Those convert exactly, not to a plate grid:
// 45 lb on a kg profile is stored as 20.4117 kg and reads back as 45 lb. Four places in storage,
// three on screen (EXACT_VIEW): a number typed in the other unit then comes back exactly as typed.
export const LB_KG = 0.45359237
export const EXACT_STORE = 4
export const EXACT_VIEW = 3
export function convertExact(value, from, to, places = EXACT_STORE) {
  if (from === to || value == null || value === '' || !Number.isFinite(Number(value))) return value
  const v = Number(value)
  const p = 10 ** places
  return Math.round((to === 'lb' ? v / LB_KG : v * LB_KG) * p) / p
}
// The usual load steps of each unit, pair by pair: a 2.5 kg step is a 5 lb one, not 5.51 lb. A step
// off this list converts exactly. Both columns are distinct, so the pairing works both ways.
// The fine ones too (a 0.1 kg microplate step is a 0.25 lb one): a plate grid turned 0.1 kg into 0 lb.
const STEP_PAIRS = [[0.1, 0.25], [0.25, 0.5], [0.5, 1], [1, 2], [1.25, 2.5], [2.5, 5], [5, 10], [10, 20]]
/** An increment in the other unit: its usual counterpart (STEP_PAIRS), else converted exactly. */
export function convertStep(value, from, to, places = EXACT_STORE) {
  if (from === to || !(Number(value) > 0)) return value
  const v = Number(value)
  const pair = STEP_PAIRS.find(p => Math.abs(p[from === 'kg' ? 0 : 1] - v) < 1e-6)
  return pair ? pair[to === 'kg' ? 0 : 1] : convertExact(v, from, to, places)
}
/** The unit an exercise is pinned to (S.exUnit[id] = { unit, _ts }), or null for the profile's. */
export function exUnitPin(S, exId) {
  const v = S?.exUnit?.[exId]
  const u = v && typeof v === 'object' ? v.unit : v
  return u === 'kg' || u === 'lb' ? u : null
}
/** A weight described in `unit` (an assistant's, not one typed in the app) as the profile stores it:
 *  exactly for an exercise pinned to the other unit, as the app does (ex-unit.js), else to the tenth. */
export function givenWeight(S, exId, w, unit) {
  const own = S?.unit === 'lb' ? 'lb' : 'kg'
  return convertExact(w, unit, own, (exUnitPin(S, exId) || own) !== own ? EXACT_STORE : 1)
}

// Body weight is not loaded on a bar: the weigh-in sheet steps and stores it at 0.1, so plate
// rounding would move most weigh-ins on a kg → lb → kg round trip (78.6 → 173.5 → 78.75; QA C15).
// A tenth in either unit is fine enough that kg → lb → kg comes home for every 0.1-kg value.
export function convertBodyWeight(value, from, to) {
  if (from === to || value == null || value === '' || !Number.isFinite(Number(value))) return value
  const v = Number(value)
  return Math.round((to === 'lb' ? v * LB_PER_KG : v / LB_PER_KG) * 10) / 10
}

// Every weight in a set, a target or an entry, walked through `c`. The kg ↔ lb switch below
// passes the plate-grid rounding; a per-exercise unit (lib/ex-unit.js) passes an exact one, and
// hands `c` the same field of `prev` (the copy the value was made from) so a number that was not
// touched can be kept as it was stored. `cInc` is the converter for an increment, which a
// per-exercise unit snaps to the other unit's usual step rather than converting to the gram.
export const mapSetWeights = (set, c, prev) => {
  if (!set || typeof set !== 'object') return set
  const p = prev && typeof prev === 'object' ? prev : null
  const out = { ...set }
  if (isSideSet(set)) return syncSideAggregate({ ...set, sides: {
    L: mapSetWeights(set.sides.L, c, p?.sides?.L), R: mapSetWeights(set.sides.R, c, p?.sides?.R),
  } })
  if (out.w != null) out.w = c(out.w, p?.w)
  if (Array.isArray(out.drops)) out.drops = out.drops.map((d, i) => ({ ...d, w: c(d.w, p?.drops?.[i]?.w) }))
  return out
}
// `unit` is the one it converts into, for a stamp that names its own (dumbbells.js withMeaning).
export const mapTargetWeights = (cfg, c, prev, cInc = c, unit = null) => {
  if (!cfg || typeof cfg !== 'object') return cfg
  const p = prev && typeof prev === 'object' ? prev : {}
  const out = { ...cfg }
  if (out.weight != null) out.weight = c(out.weight, p.weight)
  // A per-exercise increment is a load too — 2.5 kg is 5 lb, not 2.5 lb.
  if (out.inc > 0 && (out.mode == null || out.mode === 'reps')) out.inc = cInc(out.inc, p.inc)
  // The empty bar or machine a per-side entry was logged on (lib/load-type.js).
  if (out.loadBase > 0) out.loadBase = c(out.loadBase, p.loadBase)
  if (unit && out.loadUnit) out.loadUnit = unit
  // The step a session's back-off sets were built with is that same increment.
  if (out.backoffStep > 0) out.backoffStep = cInc(out.backoffStep, p.backoffStep)
  if (Array.isArray(out.warmup)) out.warmup = out.warmup.map((w, i) => (w && w.weight != null ? { ...w, weight: c(w.weight, p.warmup?.[i]?.weight) } : w))
  // A pyramid's own weight per set; 0 ("no plan for this set") stays 0.
  if (Array.isArray(out.pyramidWeight)) out.pyramidWeight = out.pyramidWeight.map((w, i) => (w > 0 ? c(w, p.pyramidWeight?.[i]) : w))
  return out
}
export const mapEntryWeights = (e, c, prev, cInc = c, unit = null) => {
  if (!e || typeof e !== 'object') return e
  const p = prev && typeof prev === 'object' ? prev : {}
  return {
    ...e,
    ...(e.topW != null ? { topW: c(e.topW, p.topW) } : {}),
    ...(e.target ? { target: mapTargetWeights(e.target, c, p.target, cInc, unit) } : {}),
    // The plan the entry was built from (lib/session-start.js) carries the routine's weight too.
    ...(e.planned ? { planned: mapTargetWeights(e.planned, c, p.planned, cInc, unit) } : {}),
    ...(Array.isArray(e.sets) ? { sets: e.sets.map((s, i) => mapSetWeights(s, c, p.sets?.[i])) } : {}),
  }
}
// A bar is a stamped object, not a number: the 45 lb bar IS the 20 kg bar (44.1 lb), so an
// override that equals the old unit's default for that bar type drops out and the new unit's
// default takes over — 45 lb → 20 kg, not 20.5, which with a kg plate set would leave every row
// "1 kg short". An explicit 0 ("no bar", lib/bar.js) stays 0. A custom bar converts like any
// other weight (a 33 lb women's bar → 15 kg), and drops out too if it lands on the new default.
// Your own bars (S.barDefaults, kept per unit) count as the new unit's default: an override that
// lands on the bar you set for the type there drops out, and a standard bar stays a standard bar
// (20 kg → 45 lb) even when your lb default for the type is something else.
const convBarWeights = (bw, from, to, own, convOf = () => v => convertWeight(v, from, to)) => {
  const out = {}
  for (const [id, v] of Object.entries(bw || {})) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) continue
    if (v === 0) { out[id] = 0; continue }
    const eq = EXIDX[id]?.eq
    const c = eq && v === defaultBarWeight(eq, from) ? defaultBarWeight(eq, to) : convOf(id)(v)
    if (eq && c === barTypeWeight({ unit: to, barDefaults: own }, eq)) continue
    out[id] = c
  }
  return out
}

// The converter of one exercise's stored weights. A pinned exercise (#657) converts exactly, so its own
// unit still reads the numbers it showed: a 35 kg dumbbell on a profile switched to lb is 77.1618, not
// 77 (which reads 34.9 kg). One pinned to the unit the profile is switching to lands back on that
// unit's own numbers.
const convertersOf = (S, from, to) => id => {
  const pin = exUnitPin(S, id)
  return pin ? v => convertExact(v, from, to, pin === to ? EXACT_VIEW : EXACT_STORE) : v => convertWeight(v, from, to)
}
// The empty bar or machine an entry was logged on, from the unit it says (else `from`) into `to`, the
// way the one in use is converted (convBarWeights), so the two stay the same bar.
function convBase(S, cfg, id, from, to) {
  if (!cfg || typeof cfg !== 'object' || (cfg.loadBase == null && !cfg.loadUnit)) return cfg
  const own = cfg.loadUnit === 'kg' || cfg.loadUnit === 'lb' ? cfg.loadUnit : from
  const v = cfg.loadBase, eq = EXIDX[id]?.eq
  const base = own === to || !(v > 0) ? v
    : eq && v === defaultBarWeight(eq, own) ? defaultBarWeight(eq, to) : convertersOf(S, own, to)(id)(v)
  return { ...cfg, ...(v != null ? { loadBase: base } : {}), loadUnit: to }
}

/**
 * A profile whose sessions all hold the empty bar or machine in the profile's unit. An app from before
 * the load types switches kg and lb without it: the sets moved, the base stayed, and the cached volume
 * was added up without it. The base says its own unit, so it is put right on reading (the store, the
 * MCP server's profile); the state itself when there is nothing to do. One without a unit stays.
 * Where the last switch only changed the label (`unitSet.convert === false`, which those apps write
 * too) the base was in the new unit all along, like every other number: it stays, volume and all.
 */
export function basesInUnit(S) {
  const label = S?.unitSet?.convert === false
  const to = S?.unit === 'lb' ? 'lb' : 'kg', from = to === 'lb' ? 'kg' : 'lb'
  const off = cfg => cfg?.loadUnit === from
  const session = s => {
    if (!Array.isArray(s?.entries) || !s.entries.some(e => off(e?.target) || off(e?.planned))) return s
    const fix = (e, k) => (off(e?.[k]) ? { [k]: label ? { ...e[k], loadUnit: to } : convBase(S, e[k], e.id, from, to) } : {})
    const out = { ...s, entries: s.entries.map(e => (off(e?.target) || off(e?.planned) ? { ...e, ...fix(e, 'target'), ...fix(e, 'planned') } : e)) }
    if (!label && Number.isFinite(out.vol)) out.vol = workoutVolume({ entries: out.entries.filter(e => Array.isArray(e?.sets)) })
    return out
  }
  const workouts = Array.isArray(S?.workouts) ? S.workouts.map(session) : null
  const active = S?.active ? session(S.active) : null
  const moved = workouts?.some((w, i) => w !== S.workouts[i])
  if (!moved && active === (S?.active || null)) return S
  return { ...S, ...(moved ? { workouts } : {}), ...(active ? { active } : {}) }
}

/**
 * A new state object with `unit` set to `to` and every number kept: they were in it all along. So was
 * an exact warm-up row that names the unit the profile had; one given in the other unit stays in it.
 */
export function relabelStateUnit(S, to) {
  const from = S.unit === 'lb' ? 'lb' : 'kg'
  if (from === to) return S
  const named = cfg => (Array.isArray(cfg?.warmupRows)
    ? { ...cfg, warmupRows: cfg.warmupRows.map(r => (r?.w != null && r.u === from ? { ...r, u: to } : r)) } : cfg)
  const session = s => (Array.isArray(s?.entries)
    ? { ...s, entries: s.entries.map(e => (e?.target || e?.planned ? { ...e, ...(e.target ? { target: named(e.target) } : {}), ...(e.planned ? { planned: named(e.planned) } : {}) } : e)) } : s)
  const { workouts, active } = basesInUnit({ ...basesInUnit(S), unit: to, unitSet: { convert: false } })
  return {
    ...S, unit: to,
    ...(Array.isArray(S.routines) ? { routines: S.routines.map(r => (Array.isArray(r?.ex) ? { ...r, ex: r.ex.map(named) } : r)) } : {}),
    ...(workouts ? { workouts: Array.isArray(workouts) ? workouts.map(session) : workouts } : {}), ...(active ? { active: session(active) } : {}),
  }
}

/** A new state object with every weight expressed in `to`, and `unit` set to it. */
export function convertStateUnit(S, to) {
  const from = S.unit || 'kg'
  if (from === to) return S
  if (S.unitSet?.convert === false) S = basesInUnit(S)   // a base an older app left under the old label
  const convOf = convertersOf(S, from, to)
  // A step is not a load on the bar: its usual counterpart, else exact to the hundredth. The plate
  // grid made a 0.1 kg step 0 lb (and so the default again) and a 2.5 kg one 5.5 lb.
  const incOf = id => (exUnitPin(S, id) ? v => convertStep(v, from, to) : v => convertStep(v, from, to, 2))
  // An exact warm-up row (lib/warmup-ramp.js) is not converted: it carries the unit it was given in
  // and is read from it. One kept from a session has none and is in the profile's, so it is named now.
  const named = cfg => (Array.isArray(cfg?.warmupRows)
    ? { ...cfg, warmupRows: cfg.warmupRows.map(r => (r && r.w != null && r.u == null ? { ...r, u: from } : r)) } : cfg)
  const stampIn = (was, id) => { const { loadBase, loadUnit } = convBase(S, was, id, from, to); return { loadBase, loadUnit } }
  const convEntry = e => {
    const out = mapEntryWeights(e, convOf(e?.id), null, incOf(e?.id))
    if (!out || typeof out !== 'object') return out
    const target = (cfg, was) => named(was?.loadBase == null ? convBase(S, cfg, e.id, from, to) : { ...cfg, ...stampIn(was, e.id) })
    return { ...out, ...(out.target ? { target: target(out.target, e.target) } : {}), ...(out.planned ? { planned: target(out.planned, e.planned) } : {}) }
  }
  const convTarget = cfg => named(mapTargetWeights(cfg, convOf(cfg?.id), null, incOf(cfg?.id)))
  const bw = v => convertBodyWeight(v, from, to)
  // A session carries its body weight of the day and a cached total volume; History rows, the
  // detail header, the month calendar and the heatmap tooltips read those rather than summing
  // sets, so they must move with the sets or show kg totals under an lb label (QA C11). The
  // volume is re-added from the converted sets, so it agrees with the set list to the number.
  const convSession = s => {
    const out = { ...s, entries: (s.entries || []).map(convEntry) }
    if (out.bw != null) out.bw = bw(out.bw)
    if (Number.isFinite(out.vol)) out.vol = workoutVolume({ entries: out.entries.filter(e => Array.isArray(e?.sets)) })
    return out
  }
  const out = { ...S, unit: to }
  // A day's readings (lib/weigh-ins.js) move with it; `w` stays their daily value.
  if (Array.isArray(S.bodyweight)) out.bodyweight = S.bodyweight.map(b => ({ ...b, w: bw(b.w), ...(Array.isArray(b?.ins) ? { ins: b.ins.map(r => (r && r.w != null ? { ...r, w: bw(r.w) } : r)) } : {}) }))
  if (S.targetW != null) out.targetW = bw(S.targetW)
  // A weekly-rate corridor in the profile's unit (#759) moves with it, to the hundredth: 0.25 kg a
  // week is 0.55 lb, and a tenth would make it 0.6. One in percent of body weight holds no weight.
  if (S.rateGoal && S.rateGoal.by === 'w') {
    const r = v => Math.round((to === 'lb' ? Number(v) * LB_PER_KG : Number(v) / LB_PER_KG) * 100) / 100
    out.rateGoal = { ...S.rateGoal, lo: r(S.rateGoal.lo || 0), hi: r(S.rateGoal.hi || 0) }
  }
  if (S.exWeights) out.exWeights = Object.fromEntries(Object.entries(S.exWeights).map(([k, v]) => [k, v && typeof v === 'object' ? { ...v, w: convOf(k)(v.w) } : convOf(k)(v)]))
  if (S.barWeights) out.barWeights = convBarWeights(S.barWeights, from, to, S.barDefaults, convOf)
  // The plate inventory (S.plates) is carried over as it is, not converted: it is kept per unit
  // (lib/plates.js), because a 45 lb plate does not become a 20.4 kg one. After the switch the
  // rows load from the new unit's own list, or the standard set until you count yours, and
  // switching back finds the old list as you left it. The dumbbell list (S.dumbbells) and your
  // bars (S.barDefaults) are kept per unit the same way. The load kinds (S.loadKind) and what a
  // dumbbell weight means (S.dbLoad), or any other (S.loadType), hold no weight.
  if (Array.isArray(S.routines)) out.routines = S.routines.map(r => ({ ...r, ex: (r.ex || []).map(convTarget) }))
  if (Array.isArray(S.workouts)) out.workouts = S.workouts.map(convSession)
  if (S.active) out.active = convSession(S.active)
  return out
}
