// @vitest-environment happy-dom
//
// S.loadType (P1.2) and an app from before it: commit 933fb38f9's own store and merge, unpacked with
// git archive, against the new api/sync-stamps.js. Its save of something else, its conflict and its
// kg/lb switch leave the map and the stamps of the workouts alone.
//
// Skipped where the commit is not in the clone (a shallow checkout; CI fetches one commit).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { stampPut } from '../../../api/sync-stamps.js'
import { setLoadType, loadTypeOf } from './load-type.js'
import { workoutVolume } from './history.js'
import { mergeStates, stampChange } from './sync-merge.js'
import { DEF, useStore } from '../store/useStore.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const FRONTEND = path.resolve(import.meta.dirname, '../..')
const REPO = path.dirname(FRONTEND)
const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true } catch { return false } })()

const PRESS = '1463', LEVER = '1029'
const NOW = Date.parse('2026-12-29T09:00:00Z')
const USER = { id: 'u1', name: 'One' }
const clone = v => JSON.parse(JSON.stringify(v))
const change = (prev, wall, fn) => { const n = clone(prev); fn(n); n._ts = stampChange(prev, n, wall); return n }

let dir, old
beforeAll(async () => {
  if (!has) return
  mkdirSync(path.join(REPO, 'dist'), { recursive: true })   // ignored, and vite loads nothing from outside
  dir = mkdtempSync(path.join(REPO, 'dist/old-app-'))
  const tar = path.join(dir, 'old.tar')
  execFileSync('git', ['archive', '--format=tar', '-o', tar, OLD, 'frontend/src', 'frontend/package.json', 'api', ':(exclude,glob)**/*.test.*'], { cwd: REPO })
  execFileSync('tar', ['-xf', tar, '-C', dir])
  symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(dir, 'frontend/node_modules'), 'dir')
  const load = f => import(/* @vite-ignore */ path.join(dir, f))
  const [store, merge, stamps] = await Promise.all([load('frontend/src/store/useStore.js'), load('frontend/src/lib/sync-merge.js'), load('api/sync-stamps.js')])
  old = { useStore: store.useStore, DEF: store.DEF, merge, stamps }
}, 60000)
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

const doc0 = () => change({ ...clone(DEF), _ts: NOW - 9e6, unit: 'kg', barWeights: { [PRESS]: 45 }, workouts: [{ id: 'w1', d: '2026-12-01', start: NOW - 8e8, end: NOW - 8e8 + 1e6, _ts: NOW - 9e6,
  entries: [{ id: PRESS, target: { id: PRESS, mode: 'reps', loadType: 'per_side', loadBase: 45, loadUnit: 'kg' }, sets: [{ w: 20, r: 10, done: true }] }] }] }, NOW - 7e6, s => { setLoadType(s, PRESS, 'per_side', NOW - 7e6) })

let srv
function serve(doc) {
  srv = { doc: { ...clone(doc), _rev: 5 }, puts: 0, conflicts: 0 }
  globalThis.fetch = window.fetch = vi.fn(async (url, init = {}) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0], method = (init.method || 'GET').toUpperCase()
    const res = (status, body) => ({ ok: status < 300, status, headers: { get: k => (k.toLowerCase() === 'content-type' ? 'application/json' : null) }, json: async () => body, text: async () => JSON.stringify(body) })
    if (p !== '/api/data') return res(p === '/api/data/rev' ? 200 : 404, { rev: srv.doc._rev })
    if (method === 'GET') return res(200, { state: clone(srv.doc), rev: srv.doc._rev })
    const body = JSON.parse(init.body)
    if (body.baseRev !== srv.doc._rev) { srv.conflicts++; return res(409, { error: 'conflict', rev: srv.doc._rev, state: clone(srv.doc) }) }
    stampPut(srv.doc, body.state, { overRead: true, stamped: body.stamped === true })
    srv.doc = { ...body.state, _rev: srv.doc._rev + 1 }
    srv.puts++
    return res(200, { ok: true, rev: srv.doc._rev })
  })
}

