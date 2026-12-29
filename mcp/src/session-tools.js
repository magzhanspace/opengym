/* The workout in progress. It lives on the phone, not in the profile's document, so none of this is
   a save: a change is queued on the server (api/active-session.js) and the phone applies it, set by
   set, and says what became of it. What the user did or is typing wins over what an assistant asked.
   "Applied" is only ever said after the phone said so.

   The rules of applying are frontend/src/lib/session-ops.js, the same code the phone runs: it is
   run here on a copy first, so a mistake is answered at once and dry_run shows what would happen. */
import { z } from 'zod'
import { entryView, withCustomsIndexed } from './tools.js'
import { userToday } from './clock.js'
import { getState, currentProfile } from './state.js'
import { apiConfig, apiFetch, profilePaths } from './api-client.js'
import { budget, checkOwner, writeProfile, idemOf, problemsAnswer, needConfirm, fail } from './write-core.js'
import { missingOf, scopeError, scopeAnswer } from './access.js'
import { sessionOps, OPS_TEXT } from './op-schema.js'
import { routineChanges, routineView } from './routine-tools.js'
import { friendlyDuration, setLabel } from './labels.js'
import { openNotes } from './wellbeing.js'
import { applySessionBatch, HAS_MEDIA, rowsOfSet, rowsOverCount, seenMedia, seenSet, seenSets, workSetCount } from '../../frontend/src/lib/session-ops.js'
import { readSet } from '../../frontend/src/lib/entry-ops.js'
import { isSideSet } from '../../frontend/src/lib/workout-model.js'
import { basesInUnit, givenWeight } from '../../frontend/src/lib/units.js'
import { resolveExercise } from '../../frontend/src/lib/log-workout.js'
import { findEntry, findSet } from '../../frontend/src/lib/session-ids.js'
import { ownExerciseRest } from '../../frontend/src/lib/supersetFlow.js'
import { effectiveRoutineIds, doneUnits, setsDoneActive, setUnitsTotal } from '../../frontend/src/lib/history.js'
import { activeRoutines, isArchived } from '../../frontend/src/lib/routine-archive.js'
import { sessionOpsToRoutines } from '../../frontend/src/lib/routine-from-session.js'

// The phone holds a request open while the app is on screen, so its answer comes in a second or
// two; past this the assistant is told it is waiting, and asks again with the operation_id.
const ACK_WAIT_MS = 10000

/* ---------- reading ---------- */

// The rest on the phone: null when none runs, one that ran out since the phone last spoke (it may be
// locked), and from an app that does not tell.
function restView(tm) {
  if (!tm) return null
  const left = tm.running ? Math.ceil((tm.ends_at - Date.now()) / 1000) : tm.remaining_sec
  if (!(left > 0)) return null
  return { eid: tm.eid ?? null, running: !!tm.running, ...(tm.running ? { ends_at: new Date(tm.ends_at).toISOString() } : {}), remaining_sec: left, total_sec: tm.total_sec ?? null }
}
/** How much of the session is done, counted as the phone counts it: each side of a set per side. */
export function sessionCounts(session) {
  const sets_done = setsDoneActive(session)
  return { sets_done, sets_left: setUnitsTotal(session.entries) - sets_done }
}

/** The session as get_active_session tells it: get_workout's shape, with where the user is in it. */
export function sessionView(session, S) {
  // An app from before the load types switches kg and lb and leaves the bar or machine behind.
  if (session.unit === (S.unit || 'kg')) session = basesInUnit({ unit: S.unit, unitSet: S.unitSet, exUnit: S.exUnit, active: session }).active
  const entries = withCustomsIndexed(S, () => (session.entries || []).map(e => {
    const v = entryView(e, S)
    // Only that there are photos or a video: the phone does not send them, nor what they are called.
    const media = o => (seenMedia(o) ? { media: true } : {})
    return { ...v, ...media(e), sets: v.sets.map((s, i) => ({ ...s, ...media(e.sets[i]) })), sets_done: setsDoneActive({ entries: [e] }), ...(ownExerciseRest(e.target) != null ? { rest_sec: ownExerciseRest(e.target) } : {}) }
  }))
  const cur = session.entries?.[session.cur]
  return {
    name: session.name || null, date: session.d || null,
    started_at: session.start ? new Date(session.start).toISOString() : null,
    running_for: session.start ? friendlyDuration(Math.max(0, Date.now() - session.start)) : null,
    routine_ids: session.routineIds || [], unit: S.unit || 'kg',
    current_eid: cur?.eid || null,
    timer: restView(session.timer),
    exercises: entries,
  }
}

