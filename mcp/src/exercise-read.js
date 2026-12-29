/* Reading about one exercise: what it is (get_exercise) and every time it was done
   (get_exercise_history). Nothing here writes. */
import { z } from 'zod'
import { getState, currentProfile } from './state.js'
import { entryView, isoDate, noState, withCustomsIndexed } from './tools.js'
import { userToday } from './clock.js'
import { policyName } from './labels.js'
import { missingOf } from './access.js'
import { findExercise, namesOf, nameRuOf, otherNames, textOf, traitsOf } from './exercise-names.js'
import { imgSrc, gifSrc, figureOf, smOf, isCustomEx } from '../../frontend/src/lib/exercises.js'
import { lastDoneOf } from '../../frontend/src/lib/favourites.js'
import { exNoteFor, modeOf, metricModeForEntry, workoutAt } from '../../frontend/src/lib/history.js'
import { isSideSet, isWarmupRow, hasCompletedWork } from '../../frontend/src/lib/workout-model.js'
import { best1RM, bestSetOf, formulaOf } from '../../frontend/src/lib/onerm.js'
import { savedEntryRecords } from '../../frontend/src/lib/set-records.js'
import { policyFor, profileRule } from '../../frontend/src/lib/progression.js'
import { entryReading } from '../../frontend/src/lib/dumbbells.js'
import { loadTypeOf, loadTypeFields } from '../../frontend/src/lib/load-type.js'
import { syncKeyOf } from '../../frontend/src/lib/workout-date.js'
import { withIds } from '../../frontend/src/lib/session-ids.js'
import { isArchived } from '../../frontend/src/lib/routine-archive.js'

const may = (category, level = 'view') => !missingOf([[category, level]], currentProfile()?.scopes).length
const idSchema = z.string().min(1).max(80).describe('An exercise id from search_exercises, get_routine or get_workout.')

// An id nobody knows and nothing is logged under is a mistake to correct, not an untrained exercise.
function known(S, id) {
  const ex = findExercise(S, id)
  if (!ex.missing) return ex
  const logged = (S.workouts || []).flatMap(w => w.entries || []).find(e => e.id === id)
  if (!logged) throw Object.assign(new Error(`no exercise with id ${JSON.stringify(id)}: look it up with search_exercises`), { code: 'ENOENT' })
  return logged.n ? { ...ex, n: logged.n } : ex   // an own exercise deleted since keeps its name in the log
}

/* ---------- get_exercise ---------- */

// Where the app itself is published, which is where its pictures are: ORIGIN beside the api
// (docker-compose.yml), or the address a stdio server is set up with. Never the api's own address.
export function appAddress(env = process.env) {
  const origin = String(env.ORIGIN || '').split(',')[0].trim().replace(/\/+$/, '')
  const raw = origin ? origin + String(env.BASE_PATH || '').replace(/\/+$/, '') : String(env.OPENGYM_URL || '').trim().replace(/\/+$/, '')
  return /^https?:\/\//.test(raw) ? raw : null
}
const mediaUrl = (src, at) => (!src || src.startsWith('data:') || src.startsWith('blob:') ? null : /^https?:/.test(src) ? src : at ? `${at}/${src.replace(/^\//, '')}` : null)

