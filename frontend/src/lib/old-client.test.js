// Mixed versions: the app from before the ids of exercises and sets (lib/session-ids.js) keeps saving
// profiles that have them. Its own code is run here, not a copy of what it does: the commit is
// unpacked into a temporary folder and called in a plain Node process. Where the commit is not at
// hand (a shallow clone), there is nothing to run and the tests are skipped.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { patchWorkout } from './workout-patch.js'
import { withIds, needsIds } from './session-ids.js'
import { mergeStates, stampChange } from './sync-merge.js'
import { stampPut } from '../../../api/sync-stamps.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const git = args => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 30 })
const has = (() => { try { git(['cat-file', '-e', OLD + '^{commit}']); return true } catch { return false } })()

// What the old app does between a pull and a push, by its own functions, in the order its store
// calls them (useStore update: change, then stampChange).
const RUNNER = `
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const root = process.argv[2]
const lib = f => import(pathToFileURL(root + '/frontend/src/lib/' + f).href)
const { editCompletedSession, saveWorkoutEdit, editChangesNothing } = await lib('session-edit.js')
const { mergeStates, stampChange } = await lib('sync-merge.js')
const { copyRowAt } = await lib('history.js')
const { moveWorkout, setWorkoutDuration } = await lib('workout-date.js')
const { stampPut } = await import(pathToFileURL(root + '/api/sync-stamps.js').href)
const clone = v => JSON.parse(JSON.stringify(v))
let S = null
const out = []
const DO = {
  pull: a => { S = clone(a.doc) },
  change: a => {
    const prev = clone(S)
    if (a.weighIn) S.bodyweight.push(a.weighIn)
    if (a.note) { const w = S.workouts.find(x => x.id === a.note.id); w.note = a.note.text; w._ts = a.now }
    if (a.move) S.workouts = moveWorkout(S.workouts, { id: a.move.id }, a.move.d, a.move.time, a.now)
    if (a.duration) S.workouts = setWorkoutDuration(S.workouts, { id: a.duration.id }, a.duration.min, a.now)
    if (a.edit) {
      editCompletedSession(S, a.edit.id)
      const e = S.active.entries[a.edit.entry]
      if (a.edit.set) Object.assign(e.sets[a.edit.set.i], a.edit.set.values)
      if (a.edit.copy != null) e.sets = copyRowAt(e.sets, a.edit.copy).map(s => ({ ...s, done: true }))
      if (a.edit.look) out.push(editChangesNothing(S))
      saveWorkoutEdit(S, a.now)
    }
    S._ts = stampChange(prev, S, a.now)
  },
  merge: a => { S = mergeStates(S, a.doc) },
  put: a => { const doc = clone(S); stampPut(a.cur, doc, { overRead: true, stamped: a.stamped, now: a.now }); S = doc },
}
for (const step of JSON.parse(readFileSync(process.argv[3], 'utf8'))) DO[step.do](step)
process.stdout.write(JSON.stringify({ S, out }))
`

const clone = v => JSON.parse(JSON.stringify(v))
const T0 = new Date('2026-12-18T19:00:00').getTime(), NOW = T0 + 86400000
const entry = (id, w) => ({ id, sets: [{ w, r: 8, done: true }, { w, r: 7, done: true }, { w, r: 6, done: true }], topW: w, target: { id, mode: 'reps', sets: 3, reps: 8 } })
const workout = (id, d, entries) => ({ id, d, start: new Date(d + 'T18:00:00').getTime(), end: new Date(d + 'T19:00:00').getTime(), routineIds: [], routineId: null, name: 'Pull', bw: null, vol: 0, prs: [], entries })
const base = () => ({
  _ts: T0, unit: 'kg', routines: [], customEx: [], bodyweight: [], measurements: [], exWeights: { 2265: { w: 55, d: '2026-12-18' } },
  workouts: [workout('w1', '2026-12-10', [entry('2265', 50)]), workout('w2', '2026-12-18', [entry('0025', 60), entry('2265', 55)])],
})
const ids = w => w.entries.map(e => [e.eid, ...e.sets.map(s => s.sid)])
const IDS = [['e~0', 's~0.0', 's~0.1', 's~0.2'], ['e~1', 's~1.0', 's~1.1', 's~1.2']]

