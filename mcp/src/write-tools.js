/* The write tool. log_workout files a session the user describes ("dumbbell curls, 12 kg,
   12/12/10, last set to failure") into their history, through their own openGym server
   (api-client.js), as if it had been logged on the phone: every device shows it within the
   half minute they poll the revision.

   The language is the LLM's job and the arithmetic is the lib's (frontend/src/lib/log-workout.js):
   the client turns what was said into exercises and sets, and this builds, checks and files them.
   What the lib will not guess at — a name the library spells twice, an exercise the user has not
   made yet — comes back as `problems` with candidates, for the LLM to put to the user. */
import { z } from 'zod'
import { isoDate, entryView, withCustomsIndexed } from './tools.js'
import { userToday, hhmm } from './clock.js'
import { writeProfile, writeFields } from './write-core.js'
import { buildLoggedWorkout, appendLoggedWorkout, findDuplicate, BODY_PARTS, LOG_LIMITS } from '../../frontend/src/lib/log-workout.js'
import { syncKeyOf } from '../../frontend/src/lib/workout-date.js'
import { stampOf } from '../../frontend/src/lib/dumbbells.js'
import { friendlyDuration } from './labels.js'
import { toSpeed, speedUnitOf, KMH_PER_MPH } from '../../frontend/src/lib/speed.js'

// What the limits are and how a save goes is write-core.js; these names are what the tests import.
export { WRITE_LIMIT, _resetWriteWindow } from './write-core.js'

// The tool's snake_case parameters as the lib's description.
const inputOf = p => ({
  date: p.date,
  start: p.start,
  durationMin: p.duration_min,
  name: p.name,
  note: p.note,
  bodyweight: p.bodyweight,
  gym: p.gym,
  unit: p.unit,
  speedUnit: p.speed_unit,
  exercises: (p.exercises || []).map(ex => ({
    exercise: ex.exercise,
    createCustom: ex.create_custom,
    bodyPart: ex.body_part,
    note: ex.note,
    sets: (ex.sets || []).map(s => ({ reps: s.reps, seconds: s.seconds, metres: s.metres, weight: s.weight, warmup: s.warmup, failure: s.failure, rir: s.rir, rpe: s.rpe, minutes: s.minutes, speed: s.speed, distance: s.distance, incline: s.incline })),
  })),
})

// What was (or would be) saved, read back the way get_workout reads a session, so the user can
// check it in the words the app uses ("12 × 12 kg", "1:00").
function viewOf(w, S, resolved, speedUnit = speedUnitOf(S)) {
  const withCustoms = { ...S, customEx: [...(S.customEx || []), ...resolved.customEx] }
  return {
    workout_id: w.id,
    date: w.d,
    start: hhmm(w.start, userToday(S).tz),
    duration: w.end > w.start ? friendlyDuration(w.end - w.start) : null,
    name: w.name,
    unit: S.unit === 'lb' ? 'lb' : 'kg',
    volume: w.vol,
    ...(w.note ? { note: w.note } : {}),
    ...(w.bw ? { bodyweight: w.bw } : {}),
    ...(w.gym?.name ? { gym: w.gym.name } : {}),
    prs: (w.prs || []).map(id => resolved.resolved.find(r => r.id === id)?.name || id),
    exercises: withCustomsIndexed(withCustoms, () => w.entries.map(e => {
      const v = entryView(e, withCustoms, speedUnit)
      const r = resolved.resolved.find(x => x.id === e.id)
      return {
        id: e.id,
        name: v.name,
        ...(r?.input !== undefined && r.input !== v.name ? { you_said: r.input } : {}),
        ...(r?.created ? { new_custom_exercise: true } : {}),
        ...(r?.weightMeans ? { weight_means: r.weightMeans === 'each' ? 'per dumbbell' : 'both dumbbells together' } : {}),
        ...(v.load_type ? { load_type: v.load_type, ...(v.base_weight != null ? { base_weight: v.base_weight } : {}) } : {}),
        // The numbers spelled out next to the app's own label ("12×10 F": 12 kg, 10 reps, to
        // failure), so reading it back to the user cannot swap the weight and the reps.
        sets: e.sets.map((row, i) => row.min != null ? {
          // A cardio set: its minutes, the speed in the unit the call used (or the profile's), the
          // distance that follows, and the grade.
          label: v.sets[i].label,
          minutes: row.min,
          speed: Math.round(toSpeed(row.speed || 0, speedUnit) * 100) / 100, speed_unit: speedUnit,
          ...(speedUnit === 'mph' ? { distance_mi: Math.round((row.km ?? row.speed * row.min / 60) / KMH_PER_MPH * 100) / 100 } : { distance_km: Math.round((row.km ?? row.speed * row.min / 60) * 100) / 100 }),
          ...(row.incline ? { incline: row.incline } : {}),
          ...(row.rpe != null ? { rpe: row.rpe } : {}),
        } : ({
          label: v.sets[i].label,
          weight: Number(row.w) || 0,
          ...(row.sec != null ? { seconds: row.sec } : row.m != null ? { metres: row.m } : { reps: row.r }),
          ...(row.phase === 'warmup' ? { warmup: true } : {}),
          ...(row.failure ? { failure: true } : {}),
          ...(row.rir != null ? { rir: row.rir } : {}),
          ...(row.rpe != null ? { rpe: row.rpe } : {}),
        })),
        ...(e.note ? { note: e.note } : {}),
      }
    })),
  }
}