export const getExercise = {
  name: 'get_exercise',
  description: [
    'Everything about one exercise. Call it when the user asks what an exercise is, how it is done or which muscles it works, or to tell two similar search results apart.',
    'Returns the names (`name` in English, `name_ru`, `shown_name` when the user named it, `aliases`), description and steps (in Russian for a Russian profile where there is a translation, else in English; `…_language` says which), muscles, equipment, category, how it is logged (`mode`), the last time the user did it with its sets, their standing note, which routines hold it (`archived: true` for one in the archive) and which progression rule is in force there.',
    '`load_type` is what its weight counts: total, per_side (plates on one side, `base_weight` is the empty bar or machine), per_hand, bodyweight_plus, assisted, or unknown: then ask before adding weights up.',
    '`image_url` and `clip_url` are links to a still and a short clip on the user\'s own server, null when its public address is not known. Show the links; do not download, copy or analyse the pictures, their licence does not allow it.',
    'Weights are in the profile\'s unit (`unit`). Example: { "exercise_id": "0025" }. Reads only.',
  ].join(' '),
  schema: { exercise_id: idSchema },
  handler: async ({ exercise_id }, { env = process.env } = {}) => {
    const S = getState()
    if (!S) return noState()
    const ex = known(S, exercise_id)
    const text = await textOf(S, ex)
    return withCustomsIndexed(S, () => {
      const own = isCustomEx(ex), at = appAddress(env), figure = figureOf(S)
      const mode = traitsOf(ex).mode || modeOf({ id: ex.id })
      const rule = (cfg, r) => { const p = policyFor(cfg, r, modeOf(cfg), profileRule(S)); return { policy: p, policy_name: policyName(p) } }
      const slots = (S.routines || []).flatMap(r => (r.ex || []).map((cfg, i) => ({ r, cfg, i })).filter(x => x.cfg.id === ex.id))
      const note = exNoteFor(S, ex.id)
      return {
        ...namesOf(S, ex, { ru: true }),
        ...(otherNames(S, ex).length ? { aliases: otherNames(S, ex) } : {}),
        ...text,
        ...traitsOf(ex), mode, secondary_muscles: smOf(ex),
        unit: S.unit || 'kg',
        ...(mode !== 'cardio' ? loadTypeFields(loadTypeOf(S, ex.id)) : {}),
        ...(may('workouts') ? { last_done: lastTime(S, ex.id) } : {}),
        ...(note ? { note } : {}),
        ...(may('plans') ? {
          // The rule of a slot; without a routine, what adding it to one would start with.
          progression: slots.length ? undefined : rule({ id: ex.id, ...(mode === 'time' || mode === 'distance' ? { mode } : {}) }, null),
          routines: slots.map(({ r, cfg, i }) => ({ routine_id: r.id, routine_name: r.name, ...(isArchived(r) ? { archived: true } : {}), position: i + 1, ...rule(cfg, r), policy_override: cfg.prog || null })),
        } : {}),
        image_url: own || ex.missing ? null : mediaUrl(imgSrc(ex, figure), at),
        clip_url: own || ex.missing ? null : mediaUrl(gifSrc(ex, figure), at),
      }
    })
  },
}

function lastTime(S, id) {
  const date = lastDoneOf(S)[id]
  if (!date) return null
  const w = S.workouts.filter(x => x.d === date && (x.entries || []).some(e => e.id === id && (e.sets || []).some(hasCompletedWork))).sort((a, b) => workoutAt(b) - workoutAt(a))[0]
  return {
    date, workout_id: syncKeyOf(w),
    sets: w.entries.filter(e => e.id === id).flatMap(e => { const v = entryView(e, S); return v.sets.filter((_, i) => hasCompletedWork(e.sets[i]) && !isWarmupRow(e.sets[i])).map(s => s.label) }),
  }
}

/* ---------- get_exercise_history ---------- */

// A set as get_workout shows it, less the numbers that say nothing for its kind (min and speed of a
// bench press), plus each side of one done side by side.
const NUMBERS = { reps: ['w', 'r'], time: ['sec', 'w'], cardio: ['min', 'speed'], distance: ['w'] }
function setView(v, row, mode, kinds) {
  const keep = new Set(NUMBERS[mode] || NUMBERS.reps)
  const out = Object.fromEntries(Object.entries(v).filter(([k, x]) => !['w', 'r', 'sec', 'min', 'speed'].includes(k) || keep.has(k) || x > 0))
  if (isSideSet(row)) {
    out.done = hasCompletedWork(row)
    for (const k of ['L', 'R']) {
      const s = row.sides[k]
      out[k] = { done: s.done === true, ...(s.w != null ? { w: Number(s.w) || 0 } : {}), ...(s.r != null ? { r: Number(s.r) || 0 } : {}), ...(s.sec != null ? { sec: Number(s.sec) || 0 } : {}), ...(s.rir != null ? { rir: s.rir } : {}), ...(s.rpe != null ? { rpe: s.rpe } : {}) }
    }
  }
  return { ...out, type: v.type || 'work', ...(kinds?.length ? { record: kinds } : {}) }
}