// A token that sees only the workout in progress has no document to read names and units from.
const doc = session => ({ unit: session?.unit || 'kg', routines: [], customEx: [], workouts: [], ...(getState() || {}) })
const ONSCREEN = {
  none: 'No workout is in progress.',
  stale: 'The phone is not connected right now. This is the last it said, and it may be out of date: a workout may be going on there.',
  unknown: 'No phone has reported here yet: the app may be an older version, or offline. A workout may be going on there, this cannot be seen from here.',
}

async function live(env, fetchImpl) {
  const cfg = apiConfig(env), opts = fetchImpl ? { fetchImpl } : {}, path = profilePaths(cfg).live
  const get = async p => {
    try { return await apiFetch(cfg, p, opts) } catch (e) {
      if (e.status === 404 && !e.serverCode) throw fail('EUNSUPPORTED', 'this openGym server does not know the workout in progress yet: update the server and the app')
      throw e
    }
  }
  return { cfg, opts, path, get, now: async () => (await get(path)).body || {} }
}

const viewOfLive = l => ({
  state: l.state || (l.session ? 'active' : 'none'),
  session_revision: l.srev ?? null,
  session_id: l.sessionId || null,
  ...(l.session ? { workout: sessionView(l.session, doc(l.session)) } : {}),
  phone: { online: !!l.device?.online, last_seen: l.device?.seen_at ? new Date(l.device.seen_at).toISOString() : null },
  ...(l.at ? { as_of: new Date(l.at).toISOString() } : {}),
  waiting: (l.pending || []).map(b => ({ operation_id: b.id, status: b.status, summary: b.summary, expires: b.exp ? new Date(b.exp).toISOString() : null })),
  ...(ONSCREEN[l.state] ? { message: ONSCREEN[l.state] } : {}),
})

export const getActiveSession = {
  name: 'get_active_session',
  description: [
    'See the workout the user is doing right now, as it is on their phone: every exercise with its eid, every set with its sid and whether it is done (`sets_done` counts each side of a per-side set, as the phone does), the current exercise, what each weight counts (`load_type`: total, per_side with `base_weight`, per_hand, bodyweight_plus, assisted, unknown), the rest running on the screen (`timer`, null when none runs or the app does not tell), and `session_revision`.',
    'Call it before update_active_session, and again when the user has gone on training since.',
    '`state`: "active" (this is on the phone now), "none" (the phone says no workout is going on), "stale" (the phone is not connected; the last it said, from `as_of`), "unknown" (no phone ever reported). With "stale" and "unknown" do not say there is no workout: say it cannot be seen, and ask.',
    '`wellbeing_notes` are the user\'s open notes on pain and how they feel; null means this connection may not see them.',
    'With operation_id it tells what became of a change sent earlier. Example, for that: {operation_id: "b_x1Yz"}. Without parameters it reads the workout. Weights are in the profile\'s unit.',
  ].join(' '),
  schema: { operation_id: z.string().min(1).max(80).optional().describe('From update_active_session, start_session, finish_session or discard_session.') },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    const l = await live(env, fetchImpl)
    if (p.operation_id) return resultView(p.operation_id, (await result(l, p.operation_id, 0)) || {})
    return { ...viewOfLive(await l.now()), ...openNotes(getState()) }
  },
}

/* ---------- sending ---------- */