const setSchema = z.object({
  reps: z.number().int().min(1).max(LOG_LIMITS.maxReps).optional().describe('Reps done. Give reps for a rep exercise, seconds for a hold, or metres for a carry or a sled, only one of them in one exercise.'),
  seconds: z.number().min(1).max(LOG_LIMITS.maxSec).optional().describe('Seconds held, for a timed exercise (plank, hang, wall sit).'),
  metres: z.number().min(1).max(LOG_LIMITS.maxMetres).optional().describe('Metres covered, for an exercise measured in metres (a carry, a sled: search_exercises says mode "distance"), with its weight. Such an exercise takes no reps or seconds.'),
  weight: z.number().min(0).optional().describe('Load in `unit`. Omit or 0 for bodyweight. On an assistance machine it is the help (less is better). For dumbbells: as the profile logs that exercise (see weight_means in the reply).'),
  warmup: z.boolean().optional().describe('A warm-up set: kept out of volume, PRs and the next suggested weight.'),
  failure: z.boolean().optional().describe('Taken to failure.'),
  rir: z.number().min(0).max(10).optional().describe('Reps in reserve, if the user said it. Not with rpe.'),
  rpe: z.number().min(6).max(10).optional().describe('RPE, if the user said it. Not with rir. The only effort a cardio set takes.'),
  minutes: z.number().int().min(1).max(LOG_LIMITS.maxCardioMin).optional().describe('Cardio only (treadmill, bike, rower…): whole minutes of this interval. A cardio set is minutes plus speed or distance, never reps or weight.'),
  speed: z.number().min(0).optional().describe('Cardio: average speed in speed_unit. Omit when nobody said it.'),
  distance: z.number().positive().optional().describe('Cardio: distance covered, km (or miles with speed_unit mph), instead of the speed. Not with speed.'),
  incline: z.number().min(0).max(LOG_LIMITS.maxIncline).optional().describe('Cardio on foot (treadmill, stairs): grade in percent. Refused on a bike or rower.'),
})

