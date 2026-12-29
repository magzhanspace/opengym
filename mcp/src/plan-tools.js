/* The plan of one day and of the week, without touching the templates: set_day_plan, pin_session,
   skip_session, move_day_plan, update_week_plan. The rules are frontend/src/lib/day-plan.js, the
   ones the Home and Plan screens follow; the save is write-core.js. */
import { z } from 'zod'
import { isoDate, getWeekPlan } from './tools.js'
import { userToday } from './clock.js'
import { localUid, withProfile, currentProfile } from './state.js'
import { writeProfile, writeFields } from './write-core.js'
import { WEEKDAYS } from '../../frontend/src/lib/routine-write.js'
import { setDayPlan, pinSession, unpinSession, skipSession, moveDay, setWeekPlan } from '../../frontend/src/lib/day-plan.js'

const routineId = z.string().min(1).max(80).describe('From list_routines.')
// The next seven days as get_week_plan tells them, from the document just changed.
const daysOf = S => {
  const p = currentProfile()
  const v = withProfile({ ...(p || {}), state: S, user: p?.user || { id: localUid() || 'profile', name: '' } }, () => getWeekPlan.handler({}))
  return { days: v.days }
}
const NOT_TEMPLATES = 'The routines themselves and the other days stay as they are.'

const plan = (name, description, schema, run, summary) => ({
  name, description, schema: { ...schema, ...writeFields },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: name, params: p, env, fetchImpl, current: daysOf,
    change: (S, { now }) => {
      const { today, note } = userToday(S, now)
      const r = run(S, p, { today, now })
      // The weekly plan has no date in it, so the server's clock does not matter there.
      const notes = { ...(name === 'update_week_plan' ? {} : note), ...(r.warnings ? { warnings: r.warnings } : {}) }
      if (r.problems) return { ...r, notes }
      const changes = r.changes || []
      return {
        notes,
        summary: summary(p, S), changed: changes.map(c => ({ ...c, before: named(S, c.before), after: named(S, c.after) })), unchanged: !changes.length,
        full: daysOf(S),
      }
    },
  }),
})
// A day's plan with the routines' names next to their ids: the names are what the user is told.
const named = (S, v) => (Array.isArray(v?.routine_ids) ? { ...v, routine_names: v.routine_ids.map(id => names(S, [id])) } : Array.isArray(v) ? v.map(id => names(S, [id])) : v)
const names = (S, ids) => ids.map(id => (S.routines || []).find(r => r?.id === id)?.name || id).join(' + ')

export const setDayPlanTool = plan('set_day_plan', [
  'Set what one date holds: one or several routines, a rest day, or back to the weekly plan ("today legs instead of push", "make tomorrow a rest day").',
  NOT_TEMPLATES,
  'Pass exactly one of routine_ids (in the order they are done), rest: true or clear: true. A date in the past cannot be planned.',
  'A session of the running coach week leaves the date it was pinned to before.',
  'Example, "legs and core on Thursday": {date: "2026-10-15", routine_ids: ["r_legs", "r_core"]}. get_week_plan shows the result with planned_by for each day.',
].join(' '), {
  date: isoDate().describe('YYYY-MM-DD, today or later.'),
  routine_ids: z.array(routineId).min(1).max(10).optional(),
  rest: z.literal(true).optional().describe('A rest day on that date.'),
  clear: z.literal(true).optional().describe('Drop what was set for that date: the weekly plan counts again.'),
}, (S, p, at) => {
  const given = ['routine_ids', 'rest', 'clear'].filter(k => p[k] !== undefined)
  if (given.length !== 1) return { problems: [{ code: 'choose_one', field: 'routine_ids', problem: 'pass exactly one of routine_ids, rest, clear' }] }
  return setDayPlan(S, p.date, { [given[0]]: p[given[0]] }, at)
}, (p, S) => (p.rest ? `${p.date} is a rest day` : p.clear ? `${p.date} follows the weekly plan again` : `${p.date}: ${names(S, p.routine_ids)}`))

export const pinSessionTool = plan('pin_session', [
  'Pin a session of the running coach week to a date, so it is done that day whatever the order says; with unpin: true take the pin off a date.',
  'Example, "do the second session on Friday": {routine_id: "r_pull", date: "2026-10-16"}.',
  'For a routine that is not part of a coach week use set_day_plan. ' + NOT_TEMPLATES,
].join(' '), {
  date: isoDate().describe('YYYY-MM-DD, today or later.'),
  routine_id: routineId.optional(),
  unpin: z.literal(true).optional(),
}, (S, p, at) => {
  if (!!p.routine_id === !!p.unpin) return { problems: [{ code: 'choose_one', field: 'routine_id', problem: 'pass routine_id to pin, or unpin: true' }] }
  return p.unpin ? unpinSession(S, p.date, at) : pinSession(S, p.routine_id, p.date, at)
}, (p, S) => (p.unpin ? `Unpinned ${p.date}` : `Pinned ${names(S, [p.routine_id])} to ${p.date}`))

export const skipSessionTool = plan('skip_session', [
  'Skip a session of the running coach week: it is marked skipped, not done, and the next one moves up. skip: false takes that back.',
  'Example, "I leave out the leg day this week": {routine_id: "r_legs"}.',
  'Nothing is logged. To drop a single day of the weekly plan use set_day_plan with rest: true.',
].join(' '), {
  routine_id: routineId,
  skip: z.boolean().optional().describe('true without it; false to take the skip back.'),
}, (S, p, at) => skipSession(S, p.routine_id, p.skip !== false, at),
(p, S) => `${p.skip === false ? 'No longer skipped' : 'Skipped'}: ${names(S, [p.routine_id])}`)

export const moveDayPlanTool = plan('move_day_plan', [
  'Move what is planned on one date to another : the first date becomes a rest day. Example, "Thursday\'s workout on Friday": {from: "2026-10-15", to: "2026-10-16"}.',
  NOT_TEMPLATES,
  'Look at the new days with dry_run when the other date already holds something.',
].join(' '), {
  from: isoDate().describe('YYYY-MM-DD, today or later.'),
  to: isoDate().describe('YYYY-MM-DD, today or later.'),
}, (S, p, at) => moveDay(S, p.from, p.to, at), p => `Moved the plan of ${p.from} to ${p.to}`)

export const updateWeekPlanTool = plan('update_week_plan', [
  'Change the weekly plan, the days that repeat every week. An empty list is a rest day. Example: {days: {monday: ["r_push", "r_core"], thursday: []}}.',
  'Days you do not name stay as they are, unless full: true, which makes every unnamed day a rest day.',
  'For one date only use set_day_plan. The routines themselves are not changed.',
].join(' '), {
  days: z.strictObject(Object.fromEntries(WEEKDAYS.map(d => [d, z.array(routineId).max(10).optional()]))),
  full: z.boolean().optional().describe('These are all the days there are.'),
}, (S, p, at) => {
  if (!Object.keys(p.days).length && !p.full) return { problems: [{ code: 'nothing', field: 'days', problem: 'name at least one weekday' }] }
  return setWeekPlan(S, { ...p.days, ...(p.full ? { full: true } : {}) }, at)
}, () => 'Changed the weekly plan')

export const PLAN_TOOLS = [setDayPlanTool, pinSessionTool, skipSessionTool, moveDayPlanTool, updateWeekPlanTool]