// What an operation is about, as it is in `session`: weights in the profile's unit, as the operations are.
function baseOf(session, o, S) {
  const e = findEntry(session, o.eid)
  if (!e) return o
  const row = findSet(e, o.sid)
  if (row) {
    // Of a set done side by side the phone asks about the side named, or whether any was done.
    const base = seenSet({ S }, e, row), rows = rowsOfSet(e, o.sid)
    // The whole set goes, whichever side is named, and both rows of a hold per side.
    if (o.op === 'set_remove') return { ...o, base: { ...base, done: doneUnits(row) > 0, sets: seenSets({ S }, e, rows) } }
    return { ...o, base: { ...base, done: base[o.side] ? base[o.side].done : doneUnits(row) > 0, ...((o.type || o.op === 'set_move') && rows.length > 1 ? { sets: seenSets({ S }, e, rows) } : {}) } }
  }
  switch (o.op) {
    // The sets go with the exercise, so a number the user put in one of them meanwhile counts too. All
    // of them, warm-ups and done ones as well: one that is missing here reads as added since.
    case 'exercise_replace': case 'exercise_remove':
      return { ...o, base: { exercise: e.id, media: seenMedia(e), done: (e.sets || []).filter(s => doneUnits(s) > 0).length, sets: seenSets({ S }, e, e.sets || []) } }
    case 'exercise_update': return { ...o, base: { note: e.note || null } }
    case 'set_add': return { ...o, base: { count: workSetCount(e) } }
    case 'set_count': {
      const gone = o.count >= 1 ? rowsOverCount(e, o.count) : []
      return { ...o, base: { count: workSetCount(e), ...(gone.length ? { sets: seenSets({ S }, e, gone) } : {}) } }
    }
    case 'rest_set': return { ...o, base: { seconds: ownExerciseRest(e.target) } }
    default: return o
  }
}
/* An app from before an operation could set the metres does not say it knows them. It would leave the field out
   without a word, and it compares a set by `meters`, so its `base` carries that name as well. */
const knows = (session, field) => Array.isArray(session.knows) && session.knows.includes(field)
const withOldName = b => ({ ...b, ...('metres' in b ? { meters: b.metres } : {}), ...(b.sets ? { sets: b.sets.map(withOldName) } : {}) })
const withNewName = parts => JSON.parse(JSON.stringify(parts || []).replaceAll('"meters":', '"metres":'))
const tooOld = (session, ops) => (knows(session, 'metres') ? [] : ops.flatMap((o, i) => [
  ...(o.metres !== undefined ? [`operations[${i}].metres`] : []), ...(o.sets || []).flatMap((s, j) => (s.metres !== undefined ? [`operations[${i}].sets[${j}].metres`] : [])),
]).map(field => ({
  code: 'app-too-old', field, problem: 'the openGym app on the phone is an older version that cannot take metres from here; nothing was sent',
  hint: 'Tell the user: update the app, or type the metres in on the phone. Changes without metres can be sent in a call of their own.',
})))
/** Each operation with `base`: what this side saw. The phone keeps the user's value where it differs.
    An operation after another of the same call is about what that one leaves, not a value the user changed. */
export function withBase(session, ops, S) {
  const copy = { ...S, active: structuredClone(session) }
  return withCustomsIndexed(S, () => ops.map(o => {
    const op = baseOf(copy.active, o, S)
    applySessionBatch(copy, { id: 'base', ops: [op], sessionId: session.id })
    return knows(session, 'metres') || !op.base ? op : { ...op, base: withOldName(op.base) }
  }))
}

const result = async (l, id, wait) => (await l.get(`${l.path}/ops?id=${encodeURIComponent(id)}&wait_ms=${wait}`)).body

const PHONE = {
  queued: 'Sent, but the phone has not answered yet: it applies this when openGym is open and connected. Do not send it again and do not tell the user it is done. Ask get_active_session with this operation_id.',
  delivered: 'The phone has it but has not applied it yet: a change of the exercises waits while a sheet is open there or a circuit is running. Do not send it again and do not tell the user it is done. Ask get_active_session with this operation_id.',
  applied: 'The phone applied it.',
  partial: 'The phone applied a part. What it left alone, and why, is in `left_alone`: kept_user_value means the user did or typed that set themselves, and that stays; has_media that there are photos or a video on it.',
  rejected: 'The phone did not apply it; nothing changed. The reason is in `left_alone`.',
  expired: 'The phone never took it, and it is no longer waiting. Nothing changed.',
}
function resultView(id, answer) {
  const r = { ...answer, parts: withNewName(answer.parts) }
  const status = r.status || 'queued'
  return {
    saved: status === 'applied' || status === 'partial', status, applied_on_phone: status === 'applied' || status === 'partial',
    operation_id: id, message: PHONE[status] || null, ...(skippedOf(r.parts).length ? { left_alone: skippedOf(r.parts) } : {}), ...mediaGone(r.parts),
  }
}
// Photos and videos went with a set or an exercise: said, since no undo has them.
const mediaGone = parts => ((parts || []).some(p => p.media_lost) ? { media_lost: true, warning: 'The photos or the video on it go with it for good: an undo brings back the sets without them. Tell the user.' } : {})

