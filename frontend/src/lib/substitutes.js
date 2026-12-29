// What to do instead of an exercise: for the swap picker (sheets.jsx ExercisePicker) and for the
// assistant (find_substitutes, mcp/src/gym-tools.js). Which exercises come close is decided in one
// place, lib/exercise-substitutes.js; here is what the place has for them and whether the weight the
// user works at can be made there.
import { allExercises, exerciseOf, isAssisted, isCardio } from './exercises.js'
import { relatedSubstitutes, substituteTiers, suggestedSubstitutes } from './exercise-substitutes.js'
import { sameMuscleFirst } from './similar-exercises.js'
import { ACC_V, ALL_EQUIPMENT, accessoriesOf, activeProfile, cleanKit, exAvailable, kitOf, profileEquipment } from './equipment.js'
import { KIND_BY_ID, NO_MACHINE, machineKindOf, profileMachines } from './machine-kinds.js'
import { dbLoadFor, entryAs, loadBaseOf, ownsNoDumbbells, withDumbbells } from './dumbbells.js'
import { INV_KEYS, gymView } from './gym-inventory.js'
import { listedLoadFor, maxLoadFor } from './max-load.js'
import { favIds } from './favourites.js'
import { phaseForSet } from './workout-model.js'

// Two weights are one when they differ by less than a weight is stored to.
const EXACT = 1e-3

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
const topOf = (S, e) => {
  const ws = doneSets(entryAs(e, dbLoadFor(S, { id: e.id }), loadBaseOf(S, e.id))).flatMap(s => [s.w, s.sides?.L?.w, s.sides?.R?.w]).map(Number).filter(w => w > 0)
  return ws.length ? (isAssisted(e.id) ? Math.min(...ws) : Math.max(...ws)) : null
}

/** Per exercise done before: { date, times, weight }, the weight the heaviest work set of the last time. */
export function doneBefore(S) {
  const out = new Map()
  for (const w of Array.isArray(S?.workouts) ? S.workouts : []) for (const e of Array.isArray(w?.entries) ? w.entries : []) {
    if (!e?.id || !doneSets(e).length) continue
    const was = out.get(e.id)
    if (was && was.date > w.d) { was.times++; continue }
    out.set(e.id, { date: w.d, times: (was?.times || 0) + 1, entry: e })
  }
  for (const v of out.values()) { v.weight = topOf(S, v.entry); delete v.entry }
  return out
}

// The weight an exercise would be done at and whether the place can make exactly that: `fits` is true
// only for a load that is there, false with the `nearest` that is, null when nobody listed it. Help
// from an assistance machine is no load, and no list of weights says what it can be set to.
function loadAt(P, ex, own, from) {
  const cfg = { id: ex.id }
  if (isCardio(ex.id) || isAssisted(ex.id)) return { max_load: null, working_weight: null, fits: null }
  const w = own ?? from
  const max = maxLoadFor(P, cfg)
  const out = { max_load: max, working_weight: w ?? null, ...(w == null ? {} : { weight_from: own != null ? 'last_time' : 'replaced_exercise' }), fits: null }
  if (w == null || max == null) return out
  // Of the dumbbells only the heaviest is known: what there is under it is not.
  if (P.looseBells && w < max - EXACT) return out
  const near = listedLoadFor(P, cfg, w)
  out.fits = Math.abs(near - w) < EXACT
  if (!out.fits && near > 0) out.nearest = near
  return out
}

const about = (P, ex, done, from) => {
  const missing = missingFor(P, ex), b = done.get(ex.id)
  return {
    id: ex.id, name: ex.n, equipment: ex.eq || null, target: ex.tg || null, ...(ex.custom ? { custom: true } : {}),
    available: !missing.length && exAvailable(P, ex), ...(missing.length ? { missing } : {}),
    ...loadAt(P, ex, b?.weight ?? null, from),
    done_before: !!b, ...(b ? { last_done: b.date, times_done: b.times } : {}),
  }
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
  const P = placeOf(S, place), done = doneBefore(S), favs = new Set(favIds(S))
  const self = about(P, ex, done, null)
  // Its weight says something for another exercise on the same kit only when both count it alike.
  const carried = c => (c.eq && c.eq === ex.eq && dbLoadFor(S, c.id) === dbLoadFor(S, ex.id) ? self.working_weight : null)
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
    out.push(...here.map(c => ({ match, ...about(P, c, done, carried(c)) }))
      .sort((a, b) => rank(a) - rank(b)).slice(0, limit - out.length))
  }
  return { exercise: self, substitutes: out, unavailable: not, found }
}
