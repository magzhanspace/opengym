/* The gyms (the app's equipment profiles) and what to do instead of an exercise: list_gyms, create_gym,
   update_gym, set_active_gym, find_substitutes. A gym is described and checked by
   frontend/src/lib/gym-write.js, the code behind the app's own sheet; substitutes come from
   lib/substitutes.js, which the app's swap picker reads too. The save is write-core.js. */
import { z } from 'zod'
import { withCustomsIndexed } from './tools.js'
import { getState, currentProfile } from './state.js'
import { writeProfile, writeFields, problemsAnswer } from './write-core.js'
import { missingOf } from './access.js'
import { ALL_EQUIPMENT } from '../../frontend/src/lib/equipment.js'
import { KIND_IDS } from '../../frontend/src/lib/machine-kinds.js'
import { BAR_TYPES } from '../../frontend/src/lib/bar.js'
import { gymsOf } from '../../frontend/src/lib/gym-inventory.js'
import { activateGym, createGym, equipmentFrom, gymDetail, updateGym } from '../../frontend/src/lib/gym-write.js'
import { resolveExercise, resolveGym } from '../../frontend/src/lib/log-workout.js'
import { findSubstitutes } from '../../frontend/src/lib/substitutes.js'
import { layoffOf } from '../../frontend/src/lib/layoff.js'
import { userToday } from './clock.js'

const NO_STATE = 'no synced state yet: sign in at least once from a device so the openGym api can save a profile'

/** Every gym, and which one counts now. */
export const gymsView = S => withCustomsIndexed(S, () => ({
  unit: S.unit === 'lb' ? 'lb' : 'kg',
  active_gym_id: gymsOf(S).some(g => g.id === S.activeEquipId) ? S.activeEquipId : null,
  // The app has a switch of its own for hiding what the active gym lacks.
  hides_what_the_gym_lacks: S.equipFilterOn === true,
  gyms: gymsOf(S).map(g => gymDetail(S, g)),
}))

export const listGyms = {
  name: 'list_gyms',
  description: [
    'List the places the user trains at (gyms, home) with what each has: call it before you say what can be done somewhere, before update_gym or set_active_gym, and to get a gym_id.',
    'Returns `active_gym_id` and, per gym: `equipment`, `machines` (only when listed one by one), `own_kit`, `bench`, `dumbbells` {weights, max} (the weight of one dumbbell; null means none there, weights: null means nobody listed them, so any weight is assumed), `bars` with the bar\'s own weight and max_loaded (the bar with every plate), `plates` as pairs per size (null: the usual set, not counted), `stacks` per exercise.',
    'So a home with dumbbells {weights: [5, 10, 15], max: 15} cannot do a 20 kg dumbbell press.',
    'Weights are in `unit`, the profile\'s. It changes nothing. Example: {}.',
  ].join(' '),
  schema: {},
  handler: () => { const S = getState(); return S ? gymsView(S) : { error: NO_STATE } },
}

const weight = z.number().positive().max(1000)
const range = {
  weights: z.array(weight).min(1).max(200).optional().describe('Every weight there is.'),
  max: weight.optional().describe('Instead of weights: the heaviest.'),
  min: weight.optional().describe('With max: the lightest.'),
  step: weight.optional().describe('With max: how far apart they are.'),
}
const kit = {
  equipment: z.array(z.string().min(1).max(60)).max(60).optional().describe(`Everything there, the whole list: ${ALL_EQUIPMENT.join(', ')}. Body-weight exercises always count, but need "pull-up bar" or "bench" where they use one; "adjustable bench" is one that tilts.`),
  machines: z.array(z.enum(KIND_IDS)).max(KIND_IDS.length).optional().describe('The machines one by one, the whole list; it then decides instead of the machine values of equipment. [] is no machines at all.'),
  own_kit: z.array(z.string().min(1).max(30)).max(24).optional().describe('Things equipment has no word for ("Sandbag"), the whole list.'),
  dumbbells: z.strictObject(range).nullable().optional().describe('The dumbbells, as the weight of ONE: {weights: [2.5, 5, 10]} or {min: 2.5, max: 15, step: 2.5} for adjustable ones. null: there may be any weight. To say there are none leave "dumbbell" out of equipment.'),
  plates: z.array(z.strictObject({ weight, pairs: z.number().int().min(0).max(50) })).max(30).nullable().optional().describe('The plates, the whole list, in PAIRS: two 20 kg plates are {weight: 20, pairs: 1}. null: the usual set, not counted.'),
  bars: z.array(z.strictObject({ type: z.string().min(1).max(40), weight: z.number().positive().max(200).nullable() })).max(10).optional().describe(`What a bar weighs by itself: {type: "barbell", weight: 15}. Types: ${BAR_TYPES.join(', ')}. null: the usual weight. Bars not named stay.`),
  stacks: z.array(z.strictObject({ exercise_id: z.string().min(1).max(200), ...range, weights: range.weights.nullable() })).max(30).optional().describe('The weight stack of a machine or cable, per exercise id: {exercise_id, weights} or {exercise_id, min, max, step}; weights: null takes the list away. Exercises not named stay.'),
  unit: z.enum(['kg', 'lb']).optional().describe('The unit these weights are in, checked against the profile\'s. Nothing is converted.'),
}

