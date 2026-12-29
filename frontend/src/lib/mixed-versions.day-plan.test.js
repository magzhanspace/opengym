// @vitest-environment happy-dom
//
// The app on the phones and in open tabs is older than the server for a while, and a new phone can
// meet an old server. So this runs the OLD code itself, not a description of it: commit 933fb38f9,
// unpacked with git archive, its store, its merge and its reminder rules, against the new
// api/sync-stamps.js and the new readers, and the other way round. What must hold: an old app that
// saves some other change neither loses nor changes a date with several routines, or a skip.
//
// Skipped where the commit is not in the clone (a shallow checkout; CI fetches one commit).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { stampPut } from '../../../api/sync-stamps.js'
import { setDayPlan, skipSession } from './day-plan.js'
import { effectiveRoutineIds } from './history.js'
import { queueSkipped } from './queue.js'
import { mergeStates, stampChange } from './sync-merge.js'
import { DEF } from '../store/useStore.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const FRONTEND = path.resolve(import.meta.dirname, '../..')
const REPO = path.dirname(FRONTEND)
const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true } catch { return false } })()

const clone = v => JSON.parse(JSON.stringify(v))
const TODAY = '2026-12-29', TOMORROW = '2026-12-30', THU = '2026-12-31'
const NOW = Date.parse(TODAY + 'T09:00:00Z')
const at = { today: TODAY, now: NOW }
const USER = { id: 'u1', name: 'One' }
const ex = [{ id: '0025', sets: 3, reps: 8, weight: 60 }]
const change = (prev, wall, fn) => { const n = clone(prev); fn(n); n._ts = stampChange(prev, n, wall); return n }

let dir, old
beforeAll(async () => {
  if (!has) return
  // In the repository, under an ignored folder: vite loads nothing from outside it.
  mkdirSync(path.join(REPO, 'dist'), { recursive: true })
  dir = mkdtempSync(path.join(REPO, 'dist/old-app-'))
  const tar = path.join(dir, 'old.tar')
  execFileSync('git', ['archive', '--format=tar', '-o', tar, OLD, 'frontend/src', 'frontend/package.json', 'api', ':(exclude,glob)**/*.test.*'], { cwd: REPO })
  execFileSync('tar', ['-xf', tar, '-C', dir])
  symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(dir, 'frontend/node_modules'), 'dir')
  const load = f => import(/* @vite-ignore */ path.join(dir, f))
  const [store, routines, rotation, history, merge, apiQueue, apiNudge, apiStamps] = await Promise.all([
    load('frontend/src/store/useStore.js'), load('frontend/src/lib/routines.js'), load('frontend/src/lib/rotation.js'), load('frontend/src/lib/history.js'),
    load('frontend/src/lib/sync-merge.js'), load('api/queue.js'), load('api/nudge.js'), load('api/sync-stamps.js'),
  ])
  old = { useStore: store.useStore, DEF: store.DEF, routines, rotation, history, merge, apiQueue, apiNudge, apiStamps }
}, 60000)
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

// The profile as the new app or the MCP server leaves it: two routines today, a session skipped.
const doc0 = () => {
  const base = { ...clone(DEF), _ts: NOW - 9e6, unit: 'kg',
    routines: ['push', 'pull', 'legs', 'core'].map(id => ({ id, name: id, ex, _ts: NOW - 9e6 })), week: { 2: ['push'], 3: ['pull'] },
    queue: { ids: ['push', 'pull', 'legs'], since: NOW - 8e6, startsOn: TODAY, label: 'W1' } }
  return change(base, NOW - 7e6, s => {
    setDayPlan(s, TODAY, { routine_ids: ['pull', 'core'] }, at)
    skipSession(s, 'push', true, at)
  })
}
const PLAN = ['pull', 'core']

// The server as PUT and GET /api/data behave, on the given version's stamping rules.
let srv
function serve(stamp, doc) {
  srv = { doc: { ...clone(doc), _rev: 5 }, puts: 0, conflicts: 0 }
  globalThis.fetch = window.fetch = vi.fn(async (url, init = {}) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0], method = (init.method || 'GET').toUpperCase()
    const res = (status, body) => ({ ok: status < 300, status, headers: { get: k => (k.toLowerCase() === 'content-type' ? 'application/json' : null) }, json: async () => body, text: async () => JSON.stringify(body) })
    if (p !== '/api/data') return res(p === '/api/data/rev' ? 200 : 404, { rev: srv.doc._rev })
    if (method === 'GET') return res(200, { state: clone(srv.doc), rev: srv.doc._rev })
    const body = JSON.parse(init.body)
    if (body.baseRev !== srv.doc._rev) { srv.conflicts++; return res(409, { error: 'conflict', rev: srv.doc._rev, state: clone(srv.doc) }) }
    const next = body.state
    stamp(srv.doc, next, { overRead: true, stamped: body.stamped === true })
    srv.doc = { ...next, _rev: srv.doc._rev + 1 }
    srv.puts++
    return res(200, { ok: true, rev: srv.doc._rev })
  })
}
// Another device's change that reaches the server first.
const meanwhile = fn => { srv.doc = { ...change(srv.doc, Date.now(), fn), _rev: srv.doc._rev + 1 } }