/** Queues `ops` and waits a moment for the phone. → the answer, without what changed. */
async function send(l, { tool, params, ops, seen, summary, needsSession = true }) {
  const spend = budget(l.cfg, { live: true })
  await checkOwner(l.cfg, l.opts)
  const idem = idemOf(tool, params)
  const r = await apiFetch(l.cfg, l.path + '/ops', { ...l.opts, method: 'POST', body: {
    ops, summary,
    ...(params.expected_revision != null ? { expectedRevision: params.expected_revision } : {}),
    ...(needsSession && seen.sessionId ? { sessionId: seen.sessionId } : {}),
    ...(idem ? { idem } : {}),
  } })
  if (r.status === 409) return { answer: refusedView(r.body || {}, params) }
  spend.take()
  const id = r.body.id
  console.error(`[opengym-mcp] ${tool} queued ${id}`)
  let res = r.body
  try { res = await result(l, id, r.body.replayed ? 0 : ACK_WAIT_MS) } catch { /* still queued, then: the id says how to ask */ }
  return { parts: withNewName(res?.parts), view: { ...resultView(id, res || {}), ...(r.body.replayed ? { replayed: true } : {}) } }
}

function refusedView(b, params) {
  const at = { state: b.state || null, session_revision: b.srev ?? null, ...(b.session ? { workout: sessionView(b.session, doc(b.session)) } : {}) }
  if (b.code === 'session-active') return { saved: false, code: 'SESSION_ACTIVE', ...at, message: 'A workout is already going on, and it is not replaced. Ask the user: finish it, discard it, or change it with update_active_session.' }
  if (b.code === 'no-session') return { saved: false, code: 'NO_ACTIVE_SESSION', ...at, message: ONSCREEN[b.state] || ONSCREEN.none }
  return {
    saved: false, conflict: true, code: 'CONFLICT', expected_revision: params.expected_revision ?? null, revision: b.srev ?? null, current: at.workout || null,
    hint: 'Nothing was sent: the workout on the phone moved on since you read it. Look at `current`, and ask again only if the change still makes sense.', message: 'The workout on the phone moved on since you read it. Nothing was sent.',
  }
}

const noSession = l => ({ saved: false, code: 'NO_ACTIVE_SESSION', state: l.state || 'none', message: ONSCREEN[l.state] || ONSCREEN.none })
const staleNote = l => (l.state === 'stale' ? { phone_offline: true, note: ONSCREEN.stale } : {})

/* ---------- what changed, said by comparing two snapshots ---------- */

// One set in words. A set per side says both sides: its label is about what is done, and shows a side
// that still waits as a dash when the other one is ticked.
function toldSet(e, row, v) {
  const kind = v.type ? ' (warm-up)' : '', ticked = x => (x.done ? ', done' : '')
  if (!isSideSet(row)) return v.label + kind + (v.rir != null ? ` RIR ${v.rir}` : '') + (v.rpe != null ? ` RPE ${v.rpe}` : '') + ticked(v)
  const side = sd => { const { done: _done, ...x } = row.sides[sd]; return `${sd} ${setLabel(e.id, x, { ...(e.target || {}), id: e.id })}${ticked(row.sides[sd])}` }
  return `${side('L')} · ${side('R')}${kind}`
}
export function sessionChanges(before, after, S) {
  const a = sessionView(before, S), b = sessionView(after, S), out = []
  const old = new Map(a.exercises.map(e => [e.eid, e]))
  for (const e of b.exercises) {
    const was = old.get(e.eid)
    old.delete(e.eid)
    if (!was) { out.push({ what: e.name, eid: e.eid, before: null, after: e.sets.map(s => s.label) }); continue }
    if (was.id !== e.id) { out.push({ what: 'exercise', eid: e.eid, before: was.name, after: e.name }) }
    if ((was.rest_sec ?? null) !== (e.rest_sec ?? null)) out.push({ what: `${e.name}: rest`, eid: e.eid, before: was.rest_sec ?? null, after: e.rest_sec ?? null })
    if ((was.note || '') !== (e.note || '')) out.push({ what: `${e.name}: note`, eid: e.eid, before: was.note || null, after: e.note || null })
    const sets = new Map(was.sets.map(s => [s.sid, s]))
    e.sets.forEach((s, i) => {
      const w = sets.get(s.sid)
      sets.delete(s.sid)
      // Compared by the values themselves: the words leave things out.
      const at = (session, x) => { const entry = findEntry(session, e.eid), r = x && findSet(entry, x.sid); return r ? { told: toldSet(entry, r, x), values: JSON.stringify(readSet(S, entry, r)) } : null }
      const x = at(before, w), y = at(after, s)
      if (x?.values !== y.values || x?.told !== y.told) out.push({ what: `${e.name}: set ${i + 1}`, eid: e.eid, sid: s.sid, before: x?.told ?? null, after: y.told })
    })
    const both = (v, other) => v.sets.filter(s => other.sets.some(x => x.sid === s.sid))
    const from = both(was, e), to = both(e, was)
    if (from.some((s, i) => s.sid !== to[i].sid)) out.push({ what: `${e.name}: order of the sets`, eid: e.eid, before: from.map(s => s.label), after: to.map(s => s.label) })
    for (const s of sets.values()) out.push({ what: `${e.name}: set removed`, eid: e.eid, sid: s.sid, before: s.label, after: null })
  }
  for (const e of old.values()) out.push({ what: e.name, eid: e.eid, before: e.sets.map(s => s.label), after: null })
  const order = v => v.exercises.map(e => e.eid)
  if ([...order(a)].sort().join() === [...order(b)].sort().join() && order(a).join() !== order(b).join()) out.push({ what: 'order', before: a.exercises.map(e => e.name), after: b.exercises.map(e => e.name) })
  return out
}

