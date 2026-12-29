/* Body weight and body measurements: log_bodyweight, delete_bodyweight, get_measurements,
   log_measurements, delete_measurements. The rules are frontend/src/lib/body-log.js, over the same
   functions the app's own sheets write through; the save is write-core.js. */
import { z } from 'zod'
import { isoDate } from './tools.js'
import { getState } from './state.js'
import { userToday } from './clock.js'
import { writeProfile, writeFields, needConfirm } from './write-core.js'
import { dailyModeOf } from '../../frontend/src/lib/weigh-ins.js'
import {
  logBodyweight, deleteBodyweight, weighInsOf, logMeasurements, deleteMeasurements, readMeasurements, measurementFields, measurementView,
} from '../../frontend/src/lib/body-log.js'

const time = () => z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24 h')
const unitOf = S => (S.unit === 'lb' ? 'lb' : 'kg')
const weighInDay = (S, date, zone) => {
  const day = (S.bodyweight || []).find(b => b?.d === date)
  return day ? { date, unit: unitOf(S), weight: day.w, readings: weighInsOf(day, zone).map(({ id, ...r }) => r) } : null
}
const at = r => `${r.weight}${r.time ? ` at ${r.time}` : ''}`

export const logBodyweightTool = {
  name: 'log_bodyweight',
  description: [
    'Log the user\'s body weight, or correct one already logged: "I weigh 81.4 today", "yesterday it was 81.0, not 82".',
    'Said again for the same day it corrects that day\'s weigh-in. A day can hold several: pass `time` to add another one ("81.9 this evening" after a morning weigh-in), or to say which one to correct. With several there and no time nothing is saved and you get them as candidates.',
    '`weight` is in the profile\'s unit; pass `unit` when the user says another one. It is kept to 0.1.',
    'Example: {weight: 81.4} or {date: "2026-05-03", time: "07:15", weight: 179.5, unit: "lb"}.',
    'Returns `changed` with the weight before and after, the day (its `weight` is what the charts use, `daily_value` says which reading that is) and the new `revision`. No confirmation is needed for a number the user just said; use dry_run when you had to guess the day or the unit.',
  ].join(' '),
  schema: {
    weight: z.number().positive().describe('In `unit`.'),
    unit: z.enum(['kg', 'lb']).optional().describe('The profile\'s unit without it.'),
    date: isoDate().optional().describe('YYYY-MM-DD, today or earlier. Today (the user\'s own) without it.'),
    time: time().optional().describe('HH:MM on the user\'s clock. Without it: now for today, unknown for an earlier day.'),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: 'log_bodyweight', params: p, env, fetchImpl,
    current: S => { const { today, zone } = userToday(S); return { bodyweight: weighInDay(S, p.date || today, zone) } },
    change: (S, { now }) => {
      const { today, zone, note: notes } = userToday(S, now)
      const r = logBodyweight(S, p, { now, tz: zone })
      if (r.problems) return { ...r, notes }
      const unit = unitOf(S), date = p.date || today
      return {
        notes, unchanged: !!r.unchanged,
        summary: `${r.before == null ? 'Logged' : 'Corrected'} body weight ${r.after} ${unit} on ${date}`,
        changed: r.unchanged ? [] : [{ what: 'body weight', date, time: r.reading.time, unit, before: r.before, after: r.after }],
        shown: { ...weighInDay(S, date, zone), daily_value: dailyModeOf(S) }, trail: `(${date})`,
      }
    },
  }),
}

export const deleteBodyweightTool = {
  name: 'delete_bodyweight',
  description: [
    'Delete a weigh-in. Only when the user explicitly asked for exactly this one to be deleted: say its date and weight back to them, then pass confirm: true. To correct a number use log_bodyweight.',
    'With one weigh-in on that day the day goes. With several, say which by `time` (or `reading_id` from the candidates), or pass all: true for every one; without either nothing is deleted and you get them as candidates.',
    'Example: {date: "2026-05-03", confirm: true}. Weights are in the profile\'s unit. Returns `changed` with what was deleted and the day as it is left. It can be brought back with undo_last_change, unless the answer says undoable: false.',
  ].join(' '),
  schema: {
    date: isoDate().describe('YYYY-MM-DD.'),
    time: time().optional().describe('The one at this time, HH:MM as get_bodyweight or the candidates show it.'),
    reading_id: z.string().min(1).max(80).optional().describe('Instead of time: the id from the candidates.'),
    all: z.literal(true).optional().describe('Every weigh-in of that day.'),
    confirm: z.literal(true).describe('The user asked to delete exactly this weigh-in.'),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (p.confirm !== true) return needConfirm('deleting a weigh-in')
    return writeProfile({
      tool: 'delete_bodyweight', params: p, env, fetchImpl, journal: 'told', current: S => ({ bodyweight: weighInDay(S, p.date, userToday(S).zone) }),
      change: (S, { now }) => {
        const { zone } = userToday(S, now)
        const r = deleteBodyweight(S, { date: p.date, time: p.time, id: p.reading_id, all: p.all }, { now, tz: zone })
        if (r.problems) return r
        const unit = unitOf(S)
        return {
          summary: `Deleted the weigh-in of ${p.date}: ${r.removed.map(at).join(', ')} ${unit}`,
          changed: r.removed.map(x => ({ what: 'body weight', date: p.date, time: x.time, unit, before: x.weight, after: null })),
          shown: { date: p.date, day: weighInDay(S, p.date, zone) }, trail: `(${p.date})`,
        }
      },
    })
  },
}

