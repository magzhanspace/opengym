// The clock of the person, for a process whose own clock is another one: the MCP server runs in UTC,
// and "today", "at 18:00" and "yesterday evening" are said in the zone the person lives in. Every
// function takes `tz` (an IANA name); without one it reads this process's zone, which on a phone is
// the person's.
import { backfillStart } from './backfill.js'

const pad = n => String(n).padStart(2, '0')
const DAY_MS = 86400000

/** `tz` when it is a zone this runtime knows, else null: the process's own. */
export const zoneOf = tz => {
  if (typeof tz !== 'string' || !tz) return null
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return tz } catch { return null }
}

/** The wall clock at a moment: { d: 'YYYY-MM-DD', t: 'HH:MM' }. */
export function wallOf(ms, tz = null) {
  const at = new Date(ms)
  if (!tz) return { d: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, t: `${pad(at.getHours())}:${pad(at.getMinutes())}` }
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(at).map(x => [x.type, x.value]))
  return { d: `${p.year}-${p.month}-${p.day}`, t: `${p.hour}:${p.minute}` }
}

const utcOf = ({ d, t }) => Date.parse(`${d}T${t}:00Z`)

/**
 * The moment the clock shows `time` on day `iso`. Where the clocks change it answers as Date does
 * in its own zone: a time that comes twice is the first one, and one that is skipped is as much
 * later (02:30 on the night 02:00 becomes 03:00 is 03:30).
 */
export function momentOf(iso, time, tz = null) {
  if (!tz) return backfillStart(iso, time)
  const want = utcOf({ d: iso, t: time })
  // The zone's offset a day before and a day after: they differ only around a change.
  const by = ms => want - (utcOf(wallOf(ms, tz)) - ms)
  const before = by(want - DAY_MS), after = by(want + DAY_MS)
  return [before, after].find(at => utcOf(wallOf(at, tz)) === want) ?? before
}
