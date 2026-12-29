/* The list of routines itself: duplicate_routine, archive_routine and reorder_routines. The rules are
   frontend/src/lib/routines.js, the ones Plan follows; the save is write-core.js. */
import { z } from 'zod'
import { routineView } from './routine-tools.js'
import { userToday } from './clock.js'
import { writeProfile, writeFields } from './write-core.js'
import { effectiveRoutineIds } from '../../frontend/src/lib/history.js'
import { queueOf } from '../../frontend/src/lib/queue.js'
import { archiveRoutine, duplicateRoutine, reorderRoutines, unarchiveRoutine } from '../../frontend/src/lib/routines.js'
import { activeRoutines, isArchived } from '../../frontend/src/lib/routine-archive.js'
import { ROUTINE_LIMITS, WEEKDAYS, routineWeekdays } from '../../frontend/src/lib/routine-write.js'

const routineId = z.string().min(1).max(80).describe('From list_routines.')
const nameOf = (S, id) => (S.routines || []).find(r => r?.id === id)?.name ?? id
// The list as a conflict shows it, and as every answer that moved something in it does.
const listOf = S => ({ routines: (S.routines || []).filter(Boolean).map(r => ({ id: r.id, name: r.name, ...(isArchived(r) ? { archived: true } : {}) })) })
const cleanName = v => String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim()

export const duplicateRoutineTool = {
  name: 'duplicate_routine',
  description: [
    'Copy a routine, for a variant of it ("copy Push and make it a light one"): call this, then update_routine on the copy, so the original stays as it is.',
    'The copy holds every exercise with its sets, reps, weights, rest, warm-ups and notes, sits right below the original in the list and is on no weekday (update_routine or update_week_plan plan it). It starts without a training history of its own.',
    'Returns the new routine with its id, and weights in the profile\'s unit. Without `name` it is called "Push (Copy)".',
    'Example: { "routine_id": "r1", "name": "Push light" }. Nothing is lost by it, so the user\'s request is enough: no further yes is needed.',
  ].join(' '),
  schema: {
    routine_id: routineId,
    name: z.string().min(1).max(ROUTINE_LIMITS.maxName).optional().describe('The name of the copy; no other routine may have it.'),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: 'duplicate_routine', params: p, env, fetchImpl, current: listOf,
    change: S => {
      const name = p.name == null ? undefined : cleanName(p.name)
      if (name === '') return { problems: [{ code: 'no-name', field: 'name', problem: 'the name is empty' }] }
      const taken = name && (S.routines || []).find(r => String(r?.name || '').toLowerCase() === name.toLowerCase())
      if (taken) return { problems: [{ code: 'name-taken', field: 'name', problem: `there is a routine called "${taken.name}" already${isArchived(taken) ? ', in the archive' : ''}; pick another name` }] }
      const from = nameOf(S, p.routine_id)
      const copy = duplicateRoutine(S, p.routine_id, { name })
      if (!copy) return { problems: [unknown(S, p.routine_id)] }
      const shown = routineView(S, copy.id)
      return {
        summary: `Copied "${from}" as "${copy.name}"`,
        changed: [{ what: 'routine', before: null, after: { id: copy.id, name: copy.name, copy_of: from, exercises: (copy.ex || []).length } }],
        shown, trail: `(new routine ${copy.id})`,
      }
    },
  }),
}
const unknown = (S, id) => ({ code: 'unknown-routine', field: 'routine_id', problem: `There is no routine with id ${JSON.stringify(id)}.`,
  hint: 'Use one of the candidate ids.', candidates: activeRoutines(S).slice(0, 30).map(r => ({ id: r.id, name: r.name })) })

