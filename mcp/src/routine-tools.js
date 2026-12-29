/* The plan's write tools: create_routine, update_routine and delete_routine (#960, #310). They save
   through the openGym api like every write (write-core.js), with a paired session or a scoped token
   that holds Plans at "Change directly". The rules are frontend/src/lib/routine-write.js.

   The revision contract (#310): list_routines and get_routine say the profile's `revision`. An edit
   given `expected_revision` and a delete (which always needs one, and confirm: true) are written over
   exactly that revision or not at all: when the profile moved, the answer is a conflict to read again
   and put to the user, never a retry against data the user did not see. A new routine, or an edit
   without expected_revision, is built again on the current document after a conflict, like a
   logged workout. */
import { z } from 'zod'
import { getRoutine } from './tools.js'
import { localUid, withProfile, currentProfile } from './state.js'
import { writeProfile, writeFields, problemsAnswer, needConfirm } from './write-core.js'
import { createRoutine, updateRoutine, removeRoutine, routineWeekdays, ROUTINE_LIMITS, WEEKDAYS } from '../../frontend/src/lib/routine-write.js'

// The routine as get_routine reads it, from the document just built.
export const routineView = (S, id) => {
  const p = currentProfile()
  const v = withProfile({ ...(p || {}), state: S, user: p?.user || { id: localUid() || 'profile', name: '' } }, () => getRoutine.handler({ routine_id: id }))
  delete v.revision
  return { routine: { ...v, weekdays: routineWeekdays(S, id) } }
}

// One line per exercise, as the routine editor would read it out: what a change is told in.
const lineOf = x => [x.summary, x.rest_sec ? `rest ${x.rest_sec} s` : '', x.note ? `note: ${x.note}` : ''].filter(Boolean).join(', ')
const currentRoutine = (S, id) => ((S.routines || []).some(r => r?.id === id) ? routineView(S, id) : null)
/** What differs between two get_routine views (either may be null: made, or deleted). */
export function routineChanges(before, after) {
  const out = []
  const put = (what, a, b) => { if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) out.push({ what, before: a ?? null, after: b ?? null }) }
  put('name', before?.name, after?.name)
  const old = [...(before?.exercises || [])]
  for (const x of after?.exercises || []) {
    const i = old.findIndex(o => o.id === x.id)
    const was = i < 0 ? null : old.splice(i, 1)[0]
    put(x.name, was && lineOf(was), lineOf(x))
  }
  for (const o of old) put(o.name, lineOf(o), null)
  const order = v => (v?.exercises || []).map(x => x.id)
  if (before && after && [...order(before)].sort().join() === [...order(after)].sort().join()) {
    if (order(before).join() !== order(after).join()) put('order', before.exercises.map(x => x.name), after.exercises.map(x => x.name))
  }
  put('weekdays', before?.weekdays, after?.weekdays)
  return out
}

const exerciseSchema = z.object({
  exercise: z.string().min(1).max(120).describe('Exercise name as the user said it ("barbell squat"), or an exercise id from search_exercises or an earlier answer (an id never matches the wrong exercise).'),
  sets: z.number().int().min(1).max(ROUTINE_LIMITS.maxSets).optional().describe('Number of sets. Omit for the profile\'s default (3 unless they set their own).'),
  reps: z.number().int().min(1).max(ROUTINE_LIMITS.maxReps).optional().describe('Reps per set, for a rep exercise.'),
  seconds: z.number().int().min(1).max(ROUTINE_LIMITS.maxSec).optional().describe('Seconds per set, for a hold (plank). Not with reps.'),
  weight: z.number().min(0).optional().describe('Planned load in `unit`; omit or 0 to start from what the user lifted last time.'),
  rest_sec: z.number().int().min(0).max(ROUTINE_LIMITS.maxRestSec).optional().describe('Rest after each set, seconds. 0 or omitted: the global rest timer.'),
  note: z.string().max(ROUTINE_LIMITS.maxNote).optional().describe('A note shown with this exercise in the workout.'),
})
const weekdaysSchema = z.array(z.enum(WEEKDAYS)).max(7)

