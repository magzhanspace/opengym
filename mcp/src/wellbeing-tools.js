/* Notes on how the user feels and what hurts: list_wellbeing_notes, log_wellbeing_note,
   update_wellbeing_note. One note is one entry of the profile's `bodyNotes` (the rules are
   frontend/src/lib/body-notes.js, which the app reads and closes them with); a day's note that
   excuses a missed day is something else (lib/day-notes.js). The save is write-core.js. */
import { z } from 'zod'
import { isoDate } from './tools.js'
import { getState } from './state.js'
import { userToday } from './clock.js'
import { writeProfile, writeFields } from './write-core.js'
import { noteView } from './wellbeing.js'
import { NOTE_MAX } from '../../frontend/src/lib/history.js'
import { AREAS_MAX, AREA_LEN, bodyNoteLine, bodyNoteOf, bodyNotesOf, newBodyNoteId, openBodyNotes, withBodyNote } from '../../frontend/src/lib/body-notes.js'

const NO_ADVICE = 'It is a record of what the user said: no diagnosis, no medical advice, and nothing in the plan changes by it. For strong or lasting pain say that a doctor should look at it.'
const text = z.string().trim().min(1).max(NOTE_MAX)
const areas = z.array(z.string().trim().min(1).max(AREA_LEN)).max(AREAS_MAX)
const level = z.number().int().min(0).max(10)

const listed = (S, status, limit) => {
  const all = bodyNotesOf(S), some = status === 'all' ? all : all.filter(n => !n.resolvedAt === (status === 'open'))
  return { open_count: openBodyNotes(S).length, notes: some.slice(0, limit).map(noteView), more: Math.max(0, some.length - limit) }
}
const current = S => listed(S, 'all', 20)

export const listWellbeingNotes = {
  name: 'list_wellbeing_notes',
  description: [
    'Read the notes on how the user feels and what hurts: "how is my shoulder", "what did I complain about last month". Call it before you plan or change training around pain, and before update_wellbeing_note for the note_id. The open ones also come with preview_session, start_session and get_active_session.',
    'Returns `notes`, newest first: note_id, date, the text in the user\'s words, `areas` ("left shoulder"), `level` from 0 (nothing) to 10 (the worst), `open`, and `open_count`.',
    'Only open ones unless status says otherwise. Example, last month\'s too: {status: "all"}. Notes on days off, on exercises and on sets are not here. It changes nothing.',
  ].join(' '),
  schema: {
    status: z.enum(['open', 'resolved', 'all']).optional().describe('open without it.'),
    limit: z.number().int().min(1).max(100).optional().describe('20 without it.'),
  },
  handler: ({ status = 'open', limit = 20 } = {}) => {
    const S = getState()
    return S ? listed(S, status, limit) : { error: 'no synced state yet: sign in at least once from a device so the openGym api can save a profile' }
  },
}

const noteTool = (name, description, schema, run) => ({
  name, description, schema: { ...schema, ...writeFields },
  handler: async (p, { env = process.env, fetchImpl } = {}) => writeProfile({
    tool: name, params: p, env, fetchImpl, current,
    change: (S, { now }) => {
      const { today, note } = userToday(S, now)
      const notes = p.date || name === 'log_wellbeing_note' ? note : {}
      if (p.date && p.date > today) return { problems: [{ code: 'future_date', field: 'date', problem: `the date is after today, ${today}` }], notes }
      const r = run(S, p, { today, now })
      return r.problems ? { ...r, notes } : { ...r, notes, full: current(S) }
    },
  }),
})

