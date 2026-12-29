// The workout in progress, seen from outside: what of it leaves the phone (sessionSnapshot), and how
// a batch of changes an assistant queued is put into it (applySessionBatch). The phone runs this on
// its own session (lib/live-session.js); the MCP server runs the very same on a copy for a dry run.
//
// The person at the bar always wins. An operation carries `base`, the values its author saw. A set
// that holds something else by now, was ticked since, or has the keyboard in it keeps what it has,
// that one operation is skipped with the reason 'kept_user_value', and the others still apply.
//
// What an operation writes is lib/entry-ops.js, the same for a workout that is over. Here is only
// what a running one adds: the conflicts, the rest, the number of sets, and the way back (inverse).
import { applyEntryOps, readSet, weightUnits, ENTRY_OPS } from './entry-ops.js'
import { ensureIds, withIds, findEntry, findSet } from './session-ids.js'
import { barFloor, bestWeightForEntry, cascadeWeight, liveReramp, modeOf, setSpanAt, setsDoneActive } from './history.js'
import { isSideSet, isWarmupRow, WEIGHT_ORIGIN_MANUAL } from './workout-model.js'
import { isAssisted } from './exercises.js'
import { dropGrid } from './plates.js'
import { exConverted } from './ex-unit.js'
import { reRoundOpenSets } from './gym-inventory.js'
import { ownExerciseRest } from './supersetFlow.js'
import { REST_MAX } from './session-targets.js'
import { isArchived } from './routine-archive.js'

export const SESSION_OPS = [...ENTRY_OPS, 'rest_set', 'set_count', 'timer', 'start', 'finish', 'discard']
export const TIMER_ACTIONS = ['start', 'stop', 'skip', 'pause', 'resume', 'add']
/** The change was not made because the person did something there meanwhile. */
export const KEPT = 'kept_user_value'
/** It would take a photo or a video with it, and allow_done was not given. */
export const HAS_MEDIA = 'has_media'

const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
const list = v => (Array.isArray(v) ? v : [])
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

/* ---------- what leaves the phone ---------- */

// Only the training itself. Named one by one, so a field added to a set later stays on the phone
// until somebody decides otherwise: no picture, form video, recording, heart rate or key.
const SET_KEYS = ['sid', 'side', 'type', 'phase', 'warmup', 'w', 'r', 'sec', 'min', 'speed', 'incline', 'level', 'm', 'km', 'done', 'at', 'rir', 'rpe', 'failure', 'max', 'tag', 'bands', 'note', 'restSec', 'tempo', 'planSec', 'weightOrigin', 'edited', 'drops', 'clusters', 'cluster', 'sides']
const ENTRY_KEYS = ['eid', 'id', 'sg', 'rid', 'noProg', 'note', 'notePin', 'target', 'planned', 'plan', 'carried', 'topW', 'addedInSession', 'brand', 'sets']
const SESSION_KEYS = ['id', 'name', 'note', 'd', 'start', 'pausedAt', 'pausedMs', 'pauses', 'bw', 'cur', 'routineIds', 'workoutView', 'groupMeta', 'autoHoldsOff', 'entries']
const PRIVATE = /^media$|photo|video|avatar|voice|audio|clip|secret|token|password/i

/** What this app's operations take that an app from before did not know, told in the snapshot (`knows`): what is
 *  not in it would be dropped there without a word, so whoever sends an operation asks here first. */
export const SESSION_KNOWS = ['metres']

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]))
const clean = v => JSON.parse(JSON.stringify(v, (k, x) => (PRIVATE.test(k) ? undefined : x)))
const setOut = row => clean(pick(row, SET_KEYS))
// Photos and videos stay on the phone. That there are some is told (`media: true`, in a snapshot in
// place of the files), since taking such a set out takes them along for good.
const hasMedia = o => o?.media === true || (Array.isArray(o?.media) && o.media.length > 0)
const entryOut = e => ({ ...clean(pick(e, ENTRY_KEYS.filter(k => k !== 'sets'))), sets: list(e.sets).filter(isObj).map(setOut) })

// The rest on the screen (store/useUI.js `timer`), or null. Running, it is told by its end, so it is
// the same text each second and a phone that is locked needs to say nothing more; held, by what is
// left. The short pause to switch sides is part of a set, not a rest.
function restOut(tm, entries) {
  if (!tm || tm.ready || tm.kind === 'switch') return null
  return { eid: entries[tm.forIdx]?.eid ?? null, running: !tm.paused, ...(tm.paused ? { remaining_sec: tm.left } : { ends_at: tm.endsAt }), total_sec: tm.total }
}

/**
 * The running workout as the server and the MCP server may see it, or null when there is none. The
 * editor of a saved workout uses the same place (S.active) and is none: it is never sent.
 * `rest`: the rest timer, null when none runs; left out, the snapshot says nothing about it.
 */
export function sessionSnapshot(S, rest) {
  const A = S?.active
  if (!A || A.editingWorkoutId) return null
  const own = withIds(A)
  return {
    ...clean(pick(own, SESSION_KEYS.filter(k => k !== 'entries'))),
    unit: S.unit === 'lb' ? 'lb' : 'kg',
    knows: SESSION_KNOWS,
    ...(A.backfill ? { backfill: true } : {}),
    ...(rest !== undefined ? { timer: restOut(rest, own.entries) } : {}),
    ...(isObj(A.gym) && A.gym.name ? { gym: { id: A.gym.id ?? null, name: String(A.gym.name) } } : {}),
    entries: own.entries.filter(isObj).map(e => {
      const out = entryOut(e), rows = list(e.sets).filter(isObj)
      out.sets.forEach((s, i) => { if (hasMedia(rows[i])) s.media = true })
      return hasMedia(e) ? { ...out, media: true } : out
    }),
  }
}

/* ---------- places ---------- */

/**
 * Where a set stood before and stands now, by id: ({ idx, i }) => { idx, i }, null when it is gone.
 * What points at a set by its place (the rest that is running) follows it with this.
 */
export function remapPlaces(prev, next) {
  const was = withIds({ entries: list(prev) }).entries, now = withIds({ entries: list(next) }).entries
  return ({ idx, i } = {}) => {
    const e = was[idx]
    const to = e ? now.findIndex(x => x.eid === e.eid) : -1
    if (to < 0) return null
    if (i == null) return { idx: to }
    const at = list(now[to].sets).findIndex(s => s.sid === list(e.sets)[i]?.sid)
    return at < 0 ? null : { idx: to, i: at }
  }
}

/** Whether a batch may change which exercise or set stands where. */
const PLAIN = new Set(['set_update', 'rest_set', 'timer'])
export const changesPlaces = batch => list(batch?.ops).some(op => !PLAIN.has(op?.op))
/** 'start', 'finish' or 'discard' for the batch that is one of them. */
export const lifecycleOf = batch => list(batch?.ops).map(o => o?.op).find(op => op === 'start' || op === 'finish' || op === 'discard') || null