// Reasons that are about the user's own doing, not about a wrong call: those are told, not fixed.
const THEIRS = new Set(['kept_user_value', 'set_done', HAS_MEDIA, 'no_timer'])
/** The batch run on a copy, by the rules the phone runs: { changed, parts, problems? }. */
function tryOut(session, ops, S) {
  const copy = { ...S, active: structuredClone(session) }
  const r = withCustomsIndexed(S, () => applySessionBatch(copy, { id: 'try', ops, sessionId: session.id }))
  const parts = r.parts || []
  const problems = parts.filter(p => p.status === 'skipped' && !THEIRS.has(p.reason))
    .map(p => ({ code: p.reason, field: `operations[${p.i}]`, problem: p.problem || p.reason, ...(p.hint ? { hint: p.hint } : {}), ...(p.candidates ? { candidates: p.candidates } : {}) }))
  const timer = parts.filter(p => p.op === 'timer' && p.status === 'applied').flatMap(p => p.changes || []).map(({ what, before, after }) => ({ what, before, after }))
  return { changed: [...sessionChanges(session, copy.active, S), ...timer], parts, ...(problems.length ? { problems } : {}) }
}
const skippedOf = parts => (parts || []).filter(p => p.status === 'skipped')
const changesOf = parts => (parts || []).filter(p => p.status === 'applied').flatMap(p => (p.changes || []).map(({ op: _op, ...c }) => c))

/* ---------- the tools ---------- */

const liveFields = {
  dry_run: z.boolean().optional().describe('Show what would change without sending anything.'),
  expected_revision: z.number().int().min(0).optional().describe('`session_revision` from get_active_session. If the workout moved on since, nothing is sent and you get what it is now.'),
  idempotency_key: z.string().min(8).max(100).optional().describe('Any unique text for this one change: repeating the call does not repeat it.'),
}

