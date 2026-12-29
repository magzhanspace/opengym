// The heaviest load an exercise can be done at with what a gym has listed: the last dumbbell of the
// rack or pin of the machine's stack, or the bar with every plate on it. null when nothing is
// listed for it (any weight, as the app has always read an inventory nobody filled in).
import { dbLoadFor, ownedWeightsFor } from './dumbbells.js'
import { ownsPlates, inventoryFor, loadKindFor, baseWeightFor, dropGrid } from './plates.js'

const tidy = w => Math.round(w * 1000) / 1000

/** Everything the counted plates add up to, both sides together; null with no plates counted. */
export const platesTotal = S => (ownsPlates(S) ? tidy(2 * inventoryFor(S).reduce((sum, p) => sum + p.w * p.n, 0)) : null)

export function maxLoadFor(S, cfgOrId) {
  const cfg = typeof cfgOrId === 'string' ? { id: cfgOrId } : (cfgOrId || {})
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
  return maxLoadFor(S, cfg) == null ? null : tidy(Number(dropGrid(S, cfg)(w)))
}