/* ---------- the conflicts ---------- */

const rowDone = (row, side) => (isSideSet(row) ? (side ? row.sides[side]?.done === true : row.sides.L?.done === true || row.sides.R?.done === true) : row.done === true)
const doneRows = e => list(e.sets).filter(s => rowDone(s)).length
const typing = (focus, eid, sid) => focus.some(f => f && f.eid === eid && (sid == null || f.sid == null || f.sid === sid))
// Nothing given is not a 0: RIR 0 is a set taken to the end, and 0 reps is a try that failed.
const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.051 : (a ?? null) === (b ?? null))
// A grade of 0 is the one that is no grade; the row has none then.
const sameValue = (f, a, b) => (f === 'incline' ? same(a || 0, b || 0) : same(a, b))

// `meters` is what `base` called the metres before an operation could set them: a batch or a way back from then
// may still be waiting.
const seenIn = (b, f) => (f === 'metres' ? b.metres ?? b.meters : b[f])
// Whether the person changed one of `fields` since `base` was read. A field base does not name is
// not judged; per side, base may name the side ({ L: { weight } }) or give one value for both.
function movedOn(ctx, entry, row, base, fields, side) {
  if (!isObj(base)) return false
  const now = readSet(ctx.S, entry, row, ctx)
  const views = now.L ? (side ? [side] : ['L', 'R']).map(sd => [now[sd], isObj(base[sd]) ? base[sd] : base]) : [[now, base]]
  return fields.some(f => views.some(([v, b]) => (f === 'type' ? b.type !== undefined && b.type !== now.type : seenIn(b, f) !== undefined && !sameValue(f, v[f], seenIn(b, f)))))
}
const SET_VALUES = ['weight', 'reps', 'seconds', 'metres', 'minutes', 'speed', 'incline', 'rir', 'rpe', 'type']

// What the person hangs on a set besides its numbers, as it stands in the snapshot. It goes when the
// set goes, so `base` may name it too: null for none, and one it does not name is not judged. A set per
// side has its drops and bursts on the sides.
const SIDE_MARKS = ['drops', 'clusters']
const SET_MARKS = ['note', 'tag', 'bands', 'failure', 'level', 'restSec', 'tempo', 'media', ...SIDE_MARKS]
// A rest of 0 is "No timer" and no rest of its own is the default; a level of 0 is no level.
const markOf = (k, v) => (k === 'media' ? hasMedia({ media: v }) : v == null || v === false || v.length === 0 || (k === 'level' && !Number(v)) ? null : JSON.stringify(v))
const marksDiffer = (keys, now, base) => isObj(base) && keys.some(k => base[k] !== undefined && markOf(k, base[k]) !== markOf(k, now[k]))
const marksMoved = (row, base) => marksDiffer(SET_MARKS, row, base) || (isObj(base) && isSideSet(row) && ['L', 'R'].some(sd => marksDiffer(SIDE_MARKS, row.sides[sd], base[sd])))

// Why an operation on one set has to be left out, or null.
function setGuard(ctx, op, entry, row, fields) {
  if (typing(ctx.focus, entry.eid, row.sid)) return KEPT
  if (rowDone(row, op.side)) {
    // Ticked since: the person did that set. Ticked before: only with a yes to change done work.
    if (isObj(op.base) && op.base.done === false) return KEPT
    if (op.allow_done !== true) return 'set_done'
  } else if (isObj(op.base) && op.base.done === true && op.done !== undefined) return KEPT
  return movedOn(ctx, entry, row, op.base, fields, op.side) ? KEPT : null
}

// Whether the row holds other values, or other ticks, than `b` names. The values of a set that is done
// count only with `all`.
function rowMoved(ctx, e, row, b, all) {
  if (!b) return true
  const done = readSet(ctx.S, e, row, ctx).L ? ['L', 'R'].map(sd => [row.sides[sd]?.done === true, isObj(b[sd]) ? b[sd].done : b.done]) : [[rowDone(row), b.done]]
  if (done.some(([is, was]) => was !== undefined && is !== (was === true))) return true
  return (all || !rowDone(row)) && (marksMoved(row, b) || movedOn(ctx, e, row, b, SET_VALUES))
}

// Whether the person changed the sets of an exercise since `base.sets` was read ([{ sid, weight, reps,
// seconds, ... }], the words of readSet, with SET_MARKS beside them): one that waits to be done holds
// other values, was ticked, was unticked, was added or is gone. Taking a whole exercise out takes its
// sets along, so one touched set is enough to leave it. Values of a set that is done count only with `all`, when those go too.
// The batch's own earlier operations are not the person's: the sets have to differ both from what
// they were before the batch and from what they are now. `only`: the rows an operation takes out,
// when it is not the whole exercise; `base.sets` names just those then.
function setsMoved(ctx, op, entry, all = false, only = null) {
  if (!Array.isArray(op.base?.sets)) return false
  const seen = new Map(op.base.sets.filter(isObj).map(b => [b.sid, b]))
  const sids = only && new Set(only.map(r => r.sid))
  const moved = e => {
    const rows = list(e.sets).filter(r => !sids || sids.has(r.sid))
    return rows.length !== seen.size || rows.some(row => rowMoved(ctx, e, row, seen.get(row.sid), all))
  }
  const first = ctx.first && findEntry(ctx.first, entry.eid)
  return moved(entry) && !(first && first.id === entry.id && !moved(first))
}
/**
 * A set, and the sets of an exercise, as their author saw them: the `base` of an operation (the MCP
 * server's withBase) and of a way back. Only what is named is compared, so an effort, a grade or a mark
 * nobody gave is named too: one the person adds meanwhile is then their change. ctx: { S, unit?, speedUnit? }.
 */
const NOT_GIVEN = { rir: null, rpe: null, incline: null }
const marksOf = (keys, o) => Object.fromEntries(keys.map(k => [k, k === 'media' ? seenMedia(o) : clone(o[k]) ?? null]))
/** Whether a set or an exercise has a photo or a video, for a `base`: true or null, never which. */
export const seenMedia = o => (hasMedia(o) ? true : null)
export function seenSet(ctx, e, row) {
  const v = readSet(ctx.S, e, row, ctx)
  const side = sd => ({ ...NOT_GIVEN, ...v[sd], ...marksOf(SIDE_MARKS, row.sides[sd]) })
  return { ...(v.L ? { ...v, L: side('L'), R: side('R') } : { ...NOT_GIVEN, ...v }), ...marksOf(SET_MARKS, row) }
}
export const seenSets = (ctx, e, rows = list(e.sets)) => rows.map(row => ({ sid: row.sid, ...seenSet(ctx, e, row) }))

/* What an edit left behind. A way back that takes something out, or puts it as it was, does that only
   while all of it is still as the edit left it: not just the values above, but the video of a set, the
   note and the photos of an exercise, a field nobody has thought of yet. `base.left` of such an operation
   is a digest of that, taken at the end of the batch. A digest, since pictures never leave the phone. */

