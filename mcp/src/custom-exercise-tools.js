/* The user's own exercises: create_exercise and update_exercise. What is refused and what is stored is
   frontend/src/lib/custom-exercise.js, which the app's form saves through too; the save is write-core.js. */
import { z } from 'zod'
import { writeProfile, writeFields, problemsAnswer } from './write-core.js'
import { BODYPARTS, CATEGORIES } from '../../frontend/src/lib/exercises.js'
import { MUSCLE_NAME, canonicalMuscle } from '../../frontend/src/lib/muscles.js'
import { normalizeAliases } from '../../frontend/src/lib/exercise-aliases.js'
import { kitOf } from '../../frontend/src/lib/equipment.js'
import { resolveExercise } from '../../frontend/src/lib/log-workout.js'
import { CUSTOM_MODES, customExerciseForm, customMode, saveCustomExercise } from '../../frontend/src/lib/custom-exercise.js'

const muscle = m => MUSCLE_NAME[canonicalMuscle(m)] || m
/** An own exercise as the assistant reads it, under the names the tools take. */
const view = c => {
  const f = customExerciseForm(c)
  return {
    name: c.n, body_part: c.bp || null, equipment: c.eq || null, mode: customMode(c), category: c.cat || null,
    main_muscle: c.tg ? muscle(c.tg) : null, primary_muscles: f.primaries.map(muscle), secondary_muscles: f.secondaries.map(muscle),
    description: c.desc || null, other_names: normalizeAliases(c.aliases), own_kit: kitOf(c), link: c.url || null,
  }
}
const diff = (a, b) => Object.keys(b).filter(k => JSON.stringify(a?.[k]) !== JSON.stringify(b[k])).map(k => ({ what: k, before: a?.[k] ?? null, after: b[k] }))
const own = S => (S.customEx || []).filter(c => c?.id)

const muscles = z.array(z.string().min(1).max(40)).max(12)
const details = {
  primary_muscles: muscles.optional().describe('What it trains first, the main muscle first: "chest", "lats", "side delts", "quads", "glutes"... Not for cardio.'),
  secondary_muscles: muscles.optional().describe('What helps.'),
  mode: z.enum([...CUSTOM_MODES, 'cardio']).optional().describe('How its sets start out in a plan: reps (with weight), time (a hold, seconds) or distance (metres). Cardio, time and speed, comes with body_part "cardio".'),
  category: z.enum(CATEGORIES).nullable().optional().describe('The kind the library filters by.'),
  description: z.string().max(1000).nullable().optional().describe('Setup, cues, anything to remember.'),
  other_names: z.array(z.string().min(1).max(80)).max(20).optional().describe('Other names the search finds it by; replaces the list.'),
  own_kit: z.array(z.string().min(1).max(60)).max(10).optional().describe('The user\'s own kit it needs ("Sandbag"): it then shows only at gyms that have it.'),
  link: z.string().max(2000).nullable().optional().describe('A web address: a video or a guide.'),
  allow_duplicate: z.literal(true).optional().describe('The user knows an exercise of this name exists and wants one of their own.'),
}
// What a tool calls a field, and what the form does.
const FIELD = {
  name: 'name', body_part: 'bp', equipment: 'eq', primary_muscles: 'primaries', secondary_muscles: 'secondaries', mode: 'mode',
  category: 'category', description: 'desc', other_names: 'aliases', own_kit: 'kit', link: 'url',
}
const given = p => Object.fromEntries(Object.entries(FIELD).filter(([k]) => p[k] !== undefined).map(([k, f]) => [f, p[k]]))
// A cardio exercise has no first muscle to pick: the app gives it the heart.
const cardioMuscles = (p, bp) => (bp === 'cardio' && p.primary_muscles?.length
  ? { problems: [{ code: 'muscle', field: 'primary_muscles', problem: 'a cardio exercise has no primary muscles; pass them as secondary_muscles' }] } : null)