const summaryOf = changes => changes.map(c => c.field.replace('own_kit', 'own kit')).join(', ')
const gymTool = (name, description, schema, run) => ({
  name, description, schema: { ...schema, ...writeFields },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: name, params: p, env, fetchImpl, current: gymsView,
    change: (S, { now }) => withCustomsIndexed(S, () => {
      const r = run(S, p, now)
      if (r.problems) return r
      return { summary: r.summary, changed: r.changes, unchanged: !r.changes.length, shown: r.shown, full: gymsView(S), notes: r.warnings?.length ? { warnings: r.warnings } : {} }
    }),
  }),
})
const gymOf = (S, ref) => {
  const { gym, problem, candidates } = resolveGym(S, ref)
  return gym ? { id: gym.id, name: gym.name } : { problems: [{ code: 'unknown_gym', field: 'gym_id', value: ref, problem, candidates }] }
}

export const createGymTool = gymTool('create_gym', [
  'Add a place the user trains at. One place is one gym, whatever its limits.',
  'Example, "home, adjustable dumbbells up to 15 kg and a flat bench": {name: "Home", equipment: ["dumbbell", "bench"], dumbbells: {min: 2.5, max: 15, step: 2.5}}. Ask which weights there are when the user gave only the maximum: with max alone the steps are assumed and the answer warns.',
  'Lists you leave out (dumbbells, plates, bars, and the stacks of machines that are there too) start as the active gym has them, and `warnings` says which.',
  'It does not switch to the new gym: call set_active_gym for that (only the very first gym becomes active at once).',
  'Weights are in the profile\'s unit. Returns the gym as list_gyms does. Look first with dry_run when you had to guess anything.',
].join(' '), { name: z.string().min(1).max(40).describe('"Home", "Work gym".'), ...kit }, (S, p, now) => {
  const { name, equipment, machines, own_kit, dumbbells, plates, bars, stacks, unit } = p
  const r = createGym(S, { name, equipment, machines, own_kit, dumbbells, plates, bars, stacks, unit }, { now })
  return r.problems ? r : { ...r, summary: `Added the gym ${r.gym.name}`, shown: { gym: r.gym } }
})

export const updateGymTool = gymTool('update_gym', [
  'Change what a place has or is called. Example, after the user bought a pair: {gym_id: "g_1", patch: {dumbbells: {weights: [5, 10, 15, 20]}}}. A new name is patch: {name: "Garage"}, one thing more is patch: {add_equipment: ["cable"]}.',
  'Only what patch names changes, but each list in it (equipment, machines, own_kit, plates, dumbbells) replaces the whole old one: read list_gyms first. For one thing more or less use add_equipment and remove_equipment.',
  'A heaviest weight is the end of the list: "up to 20 kg now" is dumbbells: {min, max: 20, step}.',
  'What is changed on the active gym counts for the next weights the app suggests, so confirm lists you put together yourself with dry_run.',
  'Weights are in the profile\'s unit. Returns the gym and what changed, before and after. Logged workouts stay as they are.',
].join(' '), {
  gym_id: z.string().min(1).max(80).describe('From list_gyms (its name works when only one gym has it).'),
  patch: z.strictObject({
    name: z.string().min(1).max(40).optional(), ...kit,
    add_equipment: z.array(z.string().min(1).max(60)).max(60).optional(), remove_equipment: z.array(z.string().min(1).max(60)).max(60).optional(),
  }),
}, (S, p, now) => {
  const g = gymOf(S, p.gym_id)
  if (g.problems) return g
  const r = updateGym(S, g.id, p.patch, { now })
  return r.problems ? r : { ...r, summary: `Changed ${r.gym.name}: ${summaryOf(r.changes)}`, shown: { gym: r.gym } }
})

