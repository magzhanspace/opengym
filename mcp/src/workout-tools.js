/* Correcting the history: update_workout, replace_exercise, delete_workout, restore_workout. The
   rules are frontend/src/lib/workout-patch.js, which does what the app's own editor does (records,
   volume, confirmed weights, the sync stamp); the save is write-core.js. */
import { z } from 'zod'
import { isoDate, workoutView, withCustomsIndexed } from './tools.js'
import { userToday } from './clock.js'
import { apiConfig, apiFetch, profilePaths } from './api-client.js'
import { writeProfile, writeFields, needConfirm, problemsAnswer, fail } from './write-core.js'
import { workoutOps, OPS_TEXT } from './op-schema.js'
import { patchWorkout, removeWorkout, putWorkoutBack } from '../../frontend/src/lib/workout-patch.js'
import { syncKeyOf } from '../../frontend/src/lib/workout-date.js'
import { withIds } from '../../frontend/src/lib/session-ids.js'
import { resolveExercise } from '../../frontend/src/lib/log-workout.js'

const workoutId = z.string().min(1).max(80).describe('The id from list_workouts or get_workout.')
// A workout from before workouts had ids goes by the key the sync gives it, its day and start.
const find = (S, id) => (S.workouts || []).find(w => w && syncKeyOf(w) === id)
const currentWorkout = id => S => { const w = find(S, id); return w ? { workout: workoutView(w, S) } : null }
const titleOf = w => `"${w.name || 'Workout'}" of ${w.d}`
const PATCH = ['date', 'start', 'duration_min', 'name', 'note', 'bodyweight', 'gym', 'operations']

function patch(tool, params, { env, fetchImpl, id, fieldsOf, summary }) {
  return writeProfile({
    tool, params, env, fetchImpl, current: currentWorkout(id),
    change: (S, { now }) => {
      const fields = fieldsOf(S)
      if (fields.problems) return fields
      const { zone, note } = userToday(S, now)
      // Only a clock time needs the zone: a day moves by whole days without one.
      const notes = fields.start !== undefined ? note : {}
      const r = withCustomsIndexed(S, () => patchWorkout(S, id, fields, { now, unit: params.unit || (S.unit === 'lb' ? 'lb' : 'kg'), ...(zone ? { tz: zone } : {}) }))
      if (r.problems) return { ...r, notes }
      return {
        notes,
        summary: summary(r.workout), changed: r.changes || [], unchanged: !(r.changes || []).length,
        shown: { workout_id: syncKeyOf(r.workout), date: r.workout.d }, full: { workout: workoutView(r.workout, S) }, trail: `(workout ${syncKeyOf(r.workout)})`,
      }
    },
  })
}

export const updateWorkout = {
  name: 'update_workout',
  description: [
    'Correct a workout that is already in the history: its date, start, length, name, note, body weight or gym, and its exercises and sets. Records, volume, estimated 1RM and the next suggested weights follow, as when the user edits it in the app.',
    'Read it first with get_workout: `operations` name an exercise by its `eid` and a set by its `sid`, so one exercise done twice in a workout is never mixed up.',
    OPS_TEXT,
    'Only what you pass changes; null clears a name, note, body weight or gym.',
    'Example, "the third set of bench yesterday was 55 kg for 4": {workout_id, operations: [{op: "set_update", eid, sid, weight: 55, reps: 4}]}.',
    'Returns `changed` (what, before, after) and the new `revision`; the whole workout with verbose. For the workout the user is doing right now use update_active_session.',
  ].join(' '),
  schema: {
    workout_id: workoutId,
    date: isoDate().optional().describe('Move it to this day (YYYY-MM-DD), not in the future.'),
    start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24 h').optional().describe('When it began, HH:MM on the user\'s clock.'),
    duration_min: z.number().min(1).max(1440).optional(),
    name: z.string().max(80).nullable().optional(),
    note: z.string().max(500).nullable().optional(),
    bodyweight: z.number().positive().nullable().optional().describe('Body weight that day, in `unit`.'),
    gym: z.string().max(80).nullable().optional().describe('The gym (equipment profile) by name or id.'),
    unit: z.enum(['kg', 'lb']).optional().describe('The unit weights are given in; the profile\'s without it.'),
    operations: workoutOps.optional(),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    const fields = Object.fromEntries(PATCH.filter(k => p[k] !== undefined).map(k => [k, p[k]]))
    if (!Object.keys(fields).length) return problemsAnswer([{ code: 'nothing', field: 'operations', problem: 'nothing to change: pass a field or operations' }])
    return patch('update_workout', p, { env, fetchImpl, id: p.workout_id, fieldsOf: () => fields, summary: w => `Corrected the workout ${titleOf(w)}` })
  },
}