// The values are compared by movedOn, which knows about rounding; the rest the phone writes by itself:
// ids, times, where a weight came from, and the heart rate it measured (phone-workout.js liveHrPatches).
const VALUE_KEYS = ['w', 'r', 'sec', 'min', 'speed', 'incline', 'm', 'done', 'rir', 'rpe', 'phase', 'warmup', 'side']
const OWN_KEYS = ['sid', 'km', 'at', 'eat', 'weightOrigin', 'edited', 'planSec', 'hr', 'restHr']
const without = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => !keys.includes(k) && !(k === 'type' && v === 'straight') && !((k === 'level' || k === 'incline') && !Number(v))))
const rowWithout = (row, keys) => { const out = without(row, keys); return isSideSet(row) ? { ...out, sides: { L: without(row.sides.L, keys), R: without(row.sides.R, keys) } } : out }
// One text for one content: keys in order, and nothing for what is empty.
const plain = v => (Array.isArray(v) ? `[${v.map(plain).join()}]`
  : isObj(v) ? `{${Object.keys(v).sort().filter(k => !(v[k] == null || v[k] === false || v[k].length === 0)).map(k => JSON.stringify(k) + ':' + plain(v[k])).join()}}` : JSON.stringify(v ?? null))
function digest(v) {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (const c of plain(v)) { const n = c.codePointAt(0); a = Math.imul(a ^ n, 2654435761); b = Math.imul(b ^ n, 1597334677) }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}
const LEFT_ROW = [...VALUE_KEYS, ...OWN_KEYS]
// Where the person is in the workout and how it is shown, its clock and its gym are no input into it.
const SESSION_OWN = ['id', 'entries', 'cur', 'workoutView', 'collapseCompleted', 'applied', 'start', 'pausedAt', 'pausedMs', 'pauses', 'autoHoldsOff', 'gym', 'leftGymAt', 'reopenedAt', 'bw', 'timer', 'unit', 'knows']
// Without the weights, which sessionBack names one by one: another gym may have moved them (movedByGym).
const sessionLeft = A => digest([without(A, SESSION_OWN), list(A.entries).map(e => [without(e, ['eid', 'sets', 'topW']), list(e.sets).map(r => rowWithout(r, ['w', ...OWN_KEYS]))])])
const weightsOf = row => (isSideSet(row) ? [row.sides.L.w ?? null, row.sides.R.w ?? null] : [row.w ?? null])
const gymOf = A => (isObj(A.gym) ? A.gym.id ?? null : null)
// The digest of what `op` would take, as it is in `A`; null for an operation without one.
function leftOf(A, op) {
  if (!isObj(op?.base)) return null
  if (op.op === 'discard') return sessionLeft(A)
  const e = findEntry(A, op.eid)
  // An exercise that is put back over another one keeps the place and the superset of that one.
  if (op.op === 'exercise_remove' || op.op === 'entry_put') return e ? digest([without(e, ['eid', 'sets', 'topW', ...(op.op === 'entry_put' ? ['sg'] : [])]), list(e.sets).map(r => [r.sid, rowWithout(r, LEFT_ROW)])]) : ''
  if (op.op !== 'set_remove' && op.op !== 'sets_put') return null
  const rows = !e ? [] : op.op === 'set_remove' ? rowsOfSet(e, op.sid) : list(op.rows).map(r => findSet(e, r?.sid)).filter(Boolean)
  return rows.length ? digest(rows.map(r => rowWithout(r, LEFT_ROW))) : ''
}
/** The way back of a workout that was started: it goes only while it is as it was started. */
export const sessionBack = A => ({ op: 'discard', base: { done: setsDoneActive(A), left: sessionLeft(A), weights: Object.fromEntries(list(A.entries).flatMap(e => list(e.sets).map(r => [r.sid, weightsOf(r)]))), ...(gymOf(A) != null ? { gym: gymOf(A) } : {}) } })

/* The weight of a set that waits to be done also changes without a hand on it. A way back takes such a
   weight for the one its author saw; any other weight is the person's. */

// The phone found itself in another gym (gym-auto.js), and the set moved from `was` onto its plates.
function movedByGym(ctx, e, row, was, gym) {
  if (gym === undefined || gymOf(ctx.A) == null || gymOf(ctx.A) === gym) return false
  const [L, R] = was, seen = isSideSet(row) ? { ...row, w: Math.max(L ?? 0, R ?? 0), sides: { L: { ...row.sides.L, w: L }, R: { ...row.sides.R, w: R } } } : { ...row, w: L }
  const there = { ...ctx.S, active: { ...ctx.A, entries: [{ ...e, sets: [seen] }] } }
  return reRoundOpenSets(there) > 0 && weightsOf(there.active.entries[0].sets[0]).every((w, i) => same(w, weightsOf(row)[i]))
}
// It followed a weight typed into another set of the exercise: a working set the one before it (cascadeWeight),
// a warm-up of the ramp the first working set (liveReramp). Filling them in again then changes nothing.
function followsAnother(ctx, e, row, side) {
  const cell = side ? row.sides[side] : row, typed = r => isObj(r) && r.weightOrigin === WEIGHT_ORIGIN_MANUAL
  if (cell.done === true || typed(cell)) return false
  const filled = rows => rows.every((r, i) => weightsOf(r).every((w, k) => same(w, weightsOf(e.sets[i])[k])))
  if (isWarmupRow(row)) {
    const cfg = { ...(e.target || {}), id: e.id }, first = e.sets.find(isWork)
    if (row.edited === true || !first || !(typed(first) || (isSideSet(first) && (typed(first.sides.L) || typed(first.sides.R)))) || modeOf(cfg) !== 'reps' || exConverted(ctx.S, e.id)) return false
    return filled(liveReramp(e.sets, dropGrid(ctx.S, cfg), barFloor(ctx.S, e.id), isAssisted(cfg)))
  }
  return e.sets.slice(0, e.sets.indexOf(row)).some((r, i) => {
    const from = side && isSideSet(r) ? r.sides[side] : r
    return isWork(r) && isSideSet(r) === !!side && typed(from) && filled(cascadeWeight(e.sets, i, from.w, side, e.target?.backoffStep))
  })
}
// A way back with the weights the phone filled in since in place of the ones its `base` names.
function withFilledIn(ctx, op) {
  const e = op.eid != null && (op.base?.left !== undefined || op.base?.gym !== undefined) ? findEntry(ctx.first, op.eid) : null
  if (!e) return op
  const U = weightUnits(ctx.S, ctx.unit), stored = w => (w == null ? null : U.store(w))
  const seen = (b, sid) => {
    const row = isObj(b) ? findSet(e, sid) : null
    if (!row || rowDone(row)) return b
    const now = readSet(ctx.S, e, row, ctx), sides = now.L ? ['L', 'R'].filter(sd => isObj(b[sd])) : null
    if (sides ? sides.length < 2 : b.weight === undefined) return b
    if (movedByGym(ctx, e, row, (sides ? [b.L, b.R] : [b]).map(x => stored(x.weight)), op.base.gym)) return sides ? { ...b, L: { ...b.L, weight: now.L.weight }, R: { ...b.R, weight: now.R.weight } } : { ...b, weight: now.weight }
    if (!sides) return !same(now.weight, b.weight) && followsAnother(ctx, e, row) ? { ...b, weight: now.weight } : b
    return { ...b, ...Object.fromEntries(sides.filter(sd => !same(now[sd].weight, b[sd].weight) && followsAnother(ctx, e, row, sd)).map(sd => [sd, { ...b[sd], weight: now[sd].weight }])) }
  }
  return { ...op, base: { ...seen(op.base, op.sid), ...(Array.isArray(op.base.sets) ? { sets: op.base.sets.map(b => seen(b, b?.sid)) } : {}) } }
}
// Whether the weights of a workout are still those it was started with.
const weightsMoved = (ctx, { weights, gym }) => isObj(weights) && list(ctx.first.entries).some(e => list(e.sets).some(r => {
  const was = weights[r.sid], now = weightsOf(r)
  return !Array.isArray(was) || (now.some((w, i) => w !== was[i]) && !movedByGym(ctx, e, r, was, gym))
}))

