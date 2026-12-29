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
import { getRoutine, withCustomsIndexed } from './tools.js'
import { localUid, withProfile, currentProfile } from './state.js'
import { writeProfile, writeFields, problemsAnswer, needConfirm } from './write-core.js'
import { createRoutine, updateRoutine, removeRoutine, routineWeekdays, slotFields, GROUP_TYPES, ROUTINE_LIMITS, WEEKDAYS } from '../../frontend/src/lib/routine-write.js'
import { POLICIES_FOR } from '../../frontend/src/lib/progression.js'
import { fmtNum } from '../../frontend/src/lib/format.js'

// The routine as get_routine reads it, from the document just built, every setting an exercise can
// be given beside it under the name it is given by (routine-write.js slotFields). How an exercise of
// their own is logged is read from this document, also one the same batch has just made.
export const routineView = (S, id) => withCustomsIndexed(S, () => {
  const p = currentProfile()
  const v = withProfile({ ...(p || {}), state: S, user: p?.user || { id: localUid() || 'profile', name: '' } }, () => getRoutine.handler({ routine_id: id }))
  delete v.revision
  const slots = (S.routines || []).find(r => r?.id === id)?.ex || []
  if (Array.isArray(v.exercises)) v.exercises = v.exercises.map((x, i) => (slots[i] ? { ...x, ...slotFields(S, slots[i], slots) } : x))
  return { routine: { ...v, weekdays: routineWeekdays(S, id) } }
})

// One line per exercise, as the routine editor would read it out: what a change is told in. Every
// setting an edit can touch is in it, or an edit of that setting alone would read as no change.
const warmLine = v => (v == null ? '' : v === 0 ? 'no warm-ups' : v === 'auto' ? 'automatic warm-ups' : typeof v === 'number' ? `${v} warm-up sets`
  : 'warm-ups ' + v.map(r => `${r.bar ? 'bar' : r.percent != null ? r.percent + '%' : fmtNum(r.weight)} × ${r.reps}`).join(', '))
const groupLine = g => (g ? [`${g.type}${g.name ? ` "${g.name}"` : ''} (${g.id})`, g.rounds ? `${g.rounds} rounds` : '', g.rest_sec ? `${g.rest_sec} s between rounds` : '', g.gap_sec != null ? `${g.gap_sec} s between stations` : ''].filter(Boolean).join(' ') : '')
const lineOf = x => [
  x.summary,
  x.side ? (x.reps_per_side != null && !x.set_targets ? `${x.reps_min_per_side ? fmtNum(x.reps_min_per_side) + '–' : ''}${fmtNum(x.reps_per_side)} reps per side` : 'per side') : '',
  x.set_targets ? 'set targets ' + x.set_targets.map(s => `${s.weight != null ? fmtNum(s.weight) + ' × ' : ''}${s.reps}${s.rest_sec ? ` (rest ${s.rest_sec} s)` : ''}`).join(', ') : '',
  warmLine(x.warmup_sets),
  x.target_rir != null ? `RIR ${fmtNum(x.target_rir)}` : x.target_rpe != null ? `RPE ${fmtNum(x.target_rpe)}` : '',
  x.tempo ? `tempo ${x.tempo}` : '',
  x.incline ? `incline ${fmtNum(x.incline)}%` : '', x.level ? `level ${x.level}` : '',
  x.policy_override ? `own progression rule ${x.policy_override}` : '', x.increment ? `steps of ${fmtNum(x.increment)}` : '',
  x.rest_sec ? `rest ${x.rest_sec} s` : '', groupLine(x.group), x.note ? `note: ${x.note}` : '',
].filter(Boolean).join(', ')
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