export const logWellbeingNote = noteTool('log_wellbeing_note', [
  'Write down how the user feels or what hurts when they tell you and want it kept: "my left shoulder aches on overhead work, about 4 of 10", "slept badly all week". Example: {text: "Aches on overhead work", areas: ["left shoulder"], level: 4}.',
  'The note stays open: the app shows it on Home and in every workout, and so do preview_session, start_session and get_active_session, until it is resolved.',
  'text is what they said, in their words and language. Give level (0 to 10) only when they named a number, never one of your own. If a note on the same thing is open, change that one with update_wellbeing_note instead.',
  'It does not excuse a missed day and does not belong to an exercise or a set (update_routine, update_workout have notes for those).',
  NO_ADVICE,
  'Returns the note with its note_id. undo_last_change takes it back.',
].join(' '), {
  text: text.describe('In the user\'s own words.'),
  date: isoDate().optional().describe('The day it is about, YYYY-MM-DD. Today without it.'),
  areas: areas.optional().describe('Where, one place each: ["left shoulder", "lower back"].'),
  level: level.optional().describe('0 (nothing) to 10 (the worst), as the user put it.'),
}, (S, p, { today, now }) => {
  // The same words on the same day are a call repeated, not a second pain.
  const twin = openBodyNotes(S).find(n => n.d === (p.date || today) && n.text === p.text)
  if (twin && !p.idempotency_key) return { problems: [{ code: 'already_noted', field: 'text', problem: 'this note is there already and still open', note: noteView(twin) }] }
  const id = newBodyNoteId(now)
  S.bodyNotes = withBodyNote(S.bodyNotes, id, { d: p.date || today, text: p.text, areas: p.areas, level: p.level }, now)
  const n = bodyNoteOf(S, id)
  return { summary: `Noted: ${bodyNoteLine(n)}`, changed: [{ what: 'wellbeing_note', note_id: id, before: null, after: noteView(n) }], shown: { note: noteView(n) } }
})

export const updateWellbeingNote = noteTool('update_wellbeing_note', [
  'Change or close a note on how the user feels. Example, "the shoulder is fine again": {note_id: "bn_1", resolved: true}. "It is down to a 2" is level: 2. resolved: false opens it again.',
  'Close one only when the user says it is over, not because time has passed. A closed note stays in list_wellbeing_notes and no longer shows with the workouts.',
  'Only what you name changes; areas is the whole list, null clears areas or level.',
  'For something new use log_wellbeing_note rather than writing over an old note.',
  NO_ADVICE,
  'Returns the note and what changed, before and after.',
].join(' '), {
  note_id: z.string().min(1).max(80).describe('From list_wellbeing_notes, or from wellbeing_notes in another answer.'),
  text: text.optional(),
  date: isoDate().optional().describe('YYYY-MM-DD.'),
  areas: areas.nullable().optional().describe('The whole list.'),
  level: level.nullable().optional().describe('0 (nothing) to 10 (the worst), as the user put it.'),
  resolved: z.boolean().optional().describe('true: it is over. false: it is back.'),
}, (S, p, { now }) => {
  const old = bodyNoteOf(S, p.note_id)
  if (!old) return { problems: [{ code: 'unknown_note', field: 'note_id', value: p.note_id, problem: 'no such note', candidates: bodyNotesOf(S).slice(0, 10).map(noteView) }] }
  const patch = Object.fromEntries([['text', p.text], ['d', p.date], ['areas', p.areas], ['level', p.level], ['resolved', p.resolved]].filter(([, v]) => v !== undefined))
  if (!Object.keys(patch).length) return { problems: [{ code: 'nothing', field: 'note_id', problem: 'name what to change: text, date, areas, level or resolved' }] }
  S.bodyNotes = withBodyNote(S.bodyNotes, p.note_id, patch, now)
  const before = noteView(old), after = noteView(bodyNoteOf(S, p.note_id))
  const same = JSON.stringify(before) === JSON.stringify(after)
  return {
    summary: `${before.open && !after.open ? 'Closed' : !before.open && after.open ? 'Opened again' : 'Changed'}: ${bodyNoteLine(bodyNoteOf(S, p.note_id))}`,
    changed: same ? [] : [{ what: 'wellbeing_note', note_id: p.note_id, before, after }], unchanged: same, shown: { note: after },
  }
})

export const WELLBEING_TOOLS = [listWellbeingNotes, logWellbeingNote, updateWellbeingNote]
