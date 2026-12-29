/* Several changes of the profile in one save: batch. Every operation is an ordinary call of another
   write tool. That tool checks it and says what it would change (write-core.js collectWrite); the
   changes are then made one after the other on one copy of the profile and saved once, so there is
   one revision, one entry in the journal and one undo. A problem in any of them saves nothing. */
import { z } from 'zod'
import { writeProfile, writeFields, collectWrite, problemsAnswer, needConfirm } from './write-core.js'
import { TOOL_NEEDS, missingOf, scopeError } from './access.js'
import { currentProfile } from './state.js'
import { SESSION_TOOLS } from './session-tools.js'

const MAX_OPERATIONS = 25
const LIVE = new Set(SESSION_TOOLS.map(t => t.name))
const ON_ITS_OWN = new Set(['batch', 'undo_last_change', 'restore_workout'])
// How the batch as a whole is saved is said once, on the batch.
const OF_THE_BATCH = ['dry_run', 'idempotency_key', 'verbose']

const refusal = name => (LIVE.has(name) ? 'the workout in progress is changed through the phone, not in a batch: update_active_session takes its own list of operations'
  : ON_ITS_OWN.has(name) ? `${name} cannot be part of a batch: call it on its own` : null)

/** The operation's params as its tool takes them, or its problems. */
function checked(tool, { params = {} }, exact) {
  const own = OF_THE_BATCH.filter(k => params[k] !== undefined)
  if (own.length) return { problems: own.map(field => ({ code: 'invalid', field, problem: 'say this once, on the batch itself' })) }
  const asks = tool.schema.confirm
  if (asks && !asks.safeParse(undefined).success && params.confirm !== true) return { problems: needConfirm(`${tool.name} in this batch`).problems }
  const given = { ...params, ...(exact != null && tool.schema.expected_revision ? { expected_revision: exact } : {}) }
  if (!asks) delete given.confirm
  // Strict: a misspelt parameter would otherwise be dropped, and the rest saved with it.
  const r = z.strictObject(tool.schema).safeParse(given)
  return r.success ? { params: r.data } : { problems: r.error.issues.map(i => ({ code: 'invalid', field: i.path.join('.') || 'params', problem: i.message })) }
}

// The tools are asked with this fetch: they may read, and one that would write by itself is stopped.
const readsOnly = (fetchImpl = fetch, stopped) => (url, init) => {
  if ((init?.method || 'GET') !== 'GET') { stopped(); throw new Error('stopped') }
  return fetchImpl(url, init)
}

const label = (n, tool) => `operation ${n} (${tool})`
const numbered = ({ n, tool }, problems) => problems.map(p => ({ operation: n, tool, ...p }))
const named = ({ n, tool }, e) => { e.message = `${label(n, tool)}: ${e.message}`; return e }

/* What a tool shows of the object it changed, short: ids, names and plain values. A batch can hold
   25 whole routines; `verbose` and a dry run give them in full. */
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const ID = ['id', 'exercise_id', 'gym_id', 'note_id']
const brief = v => (isMap(v) ? (ID.some(k => v[k] != null) ? Object.fromEntries([...ID, 'name', 'you_said'].filter(k => v[k] != null).map(k => [k, v[k]])) : undefined) : v)
function short(shown) {
  const out = {}
  for (const [k, v] of Object.entries(shown || {})) {
    const b = Array.isArray(v) ? v.map(brief).filter(x => x !== undefined) : brief(v)
    if (b !== undefined && !(Array.isArray(v) && v.length && !b.length)) out[k] = b
  }
  return out
}

/** The operations' changes, made in their order on the one copy. */
const together = ops => async (S, at) => {
  const changed = [], operations = [], full = [], said = [], notes = {}
  for (const op of ops) {
    let out
    try { out = await op.change(S, at) } catch (e) { throw named(op, e) }
    const { warnings, ...rest } = out.notes || {}
    Object.assign(notes, rest)
    if (out.problems) return { problems: numbered(op, out.problems), notes }
    const head = { operation: op.n, tool: op.tool, ...(warnings ? { warnings } : {}) }
    if (out.answer) {
      // Already so (a workout that is logged already): said, and no reason to drop the others.
      const { saved, logged, dry_run, changed: _none, ...what } = out.answer
      operations.push({ ...head, unchanged: true, ...short(what) })
      full.push({ ...head, unchanged: true, ...what })
      continue
    }
    const done = out.changed || []
    if (!done.length) {
      operations.push({ ...head, unchanged: true, summary: 'Nothing to change: it is already so.', ...short(out.shown) })
      full.push({ ...operations.at(-1), ...out.shown, ...out.full })
      continue
    }
    said.push(out.summary)
    changed.push(...done.map(c => ({ operation: op.n, ...c })))
    operations.push({ ...head, summary: out.summary, ...short(out.shown) })
    full.push({ ...head, summary: out.summary, ...(at.dryRun && out.dry ? out.dry : out.shown), ...out.full })
  }
  return {
    notes, changed, unchanged: !changed.length,
    summary: said.length === 1 ? said[0] : `${said.length} changes: ${said.join('; ')}`,
    shown: { operations }, full: { operations: full }, dry: { operations: full }, trail: `(${ops.length} operations)`,
  }
}