export const createExercise = {
  name: 'create_exercise',
  description: [
    'Create an exercise of the user\'s own, for one the library does not have ("my gym\'s belt squat machine"). It then works like any other: plans, logging, records, muscle balance.',
    'Look with search_exercises first. When the library or the user\'s own list has this name already, nothing is saved and you get `candidates`: use one of those, or pass allow_duplicate: true once the user said they want their own.',
    '`body_part` is one of ' + BODYPARTS.join(', ') + '; equipment as the library names it ("barbell", "dumbbell", "cable", "leverage machine", "body weight"): a wrong one comes back with the whole list.',
    'Example: {name: "Belt squat", body_part: "upper legs", equipment: "leverage machine", primary_muscles: ["quads", "glutes"], secondary_muscles: ["adductors"]}.',
    'Returns `exercise_id` (what create_routine, update_routine and log_workout take), `changed` and the new `revision`. There are no weights in it. Show the user the dry_run before you save something you worked out yourself. A photo or video is added in the app.',
  ].join(' '),
  schema: {
    name: z.string().min(1).max(80),
    body_part: z.string().min(1).max(40),
    equipment: z.string().min(1).max(60),
    ...details, ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: 'create_exercise', params: p, env, fetchImpl, current: S => ({ own_exercises: own(S).map(c => ({ id: c.id, name: c.n })) }),
    change: S => {
      const why = cardioMuscles(p, p.body_part)
      if (why) return why
      const r = saveCustomExercise(S, { ...customExerciseForm(null), ...given(p), taps: p.primary_muscles }, { wide: true, allowDuplicate: p.allow_duplicate === true })
      if (r.problems) return r
      const c = r.exercise, after = view(c)
      return {
        summary: `Created the exercise "${c.n}"`, changed: [{ what: 'exercise', before: null, after }],
        // The id is made anew at the save, so a dry run has none to give.
        shown: { exercise_id: c.id, name: c.n }, dry: { would_save: after }, trail: `(exercise ${c.id})`,
      }
    },
  }),
}

export const updateExercise = {
  name: 'update_exercise',
  description: [
    'Change one of the user\'s own exercises: its name, body part, equipment, muscles, mode, kind, description, other names, own kit or link. Plans and history keep it, under the new name.',
    'Only what you pass changes; null clears category, description or link, an empty list clears a list. `exercise` is its id from search_exercises (marked `own`), or its name.',
    'An exercise of the library cannot be changed: what the user can set on one (weight unit, bar, step, what the weight means) is set_exercise_settings.',
    'Example: {exercise: "Belt squat", primary_muscles: ["quads"], description: "Feet low on the plate"}.',
    'Returns `changed` (field, before, after) and the new `revision`; the whole exercise with verbose. There are no weights in it. A new name that is taken comes back with `candidates` and needs the user\'s yes (allow_duplicate). Changing body_part to or from "cardio" changes how its logged sets are read: ask first. Deleting is done in the app.',
  ].join(' '),
  schema: {
    exercise: z.string().min(1).max(120).describe('The user\'s own exercise: id or name.'),
    name: z.string().min(1).max(80).optional(),
    body_part: z.string().min(1).max(40).optional().describe('One of ' + BODYPARTS.join(', ') + '.'),
    equipment: z.string().min(1).max(60).optional(),
    ...details, ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    const patch = given(p)
    if (!Object.keys(patch).length) return problemsAnswer([{ code: 'nothing', field: 'name', problem: 'nothing to change: pass at least one field' }])
    const find = S => {
      const hit = resolveExercise(S, p.exercise)
      return hit.custom ? { c: own(S).find(c => c.id === hit.id) } : { hit }
    }
    return writeProfile({
      tool: 'update_exercise', params: p, env, fetchImpl, current: S => { const { c } = find(S); return c ? { exercise: { id: c.id, ...view(c) } } : null },
      change: S => {
        const { c, hit } = find(S)
        if (!c && hit.id) return { problems: [{ code: 'built_in', field: 'exercise', problem: `"${hit.name}" is an exercise of the library and cannot be changed`, hint: 'set_exercise_settings changes what the user can set on it; create_exercise makes one of their own' }] }
        if (!c) return { problems: [{ code: 'not_found', field: 'exercise', problem: `none of the user's own exercises is ${JSON.stringify(p.exercise)}`, candidates: own(S).slice(0, 20).map(x => ({ id: x.id, name: x.n })) }] }
        const why = cardioMuscles(p, p.body_part ?? c.bp)
        if (why) return why
        const before = view(c), flip = (c.bp === 'cardio') !== ((p.body_part ?? c.bp) === 'cardio')
        const r = saveCustomExercise(S, { ...customExerciseForm(c), ...patch, taps: p.primary_muscles }, { id: c.id, fields: Object.keys(patch), wide: true, allowDuplicate: p.allow_duplicate === true })
        if (r.problems) return r
        const after = view(r.exercise), changed = diff(before, after)
        const logged = flip ? (S.workouts || []).filter(w => (w?.entries || []).some(e => e?.id === c.id)).length : 0
        return {
          ...(logged ? { notes: { warnings: [{ code: 'cardio_changed', message: `${logged} logged workouts hold sets of it: they are now read as ${after.mode === 'cardio' ? 'time and speed' : 'weight and reps'}` }] } } : {}),
          summary: `Changed the exercise "${after.name}": ${changed.map(x => x.what).join(', ')}`, changed, unchanged: !changed.length,
          shown: { exercise_id: c.id, name: after.name }, full: { exercise: { id: c.id, ...after } }, trail: `(exercise ${c.id})`,
        }
      },
    })
  },
}

export const CUSTOM_EXERCISE_TOOLS = [createExercise, updateExercise]
