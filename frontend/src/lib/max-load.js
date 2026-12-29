// The heaviest load an exercise can be done at with what a gym has listed: the last dumbbell of the
// rack or pin of the machine's stack, or the bar with every plate on it. null when nothing is
// listed for it (any weight, as the app has always read an inventory nobody filled in).
// An exercise in a unit of its own is loaded from what is listed in that unit, as on the set screen
// (ex-unit.js exView); what goes in and comes out here is in the profile's, like every stored weight.
import { dbLoadFor, ownedWeightsFor } from './dumbbells.js'
import { exView, shownWeight, storedWeight } from './ex-unit.js'
import { ownsPlates, inventoryFor, loadKindFor, baseWeightFor, dropGrid } from './plates.js'

const tidy = w => Math.round(w * 1000) / 1000
// The most that rounding to a tenth moves a weight (units.js givenWeight).
const TENTH = 0.05 + 1e-6

/** Everything the counted plates add up to, both sides together; null with no plates counted. */
export const platesTotal = S => (ownsPlates(S) ? tidy(2 * inventoryFor(S).reduce((sum, p) => sum + p.w * p.n, 0)) : null)

export function maxLoadFor(S, cfgOrId) {
  const cfg = typeof cfgOrId === 'string' ? { id: cfgOrId } : (cfgOrId || {})
  const V = viewOf(S, cfg.id), max = maxIn(V, cfg)
  return V === S ? max : storedWeight(S, cfg.id, max)
}
// A place with only its heaviest dumbbell said (substitutes.js placeOf) has it in the profile's unit.
const viewOf = (S, id) => (S?.looseBells ? S : exView(S, id))
function maxIn(S, cfg) {
  const owned = ownedWeightsFor(S, cfg)
  if (owned?.length) return owned[owned.length - 1]
  const all = platesTotal(S)
  if (all == null) return null
  const kind = loadKindFor(S, cfg)
  if (kind !== 'pairs' && kind !== 'single') return null
  // Logged per side, the number is what goes on one side, without the bar or the frame.
  return dbLoadFor(S, cfg) === 'per_side' ? tidy(all / 2) : tidy(baseWeightFor(S, cfg.id) + all)
}

/**
 * The load the listed things make for `w`: `w` itself when it is there to the kilo (that dumbbell, that
 * pin, those plates on that bar), else the heaviest under it, or the lightest there is. null when
 * nothing is listed for the exercise.
 */
export function listedLoadFor(S, cfgOrId, w) {
  const cfg = typeof cfgOrId === 'string' ? { id: cfgOrId } : (cfgOrId || {})
  const V = viewOf(S, cfg.id)
  if (maxIn(V, cfg) == null) return null
  if (V === S) return tidy(Number(dropGrid(S, cfg)(w)))
  // One saved to the tenth is still the load it was rounded from: 20.4 kg is 45 lb, not a little under it.
  const near = storedWeight(S, cfg.id, tidy(Number(dropGrid(V, cfg)(shownWeight(S, cfg.id, w + TENTH)))))
  return Math.abs(near - w) <= TENTH ? w : near
}
