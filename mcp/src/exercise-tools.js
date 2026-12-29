/* What the profile says of an exercise itself (P1.2, P1.5): how its weight is counted, the empty bar
   or machine, its other names, the one it is shown by, and the star. One tool, because they are one
   card in the app. It writes S.loadType or S.dbLoad (frontend/src/lib/load-type.js), S.barWeights,
   S.exAliases, S.exShownName and S.favEx, all with the right to exercise settings and gyms (`setup`, api/tokens.js). */
import { z } from 'zod'
import { withCustomsIndexed } from './tools.js'
import { writeProfile, writeFields, problemsAnswer } from './write-core.js'
import { EXIDX } from '../../frontend/src/lib/exercises.js'
import { resolveExercise } from '../../frontend/src/lib/log-workout.js'
import { weightUnits } from '../../frontend/src/lib/entry-ops.js'
import { exerciseAliases, normalizeAliases, shownNameOf } from '../../frontend/src/lib/exercise-aliases.js'
import { isFav, toggleFav } from '../../frontend/src/lib/favourites.js'
import { LOAD_TYPES, canHaveBase, loadTypeOf, loadTypesFor, restampBase, setLoadType } from '../../frontend/src/lib/load-type.js'
import { dbLoadOf, isBellEx } from '../../frontend/src/lib/dumbbells.js'

const FIELDS = ['load_type', 'base_weight', 'shown_name', 'aliases', 'favourite']
const MAX_BASE = { kg: 500, lb: 1100 }
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)

const exOf = (S, id) => (S.customEx || []).find(c => c?.id === id) || EXIDX[id]
/** The settings of one exercise as this tool answers them. `U` shows weights in the unit asked for. */
function settingsOf(S, id, U) {
  const ex = exOf(S, id), { mode, base, source } = loadTypeOf(S, id)
  return {
    exercise_id: id, name: ex.n,
    load_type: mode, load_type_source: source,
    ...(base != null ? { base_weight: U.show(base) } : {}), unit: U.unit,
    shown_name: shownNameOf(ex, S.exShownName, S.exAliases), aliases: exerciseAliases(ex, S.exAliases), favourite: isFav(S, id),
  }
}
// The routines whose own choice for this dumbbell lift wins over the exercise's.
const slotsApart = (S, id) => !isBellEx(id) ? [] : (S.routines || [])
  .filter(r => (r?.ex || []).some(c => c?.id === id && dbLoadOf(c.dbLoad) && dbLoadOf(c.dbLoad) !== (dbLoadOf(S.dbLoad?.[id]) || 'as'))).map(r => r.name)

/** Changes `S` as asked. Returns { problems } or { id, before, after }. */
function applySettings(S, p, now) {
  const hit = resolveExercise(S, p.exercise_id)
  if (hit.problem) return { problems: [{ code: 'exercise', field: 'exercise_id', problem: hit.problem, ...(hit.candidates?.length ? { candidates: hit.candidates } : {}) }] }
  const id = hit.id, U = weightUnits(S, p.unit), problems = []
  const before = settingsOf(S, id, U)

  if (p.load_type !== undefined && !setLoadType(S, id, p.load_type === 'unknown' ? null : p.load_type, now)) {
    const can = loadTypesFor(id)
    problems.push({ code: 'invalid', field: 'load_type', problem: `${hit.name} cannot be ${p.load_type}`,
      hint: can.length > 1 ? `one of ${can.join(', ')}` : can.length ? `the exercise itself is ${can[0]}, there is nothing to set` : 'it has no weight' })
  }
  if (p.base_weight !== undefined) {
    if (!canHaveBase(id)) problems.push({ code: 'invalid', field: 'base_weight', problem: `${hit.name} has no empty bar or machine to weigh`, hint: 'leave it out' })
    else {
      const map = { ...(isMap(S.barWeights) ? S.barWeights : {}) }
      if (p.base_weight === null) delete map[id]
      else map[id] = U.store(p.base_weight, id)
      if (p.base_weight !== null || isMap(S.barWeights)) S.barWeights = map
      restampBase(S, id)
    }
  }

  const own = (S.customEx || []).find(c => c?.id === id)
  const setNames = names => { if (own) own.aliases = names; else S.exAliases = { ...(isMap(S.exAliases) ? S.exAliases : {}), [id]: names } }
  if (p.aliases !== undefined) setNames(normalizeAliases(p.aliases))
  if (p.shown_name !== undefined) {
    const [name] = p.shown_name === null ? [] : normalizeAliases([p.shown_name])
    const names = exerciseAliases(exOf(S, id), S.exAliases)
    const same = n => n.toLocaleLowerCase() === name.toLocaleLowerCase()
    if (p.shown_name !== null && !name) problems.push({ code: 'invalid', field: 'shown_name', problem: 'an empty name', hint: 'null brings the exercise\'s own name back' })
    else {
      // Shown by a name it does not have yet: that is one more of its names.
      if (name && !names.some(same)) {
        const more = normalizeAliases([...names, name])
        if (!more.some(same)) problems.push({ code: 'invalid', field: 'shown_name', problem: `the exercise already has ${names.length} other names, the most it takes`, hint: 'pass a shorter `aliases` with it' })
        else setNames(more)
      }
      if (name || S.exShownName?.[id]) S.exShownName = { ...(isMap(S.exShownName) ? S.exShownName : {}), [id]: name || null }
    }
  }
  if (p.favourite !== undefined && isFav(S, id) !== p.favourite) toggleFav(S, id)
  return problems.length ? { problems } : { id, before, after: settingsOf(S, id, U) }
}