export const updateActiveSession = {
  name: 'update_active_session',
  description: [
    'Change the workout the user is doing right now, on their phone, without a restart: "make the third set 50", "swap the next exercise for cables", "two minutes rest here", "one more set".',
    'Call get_active_session first and pass its eid, sid and session_revision (as expected_revision).',
    'Example, "make the third set 50": {operations: [{op: "set_update", eid: "e_k2", sid: "s_9d", weight: 50}], expected_revision: 12}.',
    OPS_TEXT,
    'Only here: rest_set {eid, seconds} the rest after each set of an exercise (0 for none, null for the default); set_count {eid, count} how many working sets it has; timer {action: "start"|"stop"|"skip"|"pause"|"resume"|"add", seconds?} the rest running on the screen.',
    'Sets already done stay as they are (left_alone says set_done) unless you pass allow_done: true on that operation, and only when the user asked for exactly that. What the user did or typed in the meantime wins: those parts come back as kept_user_value; an exercise with such a set is not swapped or removed.',
    'A set or an exercise with `media: true` has photos or a video on the phone, which an undo does not bring back: taking it out or swapping it needs allow_done: true too (left_alone says has_media). Tell the user first.',
    'set_update with done: true ticks the set off but does not start the rest: add timer {action: "start"} if the user wants it.',
    'It changes this workout only. save_to_routine: true also changes the routine it came from, with what the phone applied, a separate save with its own answer in `routine`; only when the user says "from now on" or "in the template too".',
    'Say it is done only when applied_on_phone is true. "queued" means the phone has not answered, "delivered" that it waits there: swapping, adding, removing or moving exercises can wait while a sheet is open on the phone or a circuit is running. Check with get_active_session {operation_id}, do not send it again.',
  ].join(' '),
  schema: {
    operations: sessionOps,
    unit: z.enum(['kg', 'lb']).optional().describe('The unit weights are given in; the profile\'s without it.'),
    save_to_routine: z.boolean().optional().describe('Also change the routine for next time. false without it. Needs Plans at "Change directly".'),
    routine_revision: z.number().int().min(0).optional().describe('With save_to_routine: the `revision` from get_routine the routine\'s change must land on.'),
    ...liveFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    const l = await live(env, fetchImpl)
    const seen = await l.now()
    if (!seen.session) return noSession(seen)
    if (p.expected_revision != null && p.expected_revision !== seen.srev) return refusedView(seen, p)
    const old = tooOld(seen.session, p.operations)
    if (old.length) return problemsAnswer(old)
    const S = doc(seen.session)
    const ops = withBase(seen.session, p.unit && p.unit !== (S.unit || 'kg') ? withCustomsIndexed(S, () => inProfileUnit(S, seen.session, p.operations, p.unit)) : p.operations, S)
    const tried = tryOut(seen.session, ops, S)
    if (tried.problems) return problemsAnswer(tried.problems)
    const what = tried.changed.length === 1 ? tried.changed[0].what : `${tried.changed.length} changes`
    // The template takes what was done to the workout, not what was left alone in it.
    const routine = parts => saveToRoutine(p, seen.session, ops.filter((_, i) => parts.some(x => x.i === i && x.status === 'applied')), { env, fetchImpl })
    if (p.dry_run) {
      return {
        saved: false, dry_run: true, changed: tried.changed, ...(skippedOf(tried.parts).length ? { left_alone: skippedOf(tried.parts) } : {}), ...mediaGone(tried.parts), session_revision: seen.srev, ...staleNote(seen),
        ...(p.save_to_routine ? { routine: await routine(tried.parts) } : {}),
      }
    }
    if (!tried.changed.length) {
      const left = skippedOf(tried.parts)
      return { saved: false, unchanged: true, message: left.some(x => x.reason === HAS_MEDIA) ? 'Nothing was sent: there are photos or a video on it, and an undo would not bring them back. Tell the user, and pass allow_done: true on the operation only if they still want it.' : left.length ? 'Nothing was sent: these sets are already done. Pass allow_done: true on the operation only if the user asked to change a done set.' : 'Nothing to change: it is already so.', ...(left.length ? { left_alone: left } : {}), session_revision: seen.srev }
    }
    const sent = await send(l, { tool: 'update_active_session', params: p, ops, seen, summary: `Workout in progress: ${what}` })
    if (sent.answer) return sent.answer
    // `changed` is only what the phone says it did; until then it is what was asked for.
    const { status } = sent.view, lost = status === 'rejected' || status === 'expired'
    const list = status === 'applied' ? { changed: tried.changed } : status === 'partial' ? { changed: changesOf(sent.parts) } : { changed: [], ...(lost ? {} : { asked: tried.changed }) }
    const out = { ...sent.view, ...(lost || status === 'partial' ? {} : mediaGone(tried.parts)), ...list, session_revision: seen.srev, ...staleNote(seen) }
    if (!p.save_to_routine) return out
    if (lost) return { ...out, routine: { saved: false, message: 'The routine was left alone, because the phone did not take the change.' } }
    if (status !== 'applied' && status !== 'partial') return { ...out, routine: { saved: false, message: 'The routine was left alone: it takes only what the phone applied, and the phone has not answered yet. Once get_active_session says this change was applied, make it in the routine with update_routine.' } }
    return { ...out, routine: await routine(sent.parts.length ? sent.parts : status === 'applied' ? tried.parts : []) }
  },
}