/** What a conflict shows: the parts the operations are about, each once. */
const nowOf = ops => S => {
  const seen = new Map()
  for (const { n, current } of ops) {
    const now = current?.(S) ?? null
    const key = JSON.stringify(now)
    if (seen.has(key)) seen.get(key).operations.push(n)
    else seen.set(key, { operations: [n], now })
  }
  return [...seen.values()]
}

export const batch = {
  name: 'batch',
  description: [
    'Save several changes the user asked for together as one: all of them or none, one revision, one entry in list_changes, one undo_last_change.',
    'Use it when one request needs two or more write tools or the same one several times ("log yesterday\'s session and move Thursday\'s workout to Friday"). For a single change call that tool itself.',
    'Each operation is {tool, params} with exactly the params that tool takes; they are made in the order given, each on top of the one before. Units are the ones each tool documents.',
    'Example: {operations: [{tool: "update_workout", params: {workout_id, name: "Push"}}, {tool: "set_day_plan", params: {date: "2026-03-05", rest: true}}], dry_run: true}.',
    'dry_run, expected_revision, idempotency_key and verbose go on the batch, not into an operation.',
    'If any operation has a problem, nothing is saved and `problems` names its number (from 1). An id made by one operation cannot be used by a later one: plan a new routine with the weekdays of create_routine, and call an exercise of create_exercise or a gym of create_gym by its name.',
    'Every deletion in it needs the user\'s explicit yes to that very deletion and confirm: true in its params. Not accepted: reading tools, the tools of the workout in progress, restore_workout, undo_last_change and another batch.',
    'Returns `changed` (operation, what, before, after), `operations` with the ids each one touched, the new `revision` and one `change_id`. Show the user a dry_run first when you had to interpret anything.',
  ].join(' '),
  schema: {
    operations: z.array(z.object({
      tool: z.string().min(1).max(60).describe('The name of a write tool of this server, e.g. update_workout.'),
      params: z.record(z.string(), z.any()).optional().describe('The params of that tool, without dry_run, idempotency_key and verbose.'),
    })).min(1).max(MAX_OPERATIONS),
    ...writeFields,
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    // server.js lists this tool among all the others, so it is asked for them only now.
    const { ALL_TOOLS } = await import('./server.js')
    const asked = (p.operations || []).map((o, i) => ({ n: i + 1, tool: o.tool, params: o.params, def: ALL_TOOLS.find(t => t.name === o.tool) }))
    if (!asked.length || asked.length > MAX_OPERATIONS) return problemsAnswer([{ code: 'invalid', field: 'operations', problem: `1 to ${MAX_OPERATIONS} operations` }])
    const problems = []
    for (const o of asked) {
      const no = refusal(o.tool) || (o.def ? null : 'there is no such tool')
      if (no) problems.push(...numbered(o, [{ code: 'not_in_batch', field: 'tool', problem: no }]))
    }
    if (problems.length) return problemsAnswer(problems)

    // Every operation is held against the token before anything else is looked at.
    const scopes = currentProfile()?.scopes
    const allow = (ops, needsOf) => {
      const lacking = ops.map(o => [o, missingOf(needsOf(o), scopes)]).filter(([, m]) => m.length)
      if (!lacking.length) return
      const needs = [...new Map(lacking.flatMap(([, m]) => m).map(x => [x.join(), x])).values()]
      const err = scopeError(needs)
      err.message = `${lacking.map(([o]) => label(o.n, o.tool)).join(', ')}: ${err.message}`
      throw err
    }
    allow(asked, o => TOOL_NEEDS[o.tool])

    // One revision for them all: a deletion that names the one the user saw holds the whole batch to it.
    const revisions = [...new Set([p.expected_revision, ...asked.map(o => o.params?.expected_revision)].filter(x => x != null))]
    if (revisions.length > 1) return problemsAnswer([{ code: 'invalid', field: 'expected_revision', problem: `the operations name different revisions (${revisions.join(', ')}); a batch is saved on one` }])
    const exact = revisions[0]

    const ops = []
    for (const o of asked) {
      const c = checked(o.def, o, exact)
      if (c.problems) { problems.push(...numbered(o, c.problems)); continue }
      let got = {}, own = false
      try { got = await collectWrite(() => o.def.handler(c.params, { env, fetchImpl: readsOnly(fetchImpl, () => { own = true }) })) } catch (e) { if (!own) throw named(o, e) }
      if (got.answer?.problems) problems.push(...numbered(o, got.answer.problems))
      else if (own || !got.write || got.write.restores) problems.push(...numbered(o, [{ code: 'not_in_batch', field: 'tool', problem: `${o.tool} does not change the profile in one save: call it on its own` }]))
      else ops.push({ n: o.n, tool: o.tool, ...got.write })
    }
    if (problems.length) return problemsAnswer(problems)
    allow(ops, o => o.needs)

    const journals = ops.map(o => o.journal)
    return writeProfile({
      tool: 'batch', env, fetchImpl,
      // What the idempotency key stands for: the changes, not the yes or the revision given with them.
      params: { ...p, expected_revision: exact, operations: asked.map(({ tool, params = {} }) => { const { confirm, expected_revision, ...rest } = params; return { tool, params: rest } }) },
      needs: ops.flatMap(o => o.needs || []),
      journal: journals.includes('required') ? 'required' : journals.includes('told') ? 'told' : undefined,
      current: nowOf(ops), change: together(ops),
    })
  },
}

export const BATCH_TOOLS = [batch]
