/* The one path every write tool takes, old and new: read the document, change a copy with the same
   functions the app uses, write it back over the revision it was read at. What the tools share is
   decided here once:

     dry_run             the same answer with nothing sent (no PUT, no POST)
     expected_revision   the write lands on exactly that revision, or answers a conflict
     idempotency_key     the same call twice is one change; the server remembers the key
     verbose             the whole object next to the list of what changed

   Without expected_revision a change that met another device's push is built again on the current
   document, so a phone saving in the same second loses nothing and neither does this. */
import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { z } from 'zod'
import { localUid, invalidate, currentProfile } from './state.js'
import { apiConfig, apiFetch, profilePaths } from './api-client.js'
import { missingOf, scopeError } from './access.js'
import { STAMPED_MAPS } from '../../frontend/src/lib/sync-merge.js'
import { basesInUnit } from '../../frontend/src/lib/units.js'
import { saidOfDay } from '../../frontend/src/lib/body-log.js'
import { queueOf } from '../../frontend/src/lib/queue.js'
import { userToday } from './clock.js'

// Two writers racing the same profile resolve in a round or two; past that something keeps
// writing, and the user is better told than retried at.
const MAX_ATTEMPTS = 3
// Saves per hour, per profile (one process may serve several over HTTP): what the api allows a
// scoped token (TOKEN_WRITES_PER_HOUR). It is here as well for a paired session, which the api
// does not count. A client looping on a tool is stopped; an evening of corrections is not.
export const WRITE_LIMIT = 60
// Changes to the workout in progress are counted apart: they are many and small ("80 on the next
// one", "rest two minutes"), and none of them is a write of the profile every device pulls.
export const LIVE_LIMIT = 240
const WINDOW_MS = 60 * 60000
const savesBy = new Map()
export const _resetWriteWindow = () => { savesBy.clear() }
/** This hour's saves for `key` (a token's, or the same with `live:` before it). */
export function savesOf(key, now) {
  const list = (savesBy.get(key) || []).filter(t => now - t < WINDOW_MS)
  if (savesBy.size > 1000 && !savesBy.has(key)) savesBy.clear()
  savesBy.set(key, list)
  return list
}

export const fail = (code, message, extra) => Object.assign(new Error(message), { code }, extra)

/** The budget of this token; `.take()` when something was saved. Throws ERATE once it is used up. */
export function budget(cfg, { live = false, dryRun = false, now = Date.now() } = {}) {
  const max = live ? LIVE_LIMIT : WRITE_LIMIT
  const list = savesOf((live ? 'live:' : '') + crypto.createHash('sha256').update(cfg.token).digest('hex'), now)
  if (!dryRun && list.length >= max) {
    throw fail('ERATE', `already ${max} ${live ? 'changes to the workout in progress' : 'saves'} in the last hour, the most this takes; nothing was saved. Wait a bit, or do the rest in the app.`)
  }
  return { take: () => list.push(now) }
}

/* ---------- the parameters every write tool has ---------- */

export const writeFields = {
  dry_run: z.boolean().optional().describe('Show what would change without saving anything.'),
  expected_revision: z.number().int().min(0).optional().describe('The `revision` the user\'s decision was made on (every read tool gives it). If the profile moved since, nothing is saved and the answer is a conflict with what is there now.'),
  idempotency_key: z.string().min(8).max(100).optional().describe('Any unique text for this one change. Repeating the call with the same key does not repeat the change.'),
  verbose: z.boolean().optional().describe('Also return the whole changed object, not only the list of changes.'),
}

const NOT_THE_REQUEST = new Set(['dry_run', 'expected_revision', 'idempotency_key', 'verbose', 'confirm'])
const canonical = v => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, canonical(v[k])])) : v
/** { key, hash } of a call: the hash is of what was asked, not of how the answer is wanted. */
export function idemOf(tool, params) {
  if (!params?.idempotency_key) return null
  const asked = Object.fromEntries(Object.entries(params).filter(([k]) => !NOT_THE_REQUEST.has(k)))
  return { key: params.idempotency_key, hash: crypto.createHash('sha256').update(JSON.stringify([tool, canonical(asked)])).digest('hex') }
}
export const mismatch = () => fail('EIDEMPOTENCY', 'this idempotency_key was used for a different change; nothing was saved. Use a new key for a new change.')

/* ---------- answers ---------- */

export function conflictAnswer({ expected, revision, current, hint, message }) {
  const text = hint || 'Nothing was saved. Show the user what it is now, and ask before trying again with this revision.'
  return { saved: false, conflict: true, code: 'CONFLICT', expected_revision: expected ?? null, revision: revision ?? null, current: current ?? null, hint: text, message: message || text }
}
export const problemsAnswer = problems => ({ saved: false, problems, next: 'Nothing was saved. Settle these with the user (pick a candidate id, fix a number) and call again.' })
export const needConfirm = what => problemsAnswer([{ code: 'confirm', field: 'confirm', problem: `${what}: ask the user first, then pass confirm: true` }])