describe.skipIf(!has)('an app from 933fb38f9 and the load type', () => {
  const save = async fn => { old.useStore.getState().update(fn, false); await old.useStore.getState().pushState() }
  beforeEach(async () => {
    localStorage.clear()
    localStorage.setItem('gym_owner', USER.id)
    serve(doc0())
    old.useStore.setState({ S: clone(old.DEF), user: USER, ready: true })
    await old.useStore.getState().pullState()
  })
  afterEach(() => { old.useStore.setState({ user: null, ready: false }); localStorage.clear() })

  it('saves something else: the choice and what the workout was logged as stay', async () => {
    await save(s => { s.restSec = 77 })
    expect([srv.puts, srv.doc.restSec]).toEqual([1, 77])
    expect(srv.doc.loadType).toEqual(doc0().loadType)
    expect(srv.doc.workouts[0].entries[0].target).toMatchObject({ loadType: 'per_side', loadBase: 45 })
    expect(workoutVolume(srv.doc.workouts[0])).toBe(850)
  })
  it('switches kg and lb, there and back: the new app reads the load that was lifted', async () => {
    const read = async () => {
      localStorage.clear()
      localStorage.setItem('gym_owner', USER.id)
      useStore.setState({ S: clone(DEF), user: USER, ready: true })
      await useStore.getState().pullState()
      const { S } = useStore.getState()
      useStore.setState({ user: null, ready: false })
      return [S.unit, S.barWeights[PRESS], S.workouts[0].entries[0].target.loadBase, workoutVolume(S.workouts[0])]
    }
    await old.useStore.getState().setUnit('lb')
    await old.useStore.getState().pushState()
    expect(srv.doc.unit).toBe('lb')
    expect(await read()).toEqual(['lb', 99, 99, 1870])
    await old.useStore.getState().setUnit('kg')
    await old.useStore.getState().pushState()
    expect(await read()).toEqual(['kg', 45, 45, 850])
  })
  it('changes the label and keeps the numbers: so does the new app, there and when it switches itself', async () => {
    const seen = () => { const { S } = useStore.getState(), t = S.workouts[0].entries[0].target; return [S.unit, S.barWeights[PRESS], t.loadBase, t.loadUnit, workoutVolume(S.workouts[0])] }
    await old.useStore.getState().setUnit('lb', { convert: false })
    await old.useStore.getState().pushState()
    expect(srv.doc.unitSet.convert).toBe(false)
    expect(srv.doc.workouts[0].entries[0].target.loadUnit).toBe('kg')
    const start = async doc => {
      localStorage.clear()
      localStorage.setItem('gym_owner', USER.id)
      if (doc) serve(doc)
      useStore.setState({ S: clone(DEF), user: USER, ready: true })
      await useStore.getState().pullState()
    }
    await start()
    expect(seen()).toEqual(['lb', 45, 45, 'lb', 850])
    const ex = [{ id: PRESS, sets: 3, reps: 5, weight: 100, mode: 'reps', warmup: 'own', warmupRows: [{ wp: 40, r: 8, w: 40, u: 'kg' }, { wp: 45, r: 5, w: 100, u: 'lb' }] }]
    await start({ ...doc0(), active: null, routines: [{ id: 'r1', name: 'Legs', ex }] })
    useStore.getState().update(s => { s.active = { id: 'a1', d: '2026-12-29', start: NOW, entries: clone(s.workouts[0].entries) } }, false)
    await useStore.getState().setUnit('lb', { convert: false })
    expect(seen()).toEqual(['lb', 45, 45, 'lb', 850])
    expect(useStore.getState().S.active.entries[0].target).toMatchObject({ loadBase: 45, loadUnit: 'lb' })
    expect(useStore.getState().S.routines[0].ex[0]).toMatchObject({ weight: 100, warmupRows: [{ w: 40, u: 'lb' }, { w: 100, u: 'lb' }] })
    useStore.setState({ user: null, ready: false })
  })
  it('meets a conflict: a choice made meanwhile on another phone stays', async () => {
    srv.doc = { ...change(srv.doc, Date.now(), s => { setLoadType(s, PRESS, 'total'); setLoadType(s, LEVER, 'per_hand') }), _rev: 6 }
    await save(s => { s.restSec = 77 })
    expect([srv.conflicts, srv.puts, srv.doc.restSec]).toEqual([1, 1, 77])
    expect([loadTypeOf(srv.doc, PRESS).mode, loadTypeOf(srv.doc, LEVER).mode]).toEqual(['total', 'per_hand'])
  })
  it('an old server stores what the new app sends, and both merges keep it', () => {
    const cur = doc0(), next = change(cur, NOW, s => { setLoadType(s, PRESS, 'total', NOW) }), sent = clone(next.loadType)
    old.stamps.stampPut(cur, next, { overRead: true, stamped: true })
    expect(next.loadType).toEqual(sent)
    const theirs = change(cur, NOW + 1000, s => { s.restSec = 77 })
    for (const m of [mergeStates(next, theirs), mergeStates(theirs, next)]) expect(m.loadType).toEqual(sent)
    // The old merge knows no such map: it takes the document of the later write whole for it.
    expect(old.merge.mergeStates(next, theirs).loadType[PRESS]).toBeTruthy()
  })
})
