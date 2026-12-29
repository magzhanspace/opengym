/* The open notes on how the user feels and what hurts (frontend/src/lib/body-notes.js), as every tool
   about the next or the running workout tells them: preview_session, start_session and
   get_active_session. A connection that does not see Notes is told so in words: an empty list there
   would read as "nothing hurts". */
import { currentProfile } from './state.js'
import { missingOf } from './access.js'
import { openBodyNotes } from '../../frontend/src/lib/body-notes.js'

export const noteView = n => ({
  note_id: n.id, date: n.d, text: n.text, ...(n.areas.length ? { areas: n.areas } : {}), ...(n.level != null ? { level: n.level } : {}),
  open: !n.resolvedAt, ...(n.resolvedAt ? { resolved_at: new Date(n.resolvedAt).toISOString() } : {}),
})

const SEE = [['notes', 'view']]
/** { wellbeing_notes: [...] } or, when they cannot be seen, null with wellbeing_notes_hidden saying why. */
export function openNotes(S) {
  if (missingOf(SEE, currentProfile()?.scopes).length) {
    return { wellbeing_notes: null, wellbeing_notes_hidden: 'This connection does not see Notes, so there may be open notes on pain or how the user feels that are not shown here. Do not say there are none: ask how they feel. They can allow Notes at "See" in openGym, Settings, Integrations, API tokens.' }
  }
  if (!S) return { wellbeing_notes: null, wellbeing_notes_hidden: 'The profile could not be read, so it is not known whether there are open notes on pain or how the user feels. Ask them.' }
  const open = openBodyNotes(S)
  return { wellbeing_notes: open.map(noteView), ...(open.length ? { wellbeing_hint: 'Still open, in the user\'s own words: mention them before the workout and ask how it is today. No diagnosis and no medical advice. When they say it is over, update_wellbeing_note with resolved: true.' } : {}) }
}