export const getMeasurementsTool = {
  name: 'get_measurements',
  description: [
    'Read the user\'s body measurements: circumferences, body fat, blood pressure, resting pulse and the fields they added themselves. Use it for "how did my waist change", and before log_measurements to see which fields there are.',
    'Returns `fields` (every field that is in use, with its `key`, name, unit, the latest value, the one before it and the change; `own` marks the user\'s own), `entries` (one check-in per day, oldest first, `values` by key, the note) and `revision`.',
    'Numbers are in the units the app shows: cm or in for lengths, %, mmHg, bpm, and an own field\'s own unit.',
    'Example: {from: "2026-03-01", keys: ["waist", "bodyFat"]}. Reading changes nothing. Body weight is in get_bodyweight.',
  ].join(' '),
  schema: {
    from: isoDate().optional().describe('Inclusive start date YYYY-MM-DD.'),
    to: isoDate().optional().describe('Inclusive end date YYYY-MM-DD. Today without it.'),
    keys: z.array(z.string().min(1).max(80)).min(1).max(60).optional().describe('Only these fields, by key or name. All without it.'),
  },
  handler: ({ from, to, keys }) => {
    const S = getState()
    if (!S) return { error: 'No synced state yet. Open openGym and sign in on a device once.' }
    const { today } = userToday(S)
    const r = readMeasurements(S, { from, to, keys }, { today })
    if (r.problems) return { problems: r.problems }
    return { today, count: r.entries.length, ...r, revision: typeof S._rev === 'number' ? S._rev : null }
  },
}

const checkIn = (S, date) => {
  const e = (S.measurements || []).find(x => x?.d === date)
  return e ? measurementView(e, measurementFields(S)) : null
}

export const logMeasurementsTool = {
  name: 'log_measurements',
  description: [
    'Log body measurements, or change the ones of a day: "waist 84, chest 102", "body fat was 17.5 on Sunday". There is one check-in per day; only the fields you name change, null clears one, everything else of that day stays.',
    '`values` is {key: number}: a key or name from get_measurements ("waist", "upperArmLeft", "bodyFat", "bpSys" with "bpDia", "pulse", or an own field by its name). An unknown name comes back with all the fields there are; a new own field is added by the user in the app.',
    'Numbers are in the units the app shows (get_measurements gives them): cm or in, %, mmHg, bpm. Pass `units` when the user says another one.',
    'Example: {values: {waist: 84, "left upper arm": 37.5}, note: "after the holidays"} or {date: "2026-05-03", values: {waist: 33}, units: {length: "in"}}.',
    'Returns `changed` (field, unit, before, after), the check-in and the new `revision`. Clearing a value the user logged needs their yes. Body weight goes to log_bodyweight.',
  ].join(' '),
  schema: {
    date: isoDate().optional().describe('YYYY-MM-DD, today or earlier. Today (the user\'s own) without it.'),
    values: z.record(z.string().min(1).max(80), z.number().nullable()).optional().describe('{key or name: number}; null clears.'),
    units: z.strictObject({ length: z.enum(['cm', 'in']).optional(), mass: z.enum(['kg', 'lb']).optional() }).optional().describe('What the numbers are given in, when it is not what the app shows.'),
    note: z.string().max(500).nullable().optional().describe('The check-in\'s note; null clears it.'),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: 'log_measurements', params: p, env, fetchImpl, current: S => ({ measurements: checkIn(S, p.date || userToday(S).today) }),
    change: (S, { now }) => {
      const { zone, note: notes } = userToday(S, now)
      const r = logMeasurements(S, p, { now, tz: zone })
      if (r.problems) return { ...r, notes }
      return {
        notes, unchanged: !r.changes.length,
        summary: `${r.before ? 'Changed' : 'Logged'} measurements of ${r.date}: ${r.changes.map(c => c.name || c.what).join(', ')}`,
        changed: r.changes.map(c => ({ ...c, date: r.date })),
        shown: { date: r.date }, full: { measurements: r.after }, trail: `(${r.date})`,
      }
    },
  }),
}

export const deleteMeasurementsTool = {
  name: 'delete_measurements',
  description: [
    'Delete the whole check-in of one day: every measurement and the note. Only when the user explicitly asked for it: say the date and what is in it back to them, then pass confirm: true. To take out one number use log_measurements with null for it.',
    'Example: {date: "2026-05-03", confirm: true}. Returns `changed` with the values that were deleted, in the units the app shows. It can be brought back with undo_last_change, unless the answer says undoable: false. The body weight of that day is not touched.',
  ].join(' '),
  schema: {
    date: isoDate().describe('YYYY-MM-DD.'),
    confirm: z.literal(true).describe('The user asked to delete exactly this check-in.'),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (p.confirm !== true) return needConfirm('deleting a check-in')
    return writeProfile({
      tool: 'delete_measurements', params: p, env, fetchImpl, journal: 'told', current: S => ({ measurements: checkIn(S, p.date) }),
      change: S => {
        const r = deleteMeasurements(S, p.date)
        if (r.problems) return r
        return { summary: `Deleted the measurements of ${p.date}`, changed: [{ what: 'measurements', date: p.date, before: r.removed, after: null }], shown: { date: p.date }, trail: `(${p.date})` }
      },
    })
  },
}

export const BODY_TOOLS = [logBodyweightTool, deleteBodyweightTool, getMeasurementsTool, logMeasurementsTool, deleteMeasurementsTool]
