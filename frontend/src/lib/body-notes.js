// How you feel and what hurts: "left shoulder aches on overhead work, 4 of 10". A note stays open
// until it is put away, and while it is open every next workout shows it, in the app and to an
// assistant over MCP (mcp/src/wellbeing-tools.js). It says what was told, nothing more: no advice,
// no exercise is hidden and no weight is lowered by it.
//
//   S.bodyNotes = { '<id>': { d, text, areas?: ['left shoulder'], level?: 0-10, resolvedAt?, _ts }, … }
//
// Apart from the day notes (lib/day-notes.js) on purpose: a note there excuses the day, so the
// missed-day nudge and the reminder leave it alone, and a sore knee is no reason for that.
// Each note is one entry with the time it was last written, merged like the other stamped maps
// (lib/sync-merge.js). An entry with nothing but its time is a note taken back.
import { NOTE_MAX } from './history.js'

export const AREAS_MAX = 8
export const AREA_LEN = 40

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const ISO = /^\d{4}-\d{2}-\d{2}$/
const line = v => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()

/** The places a note names, cleaned: short, each once. */
export function cleanAreas(list) {
  const out = []
  for (const v of Array.isArray(list) ? list : []) {
    const a = typeof v === 'string' ? line(v).slice(0, AREA_LEN) : ''
    if (a && !out.some(x => x.toLowerCase() === a.toLowerCase())) out.push(a)
    if (out.length >= AREAS_MAX) break
  }
  return out
}
/** 0 (nothing) to 10 (the worst), or null for a level that was not given or is none. */
export const cleanLevel = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10 ? Math.round(v) : null)

/** A stored entry read back: { id, d, text, areas, level, resolvedAt }, or null for none. */
export function readBodyNote(id, entry) {
  if (!isMap(entry) || !ISO.test(String(entry.d || ''))) return null
  const text = typeof entry.text === 'string' ? entry.text.trim().slice(0, NOTE_MAX) : ''
  if (!text) return null
  const at = Number(entry.resolvedAt)
  return { id, d: entry.d, text, areas: cleanAreas(entry.areas), level: cleanLevel(entry.level), resolvedAt: at > 0 ? at : null }
}

/** Every note, newest first. */
export const bodyNotesOf = S => Object.entries(isMap(S?.bodyNotes) ? S.bodyNotes : {})
  .map(([id, v]) => [readBodyNote(id, v), Number(v?._ts) || 0]).filter(([n]) => n)
  .sort((a, b) => (a[0].d < b[0].d ? 1 : a[0].d > b[0].d ? -1 : b[1] - a[1])).map(([n]) => n)
/** The notes the next workout has to show. */
export const openBodyNotes = S => bodyNotesOf(S).filter(n => !n.resolvedAt)
export const bodyNoteOf = (S, id) => (isMap(S?.bodyNotes) && Object.hasOwn(S.bodyNotes, id) ? readBodyNote(id, S.bodyNotes[id]) : null)

export const newBodyNoteId = (now = Date.now()) => 'bn' + now.toString(36) + Math.random().toString(36).slice(2, 6)

/**
 * S.bodyNotes with note `id` changed by `patch` ({ d, text, areas, level, resolved }), stamped.
 * What the patch does not name stays; areas and level are cleared with null. A note without any
 * text left is taken back: only its time stays, so that syncs too.
 */
export function withBodyNote(map, id, patch, now = Date.now()) {
  const all = isMap(map) ? map : {}
  const old = Object.hasOwn(all, id) && isMap(all[id]) ? all[id] : {}
  const _ts = Math.max(now, (Number(old._ts) || 0) + 1)
  const n = { ...old, ...('d' in patch ? { d: patch.d } : {}), ...('text' in patch ? { text: String(patch.text ?? '').trim().slice(0, NOTE_MAX) } : {}) }
  if ('areas' in patch) n.areas = cleanAreas(patch.areas)
  if ('level' in patch) n.level = cleanLevel(patch.level)
  if ('resolved' in patch) n.resolvedAt = patch.resolved ? (old.resolvedAt || now) : null
  if (!n.areas?.length) delete n.areas
  if (n.level == null) delete n.level
  if (!n.resolvedAt) delete n.resolvedAt
  return { ...all, [id]: n.text ? { ...n, _ts } : { _ts } }
}

/** "Left shoulder 4/10: aches on overhead work", the one line a note reads as. */
export function bodyNoteLine(n) {
  if (!n) return ''
  const head = [n.areas.join(', '), n.level != null ? n.level + '/10' : ''].filter(Boolean).join(' ')
  return head ? head + ': ' + n.text : n.text
}
