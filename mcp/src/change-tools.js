/* What was changed and taking it back: list_changes and undo_last_change. The journal is the
   server's own (api/changes.js): every save of the profile leaves an entry with what the records
   it touched were before, whoever made it, the app or an assistant. An undo is the server's as
   well, so it can refuse when something changed since. */
import { z } from 'zod'
import { apiConfig, apiFetch, profilePaths } from './api-client.js'
import { budget, checkOwner, conflictAnswer, idemOf, needConfirm, fail } from './write-core.js'
import { invalidate } from './state.js'

const noJournal = e => (e.status === 404 && !e.serverCode ? fail('EUNSUPPORTED', 'this openGym server keeps no journal of changes yet: update the server') : e)

export const listChanges = {
  name: 'list_changes',
  description: [
    'List what was changed in the user\'s openGym, newest first: when, by whom (the app, or an assistant by name), a summary, the records it touched and whether it was undone.',
    'Use it for "what did you change yesterday", to find the change_id for undo_last_change, and with deleted: true to find a deleted workout or routine that can come back (kept 90 days; restore_workout takes the workout_id).',
    'Only changes in what this connection may see are listed.',
  ].join(' '),
  schema: {
    limit: z.number().int().min(1).max(200).optional().describe('How many, 20 by default.'),
    deleted: z.boolean().optional().describe('Only deleted workouts and routines that can be restored.'),
    verbose: z.boolean().optional().describe('Also what each record was before the change.'),
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    const cfg = apiConfig(env)
    const q = new URLSearchParams({ limit: String(p.limit || 20), ...(p.deleted ? { deleted: '1' } : {}) })
    const r = await apiFetch(cfg, `${profilePaths(cfg).changes}?${q}`, fetchImpl ? { fetchImpl } : {}).catch(e => { throw noJournal(e) })
    return { changes: (r.body?.changes || []).map(c => changeView(c, p.verbose || p.deleted)) }
  },
}

function changeView(c, verbose) {
  const items = (c.items || []).map(it => {
    const { before, ...rest } = it
    if (!verbose || before == null) return rest
    // A deleted workout is told by what finds it again, not by all of its sets.
    if (Array.isArray(before.entries)) return { ...rest, before: { workout_id: before.id, date: before.d, name: before.name || null, exercises: before.entries.length } }
    return { ...rest, before }
  })
  return {
    change_id: c.id, at: new Date(c.at).toISOString(), revision: c.rev ?? null, by: c.by || null, summary: c.summary || null, items,
    ...(c.undone ? { undone: c.undone } : {}), ...(c.undoes ? { undoes: c.undoes } : {}),
  }
}

export const undoLastChange = {
  name: 'undo_last_change',
  description: [
    'Take back a change. Without change_id: the last change an assistant made that was not undone yet, not something the user did in the app.',
    'Only when the user explicitly asked to undo: say what will be taken back (list_changes has the summary), then pass confirm: true.',
    'It undoes one change only and never what came after: if the same workout, routine or day was changed again since, nothing is undone and you get the list of what is in the way.',
    'The undo is itself a change in the journal, so it can be undone.',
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
      return { saved: false, dry_run: true, would_undo: hit ? changeView(hit, true) : null, ...(hit ? {} : { message: 'There is nothing to undo.' }) }
    }
    const idem = idemOf('undo_last_change', p)
    const r = await apiFetch(cfg, changes + '/undo', { ...opts, method: 'POST', body: {
      ...(p.change_id ? { id: p.change_id } : {}), ...(p.expected_revision != null ? { expectedRev: p.expected_revision } : {}),
      change: { via: 'mcp', tool: 'undo_last_change', ...(idem ? { idem } : {}) },
    } }).catch(e => { throw noJournal(e) })
    const b = r.body || {}
    if (r.status === 409 && b.code === 'undo-conflict') {
      return { saved: false, conflict: true, code: 'UNDO_CONFLICT', blocked_by: b.items || b.conflicts || [], message: 'Nothing was undone: what that change touched was changed again since, and an undo would lose the newer edit. Show the user what is in the way and ask what they want.' }
    }
    if (r.status === 409) return conflictAnswer({ expected: p.expected_revision, revision: b.rev, message: 'The profile changed since that revision. Nothing was undone: look at list_changes again and ask the user.' })
    invalidate()
    if (!b.replayed) spend.take()
    return {
      saved: true, undone: b.undone || p.change_id || null, summary: b.summary || 'The change was undone', changed: b.changed || b.items || [],
      revision: b.rev ?? null, change_id: b.change_id ?? null, ...(b.replayed ? { replayed: true } : {}),
      // A change to the workout in progress goes back through the phone.
      ...(b.queued ? { queued: true, operation_id: b.queued.id || b.queued, note: 'This one is applied by the phone: it is undone once get_active_session {operation_id} says "applied".' } : {}),
    }
  },
}

export const CHANGE_TOOLS = [listChanges, undoLastChange]
