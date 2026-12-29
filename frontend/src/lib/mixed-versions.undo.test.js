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
import { readingsOf } from './weigh-ins.js'
import { syncGymInventory } from './gym-inventory.js'
import { activateGym, createGym, updateGym } from './gym-write.js'
import { bodyNotesOf, withBodyNote } from './body-notes.js'
import { logBodyweight, deleteBodyweight, logMeasurements, deleteMeasurements } from './body-log.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const FRONTEND = path.resolve(import.meta.dirname, '../..')
const REPO = path.dirname(FRONTEND)
const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true } catch { return false } })()
let dir, old, oldGyms
beforeAll(async () => {
  if (!has) return
  mkdirSync(path.join(REPO, 'dist'), { recursive: true })
  dir = mkdtempSync(path.join(REPO, 'dist/old-undo-'))
  const tar = path.join(dir, 'old.tar')
  execFileSync('git', ['archive', '--format=tar', '-o', tar, OLD, 'frontend/src', 'frontend/package.json', 'api', ':(exclude,glob)**/*.test.*'], { cwd: REPO })
  execFileSync('tar', ['-xf', tar, '-C', dir])
  symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(dir, 'frontend/node_modules'), 'dir')
  old = await import(/* @vite-ignore */ path.join(dir, 'frontend/src/lib/sync-merge.js'))
  oldGyms = await import(/* @vite-ignore */ path.join(dir, 'frontend/src/lib/gym-inventory.js'))
}, 60000)
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

const clone = v => JSON.parse(JSON.stringify(v))
const T0 = Date.now() - 9e6
const set = (w, r) => ({ w, r, done: true, type: 'normal' })
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone
const wall = (d, hm) => new Date(d + 'T' + hm + ':00').getTime()
// D1 as the app before several weigh-ins a day saved it, typed at 07:05; D2 with two of them.
const D1 = '2026-12-15', D2 = '2026-12-16'
const base = () => syncGymInventory({
  _ts: T0, _rev: 1, unit: 'kg', tz: TZ, restSec: 90, week: { 1: 'r1' }, dayPlan: { '2026-12-30': 'r1' }, queue: null,
  workouts: [{ id: 'w1', d: '2026-12-20', name: 'Push', note: 'mine', start: 1, end: 2, _ts: T0, entries: [{ id: '0025', sets: [set(60, 8)] }] }],
  routines: [{ id: 'r1', name: 'A', ex: [], _ts: T0 }, { id: 'r2', name: 'B', ex: [], _ts: T0 }],
  exWeights: { '0025': { w: 60, d: '2026-12-20' } }, bodyweight: [{ d: D1, w: 80.5, t: wall(D1, '07:05') },
    { d: D2, w: 80.2, t: wall(D2, '21:00'), ins: [{ id: 'a', at: '07:00', w: 80.2, t: wall(D2, '07:00') }, { id: 'b', at: '21:00', w: 81, t: wall(D2, '21:00') }] }, { d: '2026-12-20', w: 80, t: T0 }], measurements: [{ d: '2026-12-20', waist: 90, hips: 100, t: T0 }], customEx: [],
  equipProfiles: [{ id: 'big', name: 'Big', equipment: ['dumbbell', 'barbell'], accV: 3, _ts: T0 }, { id: 'home', name: 'Home', equipment: ['dumbbell'], accV: 3, _ts: T0, dumbbells: { kg: { weights: [5], _ts: T0 } }, plates: {}, barDefaults: {}, stackWeights: {} }],
  activeEquipId: 'big', plates: {}, stackWeights: {}, dumbbells: { kg: { weights: [10, 20], _ts: T0 } },
  bodyNotes: withBodyNote({}, 'n1', { d: '2026-12-20', text: 'Shoulder', level: 4 }, T0),
}, null, T0)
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
const ok = r => { if (r.problems) throw new Error(JSON.stringify(r.problems)) }
const CASES = {
  'a set changed': s => { s.workouts[0].entries[0].sets[0].w = 100; s.workouts[0].name = 'Other'; delete s.workouts[0].note },
  'a workout logged, with the working weight it raised': s => { s.workouts.push({ id: 'w2', d: '2026-12-28', name: 'New', start: 5, end: 6, entries: [{ id: '0025', sets: [set(100, 5)] }] }); s.exWeights['0025'] = { w: 100, d: '2026-12-28' } },
  'a workout deleted': s => { s.workouts = [] },
  'a routine deleted, another renamed': s => { s.routines = [{ ...s.routines[1], name: 'C' }] },
  'a routine made and put on days': s => { s.routines.push({ id: 'r3', name: 'N', ex: [] }); s.week[3] = 'r3'; s.dayPlan['2026-12-31'] = 'r3'; s.dayPlan['2026-12-30'] = 'rest' },
  'a planned week': s => { s.queue = { ids: ['r1', 'r2'], since: Date.now(), startsOn: '2026-12-28' } },
  'a weigh-in added and one corrected': s => { s.bodyweight[2].w = 81; s.bodyweight.push({ d: '2026-12-28', w: 79 }) },
  'a check-in corrected': s => { s.measurements[0].waist = 85 },
  'create_gym': s => ok(createGym(s, { name: 'Hotel', equipment: ['bench'], dumbbells: { weights: [2] } })),
  'update_gym, the active one': s => ok(updateGym(s, 'big', { dumbbells: { weights: [10, 20, 30] }, name: 'Bigger' })),
  'update_gym, another one': s => ok(updateGym(s, 'home', { dumbbells: { weights: [5, 15] } })),
  'set_active_gym': s => { activateGym(s, 'home') },
  'log_wellbeing_note': s => { s.bodyNotes = withBodyNote(s.bodyNotes, 'n2', { d: '2026-12-21', text: 'Knee' }) },
  'update_wellbeing_note, closed': s => { s.bodyNotes = withBodyNote(s.bodyNotes, 'n1', { resolved: true, level: 1 }) },
  'log_bodyweight, a second one on an old day': s => ok(logBodyweight(s, { date: D1, time: '21:40', weight: 82 }, { tz: TZ })),
  'log_bodyweight, a third one on a day of two': s => ok(logBodyweight(s, { date: D2, time: '12:00', weight: 82 }, { tz: TZ })),
  'log_bodyweight, an old day corrected': s => ok(logBodyweight(s, { date: D1, weight: 82 }, { tz: TZ })),
  'log_bodyweight, a new day': s => ok(logBodyweight(s, { date: '2026-12-21', time: '08:00', weight: 82 }, { tz: TZ })),
  'delete_bodyweight, one of two': s => ok(deleteBodyweight(s, { date: D2, time: '07:00' }, { tz: TZ })),
  'delete_bodyweight, whole days': s => { ok(deleteBodyweight(s, { date: D1 }, { tz: TZ })); ok(deleteBodyweight(s, { date: D2, all: true }, { tz: TZ })) },
  'log_measurements, a new check-in': s => ok(logMeasurements(s, { date: '2026-12-21', values: { waist: 85 } }, { tz: TZ })),
  'log_measurements, one more value on a day': s => ok(logMeasurements(s, { date: '2026-12-20', values: { waist: 85, chest: 101 } }, { tz: TZ })),
  'delete_measurements, a check-in': s => ok(deleteMeasurements(s, '2026-12-20')),
  'log_measurements, one value taken out': s => ok(logMeasurements(s, { date: '2026-12-20', values: { waist: null } }, { tz: TZ })),
}
// What counts of a document: everything but the stamps.
const META = new Set(['_ts', '_f', '_rev', '_wid', '_wids', 't', 'edited', 'deleted', '_unstamped', '_prior', 'undone'])
const bare = v => (Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !META.has(k) && x != null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, bare(x)])) : v)
const KEYS = ['workouts', 'routines', 'week', 'dayPlan', 'queue', 'exWeights', 'bodyweight', 'measurements', 'equipProfiles', 'activeEquipId', 'invGym', 'dumbbells', 'plates']
// A day's weigh-ins as they are read, each with its time, however the day holds them.
const weighIns = days => (days || []).map(e => [e.d, e.w, readingsOf(e).map(r => [r.id, r.at, r.w, r.src ?? null])]).sort()
const facts = s => ({ ...Object.fromEntries(KEYS.map(k => [k, bare(s[k] ?? null)])), bodyweight: weighIns(s.bodyweight), bodyNotes: bodyNotesOf(s) })

