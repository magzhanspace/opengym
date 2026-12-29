/* The operations on a workout's exercises and sets, as the write tools take them. They are
   frontend/src/lib/entry-ops.js's own, name for name, so one description fits a logged workout
   and the one in progress. An operation is one flat object: clients that build a call from the
   schema cope with that better than with a union of nine. A field that is not one is refused
   rather than dropped, or a misspelt `weigth` would come back as "saved". */
import { z } from 'zod'
import { LOG_LIMITS } from '../../frontend/src/lib/log-workout.js'

const eid = z.string().min(1).max(80).describe('The exercise in this workout: its `eid`.')
const fields = {
  eid: eid.optional(),
  sid: z.string().min(1).max(80).optional().describe('The set: its `sid`.'),
  after: z.string().max(80).optional().describe('set_add: the sid it goes after; the end without it.'),
  to: z.number().int().min(0).max(100).optional().describe('set_move, exercise_move: the new position, 0 is first.'),
  at: z.number().int().min(0).max(100).optional().describe('exercise_add: the position, 0 is first; the end without it.'),
  exercise: z.string().min(1).max(120).optional().describe('exercise_replace, exercise_add: an id from search_exercises (or a name that means exactly one).'),
  weight: z.number().min(0).optional().describe('In `unit`, the profile\'s without it.'),
  reps: z.number().int().min(0).max(1000).optional(),
  seconds: z.number().min(0).max(21600).optional().describe('A hold.'),
  metres: z.number().min(1).max(LOG_LIMITS.maxMetres).optional().describe('A carry or a sled: the metres of the set, with its weight.'),
  minutes: z.number().min(0).max(360).optional().describe('Cardio.'),
  speed: z.number().min(0).max(60).optional().describe('Cardio, in the profile\'s speed unit (km/h or mph).'),
  incline: z.number().min(0).max(40).optional().describe('Cardio, percent.'),
  type: z.enum(['warmup', 'work']).optional(),
  rir: z.number().min(0).max(10).nullable().optional(),
  rpe: z.number().min(1).max(10).nullable().optional(),
  done: z.boolean().optional().describe('Whether the set is done.'),
  side: z.enum(['L', 'R']).optional().describe('A per-side set: the side this is for; both without it.'),
  note: z.string().max(280).nullable().optional().describe('exercise_update: the note on this exercise; null clears it.'),
}
const WORKOUT_OPS = ['set_update', 'set_add', 'set_remove', 'set_move', 'exercise_replace', 'exercise_add', 'exercise_remove', 'exercise_move', 'exercise_update']
const setSchema = z.strictObject({
  weight: fields.weight, reps: fields.reps, seconds: fields.seconds, metres: fields.metres, minutes: fields.minutes, speed: fields.speed,
  incline: fields.incline, type: fields.type, rir: fields.rir, rpe: fields.rpe, done: fields.done,
})
const sets = z.array(setSchema).min(1).max(50).optional().describe('exercise_add: its sets.')

export const workoutOps = z.array(z.strictObject({
  op: z.enum(WORKOUT_OPS), ...fields, sets,
})).min(1).max(100)

export const sessionOps = z.array(z.strictObject({
  op: z.enum([...WORKOUT_OPS, 'rest_set', 'set_count', 'timer']), ...fields, sets,
  seconds: z.number().min(-3600).max(21600).nullable().optional().describe('A hold; rest_set: the rest, 0 for none, null for the default; timer: how long, or how much to add.'),
  count: z.number().int().min(1).max(50).optional().describe('set_count: how many working sets the exercise has.'),
  action: z.enum(['start', 'stop', 'skip', 'pause', 'resume', 'add']).optional().describe('timer: the rest timer on the phone.'),
  allow_done: z.boolean().optional().describe('Also change a set the user already ticked off, or take out one with photos or a video. Only when they asked for exactly that.'),
})).min(1).max(50)

export const OPS_TEXT = [
  'Operations: set_update {eid, sid, weight?, reps?, seconds?, metres?, minutes?, speed?, incline?, type?, rir?, rpe?, done?, side?}; set_add {eid, after?, ...the same}; set_remove {eid, sid}; set_move {eid, sid, to};',
  'A set takes what its exercise is logged in: reps, seconds, metres (mode "distance"), or minutes for cardio.',
  'exercise_replace {eid, exercise}; exercise_add {exercise, sets, at?}; exercise_remove {eid}; exercise_move {eid, to}; exercise_update {eid, note}.',
  'All of them are applied or none is: every problem comes back at once in `problems`, with candidates where a name was unclear.',
].join(' ')