const isWork = s => !isWarmupRow(s)
// Working sets the way the person counts them: a hold per side is two rows and one set.
const workSpans = e => {
  const out = []
  for (let i = 0; i < e.sets.length; i++) {
    const [start, count] = setSpanAt(e.sets, i)
    if (start === i && isWork(e.sets[i])) out.push([start, count])
  }
  return out
}
/** How many working sets an exercise of the session has (what set_count counts, and its base). */
export const workSetCount = entry => workSpans(entry).length
/** The rows that go with set `sid`: a hold per side is two of them. */
export function rowsOfSet(entry, sid) {
  const i = entry.sets.findIndex(s => s.sid === sid)
  if (i < 0) return []
  const [start, count] = setSpanAt(entry.sets, i)
  return entry.sets.slice(start, start + count)
}
/** The rows set_count takes out to leave `count` working sets: the last ones. */
export const rowsOverCount = (entry, count) => workSpans(entry).slice(count).flatMap(([s, n]) => entry.sets.slice(s, s + n))

/* ---------- applying ---------- */

const skip = (reason, extra = {}) => ({ skipped: reason, ...extra })
const problemOf = p => ({ reason: p.code, problem: p.problem, ...(p.hint ? { hint: p.hint } : {}), ...(p.candidates ? { candidates: p.candidates } : {}) })
// Entry operations on the running session: { changes } or a skip that says what was wrong.
function entryOps(ctx, ops, more = {}) {
  const { changes, problems } = applyEntryOps(ctx.S, ctx.A, ops, { unit: ctx.unit, ...(ctx.speedUnit ? { speedUnit: ctx.speedUnit } : {}), now: ctx.now, past: false, ...more })
  return problems.length ? skip(problems[0].code, problemOf(problems[0])) : { changes }
}
const mediaStays = () => skip(HAS_MEDIA, { problem: 'there are photos or a video on it, and an undo would not bring them back', hint: 'tell the user that, and pass allow_done: true only if they still want it' })
const mediaMoved = (op, e) => op.base?.media !== undefined && markOf('media', op.base.media) !== hasMedia(e)
// The set ids with a photo or a video in an exercise, and '' for the exercise itself.
const mediaIn = e => (e ? [...(hasMedia(e) ? [''] : []), ...list(e.sets).filter(hasMedia).map(s => s.sid)] : [])
const missing = (ctx, op) => skip('not_found', { problem: findEntry(ctx.A, op.eid) ? 'this set is not in the workout any more' : 'this exercise is not in the workout any more' })
const afterOf = (entry, i) => (i > 0 ? entry.sets[i - 1].sid : null)
// The marker (whose turn it is) stays on its exercise through a change of the list.
function keepMarker(A, fn) {
  const at = A.entries[A.cur]
  fn()
  const to = A.entries.indexOf(at)
  A.cur = Math.max(0, Math.min(to >= 0 ? to : A.cur || 0, A.entries.length - 1))
}