/* ---------- whose profile ---------- */

/** The token's own profile, held against the one this server reads. Throws rather than steps aside. */
export async function checkOwner(cfg, opts) {
  const paths = profilePaths(cfg)
  const me = await apiFetch(cfg, paths.me, opts)
  const uid = me.body?.user?.id
  if (typeof uid !== 'string' || !uid) throw fail('EAPI', `the openGym server did not say which profile the token belongs to (GET ${paths.me}); nothing was saved`)
  const local = localUid()
  if (local && local !== uid) {
    // The ids go to the operator on stderr, not into the model's context (state.js ambiguousUid).
    console.error(`[opengym-mcp] OPENGYM_TOKEN is for profile ${uid}, this server reads ${local}`)
    throw fail('EPROFILE', 'OPENGYM_TOKEN belongs to another profile than the one this server reads: pair again from the right profile, or set OPENGYM_UID to match (the ids are on the server\'s stderr)')
  }
  return { uid, scopes: me.body?.token?.scopes || null }
}

/** The change an idempotency key already made, as this tool answered it then, or null. */
export async function replayOf(cfg, idem, opts) {
  if (!idem) return null
  let r
  try { r = await apiFetch(cfg, `${profilePaths(cfg).changes}?idem=${encodeURIComponent(idem.key)}&limit=1`, opts) } catch (e) {
    if (e.status === 404) return null   // an older server keeps no journal
    throw e
  }
  const hit = (r.body?.changes || []).find(c => c?.idem?.key === idem.key)
  if (!hit) return null
  if (hit.idem.hash && hit.idem.hash !== idem.hash) throw mismatch()
  return replayed(hit.result, hit.id, hit.rev)
}
export const replayed = (result, id, rev) => ({
  ...(result && typeof result === 'object' ? result : { saved: true }),
  replayed: true, change_id: id ?? null, revision: rev ?? null,
  note: 'This idempotency_key was already used for this change: nothing was changed again.',
})

/** Whether the server keeps a journal, and so a copy of what a change takes out. */
async function keepsJournal(cfg, opts) {
  try { await apiFetch(cfg, `${profilePaths(cfg).changes}?limit=1`, opts) } catch (e) {
    if (e.status === 404 && !e.serverCode) return false
    throw e
  }
  return true
}
const NO_WAY_BACK = { undoable: false, warning: 'The openGym server keeps no copy of this: it cannot be undone or brought back here. Tell the user.' }
const NO_ENTRY = { undoable: false, warning: 'This was saved, but the openGym server kept no entry of it: undo_last_change would take back an earlier change, not this one.' }

/* ---------- the write ---------- */

/* Whether two documents say the same, as the server's journal reads them (api/changes.js): what the
   sync notes for itself, the stamps on a record and the order of keys are no change of the user's. A
   save of nothing would get no entry there, and the next undo would take back the change before it. */
const SYNC_NOTES = new Set(['_rev', '_wid', '_wids', '_ts', '_unstamped', '_prior', 'deleted', 'edited', 'undone'])
// `wAt`: when the weight of a routine's exercise was typed (progression.js). Since when a routine is in the
// archive and a note is settled is not compared either, only that it is.
const STAMPS = new Set(['_ts', '_f', '_u', 'wAt']), SINCE = new Set(['archivedAt', 'resolvedAt'])
// Lists and maps of records: one with nothing in it is as good as none.
const RECORDS = new Set([...STAMPED_MAPS, 'workouts', 'routines', 'customEx', 'bodyweight', 'measurements', 'gymCards', 'equipProfiles', 'week', 'dayPlan', 'exWeights', 'exNotes'])
const PLANS = new Set(['week', 'dayPlan'])
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
// What the user said, without when. The stamps go at every depth: a gym keeps one on its dumbbells. What
// was only stamps (a removed entry stays as its own) is as good as not there.
const isStampOnly = (x, was) => isMap(x) && !Object.keys(x).length && Object.keys(was).length > 0
function bare(v) {
  if (Array.isArray(v)) return v.map(bare)
  if (!isMap(v)) return v
  return Object.fromEntries(Object.entries(v).filter(([k]) => !STAMPS.has(k)).map(([k, x]) => [k, SINCE.has(k) ? !!x : bare(x), x]).filter(([, x, was]) => !isStampOnly(x, was)))
}
// A check-in saved again has every field it could have, the ones not measured as null.
const measured = ({ t, ...day }) => Object.fromEntries(Object.entries(day).filter(([, x]) => x != null && x !== '' && !(Array.isArray(x) && !x.length)))
function said(key, v, S) {
  if (!RECORDS.has(key) || !v || typeof v !== 'object') return JSON.stringify(canonical(v))
  let left = bare(v)
  if (Array.isArray(v) && key === 'bodyweight') left = left.map(day => (isMap(day) ? saidOfDay(day, userToday(S).zone) : day))
  if (Array.isArray(v) && key === 'measurements') left = left.map(day => (isMap(day) ? measured(day) : day))
  // A day with one routine is that routine, or a list of it. Not a date with a coach session: alone it has the
  // weekday's own routines beside it, in a list it is the whole day (queue.js overrideOn).
  const coach = key === 'dayPlan' ? queueOf(S)?.ids || [] : []
  if (isMap(v) && PLANS.has(key)) left = Object.fromEntries(Object.entries(left).map(([k, x]) => [k, Array.isArray(x) && x.length === 1 && !coach.includes(x[0]) ? x[0] : x]))
  return Object.keys(left).length ? JSON.stringify(canonical(left)) : undefined
}
const sameDocument = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
  .every(k => SYNC_NOTES.has(k) || JSON.stringify(a[k]) === JSON.stringify(b[k]) || said(k, a[k], a) === said(k, b[k], b))

