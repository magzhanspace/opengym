/* What an exercise is called, for the tools that show one: the catalogue's English and Russian names
   and the user's own. The Russian names are searched whatever language the profile is in; they come
   from the same generated files the app loads (frontend/src/exercise-names, exercise-desc, instr). */
import RU from '../../frontend/src/exercise-names/ru.js'
import { exOr, registerSearchNames, isHold, isDistanceEx, exerciseOf } from '../../frontend/src/lib/exercises.js'
import { registerExerciseAliases, exerciseAliases, shownNameOf } from '../../frontend/src/lib/exercise-aliases.js'
import { favIds } from '../../frontend/src/lib/favourites.js'

registerSearchNames(RU)

/** Runs one synchronous search with this profile's own names in it, and takes them out again: one
 *  process serves several profiles (http.js), and nothing else can run in between. */
export function withOwnNames(S, fn) {
  registerExerciseAliases(S.exAliases, S.exShownName)
  try { return fn() } finally { registerExerciseAliases({}, {}) }
}

const ownOf = (S, id) => (S.customEx || []).find(c => c && c.id === id)
export const nameRuOf = id => RU[id] || null
/** The exercise behind an id: the user's own, the catalogue's, or exOr's placeholder (`missing`). */
export const findExercise = (S, id) => ownOf(S, id) || exOr(id)

/** { id, name, name_ru?, shown_name?, favourite?, own? }: the same in every tool that names one. */
export function namesOf(S, ex, { ru = S.lang === 'ru' } = {}) {
  const shown = shownNameOf(ex, S.exShownName, S.exAliases)
  return {
    id: ex.id, name: ex.n,
    ...(ru && nameRuOf(ex.id) && !ownOf(S, ex.id) ? { name_ru: nameRuOf(ex.id) } : {}),
    ...(shown ? { shown_name: shown } : {}),
    ...(favIds(S).includes(ex.id) ? { favourite: true } : {}),
    ...(ownOf(S, ex.id) ? { own: true } : {}),
  }
}
export const otherNames = (S, ex) => exerciseAliases(ex, S.exAliases)

/** What it is and trains, as search_exercises has always listed it. */
export const traitsOf = ex => ({
  body_part: ex.bp || null, target: ex.tg || null, equipment: ex.eq || null, category: ex.cat || 'strength',
  ...(isHold(exerciseOf(ex)) ? { mode: 'time' } : ex.bp === 'cardio' ? { mode: 'cardio' } : isDistanceEx(exerciseOf(ex)) ? { mode: 'distance' } : {}),
})

// The descriptions and steps are 3.4 MB: read when the first exercise is asked about, not at start.
const pack = load => { let got; return () => (got ||= load().then(m => m.default)) }
const TEXT = {
  en: { desc: pack(() => import('../../frontend/src/exercise-desc/en.js')), steps: pack(() => import('../../frontend/src/instr/en.js')) },
  ru: { desc: pack(() => import('../../frontend/src/exercise-desc/ru.js')), steps: pack(() => import('../../frontend/src/instr/ru.js')) },
}
/** { description, steps } in the user's language, in English where there is none, each saying which. */
export async function textOf(S, ex) {
  const own = ownOf(S, ex.id)
  const pick = async kind => {
    if (own) return null
    for (const lang of S.lang === 'ru' ? ['ru', 'en'] : ['en']) {
      const text = (await TEXT[lang][kind]())[ex.id]
      if (text?.length) return { text, lang }
    }
    return null
  }
  const [desc, steps] = await Promise.all([pick('desc'), pick('steps')])
  return {
    description: desc?.text || ex.desc || null, ...(desc ? { description_language: desc.lang } : {}),
    steps: steps?.text || ex.st || [], ...(steps ? { steps_language: steps.lang } : {}),
  }
}
