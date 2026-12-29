// Mixed versions: the app and the server from before the wellbeing notes (lib/body-notes.js) and the
// gyms an assistant can change (lib/gym-write.js). The older code itself is run, unpacked from its
// commit into a temporary folder; without the commit (a shallow clone) the tests are skipped.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeStates, stampChange } from './sync-merge.js'
import { syncGymInventory } from './gym-inventory.js'
import { withBodyNote } from './body-notes.js'
import { activateGym, createGym, updateGym } from './gym-write.js'
import { stampPut } from '../../../api/sync-stamps.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const git = args => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 30 })
const has = (() => { try { git(['cat-file', '-e', OLD + '^{commit}']); return true } catch { return false } })()

// What the older app does between a pull and a push, in the order its store does it, and the older
// server's stamping.
const RUNNER = `
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const root = process.argv[2]
const at = f => import(pathToFileURL(root + '/' + f).href)
const { mergeStates, stampChange } = await at('frontend/src/lib/sync-merge.js')
const { syncGymInventory } = await at('frontend/src/lib/gym-inventory.js')
const { stampPut } = await at('api/sync-stamps.js')
const clone = v => JSON.parse(JSON.stringify(v))
let S = null
const DO = {
  pull: a => { S = clone(a.doc) },
  change: a => { const prev = clone(S); Object.assign(S, a.set); syncGymInventory(S, prev, a.now); S._ts = stampChange(prev, S, a.now) },
  merge: a => { S = mergeStates(S, a.doc); syncGymInventory(S, null, a.now) },
  put: a => { S = clone(a.sent); stampPut(a.cur, S, { overRead: true, stamped: true, now: a.now }) },
}
for (const step of JSON.parse(readFileSync(process.argv[3], 'utf8'))) DO[step.do](step)
process.stdout.write(JSON.stringify(S))
`

const clone = v => JSON.parse(JSON.stringify(v))
const T = 1_800_000_000_000
const base = () => syncGymInventory({
  _ts: T, unit: 'kg', restSec: 90, workouts: [], routines: [], customEx: [], bodyweight: [], measurements: [], exWeights: {}, edited: {}, plates: {}, stackWeights: {},
  dumbbells: { kg: { weights: [10, 20], _ts: T } }, equipProfiles: [{ id: 'big', name: 'Big', equipment: ['dumbbell'], accV: 3, _ts: T }], activeEquipId: 'big',
  bodyNotes: withBodyNote({}, 'a', { d: '2026-12-20', text: 'Shoulder', level: 4 }, T),
}, null, T)
const push = (cur, sent, now) => { const doc = clone(sent); stampPut(cur, doc, { overRead: true, stamped: true, now }); return doc }
// What an assistant saved over MCP: a second note, the first one closed, a gym made and switched to.
const assistant = () => {
  const cur = base(), S = clone(cur)
  S.bodyNotes = withBodyNote(withBodyNote(S.bodyNotes, 'a', { resolved: true }, T + 100), 'b', { d: '2026-12-21', text: 'Knee' }, T + 100)
  const { gym } = createGym(S, { name: 'Home', equipment: ['bench'], dumbbells: { min: 5, max: 15, step: 5 } }, { now: T + 100 })
  updateGym(S, 'big', { dumbbells: { weights: [10, 20, 30] } }, { now: T + 100 })
  activateGym(S, gym.gym_id, { now: T + 101 })
  stampPut(cur, S, { overRead: true, knows: true, now: T + 101 })
  return { S, home: gym.gym_id }
}

describe.skipIf(!has)('beside ' + OLD.slice(0, 9), () => {
  let dir
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'opengym-old-gw-'))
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
  const holds = (doc, { S, home }) => {
    expect(doc.bodyNotes).toEqual(S.bodyNotes)
    expect(doc.activeEquipId).toBe(home)
    expect(doc.dumbbells.kg.weights).toEqual([5, 10, 15])
    expect(doc.equipProfiles.find(g => g.id === 'big').dumbbells.kg.weights).toEqual([10, 20, 30])
    expect(doc.equipProfiles.find(g => g.id === home).equipment).toEqual(['bench', 'dumbbell'])
  }

  it('the older app that read them and saves something else', () => {
    const a = assistant()
    const sent = old([{ do: 'pull', doc: a.S }, { do: 'change', set: { restSec: 60 }, now: T + 500 }])
    const doc = push(a.S, sent, T + 600)
    holds(doc, a)
    expect(doc.restSec).toBe(60)
  })
  it('the older app with an older copy and a change of its own: its merge and its push take nothing back', () => {
    const a = assistant()
    const sent = old([{ do: 'pull', doc: base() }, { do: 'change', set: { restSec: 60 }, now: T + 500 }, { do: 'merge', doc: a.S, now: T + 550 }])
    const doc = push(a.S, sent, T + 600)
    holds(doc, a)
    expect(doc.restSec).toBe(60)
    // And this app, when it pulls that.
    holds(mergeStates(clone(a.S), doc), a)
  })
  it('this app on the older server: what it sends is kept, and its next merge reads it back', () => {
    const cur = base(), a = assistant()
    const S = clone(a.S)
    S._ts = stampChange(cur, S, T + 700)
    const stored = old([{ do: 'put', cur, sent: S, now: T + 701 }])
    // The app stamps its own changes with the time it saves them at.
    holds(stored, { S, home: a.home })
    const mine = clone(stored), prev = clone(stored)
    mine.bodyNotes = withBodyNote(mine.bodyNotes, 'b', { resolved: true }, T + 800)
    mine._ts = stampChange(prev, mine, T + 800)
    expect(mergeStates(mine, stored).bodyNotes.b.resolvedAt).toBe(T + 800)
  })
})