const L = ROUTINE_LIMITS
const off = 'null takes it off.'
// What can be set on an exercise. Absent: as it was (the app's default on a new one). The stored
// shapes are routine-write.js's; get_routine reads the same names, so what it says fits here.
const fields = {
  sets: z.number().int().min(1).max(L.readSets).optional().describe(`Number of sets, up to ${L.maxSets}, in a group up to ${L.maxRounds}. Omit for the profile's default (3 unless they set their own).`),
  reps: z.number().int().min(1).max(L.readReps).optional().describe('Reps per set, for a rep exercise. On a per-side exercise: reps of EACH side ("10 per side" is 10). Only when a routine is passed back whole in `exercises` without `side` is it both sides together, as get_routine\'s reps is.'),
  reps_per_side: z.number().min(0.5).max(L.readReps / 2).optional().describe('Reps of one side, on a per-side exercise. Always one side, so use it when reps could be misread.'),
  reps_min: z.number().int().min(1).max(L.readReps).nullable().optional().describe('Bottom of a rep range whose top is `reps`: reps_min 8, reps 12 is "8 to 12". Same counting as reps. The rules double, steady and triple climb inside it. ' + off),
  reps_min_per_side: z.number().min(0.5).max(L.readReps / 2).nullable().optional().describe('Bottom of the range for one side, beside reps_per_side: reps_min_per_side 8, reps_per_side 12 is "8 to 12 per side".'),
  seconds: z.number().int().min(1).max(L.maxSec).optional().describe('Seconds per set, for a hold (plank). Not with reps. With side: true, seconds of each side.'),
  metres: z.number().min(1).max(L.maxMetres).optional().describe('Metres per set, for a carry or a sled. Not with reps or seconds, and not split into sides.'),
  weight: z.number().min(0).nullable().optional().describe('Planned load in `unit`; omit or 0 to start from what the user lifted last time.'),
  rest_sec: z.number().int().min(0).max(L.maxRestSec).nullable().optional().describe('Rest after each set, seconds. 0 or null: the global rest timer.'),
  side: z.boolean().nullable().optional().describe('true: done on the left and on the right (lunges, a one-arm row, a side stretch). Reps are then per side, and a hold runs twice, left then right, inside one set or one circuit round. false: both sides at once.'),
  warmup_sets: z.union([
    z.literal('auto'),
    z.number().int().min(0).max(5),
    z.array(z.object({
      weight: z.number().min(0).optional().describe('The exact load in `unit`; it opens at this weight, not rounded, whatever the work weight is.'),
      percent: z.number().min(0).max(95).optional().describe('Instead of weight: percent of the work weight.'),
      bar: z.literal(true).optional().describe('Instead of weight: the empty bar.'),
      reps: z.number().int().min(1).max(L.maxWarmupReps),
    })).min(1).max(L.maxWarmups),
  ]).nullable().optional().describe('Warm-ups before the work sets, never counted as work. A list with exact weights: [{ weight: 40, reps: 10 }, { weight: 60, reps: 5 }]. A number: that many ramp sets built from the work weight. 0: none. "auto": the app builds them. null: follow the app\'s setting.'),
  set_targets: z.array(z.object({
    weight: z.number().min(0).optional().describe('Load in `unit`; omit for what that set lifted last time.'),
    reps: z.union([z.number().int().min(1).max(L.maxReps), z.literal('max')]).describe('Reps, or "max" for as many as possible. Per side on a per-side exercise.'),
    rest_sec: z.number().int().min(0).max(L.maxRestSec).optional().describe('Rest after this set; omit for the exercise\'s own.'),
  })).min(1).max(L.maxTargets).nullable().optional().describe('A target of its own for every work set, a pyramid: 30 × 10, 50 × 10, 70 × 10 is [{ weight: 30, reps: 10 }, { weight: 50, reps: 10 }, { weight: 70, reps: 10 }]. Replaces sets and reps. Such an exercise does NOT progress on its own: tell the user. null goes back to sets × reps.'),
  group: z.object({
    id: z.string().min(1).max(40).describe('Any short word; exercises next to each other with the same id are one group.'),
    type: z.enum(GROUP_TYPES).optional().describe('superset (default) or circuit (rounds over the stations, with a clock). The other kinds are set in the app and only read back.'),
    rounds: z.number().int().min(1).max(L.maxRounds).optional().describe('Rounds; it becomes the sets of every exercise in the group.'),
    rest_sec: z.number().int().min(0).max(L.maxRestSec).nullable().optional().describe('Rest between rounds, seconds.'),
    gap_sec: z.number().int().min(0).max(L.maxGapSec).optional().describe('Circuit only: seconds between two stations (15 unless said).'),
    name: z.string().max(L.maxGroupName).nullable().optional(),
  }).nullable().optional().describe('Puts the exercise in a superset or a circuit. Give every member the same id; the other keys may stand on one of them. null takes it out.'),
  target_rir: z.number().min(0).max(10).nullable().optional().describe('Reps in reserve to aim for, shown beside the goal. Not with target_rpe. Never written into a logged set. ' + off),
  target_rpe: z.number().min(1).max(10).nullable().optional().describe('RPE to aim for, instead of target_rir. ' + off),
  tempo: z.string().max(20).nullable().optional().describe('Seconds down, at the bottom, up, at the top, X for explosive: "3-1-1-0". ' + off),
  minutes: z.number().min(1).max(L.maxMinutes).nullable().optional().describe('Cardio only: minutes per set.'),
  speed: z.number().min(0).max(100).nullable().optional().describe('Cardio only: speed in `speed_unit`.'),
  speed_unit: z.enum(['kmh', 'mph']).optional().describe('The unit of speed; defaults to the profile\'s.'),
  incline: z.number().min(0).max(L.maxIncline).nullable().optional().describe('Cardio only: grade in percent.'),
  level: z.number().int().min(0).max(L.maxLevel).nullable().optional().describe('Cardio only: resistance level of the machine.'),
  policy: z.enum([...new Set(Object.values(POLICIES_FOR).flat())]).nullable().optional().describe('How this exercise progresses: off (stays as planned), linear (more weight each time), greyskull, double (reps up the range, then weight), steady, triple, undulating, density, ladder; for a hold off or time (seconds go up). null: follow the routine\'s rule. Yoga, stretching and mobility stay as planned unless a rule is given here.'),
  policy_override: z.string().max(20).nullable().optional().describe('The exercise\'s own rule as get_routine names it; wins over policy, so a routine read can be passed back.'),
  increment: z.number().positive().max(600).nullable().optional().describe('The step it progresses by: load in `unit`, or seconds for a hold. ' + off),
  note: z.string().max(L.maxNote).nullable().optional().describe('A note shown with this exercise in the workout. ' + off),
}
// The name get_routine gives it by, so that what it says goes back without a field renamed.
const idField = z.string().min(1).max(120).optional().describe('The exercise id, as get_routine gives it; the same as passing it in `exercise`.')
const exerciseSchema = z.object({
  id: idField,
  exercise: z.string().min(1).max(120).optional().describe('Which exercise (this or id is needed): its name as the user said it ("barbell squat"), or an exercise id from search_exercises or an earlier answer (an id never matches the wrong exercise).'),
  ...fields,
})
const editSchema = z.object({
  position: z.number().int().min(1).max(L.maxExercises).optional().describe('Where it stands in the routine now, from 1 (get_routine). Needed when the routine has the exercise twice.'),
  id: idField,
  exercise: z.string().min(1).max(120).optional().describe('Or which exercise it is, by id or name. It is not swapped for another one here.'),
  ...fields,
})
const weekdaysSchema = z.array(z.enum(WEEKDAYS)).max(7)