const RUN = {
  set_update(ctx, op) {
    const e = findEntry(ctx.A, op.eid), row = findSet(e, op.sid)
    if (!row) return missing(ctx, op)
    const fields = [...SET_VALUES, 'done'].filter(k => op[k] !== undefined)
    // One effort scale per set: a new RIR takes the RPE out, and a warm-up has neither. So both are held
    // against what was seen, and the way back names both.
    const both = fields.includes('rir') || fields.includes('rpe') || op.type === 'warmup' ? [...new Set([...fields, 'rir', 'rpe'])] : fields
    // A warm-up is a weight and reps: what was hung on the working set goes.
    const no = setGuard(ctx, op, e, row, both) || (op.type === 'warmup' && !isWarmupRow(row) && marksMoved(row, op.base) ? KEPT : null)
    if (no) return skip(no)
    // The kind of a hold per side is that of both its rows, so the other one is asked about too.
    const mate = op.type !== undefined ? rowsOfSet(e, op.sid).find(r => r !== row) : null
    if (mate) {
      if (typing(ctx.focus, op.eid, mate.sid) || setsMoved(ctx, op, e, true, rowsOfSet(e, op.sid))) return skip(KEPT)
      if (rowDone(mate) && op.allow_done !== true) return skip('set_done')
    }
    const before = readSet(ctx.S, e, row, ctx), rows = clone(rowsOfSet(e, op.sid)), from = afterOf(e, setSpanAt(e.sets, e.sets.indexOf(row))[0])
    const done = entryOps(ctx, [op])
    if (done.skipped) return done
    const e2 = findEntry(ctx.A, op.eid), now = rowsOfSet(e2, op.sid)
    // A set that changed its kind went to the edge of the warm-ups, and a warm-up keeps only its weight and
    // reps: the way back has the rows as they were. A picture of the set never leaves the phone, so it stays.
    if (rows.length === now.length && isWarmupRow(rows[0]) !== isWarmupRow(now[0])) {
      now.forEach((r, i) => Object.assign(r, own(rows[i])))
      return { ...done, inverse: [rowsBack(ctx, e2, now, rows, from)], set: true }
    }
    const row2 = findSet(e2, op.sid), after = readSet(ctx.S, e2, row2, ctx)
    const effort = a => (both === fields ? {} : { rir: a.rir ?? null, rpe: a.rpe ?? null })
    const back = (b, a, side) => {
      const was = Object.fromEntries(both.filter(k => (b[k] == null) !== (a[k] == null) || !same(b[k], a[k])).map(k => [k, b[k] ?? null]))
      // An effort or a grade that was not there is cleared with null; the rest had a value.
      for (const k of Object.keys(was)) if (was[k] === null && !(k in NOT_GIVEN)) delete was[k]
      return Object.keys(was).length ? [{ op: 'set_update', eid: op.eid, sid: op.sid, ...(side ? { side } : {}), ...was, base: { ...pick(a, fields), ...effort(a), ...(fields.includes('incline') ? { incline: a.incline ?? null } : {}), done: a.done }, ...(a.done ? { allow_done: true } : {}) }] : []
    }
    const inverse = before.L
      ? ['L', 'R'].filter(sd => !op.side || sd === op.side).flatMap(sd => back({ ...before[sd], type: undefined }, { ...after[sd], type: undefined }, sd))
      : back(before, after)
    return { ...done, inverse, set: true }
  },

  set_add(ctx, op) {
    const e = findEntry(ctx.A, op.eid)
    if (!e || (op.after != null && !findSet(e, op.after))) return missing(ctx, op)
    // The person added (or took out) a set meanwhile: the fourth set is there already.
    if (Number.isInteger(op.base?.count) && op.base.count !== workSetCount(e)) return skip(KEPT)
    const had = new Set(e.sets.map(s => s.sid))
    const done = entryOps(ctx, [op])
    if (done.skipped) return done
    return { ...done, inverse: addedBack(ctx, findEntry(ctx.A, op.eid), had) }
  },

  set_remove(ctx, op) {
    const e = findEntry(ctx.A, op.eid), row = findSet(e, op.sid)
    if (!row) return missing(ctx, op)
    // Everything that goes: both sides, whichever one is named, and the other row of a hold per side.
    const rows = rowsOfSet(e, op.sid), whole = { ...op, side: undefined }
    if (rows.some(r => typing(ctx.focus, op.eid, r.sid)) || setsMoved(ctx, op, e, true, rows)) return skip(KEPT)
    const no = marksMoved(row, op.base) ? KEPT : setGuard(ctx, whole, e, row, SET_VALUES)
    if (no !== KEPT && op.allow_done !== true && rows.some(hasMedia)) return mediaStays()
    if (no) return skip(no)
    if (op.allow_done !== true && rows.some(r => rowDone(r))) return skip('set_done')
    const inverse = [takenOut(e, e.sets.indexOf(row))]
    const done = entryOps(ctx, [op])
    return done.skipped ? done : { ...done, inverse }
  },

  set_move(ctx, op) {
    const e = findEntry(ctx.A, op.eid), row = findSet(e, op.sid)
    if (!row) return missing(ctx, op)
    // Both rows of a hold per side go, whichever one is named, so both are asked about.
    const rows = rowsOfSet(e, op.sid), seen = isObj(op.base) ? list(op.base.sets) : []
    const wasDone = r => (r === row && isObj(op.base) ? op.base.done : seen.find(b => b?.sid === r.sid)?.done)
    if (rows.some(r => typing(ctx.focus, op.eid, r.sid) || (rowDone(r) && wasDone(r) === false))) return skip(KEPT)
    const logged = rows.some(r => rowDone(r))
    if (logged && op.allow_done !== true) return skip('set_done')
    const from = e.sets.indexOf(rows[0])
    // An order with a warm-up behind a working set is refused, but one that was there is given back
    // (`as_was`, which only an inverse has).
    const odd = e.sets.some((r, i) => i > 0 && isWarmupRow(r) && !isWarmupRow(e.sets[i - 1]))
    const done = op.as_was === true && Number.isInteger(op.to) ? placeRows(e, rows, op) : entryOps(ctx, [op])
    if (done.skipped) return done
    return { ...done, inverse: done.changes.length ? [{ op: 'set_move', eid: op.eid, sid: op.sid, to: from, ...(odd ? { as_was: true } : {}), base: { done: rowDone(row), sets: rows.map(r => ({ sid: r.sid, done: rowDone(r) })) }, ...(logged ? { allow_done: true } : {}) }] : [] }
  },

  exercise_replace(ctx, op) {
    const e = findEntry(ctx.A, op.eid)
    if (!e) return missing(ctx, op)
    if (typing(ctx.focus, op.eid) || (op.base?.exercise != null && op.base.exercise !== e.id)) return skip(KEPT)
    if (setsMoved(ctx, op, e)) return skip(KEPT)
    const was = entryOut(e), had = new Set(ctx.A.entries.map(x => x.eid)), logged = doneRows(e) > 0
    // One with logged sets stays, with all that is on it, unless there is a yes to change done work.
    if (!logged || op.allow_done === true) {
      if (mediaMoved(op, e)) return skip(KEPT)
      if (op.allow_done !== true && mediaIn(e).length) return mediaStays()
    }
    // With a yes to change done work the sets that are done go over to the other exercise ("that was
    // the seated machine"). Without it they stay, and the other exercise comes in next to them.
    const done = entryOps(ctx, [op], logged && op.allow_done === true ? { past: true } : {})
    if (done.skipped) return done
    const added = ctx.A.entries.find(x => !had.has(x.eid))
    const now = added || findEntry(ctx.A, op.eid)
    // A new exercise in the slot has sets of its own, so none of them may keep an old set's name.
    if (now.id === was.id) return { ...done, inverse: [] }
    // The done sets went over to it: what the old exercise was to do today did not (its hint on the card,
    // and what the routine asked of it). One built for the slot has its own.
    if (logged && !added) for (const k of ['plan', 'planned', 'carried']) delete now[k]
    return { ...done, inverse: added
      ? [exerciseBack(ctx, added)]
      : [{ op: 'entry_put', eid: op.eid, entry: was, base: { exercise: now.id, done: doneRows(now), sets: seenSets(ctx, now) } }] }
  },

  exercise_add(ctx, op) {
    const had = new Set(ctx.A.entries.map(x => x.eid))
    const done = entryOps(ctx, [op])
    if (done.skipped) return done
    const added = ctx.A.entries.find(x => !had.has(x.eid))
    return { ...done, eid: added?.eid, inverse: added ? [exerciseBack(ctx, added)] : [] }
  },

  exercise_remove(ctx, op) {
    const e = findEntry(ctx.A, op.eid)
    if (!e) return missing(ctx, op)
    if (typing(ctx.focus, op.eid) || (op.base?.exercise != null && op.base.exercise !== e.id)) return skip(KEPT)
    const n = doneRows(e)
    if (setsMoved(ctx, op, e, true) || mediaMoved(op, e) || (Number.isInteger(op.base?.done) && op.base.done < n)) return skip(KEPT)
    if (op.allow_done !== true && mediaIn(e).length) return mediaStays()
    if (n && op.allow_done !== true) return skip('set_done')
    const at = ctx.A.entries.indexOf(e)
    // A superset of two is none without one of them (history.js cleanupSg): who else was in it.
    const mates = e.sg ? ctx.A.entries.filter(x => x !== e && x.sg === e.sg).map(x => x.eid) : []
    const back = { op: 'entry_put', entry: entryOut(e), after: at > 0 ? ctx.A.entries[at - 1].eid : null, ...(mates.length ? { mates } : {}) }
    const done = entryOps(ctx, [op])
    return done.skipped ? done : { ...done, exercise: back.entry.id, inverse: [back] }
  },

  exercise_move(ctx, op) {
    const e = findEntry(ctx.A, op.eid)
    if (!e) return missing(ctx, op)
    const from = ctx.A.entries.indexOf(e)
    const done = entryOps(ctx, [op])
    if (done.skipped) return done
    return { ...done, inverse: done.changes.length ? [{ op: 'exercise_move', eid: op.eid, to: from }] : [] }
  },

  exercise_update(ctx, op) {
    const e = findEntry(ctx.A, op.eid)
    if (!e) return missing(ctx, op)
    const was = (e.note || '').trim()
    if (op.note !== undefined && op.base?.note !== undefined && (op.base.note || '').trim() !== was) return skip(KEPT)
    const done = entryOps(ctx, [op])
    if (done.skipped) return done
    return { ...done, inverse: done.changes.length ? [{ op: 'exercise_update', eid: op.eid, note: was || null, base: { note: op.note } }] : [] }
  },

  // The exercise's own rest for this session: seconds, 0 for no timer, null for the default. The
  // same three answers as "Rest for this exercise" on the workout screen.
  rest_set(ctx, op) {
    const e = findEntry(ctx.A, op.eid)
    if (!e) return missing(ctx, op)
    const sec = op.seconds
    if (sec !== null && !(Number.isInteger(sec) && sec >= 0 && sec <= REST_MAX)) return skip('invalid', { problem: `seconds must be 0 to ${REST_MAX}, or null for the default` })
    const was = ownExerciseRest(e.target)
    if (op.base && op.base.seconds !== undefined && (op.base.seconds ?? null) !== was) return skip(KEPT)
    const { restSec: _sec, restOff: _off, ...target } = e.target || {}
    e.target = sec === null ? target : sec > 0 ? { ...target, restSec: sec } : { ...target, restOff: true }
    return { changes: was === sec ? [] : [{ op: op.op, eid: op.eid, what: 'rest', before: was, after: sec }], inverse: was === sec ? [] : [{ op: 'rest_set', eid: op.eid, seconds: was, base: { seconds: sec } }] }
  },

  // How many working sets: more like the last one, or fewer, from the end. A set that is done, or
  // has the keyboard in it, is never the one to go.
  set_count(ctx, op) {
    let e = findEntry(ctx.A, op.eid)
    if (!e) return missing(ctx, op)
    if (!Number.isInteger(op.count) || op.count < 1 || op.count > 50) return skip('invalid', { problem: 'count must be a whole number from 1 to 50' })
    const n = workSetCount(e)
    if (Number.isInteger(op.base?.count) && op.base.count !== n) return skip(KEPT)
    if (n === op.count) return { changes: [], inverse: [] }
    const inverse = []
    let changes
    if (op.count > n) {
      const had = new Set(e.sets.map(s => s.sid))
      const done = entryOps(ctx, Array.from({ length: op.count - n }, () => ({ op: 'set_add', eid: op.eid, type: 'work' })))
      if (done.skipped) return done
      e = findEntry(ctx.A, op.eid)
      inverse.push(...addedBack(ctx, e, had))
    } else {
      const rows = rowsOverCount(e, op.count)
      if (rows.some(r => rowDone(r) || typing(ctx.focus, op.eid, r.sid)) || setsMoved(ctx, op, e, true, rows)) return skip(KEPT)
      if (op.allow_done !== true && rows.some(hasMedia)) return mediaStays()
      for (const [s, c] of workSpans(e).slice(op.count).reverse()) { inverse.unshift(takenOut(e, s)); e.sets.splice(s, c) }
      e.topW = bestWeightForEntry(e) || null
    }
    changes = [{ op: op.op, eid: op.eid, what: 'sets', before: n, after: op.count }]
    return { changes, inverse }
  },

  // The rest on the phone's screen. Nothing of it is in the session, so the phone does it
  // (effects.timer); whether one runs is known only there (ctx.timer).
  timer(ctx, op) {
    if (!TIMER_ACTIONS.includes(op.action)) return skip('invalid', { problem: `action must be one of ${TIMER_ACTIONS.join(', ')}` })
    const sec = op.seconds
    const needs = op.action === 'add'
    if ((needs || sec !== undefined) && !(Number.isInteger(sec) && Math.abs(sec) <= REST_MAX && (needs ? sec !== 0 : sec > 0))) return skip('invalid', { problem: 'seconds must be a whole number' })
    if (ctx.timer === null && op.action !== 'start') return skip('no_timer', { problem: 'no rest is running on the phone' })
    ctx.effects.timer.push({ action: op.action, ...(sec !== undefined ? { seconds: sec } : {}), ...(op.eid != null ? { eid: op.eid } : {}) })
    return { changes: [{ op: op.op, what: 'rest timer', before: null, after: op.action }], inverse: [] }
  },

  finish(ctx, op) {
    const done = setsDoneActive(ctx.A)
    if (!done && op.allow_empty !== true) return skip('nothing_logged', { problem: 'no set is done yet', hint: 'pass allow_empty: true to save it anyway, or discard' })
    ctx.effects.finish = true
    return { changes: [{ op: op.op, what: 'workout', before: 'in progress', after: 'finished' }], inverse: [] }
  },

  discard(ctx, op) {
    const done = setsDoneActive(ctx.A)
    if (Number.isInteger(op.base?.done) && op.base.done < done) return skip(KEPT)
    if (op.base?.left !== undefined && ctx.focus.length) return skip(KEPT)
    ctx.effects.discard = true
    return { changes: [{ op: op.op, what: 'workout', before: 'in progress', after: 'discarded' }], inverse: [{ op: 'start', session: sessionSnapshot(ctx.S) }] }
  },

  /* The two ways back that no operation of the contract describes. Only an inverse has them. */
  sets_put(ctx, op) {
    const e = findEntry(ctx.A, op.eid)
    if (!e) return missing(ctx, op)
    if (isObj(op.base)) return rowsAsWere(ctx, op, e)
    const rows = list(op.rows).filter(r => isObj(r) && !findSet(e, r.sid)).map(setOut)
    if (!rows.length) return skip(KEPT)
    const after = op.after == null ? -1 : e.sets.findIndex(s => s.sid === op.after)
    e.sets.splice(op.after != null && after < 0 ? e.sets.length : after + 1, 0, ...rows)
    ensureIds(ctx.A)
    e.topW = bestWeightForEntry(e) || null
    return { changes: rows.map(r => ({ op: op.op, eid: op.eid, sid: r.sid, what: 'set back', before: null, after: readSet(ctx.S, e, r, ctx) })), inverse: [setBack(ctx, e, rows)] }
  },
  entry_put(ctx, op) {
    if (!isObj(op.entry) || !Array.isArray(op.entry.sets) || !op.entry.sets.length || op.entry.id == null) return skip('invalid', { problem: 'no exercise to put back' })
    const put = entryOut(op.entry), A = ctx.A
    if (op.eid != null) {
      const e = findEntry(A, op.eid)
      if (!e) return missing(ctx, op)
      if (typing(ctx.focus, op.eid) || (op.base?.exercise != null && op.base.exercise !== e.id) || doneRows(e) > (op.base?.done || 0) || setsMoved(ctx, op, e, true)) return skip(KEPT)
      const was = entryOut(e)
      // Its place and its superset are what they are now, and so is what the snapshot does not tell.
      const { sg: _sg, ...old } = put, here = new Map(e.sets.map(r => [r.sid, own(r)]))
      for (const k of ENTRY_KEYS) if (k !== 'sg') delete e[k]
      Object.assign(e, old, { eid: op.eid, sets: old.sets.map(r => ({ ...here.get(r.sid), ...r })) })
      ensureIds(A)
      return { changes: [{ op: op.op, eid: op.eid, what: 'exercise', before: { id: was.id }, after: { id: e.id } }], inverse: [{ op: 'entry_put', eid: op.eid, entry: was, base: { exercise: e.id, done: doneRows(e), sets: seenSets(ctx, e) } }] }
    }
    if (findEntry(A, put.eid)) return skip(KEPT)
    const mates = put.sg ? list(op.mates).map(id => findEntry(A, id)).filter(Boolean) : []
    keepMarker(A, () => {
      const after = op.after == null ? -1 : A.entries.findIndex(x => x.eid === op.after)
      A.entries.splice(op.after != null && after < 0 ? A.entries.length : after + 1, 0, put)
    })
    if (mates.length) for (const m of mates) { if (!m.sg) m.sg = put.sg } else delete put.sg
    ensureIds(A)
    return { changes: [{ op: op.op, eid: put.eid, what: 'exercise', before: null, after: { id: put.id } }], inverse: [exerciseBack(ctx, put)] }
  },
}

