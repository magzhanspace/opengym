// What to do instead of an exercise: for the swap picker (sheets.jsx ExercisePicker) and for the
// assistant (find_substitutes, mcp/src/gym-tools.js). Which exercises come close is decided in one
// place, lib/exercise-substitutes.js; here is what the place has for them and whether the weight the
// user works at can be made there.
import { allExercises, exerciseOf, isAssisted, isCardio, isDistanceEx, isHold } from './exercises.js'
import { relatedSubstitutes, substituteTiers, suggestedSubstitutes } from './exercise-substitutes.js'
import { sameMuscleFirst } from './similar-exercises.js'
import { ACC_V, ALL_EQUIPMENT, accessoriesOf, activeProfile, cleanKit, exAvailable, kitOf, profileEquipment } from './equipment.js'
import { KIND_BY_ID, NO_MACHINE, machineKindOf, profileMachines } from './machine-kinds.js'
import { bellsIn, dbLoadFor, entryAs, entryReading, isBellEx, loadBaseOf, ownsNoDumbbells, readingOf, withDumbbells } from './dumbbells.js'
import { INV_KEYS, gymView } from './gym-inventory.js'
import { loadTypeFields, loadTypeOf } from './load-type.js'
import { listedLoadFor, maxLoadFor } from './max-load.js'
import { favIds } from './favourites.js'
import { phaseForSet } from './workout-model.js'

// Two weights are one when they differ by less than a weight is stored to.
const EXACT = 1e-3
const tidy = w => Math.round(w * 1000) / 1000

/** The closest few of `list` to swap `exercise` for: the first kind of match that has any. */
export function closestSubstitutes(list, exercise, max = 3) {
  const close = suggestedSubstitutes(list, exercise, max)
  return close.length ? close : relatedSubstitutes(list, exercise, max)
}

/**
 * The state as a place has it, filter on: gym `gymId`, or a bare list of equipment (with your own kit
 * and the heaviest dumbbell when they are known), or the active gym with neither.
 */
export function placeOf(S, { gymId = null, equipment = null, kit = [], dumbbellMax = null } = {}) {
  if (equipment) {
    const here = { id: 'here', name: '', equipment, kit: cleanKit(kit), accV: ACC_V }
    const bare = { ...S, equipFilterOn: true, equipProfiles: [here], activeEquipId: here.id, ...Object.fromEntries(INV_KEYS.map(k => [k, {}])) }
    return dumbbellMax > 0 ? { ...bare, dumbbells: withDumbbells(bare, [dumbbellMax]), looseBells: true } : bare
  }
  if (gymId == null) return S.activeEquipId ? { ...S, equipFilterOn: true } : S
  return { ...gymView(S, gymId), equipFilterOn: true, activeEquipId: gymId }
}

/** What a place lacks for an exercise, as the names equipment has; empty when it can be done there. */
export function missingFor(P, ex) {
  if (exAvailable(P, ex)) return []
  const p = activeProfile(P), have = profileEquipment(p), kinds = profileMachines(p), out = []
  const kind = kinds.length ? machineKindOf(ex) : null
  if (kind) { if (kind !== NO_MACHINE && !kinds.includes(kind)) out.push(`machine: ${KIND_BY_ID[kind] ? kind : ex.eq}`) }
  else if (ex.eq && ex.eq !== 'body weight' && ALL_EQUIPMENT.includes(ex.eq) && (!have.includes(ex.eq) || (ex.eq === 'dumbbell' && ownsNoDumbbells(P)))) out.push(ex.eq)
  out.push(...accessoriesOf(ex).filter(a => !have.includes(a)))
  const kit = new Set(kitOf(p).map(k => k.toLowerCase()))
  out.push(...kitOf(ex).filter(k => !kit.has(k.toLowerCase())))
  return out
}

/* ---------- what the user did with it ---------- */