// A batch asks each of its tools for the change it would make, and saves them together (batch-tools.js).
const collecting = new AsyncLocalStorage()
/** What the tool call `run` would write, unwritten: { write: { needs, change, current, journal, restores } },
 *  or { answer } when it answered without coming to writeProfile. */
export async function collectWrite(run) {
  const got = { write: null }
  const answer = await collecting.run(got, run)
  return got.write ? got : { answer }
}

// What a change works on has the bar or machine of every session in the profile's unit (units.js
// basesInUnit), which an older app may have left behind. That is a reading: a session the change did
// not touch is sent as the server has it, or the write would be one to the workouts too, which the
// token may not have the right to, with every one of them stamped as edited now.
function asStored(S, read, stored) {
  if (read === stored) return S
  const out = { ...S }
  if (Array.isArray(S.workouts) && Array.isArray(read.workouts)) {
    const was = new Map()
    read.workouts.forEach((w, i) => { if (w !== stored.workouts[i]) was.set(JSON.stringify(w), stored.workouts[i]) })
    if (was.size) out.workouts = S.workouts.map(w => was.get(JSON.stringify(w)) || w)
  }
  if (S.active && read.active !== stored.active && JSON.stringify(S.active) === JSON.stringify(read.active)) out.active = stored.active
  return out
}

/**
 * `change(S, { now, dryRun })` changes the copy `S` and answers one of
 *   { problems }                               nothing is saved
 *   { answer }                                 a ready answer, nothing is saved (a duplicate, say)
 *   { summary, changed, shown?, full?, dry?, lost? }
 *                                              `shown` is always in the answer, `full` with verbose,
 *                                              `dry` instead of { would_save: shown } on a dry run,
 *                                              `lost` when it turns out that no copy was kept
 * and with any of them but `answer` { notes }: warnings, at the top of the answer whatever it is.
 * It may be async: what it reads then is read after the document it is given, on every attempt, so a
 * save over that document's revision holds for both.
 * `journal`: 'required' refuses, before anything is saved, where the server cannot keep a copy of what
 * goes; 'told' saves and says that it does not come back.
 * `restores` { type, id }: what this change brings back; the server refuses once it is not kept any more.
 * `current(S)` is what a conflict shows of the document as it is now, inside what the token reads.
 */