export const createRoutineTool = {
  name: 'create_routine',
  description: [
    'Create a routine in the user\'s openGym plan (it syncs to all their devices), e.g. "squat 5 × 5 at 100 kg, plank 3 × 60 s, Tuesdays and Fridays".',
    'Exercises are matched against the library like log_workout: when a name matches several or none, nothing is saved and `problems` lists candidates to put to the user.',
    'Each exercise starts the way picking it in the app starts it; only what you pass is set on top. `weekdays` puts it on those days of the weekly plan, next to whatever is planned there already.',
    'Call with dry_run: true first when you interpreted anything, show the preview, and save once the user agrees.',
  ].join(' '),
  schema: {
    name: z.string().min(1).max(ROUTINE_LIMITS.maxName),
    exercises: z.array(exerciseSchema).min(1).max(ROUTINE_LIMITS.maxExercises),
    weekdays: weekdaysSchema.optional().describe('The weekdays to plan it on.'),
    unit: z.enum(['kg', 'lb']).optional().describe('The unit weights are given in; defaults to the profile\'s.'),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: 'create_routine', params: p, env, fetchImpl,
    current: S => ({ routines: (S.routines || []).map(r => ({ id: r.id, name: r.name })) }),
    change: S => {
      const r = createRoutine(S, p)
      if (r.problems) return r
      const shown = routineView(S, r.routine.id)
      return { summary: `Created the routine "${r.routine.name}"`, changed: routineChanges(null, shown.routine), shown, trail: `(new routine ${r.routine.id})` }
    },
  }),
}

export const updateRoutineTool = {
  name: 'update_routine',
  description: [
    'Change a routine: rename it, replace its exercise list, append exercises, or move it to other weekdays. Use routine_id from list_routines.',
    '`exercises` is the whole new list in order; an exercise named again keeps everything its slot had (rest, warm-ups, progression, notes) except what you pass. `add_exercises` appends. `weekdays` is every day it should be on (it leaves the others); omit it to leave the schedule alone.',
    'Pass expected_revision (from get_routine) when the user confirmed a change against what they saw: if the profile moved since, nothing is saved and you get a conflict to read again.',
  ].join(' '),
  schema: {
    routine_id: z.string().min(1),
    name: z.string().min(1).max(ROUTINE_LIMITS.maxName).optional(),
    exercises: z.array(exerciseSchema).min(1).max(ROUTINE_LIMITS.maxExercises).optional(),
    add_exercises: z.array(exerciseSchema).min(1).max(ROUTINE_LIMITS.maxExercises).optional(),
    weekdays: weekdaysSchema.optional(),
    unit: z.enum(['kg', 'lb']).optional(),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (p.name == null && p.exercises == null && p.add_exercises == null && p.weekdays == null) {
      return problemsAnswer([{ field: 'routine', problem: 'nothing to change: pass name, exercises, add_exercises or weekdays' }])
    }
    return writeProfile({
      tool: 'update_routine', params: p, env, fetchImpl,
      current: S => currentRoutine(S, p.routine_id),
      change: S => {
        const before = currentRoutine(S, p.routine_id)
        const r = updateRoutine(S, p.routine_id, p)
        if (r.problems) return r
        const shown = routineView(S, p.routine_id)
        return { summary: `Changed the routine "${r.routine.name}"`, changed: routineChanges(before?.routine, shown.routine), shown, trail: `(routine ${p.routine_id})` }
      },
    })
  },
}

export const deleteRoutineTool = {
  name: 'delete_routine',
  description: 'Delete a routine from the plan, and from every weekday and date it was planned on. Logged workouts stay. Only after the user said yes to deleting that routine by name: pass confirm: true and expected_revision from get_routine or list_routines. If the profile changed since, nothing is deleted and you get a conflict to read again.',
  schema: {
    routine_id: z.string().min(1),
    confirm: z.literal(true).describe('The user agreed to delete this routine.'),
    ...writeFields,
    expected_revision: z.number().int().min(0).describe('The revision the user\'s yes was given on (get_routine).'),
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (p.confirm !== true) return needConfirm('deleting a routine')
    if (!Number.isInteger(p.expected_revision)) return problemsAnswer([{ field: 'expected_revision', problem: 'read the routine first (get_routine) and pass its revision' }])
    return writeProfile({
      tool: 'delete_routine', params: p, env, fetchImpl, journal: 'told',
      current: S => currentRoutine(S, p.routine_id),
      change: S => {
        const before = currentRoutine(S, p.routine_id)
        const r = removeRoutine(S, p.routine_id)
        if (r.problems) return r
        return {
          summary: `Deleted the routine "${r.routine.name}"`,
          changed: [{ what: `routine "${r.routine.name}"`, before: (before.routine.exercises || []).map(x => `${x.name}: ${lineOf(x)}`), after: null }],
          shown: { deleted: { id: r.routine.id, name: r.routine.name }, ...(Object.keys(r.dropped || {}).length ? { dates_cleared: Object.keys(r.dropped) } : {}) },
          trail: `(routine ${p.routine_id} deleted)`,
        }
      },
    })
  },
}

export const ROUTINE_TOOLS = [createRoutineTool, updateRoutineTool, deleteRoutineTool]