const doneSets = e => (Array.isArray(e?.sets) ? e.sets : []).filter(s => s && (s.done || s.sides?.L?.done || s.sides?.R?.done) && phaseForSet(s) !== 'warmup')
const topOf = e => {
  const ws = doneSets(e).flatMap(s => [s.w, s.sides?.L?.w, s.sides?.R?.w]).map(Number).filter(w => w > 0)
  return ws.length ? (isAssisted(e.id) ? Math.min(...ws) : Math.max(...ws)) : null
}

/** Per exercise done before: { date, times, weight, side?, logged? }, the weight the heaviest work set of the last
 *  time as it is counted now and, per side, on the bar `S` has; `side` when it was worked one side at a time,
 *  `logged` { weight, base } as it was typed in per side, with the bar of that day. */
export function doneBefore(S) {
  const out = new Map()
  for (const w of Array.isArray(S?.workouts) ? S.workouts : []) for (const e of Array.isArray(w?.entries) ? w.entries : []) {
    if (!e?.id || !doneSets(e).length) continue
    const was = out.get(e.id)
    if (was && was.date > w.d) { was.times++; continue }
    out.set(e.id, { date: w.d, times: (was?.times || 0) + 1, entry: e })
  }
  for (const v of out.values()) {
    const e = v.entry, { as, base } = entryReading(e)
    v.weight = topOf(entryAs(e, readingOf(S, e.id)))
    if (e.target?.side) v.side = true
    if (as === 'per_side' && base != null) v.logged = { weight: topOf(e) ?? 0, base }
    delete v.entry
  }
  return out
}

// What a weight per side was before it was told for another bar or machine than it was done on; nothing
// when it is the number that was logged. `to_base_weight` is the exercise's own bar or machine, left out
// when nobody has weighed it.
function recountedFor(P, id, w, logged) {
  const { as, base } = readingOf(P, id)
  if (!logged || as !== 'per_side' || (base != null && Math.abs(base - logged.base) < EXACT) || Math.abs(w - logged.weight) < EXACT) return {}
  return { recounted: { from_weight: logged.weight, from_base_weight: logged.base, ...(base != null ? { to_base_weight: base } : {}) } }
}

// The weight an exercise would be done at and whether the place can make exactly that: `fits` is true
// only for a load that is there, false with the `nearest` that is, null when nobody listed it. Help
// from an assistance machine is no load, and no list of weights says what it can be set to.
function loadAt(P, ex, last, from, logged) {
  const own = last?.weight ?? null, cfg = { id: ex.id, ...(own != null && last.side ? { side: true } : {}) }
  if (isCardio(ex.id) || isAssisted(ex.id)) return { max_load: null, working_weight: null, fits: null }
  const w = own ?? from
  const max = maxLoadFor(P, cfg)
  const out = { max_load: max, working_weight: w ?? null, ...(w == null ? {} : { weight_from: own != null ? 'last_time' : 'replaced_exercise', ...recountedFor(P, ex.id, w, own != null ? last.logged : logged) }), fits: null }
  if (w == null || max == null) return out
  // Of the dumbbells only the heaviest is known: what there is under it is not.
  if (P.looseBells && w < max - EXACT) return out
  const near = listedLoadFor(P, cfg, w)
  out.fits = Math.abs(near - w) < EXACT
  if (!out.fits && near > 0) out.nearest = near
  return out
}

// What a set of it is counted in, when that is not reps: a weight carried for 40 m is none to do ten of.
const countedIn = ex => (isHold(ex) ? { mode: 'time' } : isCardio(ex) ? { mode: 'cardio' } : isDistanceEx(ex) ? { mode: 'distance' } : {})

const about = (P, ex, done, from, logged) => {
  const missing = missingFor(P, ex), b = done.get(ex.id)
  return {
    id: ex.id, name: ex.n, equipment: ex.eq || null, target: ex.tg || null, ...countedIn(ex), ...(ex.custom ? { custom: true } : {}),
    available: !missing.length && exAvailable(P, ex), ...(missing.length ? { missing } : {}),
    ...(isCardio(ex.id) ? {} : loadTypeFields(loadTypeOf(P, ex.id))), ...loadAt(P, ex, b, from, logged),
    done_before: !!b, ...(b ? { last_done: b.date, times_done: b.times } : {}),
  }
}

