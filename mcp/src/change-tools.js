/* What was changed and taking it back: list_changes and undo_last_change. The journal is the
   server's own (api/changes.js): every save of the profile leaves an entry with what the records
   it touched were before, whoever made it, the app or an assistant. An undo is the server's as
   well, so it can refuse when something changed since. The journal names records and keeps what they
   were to itself; only deleted workouts and routines are handed out, to be put back. */
import { z } from 'zod'
import { apiConfig, apiFetch, profilePaths } from './api-client.js'
import { budget, checkOwner, conflictAnswer, idemOf, needConfirm, problemsAnswer, fail } from './write-core.js'
import { invalidate } from './state.js'
import { syncKeyOf } from '../../frontend/src/lib/workout-date.js'

const noJournal = e => (e.status === 404 && !e.serverCode ? fail('EUNSUPPORTED', 'this openGym server keeps no journal of changes yet: update the server') : e)

export const listChanges = {
  name: 'list_changes',
  description: [
    'List what was changed in the user\'s openGym, newest first: when, by whom (the app, or an assistant by name), a summary, the records it touched, whether it was undone and whether it still can be (`undoable`).',
    'Use it for "what did you change yesterday", to find the change_id for undo_last_change, and with deleted: true to find a deleted workout or routine that can come back (kept 90 days; a workout with restore_workout {workout_id}, a routine with undo_last_change {change_id}).',
    'Example, the last five: {limit: 5}. Only changes in what this connection may see are listed.',
  ].join(' '),
  schema: {
    limit: z.number().int().min(1).max(200).optional().describe('How many, 20 by default.'),
    deleted: z.boolean().optional().describe('The deleted workouts and routines that can come back, instead of the changes.'),
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    const cfg = apiConfig(env)
    const q = new URLSearchParams({ limit: String(p.limit || 20), ...(p.deleted ? { deleted: '1' } : {}) })
    const r = await apiFetch(cfg, `${profilePaths(cfg).changes}?${q}`, fetchImpl ? { fetchImpl } : {}).catch(e => { throw noJournal(e) })
    return p.deleted ? { deleted: (r.body?.deleted || []).map(deletedView) } : { changes: (r.body?.changes || []).map(changeView) }
  },
}

const iso = t => (t ? new Date(t).toISOString() : null)
const changeView = c => ({
  change_id: c.id, at: iso(c.at), revision: c.rev ?? null, by: c.by || null, summary: c.summary || null, items: c.items || [],
  // An import or a whole new profile: how many records of each kind, not which.
  ...(c.counts ? { counts: c.counts } : {}),
  undoable: c.undoable !== false, ...(c.undone ? { undone: c.undone } : {}), ...(c.undoes ? { undoes: c.undoes } : {}), ...(c.partial ? { partial: true } : {}),
})
// Told by what finds it again, not by all of its sets.
const deletedView = d => ({
  ...(d.key === 'workouts' ? { kind: 'workout', workout_id: d.value ? syncKeyOf(d.value) : null, date: d.value?.d ?? null, exercises: (d.value?.entries || []).length }
    : { kind: 'routine', routine_id: d.value?.id ?? null, exercises: (d.value?.ex || []).length }),
  name: d.value?.name || null, deleted_at: iso(d.at), can_come_back_until: iso(d.until), by: d.by || null, change_id: d.change_id || null,
})