export const getExerciseHistory = {
  name: 'get_exercise_history',
  description: [
    'Every time the user did one exercise, newest first, in one call. Use it for "how did my bench go this month", before advising a weight, and to find the set to correct with update_workout (it takes the workout_id, eid and sid given here).',
    'Each item is the exercise in one workout: `date`, `workout_id`, `eid`, the exercise\'s `note` that day, `estimated_1rm` from its best set, `pr: true` when the workout counts as a weight record of it, and `sets`, each with `sid`, `done`, `type` (work or warmup), `w` weight, `r` reps, `sec` seconds, `metres` of a carry or a sled, `rir` or `rpe` when rated, its note, and `record`: what that set beat at the time (weight, reps, e1rm, volume).',
    '`load_type` says what the weights of that day counted (total, per_side with `base_weight`, per_hand, bodyweight_plus, assisted, unknown): do not compare numbers of different types.',
    'A set done on each side has `L` and `R` with their own numbers; its `r` is both sides together. A hold done side after side is a set for each, with `side`.',
    'Weights are in `unit`, the profile\'s. `matching_count` is how many there are in the range, `truncated` says the limit cut the list.',
    'Example: { "exercise_id": "0025", "from": "2026-01-01", "limit": 10 }. Reads only.',
  ].join(' '),
  schema: {
    exercise_id: idSchema,
    from: isoDate().optional().describe('Inclusive start date YYYY-MM-DD. Omit for no lower bound.'),
    to: isoDate().optional().describe('Inclusive end date YYYY-MM-DD. Defaults to today.'),
    limit: z.number().int().min(1).max(200).optional().describe('Max items to return. Defaults to 25.'),
  },
  handler: ({ exercise_id, from, to, limit }) => {
    const S = getState()
    if (!S) return noState()
    const ex = known(S, exercise_id)
    return withCustomsIndexed(S, () => {
      const formula = formulaOf(S), hi = to || userToday(S).today
      const every = (S.workouts || []).filter(w => (w.entries || []).some(e => e.id === exercise_id))
        .sort((a, b) => (b.d || '').localeCompare(a.d || '') || workoutAt(b) - workoutAt(a))
        .flatMap(w => withIds(w).entries.filter(e => e.id === exercise_id).map(e => ({ w, e })))
      const matching = every.filter(({ w }) => !(from && w.d < from) && w.d <= hi)
      const shown = matching.slice(0, limit || 25)
      const best = best1RM(S, exercise_id, formula)
      return {
        exercise: { ...namesOf(S, ex), ...(nameRuOf(ex.id) ? { name_ru: nameRuOf(ex.id) } : {}) },
        unit: S.unit || 'kg',
        revision: typeof S._rev === 'number' ? S._rev : null,
        best_1rm: best ? { est: best.est, w: best.w, r: best.r, date: best.d, formula, ...(best.unsaid ? { load_type: 'unknown' } : {}) } : null,
        total_count: every.length, matching_count: matching.length, returned_count: shown.length, truncated: shown.length < matching.length,
        history: shown.map(({ w, e }) => {
          const v = entryView(e, S), est = bestSetOf(e, formula), kinds = savedEntryRecords(S, w, e, { as: entryReading(e), formula })
          const mode = metricModeForEntry(e, v.mode) || v.mode
          return {
            date: w.d, workout_id: syncKeyOf(w), eid: e.eid, routine_name: w.name || null, mode,
            ...(e.note ? { note: e.note } : {}),
            ...((w.prs || []).includes(exercise_id) ? { pr: true } : {}),
            ...(v.load_type ? { load_type: v.load_type, ...(v.base_weight != null ? { base_weight: v.base_weight } : {}) } : {}),
            estimated_1rm: est ? est.est : null,
            sets: v.sets.map((s, i) => setView(s, e.sets[i], mode, kinds[i])),
          }
        }),
      }
    })
  },
}

export const EXERCISE_READ_TOOLS = [getExercise, getExerciseHistory]