// The weights of `ops` as the profile stores them: exactly for an exercise pinned to `unit`, which after
// a swap earlier in the same call is the new one.
const inProfileUnit = (S, session, ops, unit) => {
  const ids = new Map((session.entries || []).map(e => [e.eid, e.id]))
  return ops.map(o => {
    const named = o.exercise == null ? null : resolveExercise(S, o.exercise).id
    if (o.op === 'exercise_replace' && named) ids.set(o.eid, named)
    return opInProfileUnit(o, w => givenWeight(S, o.op === 'exercise_add' ? named : ids.get(o.eid), w, unit))
  })
}
const opInProfileUnit = (o, conv) => {
  return { ...o, ...(o.weight !== undefined ? { weight: conv(o.weight) } : {}), ...(o.sets ? { sets: o.sets.map(s => ({ ...s, ...(s.weight !== undefined ? { weight: conv(s.weight) } : {}) })) } : {}) }
}

// The template's part of save_to_routine: its own save, permission and revision. It never undoes the
// phone's part and never hides behind it, so its answer, a refusal as well, stands on its own.
async function saveToRoutine(p, session, ops, { env, fetchImpl }) {
  try {
    const missing = missingOf([['plans', 'apply']], currentProfile()?.scopes)
    if (missing.length) throw scopeError(missing, { said: 'the workout on the phone and the routine are separate: this connection may not change the routine' })
    return await writeProfile({
      tool: 'update_active_session', env, fetchImpl,
      params: { operations: p.operations, dry_run: p.dry_run, expected_revision: p.routine_revision, ...(p.idempotency_key ? { idempotency_key: p.idempotency_key + ':routine' } : {}) },
      change: S => {
        const before = structuredClone(S)
        const r = withCustomsIndexed(S, () => sessionOpsToRoutines(S, session, ops))
        if (r.problems) return r
        const changed = r.routines.flatMap(x => routineChanges(routineView(before, x.id).routine, routineView(S, x.id).routine).map(c => ({ routine: x.name, ...c })))
        return { summary: `Changed ${r.routines.map(x => `"${x.name}"`).join(', ') || 'no routine'} like the workout in progress`, changed, shown: r.skipped.length ? { left_alone: r.skipped } : {} }
      },
    })
  } catch (e) {
    return e.code === 'ESCOPE' ? { saved: false, ...scopeAnswer(e) } : { saved: false, code: e.code || 'ERROR', error: e.message }
  }
}

export const startSession = {
  name: 'start_session',
  description: [
    'Start a workout on the user\'s phone, as if they pressed Start: today\'s plan, or the routines you name. Only when they ask to start now.',
    'Example, "start legs": {routine_ids: ["r_legs"]}.',
    'openGym has to be open on the phone; an unanswered start expires after 30 minutes. A workout already going on is never replaced.',
    'If the state is "stale" or "unknown" a workout may be going on that cannot be seen from here: tell the user, the phone refuses the start if so.',
    'Say it started only when applied_on_phone is true. `wellbeing_notes` in the answer are the user\'s open notes on pain and how they feel: ask about them; null means this connection may not see them.',
  ].join(' '),
  schema: {
    routine_ids: z.array(z.string().min(1).max(80)).min(1).max(10).optional().describe('From list_routines, in order. Today\'s plan without it.'),
    dry_run: liveFields.dry_run, idempotency_key: liveFields.idempotency_key,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    const l = await live(env, fetchImpl)
    const seen = await l.now()
    if (seen.state === 'active' && seen.session && !p.idempotency_key) return refusedView({ ...seen, code: 'session-active' }, p)
    const S = getState()
    const day = !p.routine_ids && S ? userToday(S) : null
    const ids = p.routine_ids || (day ? effectiveRoutineIds(S, day.today, day.today) : [])
    if (!ids.length) return { ...day?.note, ...problemsAnswer([{ code: 'nothing_planned', field: 'routine_ids', problem: S?.routines ? 'nothing is planned today; name the routines' : 'this connection does not see the plan; name the routines, or allow Plans in Settings' }]) }
    const known = S?.routines
    const lost = known ? ids.filter(id => !known.some(r => r?.id === id)) : []
    if (lost.length) return problemsAnswer(lost.map(id => ({ code: 'unknown-routine', field: 'routine_ids', problem: `no routine with id ${JSON.stringify(id)}`, candidates: activeRoutines(S).map(r => ({ id: r.id, name: r.name })) })))
    const shelved = known ? ids.map(id => known.find(r => r.id === id)).filter(isArchived) : []
    if (shelved.length) return problemsAnswer(shelved.map(r => ({ code: 'archived-routine', field: 'routine_ids', problem: `"${r.name}" is in the archive, so it cannot be started`, hint: `ask the user, then bring it back with archive_routine {routine_id: ${JSON.stringify(r.id)}, archived: false} and start it, or start one of the candidates`, candidates: activeRoutines(S).map(x => ({ id: x.id, name: x.name })) })))
    const names = ids.map(id => known?.find(r => r.id === id)?.name || id)
    const warn = seen.state === 'stale' || seen.state === 'unknown' ? { warning: ONSCREEN[seen.state], ...day?.note } : { ...day?.note }
    if (p.dry_run) return { saved: false, dry_run: true, would_start: { routine_ids: ids, routine_names: names }, state: seen.state || null, ...warn, ...openNotes(S) }
    const sent = await send(l, { tool: 'start_session', params: { ...p, routine_ids: ids }, ops: [{ op: 'start', routineIds: ids }], seen, needsSession: false, summary: `Start ${names.join(' + ')}` })
    return sent.answer || { ...sent.view, routine_ids: ids, routine_names: names, ...warn, ...openNotes(S) }
  },
}