describe.skipIf(!has)('an app from 933fb38f9 on the new server', () => {
  const S = () => old.useStore.getState().S
  const save = async fn => { old.useStore.getState().update(fn, false); await old.useStore.getState().pushState() }
  beforeEach(async () => {
    localStorage.clear()
    localStorage.setItem('gym_owner', USER.id)
    serve(stampPut, doc0())
    old.useStore.setState({ S: clone(old.DEF), user: USER, ready: true })
    await old.useStore.getState().pullState()
    expect(S().dayPlan[TODAY]).toEqual(PLAN)
  })
  afterEach(() => { old.useStore.setState({ user: null, ready: false }); localStorage.clear() })
  const kept = () => {
    expect(srv.doc.dayPlan[TODAY]).toEqual(PLAN)
    expect(srv.doc.queue).toEqual(doc0().queue)
    expect(effectiveRoutineIds(srv.doc, TODAY, TODAY)).toEqual(PLAN)
    expect(queueSkipped(srv.doc, TODAY)).toEqual(['push'])
  }

  it('saves another change: the list and the skip stay', async () => {
    await save(s => { s.restSec = 77; s.bodyweight.push({ d: TODAY, w: 80, t: Date.now() }) })
    expect([srv.puts, srv.doc.restSec, srv.doc.bodyweight.length]).toEqual([1, 77, 1])
    kept()
  })

  it('plans another day: only that day changes', async () => {
    await save(s => { s.dayPlan[THU] = 'legs'; s.dayPlan[TOMORROW] = 'rest' })
    expect(srv.doc.dayPlan).toEqual({ [TODAY]: PLAN, [THU]: 'legs', [TOMORROW]: 'rest' })
    kept()
  })

  it('meets a conflict: its merge keeps what the new app wrote meanwhile', async () => {
    const base = doc0()
    base.dayPlan = {}
    delete base.queue.skipped
    base.edited = {}
    serve(stampPut, base)
    old.useStore.setState({ S: clone(old.DEF), user: USER, ready: true })
    await old.useStore.getState().pullState()
    meanwhile(s => { setDayPlan(s, TODAY, { routine_ids: PLAN }, at); setDayPlan(s, THU, { routine_ids: ['legs', 'core'] }, at); skipSession(s, 'push', true, at) })
    await save(s => { s.restSec = 77; s.dayPlan[TOMORROW] = 'legs' })
    expect(srv.conflicts).toBe(1)
    expect([srv.puts, srv.doc.restSec]).toEqual([1, 77])
    expect(srv.doc.dayPlan).toEqual({ [TODAY]: PLAN, [THU]: ['legs', 'core'], [TOMORROW]: 'legs' })
    expect(queueSkipped(srv.doc, TODAY)).toEqual(['push'])
    expect(S().dayPlan[TODAY]).toEqual(PLAN)   // and holds it itself
  })

  it('replaces the list with its own pick for that day, as the later edit', async () => {
    await save(s => { s.dayPlan[TODAY] = 'legs' })
    expect(srv.doc.dayPlan).toEqual({ [TODAY]: 'legs' })
    expect(queueSkipped(srv.doc, TODAY)).toEqual(['push'])
  })

  it('deletes a routine of the list: the rest of the day stays, and the dead id is read past', async () => {
    await save(s => { old.routines.deleteRoutine(s, 'pull') })
    expect(srv.doc.routines.map(r => r.id)).toEqual(['push', 'legs', 'core'])
    expect(srv.doc.dayPlan[TODAY]).toEqual(PLAN)
    expect(effectiveRoutineIds(srv.doc, TODAY, TODAY)).toEqual(['core'])
  })

  it('shows the weekly plan or the coach session for such a day, without failing', () => {
    // It does not know a list: the known limit until that phone is updated.
    expect(old.history.effectiveRoutineIds(S(), TODAY, TODAY)).toEqual(['push'])
  })

  it('rewrites the loop: the skip goes with the queue it replaced, nothing else does', async () => {
    await save(s => { old.rotation.saveRotation(s, ['push', 'legs'], '', TODAY) })
    expect(srv.doc.queue).toMatchObject({ ids: ['push', 'legs'] })
    expect(srv.doc.dayPlan[TODAY]).toEqual(PLAN)
  })
})

describe.skipIf(!has)('the new app with old code on the other side', () => {
  it('an old server stores and returns the list and the skip', () => {
    const cur = doc0()
    const next = change(cur, NOW, s => { setDayPlan(s, THU, { routine_ids: ['legs', 'core'] }, at); skipSession(s, 'pull', true, at) })
    const sent = clone(next)
    old.apiStamps.stampPut(cur, next, { overRead: true, stamped: true })
    expect([next.dayPlan, next.queue]).toEqual([sent.dayPlan, sent.queue])
    // A server rolled back answers for these days from the weekly plan, and never throws.
    expect(old.apiQueue.effectiveRoutineId(next, TODAY)).toBe('push')
    expect(old.apiQueue.effectiveRoutineId(next, THU)).toBe('push')
    expect(() => old.apiNudge.nudgeFor(next, TODAY)).not.toThrow()
  })

  it('both merges settle on the same plan', () => {
    const base = doc0()
    const mine = change(base, NOW, s => { setDayPlan(s, THU, { routine_ids: ['legs', 'core'] }, at) })
    const theirs = change(base, NOW + 1000, s => { s.restSec = 77 })
    for (const m of [mergeStates(mine, theirs), old.merge.mergeStates(mine, theirs), old.merge.mergeStates(theirs, mine)]) {
      expect(m.dayPlan).toEqual({ [TODAY]: PLAN, [THU]: ['legs', 'core'] })
      expect(m.queue).toEqual(base.queue)
    }
  })
})