export const setExerciseSettings = {
  name: 'set_exercise_settings',
  description: [
    'Set what the user\'s profile says of one exercise: how its weight is counted, the empty bar or machine, its other names, the name it is shown by, and whether it is a favourite.',
    'Call it when the user says what their numbers mean ("on the leg press I write the plates on one side, the sled is 45 kg"), what they call an exercise, or that it is a favourite. Never guess load_type from the numbers: when get_routine or get_workout says load_type "unknown" and it matters, ask the user. Only what you pass changes.',
    'load_type counts for what is logged from then on: saved workouts, their records and volume are not recalculated. With per_side the volume of a set is (2 × weight + base_weight) × reps, with per_hand 2 × weight × reps.',
    'Example: { exercise_id: "1463", load_type: "per_side", base_weight: 45, unit: "kg", aliases: ["Sled press"], favourite: true }.',
    'Returns `changed` (what, before, after) and `exercise` with all its settings now, base_weight in `unit`. It needs no confirmation when the user asked for it; replacing the list of other names drops those not in it, so read the list first with dry_run.',
  ].join(' '),
  schema: {
    exercise_id: z.string().min(1).max(120).describe('The id from search_exercises or an earlier answer. A name works when it means exactly one exercise.'),
    load_type: z.enum([...LOAD_TYPES, 'unknown']).optional().describe('What the logged number is. total: the whole weight, bar or machine included. per_side: the plates on one side. per_hand: what one hand holds (one dumbbell). bodyweight_plus: a belt or vest on top of the body. assisted: the help of the machine; the library knows those, it cannot be set. unknown: forget the choice.'),
    base_weight: z.number().min(0).nullable().optional().describe('The empty bar, sled or machine, in `unit`. 0: nothing to add (a counterbalanced Smith bar). null: forget it, a bar goes back to its usual weight.'),
    unit: z.enum(['kg', 'lb']).optional().describe('The unit of base_weight; the profile\'s without it.'),
    shown_name: z.string().max(80).nullable().optional().describe('The name openGym shows the exercise by. It is added to the other names when it is new. null: its own name again.'),
    aliases: z.array(z.string().max(80)).max(20).optional().describe('All its other names, which the search finds it by. Replaces the list; [] empties it.'),
    favourite: z.boolean().optional(),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (!FIELDS.some(f => p[f] !== undefined)) return problemsAnswer([{ code: 'invalid', field: 'exercise_id', problem: `nothing to change: pass one of ${FIELDS.join(', ')}` }])
    const view = (S, id) => ({ exercise: settingsOf(S, id, weightUnits(S, p.unit)) })
    return writeProfile({
      tool: 'set_exercise_settings', params: p, env, fetchImpl,
      current: S => withCustomsIndexed(S, () => { const hit = resolveExercise(S, p.exercise_id); return hit.id ? view(S, hit.id) : null }),
      change: (S, { now }) => withCustomsIndexed(S, () => {
        const max = MAX_BASE[weightUnits(S, p.unit).unit]
        if (p.base_weight > max) return { problems: [{ code: 'invalid', field: 'base_weight', problem: `at most ${max}` }] }
        const r = applySettings(S, p, now)
        if (r.problems) return r
        const changed = FIELDS.filter(f => JSON.stringify(r.before[f] ?? null) !== JSON.stringify(r.after[f] ?? null))
          .map(f => ({ what: f, before: r.before[f] ?? null, after: r.after[f] ?? null }))
        const apart = p.load_type !== undefined ? slotsApart(S, r.id) : []
        return {
          summary: `Settings of ${r.after.name}: ${changed.map(c => c.what).join(', ')}`, changed, unchanged: !changed.length,
          shown: { exercise: r.after }, trail: `(exercise ${r.id})`,
          ...(apart.length ? { notes: { note: `These routines keep a choice of their own for this exercise, set in the routine editor: ${apart.join(', ')}.` } } : {}),
        }
      }),
    })
  },
}

export const EXERCISE_TOOLS = [setExerciseSettings]
