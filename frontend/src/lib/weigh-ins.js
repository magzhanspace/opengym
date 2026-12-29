// Several weigh-ins a day, each with its time (#859).
//
// S.bodyweight stays what it always was to everything that reads it: one entry per day,
// `{ d, w, t, src? }`, sorted by day, `w` that day's weight and `t` when the day was last edited.
// What is new rides inside the day, where an older app keeps it without knowing it:
//
//   { d: '2026-10-28', w: 80.1, t: 1761630000000,
//     ins: [ { id: 'k3x9a', at: '07:12', w: 80.1, t: 1761630000000 },
//            { id: 'p0q2c', at: '21:40', w: 81.0, t: 1761675000000, src: 'health', sid: '…' } ],
//     gone: { r8a1d: 1761650000000 } }
//
//   - `ins`, the readings of the day: a stable id (unique within the day), `at` the local time
//     of day ('HH:MM', null when it is not known), the weight in the profile's unit, `t` when the
//     reading was last edited, `src` when it was read from the health hub or a file (the same
//     mark the day used to carry), `sid` the hub's own id of the sample.
//   - `gone`, the readings removed from a day that still has others: id → when. A reading edited
//     after its removal comes back, as everywhere else in the sync (lib/sync-merge.js).
//     A day that goes as a whole has nowhere to keep them, so its readings are noted among the
//     removed days, S.deleted.bodyweight['2026-10-28|r8a1d'] (stampDeletions), and go into `gone` when
//     the day is written again (noteGoneBefore): a copy that still has the old readings would bring
//     them back. A day rewritten in one change keeps the marks it had and gets its new ones (noteGone).
//     A merge goes by both (mergeDay, dropRemoved). At most GONE_MAX of a day, the newest.
//   - `w` is a mirror: the day's one value as the profile's "Daily value" setting
//     (S.bwDaily: 'first', the default, since a morning weight is the one worth comparing,
//     'avg' or 'last') picks it from the readings. Every chart, the trend, the goal line, the
//     widgets, Wrapped, the Coach and the MCP server read `w` and so all agree.
//   - `t` is the latest stamp of the day: of its readings and of its removals.
//
// A day with no `ins` is a weigh-in from before: one reading, no time, id '0' (readingsOf).
//
// Older apps (1.4.3 and before) merge whole days, the later `t` winning, and edit a day in place
// (`ex.w = n; ex.t = now`). So a day they did not touch travels through them whole, `ins` and all.
// A day they edited has a `t` its readings do not explain and a `w` that is not the daily value:
// that edit is taken as a correction of the reading the daily value came from (absorbLegacyEdit),
// the way that app's user saw it. Deleting a day there deletes the whole day, as it did.

export const DAILY_MODES = ['first', 'avg', 'last']
export const DEFAULT_TIME = '08:00'
const LEGACY_ID = '0'

const list = v => (Array.isArray(v) ? v : [])
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const num = v => Number(v) || 0
const round1 = n => Math.round(Number(n) * 10) / 10
const round2 = n => Math.round(Number(n) * 100) / 100
const p2 = n => String(n).padStart(2, '0')

/** The profile's choice of daily value; anything unknown reads as 'first'. */
export const dailyModeOf = S => (DAILY_MODES.includes(S?.bwDaily) ? S.bwDaily : 'first')