const ending = (name, op, { description, ask, summary }) => ({
  name, description,
  schema: { confirm: z.literal(true).describe(ask), ...(op === 'finish' ? { allow_empty: z.boolean().optional().describe('Save it although no set is done.') } : {}), ...liveFields },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (p.confirm !== true) return needConfirm(op === 'finish' ? 'finishing the workout' : 'discarding the workout')
    const l = await live(env, fetchImpl)
    const seen = await l.now()
    if (!seen.session) return p.idempotency_key && seen.sessionId === null ? { ...noSession(seen), hint: 'If this repeats an earlier call, ask get_active_session with its operation_id.' } : noSession(seen)
    if (p.expected_revision != null && p.expected_revision !== seen.srev) return refusedView(seen, p)
    const v = sessionView(seen.session, doc(seen.session)), counts = sessionCounts(seen.session)
    const op1 = { op, ...(op === 'finish' && p.allow_empty ? { allow_empty: true } : {}), ...(op === 'discard' ? { base: { done: counts.sets_done } } : {}) }
    const about = { workout: { name: v.name, started_at: v.started_at, ...counts } }
    if (op === 'finish' && !about.workout.sets_done && !p.allow_empty) return problemsAnswer([{ code: 'nothing_logged', field: 'allow_empty', problem: 'no set is done yet', hint: 'ask the user: allow_empty: true saves it anyway, discard_session throws it away' }])
    if (p.dry_run) return { saved: false, dry_run: true, [op === 'finish' ? 'would_finish' : 'would_discard']: about.workout, session_revision: seen.srev, ...staleNote(seen) }
    const sent = await send(l, { tool: name, params: p, ops: [op1], seen, summary: `${summary} ${v.name || 'the workout'}` })
    return sent.answer || { ...sent.view, ...about, ...staleNote(seen) }
  },
})

export const finishSession = ending('finish_session', 'finish', {
  description: 'Finish the workout in progress and save it to the history, as the Finish button on the phone does: records and the next weights follow. Only when the user explicitly says they are done and asks to finish it: tell them how many sets are still open (dry_run shows it), then pass confirm: true. Example: {confirm: true, expected_revision: 12}. It is in the history once applied_on_phone is true. It cannot be undone: undo_last_change does not reopen a finished workout, only its record can be corrected (update_workout).',
  ask: 'The user asked to finish this workout now.', summary: 'Finish',
})
export const discardSession = ending('discard_session', 'discard', {
  description: 'Throw away the workout in progress without saving it to the history, the sets already done as well. Only when the user explicitly asked to discard it: say how many done sets go (dry_run shows it), then pass confirm: true. Example: {confirm: true, expected_revision: 12}. Never use it to start another workout. The server keeps the discarded workout in its journal: undo_last_change brings it back.',
  ask: 'The user asked to throw this workout away.', summary: 'Discard',
})

export const SESSION_TOOLS = [getActiveSession, updateActiveSession, startSession, finishSession, discardSession]