export const setActiveGymTool = gymTool('set_active_gym', [
  'Say where the user trains now ("I am at home today"): that gym\'s dumbbells, plates, bars and stacks are then what the app rounds and suggests weights by. Only when they say where they train; it stays until it is changed again. Example: {gym_id: "g_1"}.',
  'Returns the gym and the one before. `hides_what_the_gym_lacks: false` means the app still lists every exercise: that switch is the user\'s own, in Settings, Equipment.',
  'It changes no routine and no logged workout. A workout already going on keeps the sets it has: offer to change them with update_active_session. For exercises that cannot be done there use find_substitutes.',
].join(' '), { gym_id: z.string().min(1).max(80).describe('From list_gyms (its name works when only one gym has it).') }, (S, p, now) => {
  const g = gymOf(S, p.gym_id)
  if (g.problems) return g
  const before = gymsOf(S).find(x => x.id === S.activeEquipId) || null
  const say = x => (x ? { gym_id: x.id, name: x.name || null } : null)
  const moved = activateGym(S, g.id, { now })
  return {
    summary: `Training at ${g.name} now`, changes: moved ? [{ field: 'active_gym', before: say(before), after: { gym_id: g.id, name: g.name } }] : [],
    shown: { gym: gymDetail(S, gymsOf(S).find(x => x.id === g.id)), hides_what_the_gym_lacks: S.equipFilterOn === true },
  }
})

