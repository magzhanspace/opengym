// The heaviest load an exercise can be done at with what a gym has listed: the last dumbbell of the
// rack or pin of the machine's stack, or the bar with every plate on it. null when nothing is
// listed for it (any weight, as the app has always read an inventory nobody filled in).
import { ownedWeightsFor } from './dumbbells.js'
import { ownsPlates, inventoryFor, loadKindFor, baseWeightFor } from './plates.js'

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
  return kind === 'pairs' || kind === 'single' ? tidy(baseWeightFor(S, cfg.id) + all) : null
}
