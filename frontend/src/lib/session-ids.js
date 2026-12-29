// The identity of an exercise and of a set inside one workout, running or saved.
//
// Until now an exercise in a workout was named by its place and a set by its place in it. That is
// enough for one screen, not for a change that arrives from somewhere else (the MCP server, another
// device): the same exercise can be in a workout twice, and rows are added, moved and taken out in
// between. So every entry carries `eid` and every set row `sid` (the id the watches already named a
// set by, lib/watch-sync.js). `entry.id` stays what it always was, the id of the exercise.
//
// Both are optional. A workout saved before them has none and is never rewritten only to get them:
// readers ask withIds(), which derives an id from the place (`e~0`, `s~0.2`). Those are the same on
// every device and on the server, and the first real edit of that workout writes the very same ids
// into it, so an id handed out before the edit still names the same set after it. A running session
// gets random ids, from one place only: the store's update (settleActiveIds).
//
// An id says which row, never what is in it. Whatever compares sets (a duplicate, "nothing changed")
// compares them without ids: withoutIds.

const list = v => (Array.isArray(v) ? v : [])
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const idOk = v => typeof v === 'string' && v.length > 0 && v.length <= 64

const random = (prefix, taken) => {
  let id
  do id = prefix + Math.random().toString(36).slice(2, 10).padEnd(8, '0')
  while (taken.has(id))
  return id
}
// The id a place has. Taken when a row moved away from it and kept it: then the next free one, which
// is the same everywhere too, since every copy of the workout holds the same rows.
const derive = (base, taken) => {
  let id = base
  for (let n = 1; taken.has(id); n++) id = `${base}~${n}`
  return id
}

/** Whether some entry or set of `session` has no id, or one another has too. */
export function needsIds(session) {
  const eids = new Set(), sids = new Set()
  for (const e of list(session?.entries)) {
    if (!isObj(e)) continue
    if (!idOk(e.eid) || eids.has(e.eid)) return true
    eids.add(e.eid)
    for (const s of list(e.sets)) {
      if (!isObj(s)) continue
      if (!idOk(s.sid) || sids.has(s.sid)) return true
      sids.add(s.sid)
    }
  }
  return false
}

/**
 * Gives every entry and set of `session` an id where it has none, and a new one to a copy: of two
 * rows with the same id the first keeps it (a copied set goes in after the set it copies). With
 * `derived` the ids come from the place, else they are random. Mutates; returns whether it changed.
 */
export function ensureIds(session, { derived = false } = {}) {
  if (!needsIds(session)) return false
  const eids = new Set(), sids = new Set()
  const missing = []
  const claim = (row, key, taken) => {
    if (!idOk(row[key]) || taken.has(row[key])) return false
    taken.add(row[key])
    return true
  }
  // Every id already given is taken before a new one is made, wherever it stands.
  list(session.entries).forEach((e, i) => {
    if (!isObj(e)) return
    if (!claim(e, 'eid', eids)) missing.push([e, 'eid', eids, 'e', `e~${i}`])
    list(e.sets).forEach((s, j) => {
      if (isObj(s) && !claim(s, 'sid', sids)) missing.push([s, 'sid', sids, 's', `s~${i}.${j}`])
    })
  })
  for (const [row, key, taken, prefix, place] of missing) {
    row[key] = derived ? derive(place, taken) : random(prefix, taken)
    taken.add(row[key])
  }
  return true
}

/** A copy of `workout` with an id on every entry and set, for reading. The workout stays as it is. */
export function withIds(workout) {
  if (!isObj(workout)) return workout
  const out = { ...workout, entries: list(workout.entries).map(e => (isObj(e) ? { ...e, ...(Array.isArray(e.sets) ? { sets: e.sets.map(s => (isObj(s) ? { ...s } : s)) } : {}) } : e)) }
  ensureIds(out, { derived: true })
  return out
}

/** A list of entries without their ids, for comparing what was logged. */
export const withoutIds = entries => list(entries).map(e => {
  if (!isObj(e)) return e
  const { eid: _eid, ...rest } = e
  if (Array.isArray(rest.sets)) rest.sets = rest.sets.map(s => { if (!isObj(s)) return s; const { sid: _sid, ...row } = s; return row })
  return rest
})

export const findEntry = (session, eid) => (eid == null ? null : list(session?.entries).find(e => e?.eid === eid) || null)
export const findSet = (entry, sid) => (sid == null ? null : list(entry?.sets).find(s => s?.sid === sid) || null)

/**
 * The one place a running session gets its ids: the store's update, when the change touched
 * `S.active`. A session (or an editor's draft) that was already open before ids existed gets the
 * derived ones, which are what a reader of it was shown meanwhile. A change that only read the
 * session writes nothing: a tab must not take the session over from another one by looking at it.
 * Mutates `S.active` (the draft's own copy).
 */
export function settleActiveIds(prev, S) {
  const A = S?.active, was = prev?.active
  if (!A || A === was || !needsIds(A)) return false
  if (was && JSON.stringify(was) === JSON.stringify(A)) return false
  const older = !!was && was.id === A.id && list(was.entries).length > 0 && !was.entries.some(e => idOk(e?.eid))
  return ensureIds(A, { derived: older })
}