export const replaceExercise = {
  name: 'replace_exercise',
  description: [
    'Replace an exercise in a logged workout with another one, keeping its sets (weights, reps, notes) exactly as logged: "that was the incline press, not the flat one".',
    'Say which with its `eid` from get_workout, or with `from` (id or name) when it is in the workout once. `exercise` is the right one, an id from search_exercises.',
    'Records, estimated 1RM, muscle balance and the next suggested weight of both exercises are worked out again.',
    'Example: {workout_id, eid, exercise: "2664"}.',
    'It changes this workout only: not the routine (update_routine) and not the workout in progress (update_active_session with exercise_replace).',
  ].join(' '),
  schema: {
    workout_id: workoutId,
    eid: z.string().min(1).max(80).optional().describe('The exercise to replace: its eid from get_workout.'),
    from: z.string().min(1).max(120).optional().describe('Instead of eid: the id or name of the exercise as it is logged.'),
    exercise: z.string().min(1).max(120).describe('What it really was: an id from search_exercises, or a name that means exactly one.'),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => patch('replace_exercise', p, {
    env, fetchImpl, id: p.workout_id, summary: w => `Replaced an exercise in ${titleOf(w)}`,
    fieldsOf: S => {
      let eid = p.eid
      if (!eid) {
        if (!p.from) return { problems: [{ code: 'missing', field: 'eid', problem: 'say which exercise: eid, or from' }] }
        const w = find(S, p.workout_id)
        if (!w) return noWorkout(p.workout_id)
        const id = w.entries?.some(e => e.id === p.from) ? p.from : resolveExercise(S, p.from).id
        const hits = withIds(w).entries.filter(e => e.id === id)
        if (hits.length !== 1) {
          return { problems: [{
            code: hits.length ? 'ambiguous' : 'not_found', field: 'from', problem: hits.length ? 'this exercise is in the workout more than once; pass the eid' : 'this exercise is not in the workout',
            candidates: workoutView(w, S).entries.filter(e => !hits.length || e.id === id).map(e => ({ eid: e.eid, id: e.id, name: e.name, sets: e.sets.map(s => s.label) })),
          }] }
        }
        eid = hits[0].eid
      }
      return { operations: [{ op: 'exercise_replace', eid, exercise: p.exercise }] }
    },
  }),
}
const noWorkout = id => ({ problems: [{ code: 'not_found', field: 'workout_id', problem: `no workout with id ${JSON.stringify(id)}; list_workouts has them` }] })

export const deleteWorkout = {
  name: 'delete_workout',
  description: 'Delete one workout from the history. Only when the user explicitly asked for this workout to be deleted: say its date and name back to them, then pass confirm: true. Example: {workout_id, confirm: true}. Records and weights that stood on it are worked out again. It can be brought back with restore_workout or undo_last_change for 90 days; where the server cannot keep it for that, nothing is deleted.',
  schema: { workout_id: workoutId, confirm: z.literal(true).describe('The user asked to delete exactly this workout.'), ...writeFields },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (p.confirm !== true) return needConfirm('deleting a workout')
    return writeProfile({
      tool: 'delete_workout', params: p, env, fetchImpl, journal: 'required', current: currentWorkout(p.workout_id),
      change: (S, { now }) => {
        const w = find(S, p.workout_id)
        if (!w) return noWorkout(p.workout_id)
        const view = workoutView(w, S)
        const r = withCustomsIndexed(S, () => removeWorkout(S, p.workout_id, { now }))
        if (r.problems) return r
        return {
          summary: `Deleted the workout ${titleOf(w)}`,
          changed: [{ what: `workout ${w.d}`, before: view.entries.map(e => `${e.name}: ${e.sets.map(s => s.label).join(', ')}`), after: null }],
          shown: { workout_id: p.workout_id, restore: 'restore_workout with this workout_id' }, full: { workout: view }, trail: `(workout ${p.workout_id} deleted)`,
        }
      },
    })
  },
}

/** The deleted workout as the server's journal kept it, { value, exWeights?, unit? }, or null. `exWeights`
    are the kept weights that went with it; without them putWorkoutBack takes the workout's own records.
    `unit` is the profile's of that day. */
async function deletedWorkout(cfg, id, opts) {
  let r
  try { r = await apiFetch(cfg, `${profilePaths(cfg).changes}?deleted=1&limit=200`, opts) } catch (e) {
    if (e.status === 404) throw fail('EUNSUPPORTED', 'this openGym server keeps no journal of deleted workouts yet: update it, or restore from a backup in the app')
    throw e
  }
  // Newest first: a workout deleted twice comes back as it was the last time.
  return (r.body?.deleted || []).find(d => d.key === 'workouts' && d.value && syncKeyOf(d.value) === id) || null
}

export const restoreWorkout = {
  name: 'restore_workout',
  description: 'Bring back a workout that was deleted in the last 90 days, in the app or here, with its sets, notes and records. Find it with list_changes {deleted: true}, which gives its workout_id. Example, "bring back the workout you deleted": {workout_id: "m1abc"}. Nothing else is touched.',
  schema: { workout_id: workoutId, ...writeFields },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    const notKept = { problems: [{ code: 'not_found', field: 'workout_id', problem: 'no deleted workout with this id in the last 90 days', hint: 'list_changes {deleted: true} shows what can come back' }] }
    return writeProfile({
      tool: 'restore_workout', params: p, env, fetchImpl, current: currentWorkout(p.workout_id), restores: { type: 'workout', id: p.workout_id },
      change: async (S, { now }) => {
        const here = find(S, p.workout_id)
        if (here) return { summary: '', changed: [], unchanged: true, shown: { workout_id: p.workout_id, date: here.d } }
        // Read for every attempt: a reset of the profile in between empties the trash, and what was in it stays gone.
        const kept = await deletedWorkout(apiConfig(env), p.workout_id, fetchImpl ? { fetchImpl } : {})
        if (!kept) return notKept
        const r = withCustomsIndexed(S, () => putWorkoutBack(S, structuredClone(kept.value), { now, exWeights: kept.exWeights, unit: kept.unit }))
        if (r.problems) return r
        const view = workoutView(r.workout, S)
        return {
          summary: `Restored the workout ${titleOf(r.workout)}`,
          changed: [{ what: `workout ${r.workout.d}`, before: null, after: view.entries.map(e => `${e.name}: ${e.sets.map(s => s.label).join(', ')}`) }],
          shown: { workout_id: p.workout_id, date: r.workout.d }, full: { workout: view }, trail: `(workout ${p.workout_id} restored)`,
        }
      },
    }).catch(e => { if (e.code === 'EGONE') return problemsAnswer(notKept.problems); throw e })
  },
}

export const WORKOUT_TOOLS = [updateWorkout, replaceExercise, deleteWorkout, restoreWorkout]