export async function writeProfile({ tool, params = {}, env = process.env, fetchImpl, needs = [], change, current, journal, restores }) {
  const collector = collecting.getStore()
  if (collector) { collector.write = { needs, change, current, journal, restores }; return {} }
  const cfg = apiConfig(env)
  const opts = fetchImpl ? { fetchImpl } : {}
  const paths = profilePaths(cfg)
  // One clock for every attempt: a retry after a conflict makes the same change, not a later one.
  const now = Date.now()
  const dryRun = params.dry_run === true
  const exact = params.expected_revision ?? null
  const missing = missingOf(needs, currentProfile()?.scopes)
  if (missing.length) throw scopeError(missing)
  const spend = budget(cfg, { dryRun, now })
  await checkOwner(cfg, opts)
  const idem = idemOf(tool, params)
  if (!dryRun) {
    const before = await replayOf(cfg, idem, opts)
    if (before) return before
  }
  const keeps = !journal || (journal === 'told' && !dryRun) || await keepsJournal(cfg, opts)
  if (journal === 'required' && !keeps) {
    throw fail('EUNSUPPORTED', 'this openGym server keeps no copies of what is deleted, so this could not be brought back: nothing was deleted. The server has to be updated first, or the user deletes it in the app.')
  }

  let got = await apiFetch(cfg, paths.data, opts)
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const stored = got.body?.state, doc = basesInUnit(stored)
    if (!doc || typeof doc !== 'object') throw fail('ENOSTATE', 'this profile has no synced data on the server yet: open openGym and sign in on a device once, then try again')
    const rev = got.body.rev ?? 0
    if (exact != null && rev !== exact) {
      return conflictAnswer({ expected: exact, revision: rev, current: current?.(structuredClone(doc)), message: `The profile changed since revision ${exact} (it is at ${rev} now). Nothing was saved: show the user what it is now, and ask before trying again.` })
    }
    // The document exactly as the server sent it (asStored), plus the change: anything else in the PUT (a
    // default filled in here) would be stamped as an edit made now and land on every device.
    const S = structuredClone(doc)
    const out = await change(S, { now, dryRun })
    if (out.problems) return { ...problemsAnswer(out.problems), ...out.notes }
    if (out.answer) return out.answer
    const { summary = null, changed = [], shown = {} } = out
    const extra = params.verbose && out.full ? out.full : {}
    // What a tool lists as changed may have been taken back by its next step, or by the next one of a batch.
    const nothing = {
      saved: false, unchanged: true, changed: [],
      summary: changed.length ? 'Nothing changed in the end: the profile is as it was, and nothing was saved.' : 'Nothing to change: it is already so.',
    }
    const same = sameDocument(S, doc) || (!changed.length && !!out.unchanged)
    if (dryRun) return { saved: false, dry_run: true, summary, changed, ...(same ? nothing : {}), ...(out.dry || (Object.keys(shown).length ? { would_save: shown } : {})), ...out.notes, ...(keeps ? {} : NO_WAY_BACK), ...extra, revision: rev }
    const left = { ...nothing, ...shown, ...out.notes, ...extra, revision: rev, change_id: null, undo: 'There is nothing of this call to undo: undo_last_change would take back an earlier change.' }
    if (same) return left

    const answer = { saved: true, summary, changed, ...shown, ...out.notes }
    const put = await apiFetch(cfg, paths.data, { ...opts, method: 'PUT', body: {
      state: asStored(S, doc, stored), baseRev: rev,
      ...(typeof got.body.wid === 'string' ? { baseWid: got.body.wid } : typeof doc._wid === 'string' ? { baseWid: doc._wid } : {}),
      change: { via: 'mcp', tool, summary, ...(journal === 'required' ? { require_journal: true } : {}), ...(restores ? { restores } : {}), ...(idem ? { idem, result: answer } : {}) },
    } })
    if (put.status !== 409) {
      if (put.body?.replayed) return replayed(put.body.result, put.body.change_id, put.body.rev)
      if (put.body?.unchanged) return left
      invalidate()
      spend.take()
      // The operator's trail (stderr): which change went in, at which revision. Never the token,
      // and nothing the model sees.
      console.error(`[opengym-mcp] ${tool} saved ${out.trail || ''}${out.trail ? ', ' : ''}rev ${put.body?.rev ?? '?'}`)
      return {
        ...answer, ...extra, revision: put.body?.rev ?? null, change_id: put.body?.change_id ?? null,
        // The server may have been rolled back since it was asked whether it keeps a journal.
        ...(put.body?.change_id ? {} : journal ? { ...NO_WAY_BACK, ...out.lost } : NO_ENTRY),
        ...(idem && !put.body?.change_id ? { idempotency: 'not supported by this openGym server yet: repeating the call may repeat the change' } : {}),
      }
    }
    // Another device wrote in between: the server sent its current document back with the 409, so
    // the change is made again on top of that one. A 409 without one (a proxy's page) is not
    // something to build on.
    if (!put.body?.state || typeof put.body.state !== 'object' || typeof put.body.rev !== 'number') {
      throw fail('EAPI', 'the openGym server answered 409 without the current profile; nothing was saved')
    }
    if (exact != null) {
      return conflictAnswer({ expected: exact, revision: put.body.rev, current: current?.(structuredClone(basesInUnit(put.body.state))), message: 'Another device saved in between. Nothing was saved: show the user what it is now, and ask before trying again.' })
    }
    got = { status: 200, body: { state: put.body.state, rev: put.body.rev, wid: put.body.wid } }
  }
  throw fail('ECONFLICT', `the profile kept changing on the server (${MAX_ATTEMPTS} attempts); nothing was saved, try again in a moment`)
}