// A day's weigh-ins deleted and another one logged: a device that was away has the old ones still.
const again = { date: D2, time: '08:00', weight: 77 }
const DAY_AGAIN = {
  'in one save': s => write(s, x => { ok(deleteBodyweight(x, { date: D2, all: true }, { tz: TZ })); ok(logBodyweight(x, again, { tz: TZ })) }),
  'in two': s => write(write(s, x => ok(deleteBodyweight(x, { date: D2, all: true }, { tz: TZ }))), x => ok(logBodyweight(x, again, { tz: TZ }))),
  'the second after an undo of another': s => {
    const gone = write(s, x => ok(deleteBodyweight(x, { date: D2, all: true }, { tz: TZ })))
    return write(undo(gone, write(gone, x => ok(logBodyweight(x, { ...again, weight: 78 }, { tz: TZ })))), x => ok(logBodyweight(x, again, { tz: TZ })))
  },
}

for (const [name, lib, gyms] of [['this app', () => merge, () => syncGymInventory], ['the app of 933fb38f9', () => old, () => oldGyms.syncGymInventory]]) {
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
          gyms()(merged, mine, wall)
          // What it then sends, as the server keeps it: the notes an older app does not know are held there.
          stampPut(undone, merged, { overRead: true, stamped: true })
          expect(facts(merged)).toEqual(facts(before))
          expect(merged.restSec).toBe(45)
        }
      })
    }
    for (const [what, fn] of Object.entries(DAY_AGAIN)) {
      it('deleted weigh-ins stay deleted when the day is written again ' + what, () => {
        const before = base(), now = fn(before)
        const mine = clone(before); mine.restSec = 45
        mine._ts = lib().stampChange(before, mine, Date.now() + 1000)
        for (const [a, b] of [[mine, now], [now, mine]]) {
          const day = lib().mergeStates(clone(a), clone(b)).bodyweight.find(e => e.d === D2)
          expect([day.w, readingsOf(day).map(r => [r.at, r.w])]).toEqual([77, [['08:00', 77]]])
        }
      })
    }
    it('a weigh-in that was logged and undone stays out of a day written again', () => {
      const before = base(), had = write(before, s => ok(logBodyweight(s, { date: '2026-12-18', time: '07:00', weight: 81 }, { tz: TZ })))
      const now = write(undo(before, had), s => ok(logBodyweight(s, { date: '2026-12-18', time: '08:00', weight: 77 }, { tz: TZ })))
      const mine = clone(had); mine.restSec = 45
      mine._ts = lib().stampChange(had, mine, Date.now() + 1000)
      expect(readingsOf(lib().mergeStates(mine, clone(now)).bodyweight.find(e => e.d === '2026-12-18')).map(r => r.w)).toEqual([77])
    })
  })
}