export const undoLastChange = {
  name: 'undo_last_change',
  description: [
    'Take back a change. Without change_id: the last change an assistant made that was not undone yet, not something the user did in the app.',
    'Only when the user explicitly asked to undo: say what will be taken back (list_changes has the summary), then pass confirm: true.',
    'It undoes one change only and never what came after: if the same workout, routine or day was changed again since, nothing is undone and you get the list of what is in the way.',
    'The undo is itself a change in the journal, so it can be undone.',
    'Example: {change_id: "c_8fK2", confirm: true}.',
  ].join(' '),
  schema: {
    change_id: z.string().min(1).max(80).optional().describe('From list_changes or an earlier save. The last change by an assistant without it.'),
    confirm: z.literal(true).describe('The user asked to undo this.'),
    expected_revision: z.number().int().min(0).optional().describe('The revision the user\'s decision was made on; a conflict if the profile moved since.'),
    idempotency_key: z.string().min(8).max(100).optional().describe('Any unique text for this one undo: repeating the call does not undo a second change. Pass it when there is no change_id.'),
    dry_run: z.boolean().optional().describe('Show which change would be undone, without undoing it.'),
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if (p.confirm !== true) return needConfirm('undoing a change')
    const cfg = apiConfig(env), opts = fetchImpl ? { fetchImpl } : {}, changes = profilePaths(cfg).changes
    const spend = budget(cfg, { dryRun: p.dry_run === true })
    await checkOwner(cfg, opts)
    if (p.dry_run) {
      const r = await apiFetch(cfg, `${changes}?limit=200`, opts).catch(e => { throw noJournal(e) })
      const list = r.body?.changes || []
      const hit = p.change_id ? list.find(c => c.id === p.change_id) : list.find(c => c.by?.kind === 'mcp' && !c.undone && !c.undoes)
      return { saved: false, dry_run: true, would_undo: hit ? changeView(hit) : null, ...(hit ? {} : { message: 'There is nothing to undo.' }) }
    }
    const idem = idemOf('undo_last_change', p)
    let r
    try {
      r = await apiFetch(cfg, changes + '/undo', { ...opts, method: 'POST', body: {
        ...(p.change_id ? { id: p.change_id } : {}), ...(p.expected_revision != null ? { expectedRev: p.expected_revision } : {}),
        change: { via: 'mcp', tool: 'undo_last_change', ...(idem ? { idem } : {}) },
      } })
    } catch (e) {
      if (e.serverCode === 'unknown-change' || e.serverCode === 'nothing-to-undo') return cannot(e.serverCode)
      throw noJournal(e)
    }
    const b = r.body || {}
    if (r.status === 409) {
      if (b.code === 'undo-conflict') {
        return { saved: false, conflict: true, code: 'UNDO_CONFLICT', change_id: b.change_id ?? null, revision: b.rev ?? null, blocked_by: b.conflicts || [], message: 'Nothing was undone: what that change touched was changed again since, and an undo would lose the newer edit. Show the user what is in the way and ask what they want.' }
      }
      if (b.code === 'EUNIT') return cannot('EUNIT', { was: b.was, unit: b.unit })
      if (b.code in CANNOT) return cannot(b.code)
      // The change was one of a workout in progress, and the phone is not in that workout any more.
      if (b.sessionId !== undefined) return cannot(b.code === 'session-active' ? 'session-active' : 'session-over')
      return conflictAnswer({ expected: p.expected_revision, revision: b.rev, message: 'The profile changed since that revision. Nothing was undone: look at list_changes again and ask the user.' })
    }
    if (!b.replayed) spend.take()
    // A change to the workout in progress goes back through the phone.
    if (b.queued || r.status === 202) {
      const status = b.status || 'queued', undoes = b.undoes ?? p.change_id ?? null
      const op = { status, applied_on_phone: status === 'applied' || status === 'partial', operation_id: b.id ?? null, undoes, ...(b.replayed ? { replayed: true } : {}), ...(b.warning ? { warning: b.warning } : {}) }
      // Only a repeat comes back answered already.
      if (op.applied_on_phone) return { saved: true, undone: undoes, ...op, message: status === 'partial' ? 'The phone took back a part of it. get_active_session {operation_id} says what it left alone.' : 'The phone took it back.' }
      if (status === 'rejected' || status === 'expired') {
        return { saved: false, ...op, message: `${status === 'rejected' ? 'The phone did not take it back; get_active_session {operation_id} says why.' : 'The phone never took this one, and it is no longer waiting.'} It is not undone. If the user still wants it, ask again with a new idempotency_key.` }
      }
      return { saved: false, queued: true, ...op, note: 'The phone takes this one back: it is undone once get_active_session {operation_id} says "applied".' }
    }
    invalidate()
    return {
      saved: true, undone: b.undone || p.change_id || null, summary: 'The change was undone', changed: b.changed || [],
      revision: b.rev ?? null, change_id: b.change_id ?? null, ...(b.replayed ? { replayed: true } : {}),
    }
  },
}

// Why there is nothing the server can take back: the user's to know, not an error to retry.
const CANNOT = {
  'nothing-to-undo': ['no change by an assistant is left to undo', 'list_changes shows what the app changed; to undo one of those pass its change_id'],
  'unknown-change': ['there is no change with this change_id, or this connection does not see it', 'list_changes gives the ids'],
  'already-undone': ['this change was undone already', 'to have it back, undo the undo: list_changes shows it'],
  'not-undoable': ['what this change replaced is no longer kept (an import, a reset, or too long ago)', 'a deleted workout may still come back with restore_workout'],
  EUNIT: ['this change was made while the profile was in {was}, and it is in {unit} now, so its weights cannot be put back as they were', 'a deleted workout comes back in the new unit with restore_workout; correct anything else with update_workout or update_routine'],
  'undo-pending': ['this undo is waiting for the phone already', 'it is applied when openGym is open on the phone; do not send it again'],
  'session-active': ['another workout is in progress on the phone, so the discarded one cannot come back now', 'ask the user to finish or discard it first'],
  'session-over': ['the workout this change belongs to is not in progress any more', 'if it was finished, correct it with update_workout'],
}
const cannot = (code, units) => problemsAnswer([{ code, field: 'change_id', problem: CANNOT[code][0].replace('{was}', units?.was).replace('{unit}', units?.unit), hint: CANNOT[code][1] }])

export const CHANGE_TOOLS = [listChanges, undoLastChange]