// A weight on `target` in another reading, by the one rule every record is compared by (dumbbells.js entryAs).
const TYPE = { total: 'total', per_side: 'per_side', each: 'per_hand' }
const readAs = (target, w, reading) => entryAs({ id: target.id, target, sets: [{ w }] }, reading).sets[0].w

// The weight `w` of `ex` as `c`, on the same kind of kit, counts it: 30 for a pair of dumbbells is 15 in
// each hand. A bell nobody said the meaning of is one bell, as the rack is read (dumbbells.js
// ownedWeightsFor), and a bar the whole of it. The other way round nothing is known: a weight logged as
// entered may have been either, so it is no answer for an exercise that says what it means.
function carriedTo(P, ex, w, side, c) {
  if (w == null || !c.eq || c.eq !== ex.eq) return null
  const from = dbLoadFor(P, ex.id), to = dbLoadFor(P, c.id)
  if (from === 'as') return to === 'as' ? w : null
  const held = bellsIn({ id: ex.id, side }), holds = bellsIn({ id: c.id })
  if (isBellEx(ex.id)) {
    const bell = from === 'total' ? w / held : w
    return tidy(to === 'total' ? bell * holds : bell)
  }
  // Per side it also depends on the bar or machine: what a lighter one lacks goes on as plates. One
  // nobody has weighed leaves the plates as they are.
  const was = from === 'per_side' ? loadBaseOf(P, ex.id) : 0, is = to === 'per_side' ? loadBaseOf(P, c.id) : 0
  if (from === to && (was === is || was == null || is == null)) return w
  if (was == null || is == null) return null
  const whole = readAs({ id: ex.id, side, loadType: TYPE[from], loadBase: was }, w, { as: 'total', base: null })
  const out = readAs({ id: c.id, loadType: 'total' }, whole, { as: to, base: is })
  return out > 0 ? out : null
}

/**
 * Substitutes for `exId` at `place` (placeOf), closest match first and what the user knows and can
 * load leading within each: { exercise, substitutes, unavailable, found }. `unavailable` is a few of
 * the closest that the place lacks something for, with what. The profile's own exercises have to be
 * registered (lib/exercises.js registerCustom). null for an exercise nobody knows.
 */
export function findSubstitutes(S, exId, { place = {}, limit = 5 } = {}) {
  const ex = exerciseOf(exId)
  if (!ex) return null
  const P = placeOf(S, place), done = doneBefore(P), favs = new Set(favIds(S))
  const self = about(P, ex, done, null)
  const list = allExercises(S)
  let tiers = substituteTiers(list, ex)
  // One of your own exercises has no type of training to go by, only its muscle.
  if (!ex.cat) tiers = [...tiers, { match: 'same_muscle', list: sameMuscleFirst(list, ex) }]
  const out = [], not = [], seen = new Set([ex.id])
  let found = 0
  for (const { match, list: some } of tiers) {
    const here = []
    for (const c of some) {
      if (seen.has(c.id)) continue
      seen.add(c.id)
      if (exAvailable(P, c)) here.push(c)
      else if (not.length < 3 && match !== 'other_type') not.push({ match, ...about(P, c, done, null) })
    }
    found += here.length
    if (out.length >= limit) continue
    const rank = v => (v.done_before ? 0 : 4) + (v.fits === false ? 2 : 0) + (favs.has(v.id) ? 0 : 1)
    out.push(...here.map(c => ({ match, ...about(P, c, done, carriedTo(P, ex, self.working_weight, !!done.get(ex.id)?.side, c), done.get(ex.id)?.logged) }))
      .sort((a, b) => rank(a) - rank(b)).slice(0, limit - out.length))
  }
  return { exercise: self, substitutes: out, unavailable: not, found }
}