const HISTORY = [['workouts', 'view']]
// preview_session opens an exercise lighter after a break (lib/layoff.js), so the weight of last time says so here.
const withBreak = (S, x, today) => {
  const gap = x.weight_from === 'last_time' ? layoffOf(S, x.id, today) : null
  return gap ? { ...x, after_break: { days: gap.days, percent: gap.pct, ...(gap.rhythm ? { usual_gap: true } : {}) } } : x
}
export const findSubstitutesTool = {
  name: 'find_substitutes',
  description: [
    'Find what to do instead of an exercise at a given place: "the bench is taken", "I am at home, what instead of the leg press". Call it before you suggest a swap yourself.',
    'Pass gym_id, or equipment for a place that is no gym of theirs, or neither for the active gym. Example: {exercise_id: "0025", equipment: ["dumbbell", "bench"], dumbbell_max: 15}.',
    'Returns `substitutes`, closest first, each with `match` (same_movement; same_muscle in the same type of training; related_muscle; other_type: same muscle, check that it suits), `available`, `load_type` (what its weights count: total, per_side with `base_weight` for the empty bar or machine, per_hand, bodyweight_plus, assisted, or unknown: then ask), `mode` when its sets are not reps (distance: metres, as a carry or a sled; time; cardio: a weight from one is no weight for the other), `working_weight` with `weight_from` ("last_time", or "replaced_exercise" when it was never done: only a hint, told the way this exercise counts its weight, so 30 for a pair is 15 for one), `recounted` {from_weight, from_base_weight, to_base_weight} only when a weight per side was logged on another bar or machine than the one there (tell the user both numbers; without to_base_weight nobody has said what this machine weighs), `max_load` there, `fits` (true only when exactly that weight is there: that dumbbell, that pin of the stack, those plates on that bar; false: it is not; null: not known, nobody listed the weights, only dumbbell_max is known, or it is an assistance machine), `nearest` with fits false (the heaviest there under it, or the lightest there is), `done_before`, `last_done`, and after two weeks or more without it `after_break` {days, percent}: `working_weight` is from before, so start about that much lighter, as a planned session does by itself (with `usual_gap` it only suggests it: they train it that rarely anyway).',
    '`unavailable` names close ones that lack something, with what in `missing`. When fits is false, more reps or slower ones at `nearest` may do; say so instead of the old weight.',
    'Every weight is in `unit`, the profile\'s, also for an exercise the app shows in the other one: what is there is looked up in that exercise\'s own unit (45 lb plates come as 20.4117 kg). It changes nothing: swap with update_active_session, update_routine or replace_exercise once the user picked. It knows nothing about injuries.',
  ].join(' '),
  schema: {
    exercise_id: z.string().min(1).max(200).describe('What is to be replaced, from search_exercises, a routine or a workout.'),
    gym_id: z.string().min(1).max(80).optional().describe('From list_gyms.'),
    equipment: z.array(z.string().min(1).max(60)).max(60).optional().describe('Instead of gym_id: all there is, in the words of create_gym. [] is nothing at all.'),
    dumbbell_max: weight.optional().describe('With equipment: the heaviest dumbbell, the weight of one, in the profile\'s unit.'),
    limit: z.number().int().min(1).max(15).optional().describe('5 without it.'),
  },
  handler: p => {
    const S = getState()
    if (!S) return { error: NO_STATE }
    if (p.gym_id && p.equipment) return problemsAnswer([{ code: 'choose_one', field: 'gym_id', problem: 'pass gym_id or equipment, not both' }])
    if (p.dumbbell_max && !p.equipment) return problemsAnswer([{ code: 'choose_one', field: 'dumbbell_max', problem: 'dumbbell_max goes with equipment; a gym has its own list of dumbbells' }])
    return withCustomsIndexed(S, () => {
      const hit = resolveExercise(S, p.exercise_id)
      if (hit.problem) return problemsAnswer([{ code: 'unknown_exercise', field: 'exercise_id', value: p.exercise_id, problem: hit.problem, candidates: hit.candidates }])
      const place = {}
      let where = null
      if (p.gym_id) {
        const g = gymOf(S, p.gym_id)
        if (g.problems) return problemsAnswer(g.problems)
        place.gymId = g.id
        where = { gym_id: g.id, name: g.name }
      } else if (p.equipment) {
        const { equipment, problems } = equipmentFrom(p.dumbbell_max ? [...p.equipment, 'dumbbell'] : p.equipment)
        if (problems.length) return problemsAnswer(problems)
        Object.assign(place, { equipment, dumbbellMax: p.dumbbell_max ?? null })
        where = { equipment, ...(p.dumbbell_max ? { dumbbell_max: p.dumbbell_max } : {}) }
      } else {
        const g = gymsOf(S).find(x => x.id === S.activeEquipId)
        where = g ? { gym_id: g.id, name: g.name } : { any: true, note: 'no gym is active: everything counts as there. Pass gym_id or equipment for a place.' }
      }
      const r = findSubstitutes(S, hit.id, { place, limit: p.limit || 5 })
      const blind = missingOf(HISTORY, currentProfile()?.scopes).length > 0
      // Without the workouts "never done" would be a guess, so it is not said.
      const { today } = userToday(S)
      const plain = x => { if (!blind) return withBreak(S, x, today); const { done_before, working_weight, recounted, fits, ...rest } = x; return rest }
      return {
        unit: S.unit === 'lb' ? 'lb' : 'kg', at: where,
        ...(blind ? { history_hidden: 'This connection does not see Workouts, so what was done before and at what weight is not here. Do not say it was never done.' } : {}),
        exercise: plain(r.exercise), substitutes: r.substitutes.map(plain), unavailable: r.unavailable.map(plain), found: r.found,
        ...(!r.substitutes.length ? { note: 'nothing there trains the same or a related muscle; look with search_exercises, or offer to skip it' } : {}),
      }
    })
  },
}

export const GYM_TOOLS = [listGyms, createGymTool, updateGymTool, setActiveGymTool, findSubstitutesTool]
