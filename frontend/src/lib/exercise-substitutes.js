// Reviewed catalogue IDs only: names alone also match stretches, holds and different movements.
// shortcut: unclassified movements use a labelled muscle/type fallback; extend families after review.
export const SUBSTITUTE_FAMILIES = {
  'flat press': ['0025', '0289', '1254', '0151', '0576', '0577', '0748', '0662'],
  'incline press': ['0047', '0314', '4544', '0169', '0757'],
  'decline press': ['0033', '0301', '0753'],
  'overhead press': ['0997', '0219', '0405', '0587', '1454', '0603', '0765', '0766'],
  row: ['3899', '0027', '3859', '3896', '0861', '0293', '1350', '1359'],
  'vertical pull': ['0198', '1326', '0652'],
  deadlift: ['4618', '0032', '0157', '0300', '3322', '0578', '0752'],
  'romanian deadlift': ['0085', '6552', '1459', '4861'],
  squat: ['1004', '0042', '3593', '3349', '2966', '0413', '0533', '10673', '1595', '0770', '1197'],
  lunge: ['0054', '3351', '0336'],
  curl: ['4063', '0031', '0868', '0294', '5857', '4336'],
  'hammer curl': ['0897', '0166', '0313'],
  pushdown: ['1502', '0201'],
  'lying triceps extension': ['0061', '0187', '0351'],
  'leg curl': ['0911', '6161', '0586', '0599'],
  'calf raise': ['0894', '1372', '1375', '0417', '5854', '0605'],
  'lateral raise': ['0907', '0178', '0334', '3740', '0584'],
}

const familyOf = new Map(Object.entries(SUBSTITUTE_FAMILIES).flatMap(([family, ids]) => ids.map(id => [id, family])))

// The caller applies equipment/search filters and favourite order before asking for suggestions.
export function suggestedSubstitutes(list, exercise, max = 3) {
  const family = !exercise?.custom && familyOf.get(exercise?.id)
  if (!family || !exercise.tg) return []
  return list.filter(candidate => !candidate.custom && candidate.id !== exercise.id &&
    candidate.tg === exercise.tg && familyOf.get(candidate.id) === family).slice(0, max)
}

// Why a substitute is one, closest first, after the same movement: the same muscle in the same type of
// training, muscles it shares in the same type, the same muscle in another type.
const shares = (candidate, muscles) => [candidate.tg, candidate.mg, ...(candidate.sm || [])].some(muscle => muscle && muscles.has(muscle))
const TIERS = [
  ['same_muscle', (candidate, exercise) => candidate.cat === exercise.cat && candidate.tg === exercise.tg],
  ['related_muscle', (candidate, exercise, muscles) => candidate.cat === exercise.cat && candidate.tg !== exercise.tg && shares(candidate, muscles)],
  ['other_type', (candidate, exercise) => candidate.cat !== exercise.cat && candidate.tg === exercise.tg],
]
const tierOf = (list, exercise, test) => {
  const muscles = new Set([exercise.tg, exercise.mg, ...(exercise.sm || [])].filter(Boolean))
  return list.filter(candidate => candidate.id !== exercise.id && test(candidate, exercise, muscles))
}

/** Every substitute of `exercise` in `list` by why it is one: [{ match, list }], closest first. */
export const substituteTiers = (list, exercise) => [
  { match: 'same_movement', list: suggestedSubstitutes(list, exercise, Infinity) },
  ...(exercise?.tg && exercise.cat ? TIERS.map(([match, test]) => ({ match, list: tierOf(list, exercise, test) })) : []),
]

// Prefer the same type and primary muscle, then related muscles, then a labelled type change.
export function relatedSubstitutes(list, exercise, max = 3) {
  if (!exercise?.tg || !exercise.cat) return []
  for (const [, test] of TIERS) {
    const found = tierOf(list, exercise, test)
    if (found.length) return found.slice(0, max)
  }
  return []
}