describe.skipIf(!has)('the app of ' + OLD.slice(0, 9), () => {
  let dir
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'opengym-old-'))
    const root = git(['rev-parse', '--show-toplevel']).toString().trim()
    const tar = execFileSync('git', ['-C', root, 'archive', OLD, 'frontend/package.json', 'frontend/src/lib', 'frontend/src/locales', 'api/package.json', 'api/shared', 'api/sync-stamps.js'], { maxBuffer: 1 << 30 })
    execFileSync('tar', ['-x', '-C', dir], { input: tar })
    writeFileSync(join(dir, 'runner.mjs'), RUNNER)
  }, 60000)
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })
  const old = steps => {
    writeFileSync(join(dir, 'steps.json'), JSON.stringify(steps))
    return JSON.parse(execFileSync(process.execPath, [join(dir, 'runner.mjs'), dir, join(dir, 'steps.json')], { maxBuffer: 1 << 30 }).toString())
  }
  // The profile on the new server after the MCP server put the row under the right exercise.
  const corrected = () => {
    const cur = base(), next = clone(cur)
    expect(patchWorkout(next, 'w2', { operations: [{ op: 'exercise_replace', eid: 'e~1', exercise: '2664' }] }, { now: NOW }).problems).toBeUndefined()
    stampPut(cur, next, { overRead: true, stamped: false, now: NOW })
    expect(ids(next.workouts[1])).toEqual(IDS)
    return next
  }
  const push = (cur, sent) => { const doc = clone(sent); stampPut(cur, doc, { overRead: true, stamped: true, now: NOW + 9000 }); return doc }

  it('pull, another change, push: every id is there', () => {
    const server = corrected()
    for (const change of [
      { weighIn: { d: '2026-12-19', w: 80 } }, { note: { id: 'w2', text: 'ok' } }, { edit: { id: 'w1', entry: 0, set: { i: 0, values: { w: 52 } } } },
      { move: { id: 'w2', d: '2026-12-17', time: '09:00' } }, { duration: { id: 'w2', min: 30 } },
    ]) {
      const doc = push(server, old([{ do: 'pull', doc: server }, { do: 'change', now: NOW + 5000, ...change }]).S)
      const w = doc.workouts.find(x => x.id === 'w2')
      expect(ids(w)).toEqual(IDS)
      expect(w.entries[1].id).toBe('2664')
      expect(doc.exWeights).toEqual(server.exWeights)
    }
  })
  it('its editor on that very workout keeps the ids of the rows, and a row it copies is told apart', () => {
    const server = corrected()
    const { S, out } = old([{ do: 'pull', doc: server }, { do: 'change', now: NOW + 5000, edit: { id: 'w2', entry: 1, set: { i: 0, values: { r: 9 } }, copy: 1, look: true } }])
    expect(out).toEqual([false])
    const w = push(server, S).workouts[1]
    expect(w.entries[1].sets.map(s => s.r)).toEqual([9, 7, 7, 6])
    expect(w.entries.map(e => e.eid)).toEqual(['e~0', 'e~1'])
    // The old app copies the id with the row. A reader gives the copy its own, the same everywhere.
    const read = withIds(w)
    expect(needsIds(read)).toBe(false)
    expect(read.entries[1].sets.map(s => s.sid)).toEqual(['s~1.0', 's~1.1', 's~1.2~1', 's~1.2'])
    expect(withIds(w)).toEqual(read)
  })
  it('opened there and saved untouched, the workout stays as it is', () => {
    const server = corrected()
    // Volume and records are written by the edit, so the old Save finds nothing to add.
    const { S, out } = old([{ do: 'pull', doc: server }, { do: 'change', now: NOW + 5000, edit: { id: 'w2', entry: 0, look: true } }])
    expect(out).toEqual([true])
    expect(S.workouts).toEqual(server.workouts)
  })
  it('a 409: its merge keeps the correction, the ids and its own change, and so does what it pushes', () => {
    const before = base(), server = corrected()
    for (const change of [{ weighIn: { d: '2026-12-19', w: 80 } }, { note: { id: 'w2', text: 'ok' } }]) {
      const { S } = old([{ do: 'pull', doc: before }, { do: 'change', now: NOW + 5000, ...change }, { do: 'merge', doc: server }])
      const doc = push(server, S)
      expect(doc.workouts).toHaveLength(2)
      expect(ids(doc.workouts[1])).toEqual(IDS)
      expect(doc.workouts[1].entries[1].id).toBe('2664')
      expect(doc.exWeights['2265'].w).toBe(50)
      if (change.note) expect(doc.workouts[1].note).toBe('ok')
      else expect(doc.bodyweight).toHaveLength(1)
      // The new app merges the same thing.
      const mine = clone(before)
      if (change.note) { mine.workouts[1].note = 'ok'; mine.workouts[1]._ts = NOW + 5000 } else mine.bodyweight.push(change.weighIn)
      mine._ts = stampChange(before, mine, NOW + 5000)
      expect(mergeStates(mine, server).workouts.map(w => w.entries)).toEqual(doc.workouts.map(w => w.entries))
    }
  })
  it('its own later edit of the same sets wins, as between any two devices, and its rows can still be named', () => {
    const before = base(), server = corrected()
    const { S } = old([{ do: 'pull', doc: before }, { do: 'change', now: NOW + 5000, edit: { id: 'w2', entry: 0, set: { i: 0, values: { w: 65 } } } }, { do: 'merge', doc: server }])
    const w = push(server, S).workouts[1]
    expect(w.entries.map(e => [e.id, e.sets[0].w])).toEqual([['0025', 65], ['2265', 55]])
    expect(ids(withIds(w))).toEqual(IDS)
  })
  it('the old server stores and reads what the new one wrote', () => {
    const server = corrected()
    for (const stamped of [true, false]) {
      const { S } = old([{ do: 'pull', doc: server }, { do: 'change', now: NOW + 5000, weighIn: { d: '2026-12-19', w: 80 } }, { do: 'put', cur: server, stamped, now: NOW + 9000 }])
      expect(S.workouts.map(w => w.entries)).toEqual(server.workouts.map(w => w.entries))
    }
  })
})