export const logWorkout = {
  name: 'log_workout',
  description: [
    'Log a workout the user describes into their openGym history (it syncs to all their devices). Turn what they said into exercises and one entry per set:',
    '"curls, 12 kg, 12/12/10" is three sets of {reps, weight: 12}; "3 sets of 12, except the last was 10" is 12, 12, 10.',
    'Ask instead of assuming when the weight, the number of sets or the reps are unclear.',
    'Exercises are matched against the user\'s library by name or id. A common name resolves to the library\'s default variant ("shoulder press" is the barbell one): when the reply\'s `name` differs from `you_said` and the variant matters (dumbbell vs barbell, machine vs cable), confirm with the user, or pass an id. If a name matches several exercises, or none, nothing is saved and `problems` lists candidates: ask the user which one, then call again with its id.',
    'Only set create_custom for an exercise the user confirms is not in the library.',
    'Call with dry_run: true first when you had to interpret anything, show the user the preview, and log it once they agree.',
    'A carry or a sled is metres per set: "sled, 40 m at 80 kg" is {metres: 40, weight: 80}.',
    'Cardio is minutes per set plus speed or distance and an optional incline: "20 min treadmill walk at 3.5 mph, incline 7" is {exercise: "treadmill", sets: [{minutes: 20, speed: 3.5, incline: 7}]} with speed_unit "mph".',
    'Each exercise in the reply has `load_type`, what its weights were saved as counting: total, per_side (plates on one side, `base_weight` is the empty bar or machine), per_hand, bodyweight_plus, assisted, or unknown when nobody has said. Cardio has none.',
    'Calling again with the same description does not log it twice. Supersets are not supported here.',
  ].join(' '),
  schema: {
    date: isoDate().optional().describe('YYYY-MM-DD the session was done; defaults to today by the user\'s time zone. Not in the future.'),
    start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24 h').optional().describe('Start time HH:MM, if the user said it. Without it a session logged today ends now; one in the past starts at 18:00.'),
    duration_min: z.number().min(1).max(LOG_LIMITS.maxDurationMin).optional().describe('How long the session took, in minutes, if known.'),
    name: z.string().max(80).optional().describe('A name for the session, e.g. "Arms" or "Push day". Defaults to "Workout".'),
    note: z.string().max(500).optional().describe('A note on the whole session.'),
    bodyweight: z.number().positive().optional().describe('Body weight at the session, in `unit`, if the user said it.'),
    gym: z.string().min(1).max(80).optional().describe('The gym (equipment profile) it was done in, by name or id, if the user said it.'),
    unit: z.enum(['kg', 'lb']).optional().describe('The unit the user gave weights in; defaults to the profile\'s. Converted when it differs.'),
    speed_unit: z.enum(['kmh', 'mph']).optional().describe('The unit cardio speeds (and distances: km or mi) are given in; defaults to the profile\'s.'),
    exercises: z.array(z.object({
      exercise: z.string().min(1).max(120).describe('Exercise name as the user said it ("dumbbell curl"), or an exercise id from search_exercises or an earlier answer.'),
      create_custom: z.boolean().optional().describe('Create this as the user\'s own exercise when the library has nothing matching. Only after the user confirms.'),
      body_part: z.enum(BODY_PARTS).optional().describe('Body part of a new custom exercise, when its name does not say.'),
      note: z.string().max(280).optional().describe('A note on this exercise today.'),
      sets: z.array(setSchema).min(1).max(LOG_LIMITS.maxSets),
    })).min(1).max(LOG_LIMITS.maxExercises),
    ...writeFields,
    allow_duplicate: z.boolean().optional().describe('Log it even though the same sets are already logged that day (a genuine second session). Give it a different start or name too.'),
  },
  handler: async (params, { env = process.env, fetchImpl } = {}) => {
    // A description without a unit is in the profile's, as the profile was when first read: a
    // retry after another device switched kg ↔ lb reads the same numbers the same way. What each
    // dumbbell weight meant on the first read stays what it means, too.
    let unit = null, meanings = null
    const r = await writeProfile({
      tool: 'log_workout', params, env, fetchImpl,
      current: S => {
        const { today, tz } = userToday(S)
        return { workouts: (S.workouts || []).filter(w => w?.d === (params.date || today)).map(w => ({ id: syncKeyOf(w), name: w.name, start: hhmm(w.start, tz) })) }
      },
      // The day, "just now", the start and the 18:00 of a past day are the user's clock, not the server's.
      change: (S, { now, dryRun }) => {
        unit = unit || (S.unit === 'lb' ? 'lb' : 'kg')
        const { today, zone, note } = userToday(S, now)
        const input = inputOf({ ...params, date: params.date || today })
        // The profile's own exercises indexed for the build, as the app has them: a custom one-arm
        // dumbbell press counts one bell, a custom assisted machine folds towards less help.
        const built = withCustomsIndexed(S, () => buildLoggedWorkout(S, input, { now, unit, meanings, tz: zone }))
        if (built.problems) return { ...built, notes: note }
        meanings = meanings || Object.fromEntries(built.workout.entries.map(e => [e.id, stampOf(e.target)]))
        const su = params.speed_unit || speedUnitOf(S)
        const before = dryRun ? structuredClone(S) : S
        const added = withCustomsIndexed({ customEx: [...(S.customEx || []), ...built.customEx] }, () =>
          appendLoggedWorkout(S, built, { now, allowDuplicate: params.allow_duplicate === true }))
        if (!added.added) {
          if (!dryRun) return { answer: { logged: false, saved: false, duplicate: true, workout_id: syncKeyOf(added.workout), date: added.workout.d, message: 'This session is already in the history; nothing was added. If it really was a second session, call again with allow_duplicate: true and a different start or name.', ...note } }
          return { answer: { logged: false, saved: false, dry_run: true, changed: [], would_log: viewOf(built.workout, before, built, su), duplicate_of: syncKeyOf(added.workout), ...note } }
        }
        const w = added.workout
        const sets = w.entries.reduce((n, e) => n + e.sets.length, 0)
        const what = `${w.entries.length} ${w.entries.length === 1 ? 'exercise' : 'exercises'}, ${sets} ${sets === 1 ? 'set' : 'sets'}`
        const view = viewOf(w, S, built, su)
        return {
          summary: `Logged "${w.name}" on ${w.d}: ${what}`,
          changed: [{ what: `workout ${w.d}`, before: null, after: `${w.name}: ${what}` }],
          shown: view, dry: { would_log: view }, notes: note,
          trail: `${w.id} for ${w.d} (${what})`,
        }
      },
    })
    // What callers of this tool have always read, next to the `saved` every write tool answers.
    return 'logged' in r ? r : { logged: r.saved === true, ...r }
  },
}

export const WRITE_TOOLS = [logWorkout]