// What a row has that the snapshot does not tell: a picture or a video of the set, the heart rate.
const own = row => Object.fromEntries(Object.entries(row).filter(([k]) => !SET_KEYS.includes(k)))
// sets_put with a `base`: the rows are there, and become what they were, in the place they had.
function rowsAsWere(ctx, op, e) {
  const was = list(op.rows).filter(isObj), here = was.map(r => findSet(e, r.sid))
  if (!here.length || here.some(r => !r)) return missing(ctx, { ...op, sid: was[0]?.sid })
  if (here.some(r => typing(ctx.focus, op.eid, r.sid)) || setsMoved(ctx, op, e, true, here)) return skip(KEPT)
  if (op.allow_done !== true && here.some(r => rowDone(r))) return skip('set_done')
  const from = afterOf(e, e.sets.indexOf(here[0])), before = here.map(r => readSet(ctx.S, e, r, ctx))
  const rows = was.map((r, i) => ({ ...own(here[i]), ...setOut(r) })), rest = e.sets.filter(s => !here.includes(s))
  const after = op.after == null ? -1 : rest.findIndex(s => s.sid === op.after)
  rest.splice(op.after != null && after < 0 ? rest.length : after + 1, 0, ...rows)
  e.sets = rest
  e.topW = bestWeightForEntry(e) || null
  return { changes: rows.map((r, i) => ({ op: op.op, eid: op.eid, sid: r.sid, what: 'set as it was', before: before[i], after: readSet(ctx.S, e, r, ctx) })), inverse: [rowsBack(ctx, e, rows, here, from)] }
}
// The way back of `rows` that were something else (`was`), behind the set `after`.
const rowsBack = (ctx, e, rows, was, after) => ({ op: 'sets_put', eid: e.eid, after, rows: was.map(setOut), base: { sets: seenSets(ctx, e, rows) }, ...yesIf(rows.some(r => rowDone(r))) })
// Moves the rows of one set to `op.to`, whatever the order that gives, but never into a hold per side.
function placeRows(e, rows, op) {
  const from = e.sets.indexOf(rows[0]), next = e.sets.filter(s => !rows.includes(s))
  let to = Math.max(0, Math.min(op.to, next.length))
  if (to < next.length && setSpanAt(next, to)[0] !== to) to++
  next.splice(to, 0, ...rows)
  e.sets = next
  return { changes: to === from ? [] : [{ op: op.op, eid: op.eid, sid: op.sid, what: 'place', before: from, after: to }] }
}
// The way back of a set taken out, its rows as they were.
function takenOut(e, i) {
  const [start, count] = setSpanAt(e.sets, i)
  return { op: 'sets_put', eid: e.eid, after: afterOf(e, start), rows: e.sets.slice(start, start + count).map(setOut) }
}
// The way back of a set put in (a hold per side is two `rows`), and of an exercise: it comes out again
// unless it was done or changed since. One that came in done goes with a yes to that.
const yesIf = done => (done ? { allow_done: true } : {})
const setBack = (ctx, e, rows) => ({ op: 'set_remove', eid: e.eid, sid: rows[0].sid, base: { ...seenSet(ctx, e, rows[0]), done: rowDone(rows[0]), sets: seenSets(ctx, e, rows) }, ...yesIf(rows.some(r => rowDone(r))) })
const exerciseBack = (ctx, e) => ({ op: 'exercise_remove', eid: e.eid, base: { exercise: e.id, done: doneRows(e), sets: seenSets(ctx, e) }, ...yesIf(doneRows(e)) })
const addedBack = (ctx, e, had) => e.sets.filter((s, i) => !had.has(s.sid) && setSpanAt(e.sets, i)[0] === i).map(s => setBack(ctx, e, rowsOfSet(e, s.sid)))