export const archiveRoutineTool = {
  name: 'archive_routine',
  description: [
    'Put a routine the user no longer trains in the archive, or take it back out: "hide the old Push, but keep it". For a routine that should be gone for good there is delete_routine.',
    'archived: true hides it from the list, the pickers and the suggestions. Its exercises stay, and so do all workouts and records. It also comes off every weekday, off every planned date from today on and out of the running loop or coach week; past dates stay.',
    'archived: false brings it back to its place in the list, but on no day: plan it again with update_week_plan or set_day_plan. list_routines with include_archived: true shows what is in the archive.',
    'Returns `changed` with everything that changes, before and after: the weekdays, each date (`day`), the loop, its running `round` (or the coach week) and `plan_after_programme`, the plan a running programme gives back. The dates and sessions of the other routines stay. Dates are YYYY-MM-DD in the user\'s time zone.',
    'A routine of the running programme is refused: the user ends the programme first.',
    'Example: { "routine_id": "r1", "archived": true, "dry_run": true }. Do a dry run first, and when it comes off a day, tell the user which and get their yes before you save.',
  ].join(' '),
  schema: {
    routine_id: routineId,
    archived: z.boolean().describe('true: into the archive. false: back into the list.'),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: 'archive_routine', params: p, env, fetchImpl, current: listOf,
    change: (S, { now }) => {
      const { today, note } = userToday(S, now)
      const was = structuredClone(S)
      const r = p.archived ? archiveRoutine(S, p.routine_id, { today, now }) : unarchiveRoutine(S, p.routine_id, { today, now })
      // The sync's own marks are the server's to make for a writer that does not stamp (api/sync-stamps.js).
      if (was.undone) S.undone = was.undone; else delete S.undone
      if (r.problems) return r
      const named = (doc, iso) => effectiveRoutineIds(doc, iso, today).map(id => nameOf(doc, id))
      const days = [routineWeekdays(was, p.routine_id), routineWeekdays(S, p.routine_id)]
      return {
        summary: p.archived ? `Archived the routine "${r.routine.name}"` : `Brought the routine "${r.routine.name}" back from the archive`,
        unchanged: !r.changed,
        changed: !r.changed ? [] : [
          { what: 'archived', before: !p.archived, after: p.archived },
          ...(days[0].length ? [{ what: 'weekdays', before: days[0], after: days[1] }] : []),
          ...[...new Set([...(r.dates || []), ...(r.loop ? [today, queueOf(was)?.startsOn, queueOf(S)?.startsOn].filter(d => d >= today) : [])])].sort()
            .map(date => ({ what: 'day', date, before: named(was, date), after: named(S, date) })).filter(differ),
          ...[{ what: 'loop', before: loopOf(was), after: loopOf(S) }, { what: 'round', before: roundOf(was), after: roundOf(S) }].filter(c => r.loop && differ(c)),
          ...(r.saved ? [{ what: 'plan_after_programme', before: savedOf(was), after: savedOf(S) }] : []),
        ],
        shown: { routine: { id: r.routine.id, name: r.routine.name, archived: isArchived(r.routine), weekdays: days[1] } },
        notes: p.archived ? note : {},
        trail: `(routine ${p.routine_id})`,
      }
    },
  }),
}
const differ = c => JSON.stringify(c.before) !== JSON.stringify(c.after)
const sequence = (S, ids) => ids.map(id => (id === 'rest' ? 'rest day' : nameOf(S, id)))
const loopOf = S => sequence(S, S.rotation?.sequence || [])
// The part of the loop that is running, or the coach week.
const roundOf = S => { const q = queueOf(S); return q && { sessions: sequence(S, q.ids), starts_on: q.startsOn } }
// The plan that comes back when the running programme ends.
const savedOf = S => {
  const { week, rotation } = S.programme.saved
  const days = WEEKDAYS.map((name, d) => [name, [].concat(week?.[d] || []).map(id => nameOf(S, id))]).filter(([, names]) => names.length)
  return { weekdays: Object.fromEntries(days), ...(rotation?.sequence ? { loop: sequence(S, rotation.sequence) } : {}) }
}

export const reorderRoutinesTool = {
  name: 'reorder_routines',
  description: [
    'Change the order of the routines in the list ("put Legs first"), which every list and picker in the app follows. It changes no day of the plan and no loop: for those there are update_week_plan and move_day_plan.',
    'routine_ids is the new order. The list may be partial: the ones you name come first, in that order, and the others follow in the order they had.',
    'Returns the order before and after, by name.',
    'Example: { "routine_ids": ["r3", "r1"] }. The user\'s request is enough: no further yes is needed.',
  ].join(' '),
  schema: { routine_ids: z.array(routineId).min(1).max(200), ...writeFields },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: 'reorder_routines', params: p, env, fetchImpl, current: listOf,
    change: S => {
      const r = reorderRoutines(S, p.routine_ids)
      if (r.problems) return r
      const names = ids => ids.map(id => nameOf(S, id))
      const same = JSON.stringify(r.before) === JSON.stringify(r.after)
      return { summary: 'Changed the order of the routines', unchanged: same, changed: same ? [] : [{ what: 'order', before: names(r.before), after: names(r.after) }], shown: listOf(S) }
    },
  }),
}

export const TEMPLATE_TOOLS = [duplicateRoutineTool, archiveRoutineTool, reorderRoutinesTool]