export const createRoutineTool = {
  name: 'create_routine',
  description: [
    'Create a routine in the user\'s openGym plan (it syncs to all their devices), e.g. "squat 5 × 5 at 100 kg, plank 3 × 60 s, Tuesdays and Fridays".',
    'Exercises are matched against the library like log_workout: when a name matches several or none, nothing is saved and `problems` lists candidates to put to the user.',
    'Each exercise starts the way picking it in the app starts it; only what you pass is set on top: warm-ups, a target per set, per side, supersets and circuits, tempo, target RIR or RPE, progression rule, cardio minutes and speed.',
    'A yoga circuit: exercises [{ exercise: "4580", seconds: 30, side: true, group: { id: "a", type: "circuit", rounds: 3, rest_sec: 60 } }, { exercise: "plank", seconds: 30, group: { id: "a" } }]. `weekdays` puts it on those days of the weekly plan, next to whatever is planned there already.',
    'Call with dry_run: true first when you interpreted anything, show the preview, and save once the user agrees. Returns saved, the changes, a change_id for undo_last_change and, with verbose, the routine.',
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
      const r = withCustomsIndexed(S, () => createRoutine(S, p))
      if (r.problems) return r
      const shown = routineView(S, r.routine.id)
      return { summary: `Created the routine "${r.routine.name}"`, changed: routineChanges(null, shown.routine), shown, trail: `(new routine ${r.routine.id})` }
    },
  }),
}

export const updateRoutineTool = {
  name: 'update_routine',
  description: [
    'Change a routine: rename it, change single exercises in place, replace its exercise list, append exercises, or move it to other weekdays. Use routine_id from list_routines.',
    'For one or a few exercises use `edit_exercises`: [{ position: 2, warmup_sets: [{ weight: 40, reps: 10 }], target_rir: 2 }]. What you leave out stays as it was, null takes a setting off, and the other exercises are not touched. The same exercise twice without a position is refused with the candidates.',
    '`exercises` is the whole new list in order; an exercise named again keeps everything its slot had (rest, warm-ups, progression, notes) except what you pass, and an exercise left out is removed, so ask first. `add_exercises` appends. `weekdays` is every day it should be on (it leaves the others); omit it to leave the schedule alone.',
    'Pass expected_revision (from get_routine) when the user confirmed a change against what they saw: if the profile moved since, nothing is saved and you get a conflict to read again. Preview with dry_run: true and save after the user\'s yes. Returns the changes and a change_id for undo_last_change.',
  ].join(' '),
  schema: {
    routine_id: z.string().min(1),
    name: z.string().min(1).max(ROUTINE_LIMITS.maxName).optional(),
    exercises: z.array(exerciseSchema).min(1).max(ROUTINE_LIMITS.maxExercises).optional(),
    edit_exercises: z.array(editSchema).min(1).max(ROUTINE_LIMITS.maxExercises).optional().describe('Changes to single exercises, each where it stands. Not together with exercises.'),
    add_exercises: z.array(exerciseSchema).min(1).max(ROUTINE_LIMITS.maxExercises).optional(),
    weekdays: weekdaysSchema.optional(),
    unit: z.enum(['kg', 'lb']).optional(),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (p.name == null && p.exercises == null && p.edit_exercises == null && p.add_exercises == null && p.weekdays == null) {
      return problemsAnswer([{ field: 'routine', problem: 'nothing to change: pass name, edit_exercises, exercises, add_exercises or weekdays' }])
    }
    return writeProfile({
      tool: 'update_routine', params: p, env, fetchImpl,
      current: S => currentRoutine(S, p.routine_id),
      change: S => {
        const before = currentRoutine(S, p.routine_id)
        const r = withCustomsIndexed(S, () => updateRoutine(S, p.routine_id, p))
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