/**
 * Applies one batch to the workout in progress. `S` is a copy the caller owns; S.active is changed
 * in place. Pure otherwise: starting, finishing, discarding and the rest timer are returned in
 * `effects` for the phone to do with the functions behind its own buttons.
 *
 * batch: { id, ops, sessionId, exp }. ctx: `focus` ([{ eid, sid }], what has the keyboard), `unit`
 * ('kg' | 'lb', of the weights in ops and base; the profile's when absent), `speedUnit`, `now`,
 * `timer` (null when no rest runs, leave it out when that is not known).
 *
 * → { status: 'applied' | 'partial' | 'rejected' | 'expired', parts, inverse, sessionId, effects }
 * A part: { i, op, eid?, sid?, exercise?, status: 'applied' | 'skipped', reason?, changes?, media_lost? }.
 * `inverse`: operations that take the applied parts back, for a batch of their own.
 */
export function applySessionBatch(S, batch, { focus = [], unit, speedUnit, now = Date.now(), timer } = {}) {
  const ops = list(batch?.ops)
  const A = S?.active || null
  const effects = { timer: [] }
  const refuse = (reason, extra = {}, status = 'rejected') => ({
    status, inverse: [], effects, sessionId: A && !A.editingWorkoutId ? A.id : null,
    parts: ops.map((op, i) => ({ i, op: op?.op ?? null, ...(op?.eid != null ? { eid: op.eid } : {}), ...(op?.sid != null ? { sid: op.sid } : {}), status: 'skipped', reason, ...extra })),
  })
  if (batch?.exp && now > batch.exp) return refuse('expired', {}, 'expired')
  if (!ops.length) return refuse('invalid')
  if (ops.some(o => o?.op === 'start')) {
    const op = ops[0]
    if (ops.length > 1) return refuse('invalid', { problem: 'start goes alone' })
    // Whatever is open there stays: a running workout is never replaced, nor the editor of a past one.
    if (A) return refuse(A.editingWorkoutId ? 'editing' : 'session_active', { problem: A.editingWorkoutId ? 'a past workout is open for editing on the phone' : 'a workout is already in progress on the phone' })
    if (isObj(op.session)) {
      if (!Array.isArray(op.session.entries) || !op.session.id) return refuse('invalid')
      if (op.session.unit && op.session.unit !== (S.unit === 'lb' ? 'lb' : 'kg')) return refuse('unit_changed', { problem: 'the profile changed between kg and lb since this workout was discarded' })
      if (list(S.workouts).some(w => w?.id === op.session.id)) return refuse('session_finished', { problem: 'this workout is saved already' })
      // A rest that ran when the snapshot was taken is over, and is no part of the workout; nor is what the app knew.
      // Where a set or an exercise had photos or a video the snapshot says only that: they are gone.
      const { timer: _timer, knows: _knows, ...rest } = op.session
      const bare = o => { if (o?.media !== true) return o; const { media: _media, ...x } = o; return x }
      const session = { ...rest, entries: rest.entries.map(e => (Array.isArray(e?.sets) ? { ...bare(e), sets: e.sets.map(bare) } : bare(e))) }
      effects.restore = session
      return { status: 'applied', parts: [{ i: 0, op: 'start', status: 'applied', changes: [{ op: 'start', what: 'workout', before: null, after: 'back in progress' }] }], inverse: [{ op: 'discard', base: { done: setsDoneActive(op.session) } }], effects, sessionId: op.session.id }
    }
    const ids = [].concat(op.routineIds ?? []).filter(id => id != null)
    const gone = ids.filter(id => !list(S.routines).some(r => r?.id === id))
    if (gone.length) return refuse('not_found', { problem: `no routine with the id ${JSON.stringify(gone[0])}` })
    const shelved = list(S.routines).find(r => ids.includes(r?.id) && isArchived(r))
    if (shelved) return refuse('archived-routine', { problem: `"${shelved.name}" is in the archive, so it cannot be started`, hint: 'bring it back first: archive_routine with archived: false' })
    effects.start = { routineIds: ids }
    return { status: 'applied', parts: [{ i: 0, op: 'start', status: 'applied', changes: [{ op: 'start', what: 'workout', before: null, after: list(S.routines).filter(r => ids.includes(r.id)).map(r => r.name).join(' + ') || null }] }], inverse: [{ op: 'discard', base: { done: 0 } }], effects, sessionId: batch.id ?? null }
  }
  if (!A) return refuse('no_session', { problem: 'no workout is in progress on the phone' })
  if (A.editingWorkoutId) return refuse('editing', { problem: 'a past workout is open for editing on the phone' })
  if (batch.sessionId != null && batch.sessionId !== A.id) return refuse('another_session', { problem: 'that workout is over; another one is in progress' })
  if (ops.length > 1 && ops.some(o => o?.op === 'finish' || o?.op === 'discard')) return refuse('invalid', { problem: 'finish and discard go alone' })

  ensureIds(A, { derived: true })
  const ctx = { S, A, focus: [].concat(focus || []), now, effects, timer, unit: unit || batch.unit || S.unit, speedUnit: speedUnit || batch.speedUnit }
  // The exercises as the batch found them, where an operation says which sets its author saw (setsMoved).
  ctx.first = ops.some(o => Array.isArray(o?.base?.sets) || o?.base?.left !== undefined || o?.base?.gym !== undefined) ? { ...A, entries: clone(A.entries) } : null
  const inverse = []
  const parts = ops.map((given, i) => {
    const op = isObj(given) ? withFilledIn(ctx, given) : given
    const name = op?.op
    const run = isObj(op) && Object.hasOwn(RUN, name) ? RUN[name] : null
    const entry = op?.eid != null ? findEntry(A, op.eid) : null
    const head = { i, op: name ?? null, ...(op?.eid != null ? { eid: op.eid } : {}), ...(op?.sid != null ? { sid: op.sid } : {}), ...(entry ? { exercise: entry.id } : {}) }
    if (!run) return { ...head, status: 'skipped', reason: 'invalid', problem: 'unknown operation' }
    // Named before it may be taken out: which set of the exercise this was, for the notice.
    const n = entry && op.sid != null ? setNo(entry, op.sid) : null
    if (n) Object.assign(head, n)
    // Judged by how the batch found it: its own operations before this one are part of the way back.
    const media = mediaIn(entry)
    const left = op.base?.left !== undefined ? leftOf(ctx.first, op) : null
    const r = (left && left !== op.base.left) || (name === 'discard' && isObj(op.base) && weightsMoved(ctx, op.base)) ? skip(KEPT) : run(ctx, op)
    if (r.skipped) { const { skipped, ...why } = r; return { ...head, status: 'skipped', ...why, reason: skipped } }
    inverse.unshift(...(r.inverse || []))
    const after = (r.eid || op.eid) != null ? findEntry(A, r.eid || op.eid) : null
    return { ...head, ...(r.eid ? { eid: r.eid } : {}), ...(after || r.exercise ? { exercise: r.exercise || after.id } : {}), status: 'applied', changes: r.changes, ...(media.some(id => !mediaIn(findEntry(A, op.eid)).includes(id)) ? { media_lost: true } : {}) }
  })
  for (const o of inverse) {
    const left = leftOf(A, o)
    if (left !== null) o.base.left = left
    if (o.eid != null && isObj(o.base) && gymOf(A) != null) o.base.gym = gymOf(A)
  }
  const ok = parts.filter(p => p.status === 'applied').length
  return { status: ok === parts.length ? 'applied' : ok ? 'partial' : 'rejected', parts, inverse, effects, sessionId: A.id }
}

// "set 3" or "warm-up 1" of its exercise, the number the row shows.
function setNo(entry, sid) {
  const i = list(entry.sets).findIndex(s => s?.sid === sid)
  if (i < 0) return null
  const [start] = setSpanAt(entry.sets, i), warm = isWarmupRow(entry.sets[i])
  let n = 0
  for (let j = 0; j <= start; j++) if (setSpanAt(entry.sets, j)[0] === j && isWarmupRow(entry.sets[j]) === warm) n++
  return { set: n, ...(warm ? { warmup: true } : {}) }
}

/** A copy of `S` whose running workout may be changed, sharing the rest. */
export const withOwnActive = S => ({ ...S, active: clone(S?.active ?? null) })
