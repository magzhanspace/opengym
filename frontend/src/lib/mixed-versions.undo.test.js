// @vitest-environment happy-dom
//
// An undo on the server (api/changes.js) against the devices that already took the change it takes
// back: the merge of this app, and the merge of the app from 933fb38f9 itself, unpacked with git
// archive. A device that saves something else afterwards must not bring the undone value back.
//
// The older half is skipped where the commit is not in the clone (CI fetches one commit).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stampPut } from '../../../api/sync-stamps.js'
import { diffState, undoState, createJournal } from '../../../api/changes.js'
import * as merge from './sync-merge.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const FRONTEND = path.resolve(import.meta.dirname, '../..')
const REPO = path.dirname(FRONTEND)
const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true } catch { return false } })()
let dir, old
beforeAll(async () => {
  if (!has) return
  mkdirSync(path.join(REPO, 'dist'), { recursive: true })
  dir = mkdtempSync(path.join(REPO, 'dist/old-undo-'))
  const tar = path.join(dir, 'old.tar')
  execFileSync('git', ['archive', '--format=tar', '-o', tar, OLD, 'frontend/src', 'frontend/package.json', 'api', ':(exclude,glob)**/*.test.*'], { cwd: REPO })
  execFileSync('tar', ['-xf', tar, '-C', dir])
  symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(dir, 'frontend/node_modules'), 'dir')
  old = await import(/* @vite-ignore */ path.join(dir, 'frontend/src/lib/sync-merge.js'))
}, 60000)
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

const clone = v => JSON.parse(JSON.stringify(v))
const T0 = Date.now() - 9e6
const set = (w, r) => ({ w, r, done: true, type: 'normal' })
const base = () => ({
  _ts: T0, _rev: 1, unit: 'kg', restSec: 90, week: { 1: 'r1' }, dayPlan: { '2026-12-30': 'r1' }, queue: null,
  workouts: [{ id: 'w1', d: '2026-12-20', name: 'Push', note: 'mine', start: 1, end: 2, _ts: T0, entries: [{ id: '0025', sets: [set(60, 8)] }] }],
  routines: [{ id: 'r1', name: 'A', ex: [], _ts: T0 }, { id: 'r2', name: 'B', ex: [], _ts: T0 }],
  exWeights: { '0025': { w: 60, d: '2026-12-20' } }, bodyweight: [{ d: '2026-12-20', w: 80, t: T0 }], measurements: [{ d: '2026-12-20', waist: 90, t: T0 }], customEx: [],
})
// The server's side: a write by an assistant, then its undo, each as commitState stamps them.
const write = (cur, fn) => { const next = clone(cur); fn(next); stampPut(cur, next, { overRead: true, stamped: false, knows: true }); next._rev = cur._rev + 1; return next }
const undo = (before, after) => {
  let file = null
  const j = createJournal({ fileOf: () => '/nowhere/changes.json', write: (f, x) => { file = x } })
  j.record('u', before, after, { by: { kind: 'mcp', name: 'Claude' } })
  const { next, conflicts } = undoState(after, JSON.parse(file).changes.at(-1), Math.max(Date.now(), merge.highestStamp(after) + 1))
  expect(conflicts).toBeUndefined()
  stampPut(after, next, { overRead: true, stamped: false, knows: true })
  next._rev = after._rev + 1
  return next
}
const CASES = {
  'a set changed': s => { s.workouts[0].entries[0].sets[0].w = 100; s.workouts[0].name = 'Other'; delete s.workouts[0].note },
  'a workout logged, with the working weight it raised': s => { s.workouts.push({ id: 'w2', d: '2026-12-28', name: 'New', start: 5, end: 6, entries: [{ id: '0025', sets: [set(100, 5)] }] }); s.exWeights['0025'] = { w: 100, d: '2026-12-28' } },
  'a workout deleted': s => { s.workouts = [] },
  'a routine deleted, another renamed': s => { s.routines = [{ ...s.routines[1], name: 'C' }] },
  'a routine made and put on days': s => { s.routines.push({ id: 'r3', name: 'N', ex: [] }); s.week[3] = 'r3'; s.dayPlan['2026-12-31'] = 'r3'; s.dayPlan['2026-12-30'] = 'rest' },
  'a planned week': s => { s.queue = { ids: ['r1', 'r2'], since: Date.now(), startsOn: '2026-12-28' } },
  'a weigh-in added and one corrected': s => { s.bodyweight[0].w = 81; s.bodyweight.push({ d: '2026-12-28', w: 79 }) },
  'a check-in corrected': s => { s.measurements[0].waist = 85 },
}
// What counts of a document: everything but the stamps.
const META = new Set(['_ts', '_f', '_rev', '_wid', '_wids', 't', 'edited', 'deleted', '_unstamped', '_prior', 'undone'])
const bare = v => (Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !META.has(k) && x != null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, bare(x)])) : v)
const KEYS = ['workouts', 'routines', 'week', 'dayPlan', 'queue', 'exWeights', 'bodyweight', 'measurements']
const facts = s => Object.fromEntries(KEYS.map(k => [k, bare(s[k] ?? null)]))

for (const [name, lib] of [['this app', () => merge], ['the app of 933fb38f9', () => old]]) {
  describe.skipIf(name !== 'this app' && !has)('an undo on the server, and ' + name, () => {
    for (const [what, fn] of Object.entries(CASES)) {
      it(what + ' stays undone when a device that took it saves something else', () => {
        const before = base(), changed = write(before, fn)
        expect(diffState(before, changed).length).toBeGreaterThan(0)
        const undone = undo(before, changed)
        expect(facts(undone)).toEqual(facts(before))
        // The device pulled the change, then edits a setting of its own, before and after the undo.
        for (const wall of [Date.now() - 1000, Date.now() + 1000]) {
          const mine = clone(changed); mine.restSec = 45
          mine._ts = lib().stampChange(changed, mine, wall)
          const merged = lib().mergeStates(mine, clone(undone))
          expect(facts(merged)).toEqual(facts(before))
          expect(merged.restSec).toBe(45)
        }
      })
    }
  })
}