/** Local calendar day of a time in ms, 'YYYY-MM-DD'. */
export const dayOf = ms => { const x = new Date(ms); return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}` }
/** Local time of day of a time in ms, 'HH:MM'. */
export const timeOf = ms => { const x = new Date(ms); return `${p2(x.getHours())}:${p2(x.getMinutes())}` }
/** A clean 'HH:MM', or null. */
export function cleanTime(v) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? '').trim())
  if (!m || +m[1] > 23 || +m[2] > 59) return null
  return `${p2(+m[1])}:${m[2]}`
}
/** The moment a reading was taken, in local time: its day at its time (noon without one). */
export function readingAt(d, at) {
  const [y, mo, da] = String(d).split('-').map(Number)
  const tm = cleanTime(at)
  const [h, mi] = tm ? tm.split(':').map(Number) : [12, 0]
  return new Date(y, (mo || 1) - 1, da || 1, h, mi, 0, 0).getTime()
}

/** A short id made from a string: the same on every device (an imported weigh-in's, lib/import-csv.js). */
export function hashId(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < String(str).length; i++) h = Math.imul(h ^ String(str).charCodeAt(i), 16777619)
  return (h >>> 0).toString(36)
}

/** A new reading id: short, random, unique enough within a day. */
export const newReadingId = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3)

// Readings by time of day; one without a time first (an old weigh-in was nearly always the
// morning's), then by when it was entered.
const byTime = (a, b) => {
  const x = a.at || '', y = b.at || ''
  return x < y ? -1 : x > y ? 1 : num(a.t) - num(b.t)
}

function cleanReading(r) {
  if (!isMap(r) || r.id == null || !(Number(r.w) > 0)) return null
  const out = { ...r, id: String(r.id), at: cleanTime(r.at), w: Number(r.w) }
  if (out.t != null) out.t = num(out.t)
  return out
}

/**
 * The readings of one day, sorted by time. A day from before (`ins` absent) is one reading with
 * id '0', its time the moment it was typed when that was on its own day.
 */
export function readingsOf(e) {
  if (!isMap(e)) return []
  if (Array.isArray(e.ins)) return e.ins.map(cleanReading).filter(Boolean).sort(byTime)
  if (!(Number(e.w) > 0)) return []
  const t = num(e.t)
  const r = { id: LEGACY_ID, at: t > 0 && dayOf(t) === e.d ? timeOf(t) : null, w: Number(e.w), t }
  if (e.src) r.src = e.src
  return [r]
}

/** How many readings a day holds. */
export const readingCount = e => readingsOf(e).length

/** The one value of a day from its readings: the first, the average or the last. */
export function dailyValue(readings, mode = 'first') {
  const rs = list(readings).filter(r => Number(r?.w) > 0)
  if (!rs.length) return null
  if (mode === 'last') return Number(rs[rs.length - 1].w)
  if (mode === 'avg') return round2(rs.reduce((s, r) => s + Number(r.w), 0) / rs.length)
  return Number(rs[0].w)
}

/** The latest stamp a day's readings and removals explain. */
export function stampOf(e) {
  let m = 0
  for (const r of list(e?.ins)) m = Math.max(m, num(r?.t))
  if (isMap(e?.gone)) for (const v of Object.values(e.gone)) m = Math.max(m, num(v))
  return m
}

/**
 * An older app's edit of a day that has readings (see the header): its `t` moved past what the
 * readings explain and its `w` is not the daily value. The new weight goes to the reading the
 * daily value is read from (the first, or the last for 'last'), as an edit made then. Mutates `e`.
 */
export function absorbLegacyEdit(e, mode = 'first') {
  if (!isMap(e) || !Array.isArray(e.ins) || !e.ins.length) return e
  const st = stampOf(e), t = num(e.t)
  if (t === st || !(Number(e.w) > 0)) return e
  const rs = readingsOf(e)
  if (!rs.length || Number(e.w) === dailyValue(rs, mode)) return e
  const pick = mode === 'last' ? rs[rs.length - 1] : rs[0]
  const r = e.ins.find(x => String(x?.id) === pick.id)
  if (!r) return e
  r.w = round1(e.w)
  r.t = Math.max(t, st + 1)
  if (e.src) r.src = e.src; else delete r.src
  e.t = r.t
  return e
}

/**
 * Brings a day's mirror up to date with its readings: `w` the daily value, `t` the latest stamp,
 * `src` only when every reading was read in. Readings removed after their last edit are dropped.
 * A day with readings stays in the readings form. Returns the day, or null when nothing is left.
 * Mutates `e`.
 */
export function settleDay(e, mode = 'first', { absorb = true } = {}) {
  if (!isMap(e)) return null
  if (!Array.isArray(e.ins)) return Number(e.w) > 0 ? e : null
  if (absorb) absorbLegacyEdit(e, mode)
  const gone = isMap(e.gone) ? e.gone : {}
  const rs = e.ins.map(cleanReading).filter(r => r && !(num(gone[r.id]) > 0 && num(gone[r.id]) >= num(r.t))).sort(byTime)
  // One id once: the later edit of it.
  const seen = new Map()
  for (const r of rs) { const cur = seen.get(r.id); if (!cur || num(r.t) > num(cur.t)) seen.set(r.id, r) }
  e.ins = [...seen.values()].sort(byTime)
  if (!e.ins.length) return null
  if (isMap(e.gone)) {
    for (const k of Object.keys(e.gone)) if (!(num(e.gone[k]) > 0)) delete e.gone[k]
    if (!Object.keys(capGone(e.gone)).length) delete e.gone
  }
  e.w = dailyValue(e.ins, mode)
  e.t = Math.max(stampOf(e), e.ins.some(r => r.t == null) ? num(e.t) : 0)
  if (e.ins.every(r => r.src)) e.src = e.ins[0].src; else delete e.src
  return e
}

/** settleDay on every day of S.bodyweight (S mutated), for a change of S.bwDaily and after merges. */
export function settleAll(S, mode = dailyModeOf(S)) {
  if (!Array.isArray(S?.bodyweight)) return S
  S.bodyweight = S.bodyweight.map(e => (isMap(e) && Array.isArray(e.ins) ? settleDay(e, mode) : e)).filter(e => e != null)
  return S
}

/**
 * A day turned into the readings form, keeping what it had as reading '0'; a day an older app
 * edited takes that edit in first (absorbLegacyEdit). The writers below change a day only after
 * this, and settle it without looking for such an edit again: their own change is not one.
 * Mutates `e`.
 */
function toReadings(e, mode) {
  absorbLegacyEdit(e, mode)
  if (!Array.isArray(e.ins)) {
    e.ins = readingsOf(e)
    delete e.src
  }
  return e
}

// The marks a day keeps, at most. Each is a reading taken out of that one day, so nobody gets here by
// hand; an assistant rewriting a day in a loop could, and the document would grow for good. Past it the
// oldest go, as with the other removals (sync-merge.js DELETED_MAX): the worst of it is that a phone
// away since before the last GONE_MAX removals of a day brings an old reading back, which one tap
// takes out again. A mark never costs a reading that was not removed.
export const GONE_MAX = 500
function capGone(gone) {
  const ks = Object.keys(gone)
  if (ks.length > GONE_MAX) for (const k of ks.sort((x, y) => num(gone[x]) - num(gone[y]) || (x < y ? -1 : 1)).slice(0, ks.length - GONE_MAX)) delete gone[k]
  return gone
}

/** The keys S.deleted.bodyweight notes a removed day's readings under, beside the day's own. */
export const goneKeys = day => [...new Set([...readingsOf(day).map(r => r.id), ...Object.keys(isMap(day?.gone) ? day.gone : {})])].map(id => `${day.d}|${id}`)

// `marks` { id: at } added to those of `day`, the later of each; not for a reading the day has.
function addGone(day, marks) {
  const have = new Set(readingsOf(day).map(r => r.id)), gone = { ...(isMap(day.gone) ? day.gone : {}) }
  const add = Object.entries(marks).filter(([id, at]) => !have.has(id) && num(at) > num(gone[id]))
  if (!add.length) return
  day.gone = capGone(Object.assign(gone, Object.fromEntries(add)))
  // A day of one weigh-in from before reads its time of day from `t`, so that stays.
  if (Array.isArray(day.ins)) day.t = Math.max(num(day.t), ...add.map(([, at]) => num(at)))
}

/**
 * What `now`, the same day after a change, no longer holds of `was` (the day was taken out and written
 * again at once), noted as removed at `at`, beside all that was removed from it before. Mutates `now`.
 */
export function noteGone(was, now, at) {
  if (!isMap(was) || !isMap(now)) return
  addGone(now, isMap(was.gone) ? was.gone : {})
  // A day without readings may come from an app that knows of none: it did not take them out.
  if (!Array.isArray(now.ins)) return
  const t = Math.max(num(at), num(was.t) + 1)
  addGone(now, Object.fromEntries(readingsOf(was).filter(r => !(num(now.gone?.[r.id]) >= Math.max(1, num(r.t)))).map(r => [r.id, t])))
}

/** A day that was away and is written again takes the marks its removal left in `del`
 *  (S.deleted.bodyweight). Mutates `day`. */
export function noteGoneBefore(day, del) {
  const own = `${day?.d}|`
  if (isMap(day) && isMap(del)) addGone(day, Object.fromEntries(Object.entries(del).filter(([k]) => k.startsWith(own)).map(([k, at]) => [k.slice(own.length), at])))
}

/** Every mark on `day`, and those `also` given ({ id: at }), into `del` (S.deleted.bodyweight), the
 *  later of each: for a day that a merge takes away. Mutates `del`. */
export function keepMarks(del, day, also = {}) {
  for (const marks of [day?.gone, also]) if (isMap(marks)) for (const [id, at] of Object.entries(marks)) {
    const k = `${day.d}|${id}`
    if (num(at) > num(del[k])) del[k] = num(at)
  }
}

/**
 * The days without the readings `del` (S.deleted.bodyweight) says were removed after their last edit:
 * a day removed on one device and corrected on another stays, with what was corrected. Mutates both.
 */
export function dropRemoved(days, del, mode = 'first') {
  if (!isMap(del) || !Object.keys(del).some(k => k.includes('|'))) return days
  return list(days).filter(e => {
    if (!isMap(e)) return true
    absorbLegacyEdit(e, mode)
    const dead = readingsOf(e).filter(r => num(del[`${e.d}|${r.id}`]) >= Math.max(1, num(r.t)))
    if (!dead.length) return true
    toReadings(e, mode)
    e.gone = { ...(isMap(e.gone) ? e.gone : {}), ...Object.fromEntries(dead.map(r => [r.id, num(del[`${e.d}|${r.id}`])])) }
    if (settleDay(e, mode, OWN)) return true
    keepMarks(del, e)
    return false
  })
}

/** The readings of a restored day that were removed since (`del`, or the `gone` of the same day in
 *  `others`) are entered again at `now`, or the next merge would take them out. Mutates `day`. */
export function reviveReadings(day, del, others, now) {
  if (!isMap(day)) return
  const at = id => Math.max(num(del?.[`${day.d}|${id}`]), ...others.map(e => num(e?.gone?.[id])))
  const back = new Set(readingsOf(day).filter(r => at(r.id) >= Math.max(1, num(r.t))).map(r => r.id))
  if (!back.size) return
  if (!Array.isArray(day.ins)) { day.ins = readingsOf(day); delete day.src }
  for (const r of day.ins) if (back.has(String(r?.id))) r.t = now
  if (isMap(day.gone)) for (const id of back) delete day.gone[id]
  day.t = Math.max(num(day.t), now)
}

const OWN = { absorb: false }
const sortDays = S => S.bodyweight.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0))

/**
 * Adds a reading to S.bodyweight (mutated): on day `d` at time `at` ('HH:MM'). A reading at the
 * same time on that day is corrected instead (a second save of the same weigh-in), unless one of
 * them was read in from elsewhere. `t` is when it was entered; `id`, `src` and `sid` as in the
 * header. Returns the reading, or null when the weight is no weight.
 */
export function addWeighIn(S, { d, at = null, w, t = Date.now(), id = null, src = null, sid = null } = {}, mode = dailyModeOf(S)) {
  const n = round1(w)
  if (!(n > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) return null
  if (!Array.isArray(S.bodyweight)) S.bodyweight = []
  const tm = cleanTime(at)
  const r = { id: String(id || newReadingId()), at: tm, w: n, t: num(t) }
  if (src) r.src = src
  if (sid) r.sid = String(sid)
  let day = S.bodyweight.find(b => b && b.d === d)
  let kept = r.id
  if (!day) {
    day = { d, w: n, t: r.t, ins: [r] }
    S.bodyweight.push(day)
  } else {
    toReadings(day, mode)
    if (num(day.gone?.[r.id]) >= r.t) r.t = num(day.gone[r.id]) + 1   // back again: later than its removal
    const same = day.ins.find(x => x && (String(x.id) === r.id || (!src && !x.src && tm && cleanTime(x.at) === tm)))
    if (same) { kept = String(same.id); Object.assign(same, r, { id: same.id, t: Math.max(r.t, num(same.t) + 1) }); if (!src) { delete same.src; delete same.sid } }
    else day.ins.push(r)
    if (isMap(day.gone)) delete day.gone[r.id]
    day.t = Math.max(num(day.t), r.t)
  }
  settleDay(day, mode, OWN)
  sortDays(S)
  return day.ins.find(x => x.id === kept) || r
}

/**
 * Removes one reading (S mutated). The last reading of a day takes the whole day with it, which
 * the store records as a removed day (stampDeletions). Returns what Undo needs to put it back:
 * { d, reading, day } (`day` the whole day when it went), or null.
 */
export function removeWeighIn(S, d, id, now = Date.now(), mode = dailyModeOf(S)) {
  const i = list(S?.bodyweight).findIndex(b => b && b.d === d)
  if (i < 0) return null
  const day = S.bodyweight[i]
  const rs = readingsOf(day)
  const reading = rs.find(r => r.id === String(id))
  if (!reading) return null
  if (rs.length <= 1) {
    S.bodyweight.splice(i, 1)
    return { d, reading, day: JSON.parse(JSON.stringify(day)) }
  }
  toReadings(day, mode)
  const at = Math.max(num(now), stampOf(day) + 1, num(day.t) + 1)
  day.ins = day.ins.filter(r => String(r.id) !== reading.id)
  day.gone = { ...(isMap(day.gone) ? day.gone : {}), [reading.id]: at }
  settleDay(day, mode, OWN)
  day.t = at
  return { d, reading, day: null }
}

/**
 * Undo of removeWeighIn: the reading back on its day, stamped as edited now so a device that
 * synced the removal keeps it too. A whole day comes back as it was (the store marks it as added
 * back). Mutates S.
 */
export function restoreWeighIn(S, undo, now = Date.now(), mode = dailyModeOf(S)) {
  if (!undo?.reading) return false
  if (!Array.isArray(S.bodyweight)) S.bodyweight = []
  const day = S.bodyweight.find(b => b && b.d === undo.d)
  if (!day) {
    if (undo.day) { S.bodyweight.push(JSON.parse(JSON.stringify(undo.day))); sortDays(S); return true }
    addWeighIn(S, { ...undo.reading, d: undo.d, t: Math.max(num(now), num(undo.reading.t) + 1) }, mode)
    return true
  }
  if (readingsOf(day).some(r => r.id === undo.reading.id)) return false
  toReadings(day, mode)
  const t = Math.max(num(now), stampOf(day) + 1, num(day.t) + 1)
  day.ins.push({ ...undo.reading, t })
  if (isMap(day.gone)) delete day.gone[undo.reading.id]
  settleDay(day, mode, OWN)
  sortDays(S)
  return true
}

/**
 * Changes one reading: its weight, its time, its day. Moving it to another day takes it off the
 * first (as removeWeighIn) and adds it there under the same id. Returns the reading's day and id,
 * or null. Mutates S.
 */
export function editWeighIn(S, d, id, { d: to = d, at, w } = {}, now = Date.now(), mode = dailyModeOf(S)) {
  const day = list(S?.bodyweight).find(b => b && b.d === d)
  const old = day && readingsOf(day).find(r => r.id === String(id))
  if (!old) return null
  const next = { w: w != null ? w : old.w, at: at !== undefined ? at : old.at }
  if (to !== d) {
    removeWeighIn(S, d, id, now, mode)
    const r = addWeighIn(S, { ...old, ...next, d: to, t: now, src: null, id: old.id }, mode)
    return r ? { d: to, id: r.id } : null
  }
  toReadings(day, mode)
  const r = day.ins.find(x => String(x.id) === old.id)
  r.w = round1(next.w)
  r.at = cleanTime(next.at)
  r.t = Math.max(num(now), stampOf(day) + 1)
  delete r.src
  delete r.sid
  settleDay(day, mode, OWN)
  return { d, id: r.id }
}

/**
 * Two copies of one day, merged (lib/sync-merge.js mergeBodyweight). Two days from before
 * (no readings) keep the old rule: the one edited later, a typed one over one read in. Otherwise
 * the readings of both, by id, each as edited last; the removals of both; nothing removed after
 * its last edit. Returns the merged day, or null when no reading is left.
 */
export function mergeDay(a, b, mode = 'first') {
  if (!Array.isArray(a?.ins) && !Array.isArray(b?.ins)) {
    const one = !!a.src !== !!b.src ? (a.src ? b : a) : num(b.t) > num(a.t) ? b : a, other = one === a ? b : a
    if (!isMap(other.gone)) return one
    const out = JSON.parse(JSON.stringify(one))
    addGone(out, other.gone)
    return out
  }
  const A = absorbLegacyEdit(JSON.parse(JSON.stringify(a)), mode)
  const B = absorbLegacyEdit(JSON.parse(JSON.stringify(b)), mode)
  const gone = {}
  for (const g of [A.gone, B.gone]) if (isMap(g)) for (const [k, v] of Object.entries(g)) if (num(v) > num(gone[k])) gone[k] = num(v)
  const by = new Map()
  for (const r of [...readingsOf(A), ...readingsOf(B)]) {
    const cur = by.get(r.id)
    if (!cur || num(r.t) > num(cur.t)) by.set(r.id, r)
  }
  const base = num(B.t) > num(A.t) ? B : A
  const out = { ...base, ins: [...by.values()], t: Math.max(num(A.t), num(B.t)) }
  delete out.gone
  if (Object.keys(gone).length) out.gone = gone
  // An older app's edit is in already, from its own copy: among the readings of both, those removed since
  // too, the day's value would look like one, and the correction would bring such a reading back.
  return settleDay(out, mode, OWN)
}

/** The date and time to show for a reading: "07:12", or '' without a time. */
export const readingTime = r => cleanTime(r?.at) || ''

/** Every reading of S.bodyweight as one flat list, oldest first: [{ d, id, at, w, t, src }]. */
export function allReadings(bodyweight) {
  const out = []
  for (const e of list(bodyweight)) {
    if (!e?.d) continue
    for (const r of readingsOf(e)) out.push({ ...r, d: e.d })
  }
  return out.sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : byTime(x, y)))
}

/**
 * The time the weigh-in sheet starts on: now for today; for an earlier day the time of that
 * day's first reading, or 08:00.
 */
export function defaultTimeFor(S, d, today, now = Date.now()) {
  if (d === today) return timeOf(now)
  const day = list(S?.bodyweight).find(b => b && b.d === d)
  const first = day ? readingsOf(day)[0] : null
  return first?.at || DEFAULT_TIME
}
