// What an undo makes of the working weights (api/kept-weights.js) has to be what the app would have made
// of them had the assistant's change never been. So the same days are lived twice, through the app's own
// functions and merge, the server's stamps and its journal: once with a change by the assistant that is
// undone later, once without it. The weights have to come out the same.
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createJournal, undoState } from '../../../api/changes.js'
import { stampPut } from '../../../api/sync-stamps.js'
import { mergeStates, stampChange, stampWorkout, highestStamp } from './sync-merge.js'
import { beatsWeight } from './exercises.js'
import { bestWeightForEntry } from './history.js'
import { completeBackfill } from './backfill.js'
import { rebuildPrHistory, moveWorkout } from './workout-date.js'
import { appendLoggedWorkout } from './log-workout.js'
import { patchWorkout, removeWorkout, putWorkoutBack } from './workout-patch.js'
import { mergeImport } from './import-csv.js'
import { deleteWorkoutsOnly, workoutsToDelete } from './delete-workouts.js'
import { editCompletedSession, saveWorkoutEdit } from './session-edit.js'

const clone = v => JSON.parse(JSON.stringify(v))
const rng = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 } }
const HOUR = 3600000, DAY = 24 * HOUR
const T0 = Date.UTC(2026, 10, 2, 10)
const iso = ms => new Date(ms).toISOString().slice(0, 10)
const EXS = ['0025', '0017', '2265']          // the second is an assistance machine
const LOADS = [40, 45, 50, 52.5, 55, 57.5, 60, 62.5, 65, 70, 75, 85]

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
let files = 0

/** A server with its journal, and phones that sync with it as the store does. */
function world(unit, phones) {
  const file = path.join(root, 'j' + ++files + '.json')
  const w = { t: T0, doc: { _rev: 1, _ts: T0, unit, tz: 'UTC', workouts: [], routines: [], customEx: [], exWeights: {} } }
  w.journal = createJournal({ fileOf: () => file, write: (f, s) => fs.writeFileSync(f, s), now: () => w.t })
  const save = (next, by, stamped, undoes) => {
    const cur = w.doc
    stampPut(cur, next, { overRead: true, stamped, knows: !stamped, now: w.t })
    next._rev = cur._rev + 1
    const noted = w.journal.record('u', cur, next, { by: { kind: by, name: by, id: by }, undoes })
    noted?.commit()
    w.doc = next
    return noted?.id ?? null
  }
  const seen = () => { const { _prior, _unstamped, ...S } = clone(w.doc); return S }
  w.phones = Array.from({ length: phones }, () => ({ S: seen(), rev: 1, ts: T0 }))
  w.onPhone = (p, fn) => {
    const S = clone(p.S)
    fn(S)
    S._ts = Math.max(stampChange(p.S, S, w.t), p.ts + 1)
    p.S = S
  }
  w.sync = p => {
    const mine = (p.S._ts || 0) > p.ts
    if (p.rev !== w.doc._rev) p.S = mine ? mergeStates(p.S, seen()) : seen()
    if (mine) save(clone(p.S), 'app', true)
    Object.assign(p, { rev: w.doc._rev, S: seen(), ts: w.doc._ts || 0 })
  }
  w.assistant = fn => { const S = clone(w.doc); return fn(S) === false ? null : save(S, 'mcp', false) }
  w.undo = id => {
    const { entry, loads } = w.journal.target('u', w.doc, { id })
    const r = undoState(w.doc, entry, Math.max(w.t, highestStamp(w.doc) + 1), loads)
    if (r.next) save(r.next, 'mcp', false, id)
    return !!r.next
  }
  return w
}

const setsOf = (sets, start) => sets.map((s, i) => ({ ...s, done: true, ...(start ? { at: start + (i + 1) * 60000 } : {}) }))
const record = (id, start, entries, live) => ({
  id, d: iso(start), start, end: start + HOUR, name: 'W', prs: [], routineIds: [],
  entries: entries.map(([ex, sets], i) => ({ id: ex, eid: 'e_' + id + i, sets: setsOf(sets, live && start).map((s, j) => ({ ...s, sid: 's_' + id + i + j })), topW: null })),
})
// What each thing does on the copy S at "now", as the screen (or the tool) that does it.
const DO = {
  // sheets.jsx, finishing a live workout.
  finish(S, a, now) {
    const w = record(a.id, now - HOUR, a.entries, true)
    for (const e of w.entries) { const mx = bestWeightForEntry(e); if (mx > 0 && beatsWeight(e.id, mx, (S.exWeights[e.id] || {}).w || 0)) S.exWeights[e.id] = { w: mx, d: w.d } }
    S.workouts.push(w)
  },
  // sheets.jsx, one logged into the past.
  backfill(S, a, now) {
    const w = stampWorkout(record(a.id, now - a.back * DAY - 2 * HOUR, a.entries), now)
    S.workouts = rebuildPrHistory(completeBackfill(S.workouts, { backfill: {} }, w), w.entries.map(e => e.id), w)
  },
  log(S, a, now) {
    const w = record(a.id, now - a.back * DAY - a.hours * HOUR - HOUR, a.entries)
    appendLoggedWorkout(S, { workout: w, past: w.d < iso(now), customEx: [] }, { now, allowDuplicate: true })
  },
  edit(S, a, now) {
    const x = S.workouts.find(w => w.id === a.on)
    if (!x) return
    const A = editCompletedSession(S, a.on), e = A.entries[a.n % A.entries.length]
    if (a.ex) e.id = a.ex
    else e.sets[a.n % e.sets.length].w = a.w
    saveWorkoutEdit(S, now)
    S.active = null
  },
  move(S, a, now) {
    const x = S.workouts.find(w => w.id === a.on)
    if (x && x.end - a.back * DAY <= now) S.workouts = moveWorkout(S.workouts, { id: a.on }, iso(x.start - a.back * DAY), x.start - a.back * DAY, now) || S.workouts
  },
  // Another app's file: a few workouts of late, or years of them. An import leaves out the days that have
  // a workout; which those are is not the question here, so it sees none.
  import(S, a, now) {
    const had = S.workouts, first = a.many > 9 ? T0 - 9000 * DAY : now - (a.back + a.many) * DAY
    S.workouts = []
    mergeImport(S, { kind: 'workouts', customEx: [], workouts: Array.from({ length: a.many }, (_, i) => record(a.id + 'x' + i, first + i * DAY, a.sets[i % a.sets.length])) })
    S.workouts = [...had, ...S.workouts].sort((x, y) => (x.d === y.d ? x.start - y.start : x.d < y.d ? -1 : 1))
  },
  wipe(S, a, now) {
    const before = iso(now - a.back * DAY)
    // One alone reads like the Delete of that workout.
    if (workoutsToDelete(S, { before }).length > 1) deleteWorkoutsOnly(S, { before })
  },
  remove(S, a, now) {
    if (!S.workouts.some(w => w.id === a.on)) return
    const r = removeWorkout(S, a.on, { now })
    ;(S.taken ||= {})[a.on] = r
  },
}
const without = S => { const { taken, ...x } = S; return x }

/** One life: the days before, the assistant's change, what came after it, the undo, and on. */
function live(plan, { change, undone, phones = 1, unit = 'kg' }) {
  const w = world(unit, phones), bins = {}
  let id = null, second = null, blocked = false
  for (const a of plan) {
    w.t += a.wait
    // A phone with a line has read what is new before anything is done on it.
    if (a.push && a.by === 'app') w.sync(w.phones[a.phone % phones])
    const by = fn => (a.by === 'mcp' ? w.assistant : f => w.onPhone(w.phones[a.phone % phones], f))(fn)
    if (a.what === 'change') { if (change) id = w.assistant(S => { change(S, w.t); delete S.taken }) }
    else if (a.what === 'undo') { if (id && !w.undo(id)) blocked = true }
    else if (a.what === 'second') { if (undone) second = w.assistant(S => { DO[a.a.what](S, a.a, w.t); delete S.taken }) }
    else if (a.what === 'undo second') { if (second && !w.undo(second)) blocked = true }
    else if (a.what === 'sync') w.sync(w.phones[a.phone % phones])
    else if (a.what === 'restore' && w.doc.workouts.some(x => x.id === a.on)) continue
    else if (a.what === 'restore') by(S => {
      const r = bins[a.on]
      if (r && !S.workouts.some(x => x.id === a.on)) putWorkoutBack(S, r.workout, { exWeights: r.exWeights, now: w.t })
    })
    // The server sees what a push leaves, not the steps to it: one finished and then edited, moved or
    // deleted before it was ever saved is only known as it ended up.
    else if (['edit', 'move', 'remove'].includes(a.what) && !w.doc.workouts.some(x => x.id === a.on)) continue
    else by(S => { DO[a.what](S, a, w.t); if (S.taken) Object.assign(bins, S.taken); delete S.taken })
    if (a.push && a.by !== 'mcp') w.sync(w.phones[a.phone % phones])
  }
  for (let i = 0; i < 3; i++) for (const p of w.phones) { w.t += 1000; w.sync(p) }
  return { blocked, w, id, kept: w.doc.exWeights, phone: w.phones[0].S.exWeights, training: w.doc.workouts.map(x => x.id).sort() }
}

/** The days and the change, from a seed. "late": pushes wait, "phones": how many there are. */
function plan(seed, { late = 0, phones = 1, twice = false, big = false } = {}) {
  const R = rng(seed), ri = n => Math.floor(R() * n), pick = xs => xs[ri(xs.length)]
  const entries = () => Array.from({ length: 1 + ri(2) }, () => [pick(EXS), Array.from({ length: 1 + ri(2) }, () => ({ w: pick(LOADS), r: 5 }))])
  const ids = [], gone = []
  let n = 0
  const file = (many, at) => {
    const a = { ...at, by: 'app', what: 'import', id: 'iw' + ++n, many, back: ri(5), sets: Array.from({ length: 3 }, entries), push: true }
    ids.push(a.id + 'x0', ...(many > 1 ? [a.id + 'x' + (many - 1)] : []))
    return a
  }
  const some = () => {
    // No "Delete workouts only" where the change moved or took one of them: it would not find the same ones.
    let what = pick(['finish', 'finish', 'finish', 'backfill', 'log', 'log', 'edit', 'edit', 'move', 'remove', 'restore', ...(late ? [] : ['import']), ...(ids.length > 3 && !target ? ['wipe'] : [])])
    // Two copies that change the same exercise at once are the merge's own business, and it does not
    // always say what one copy alone would: here only the assistant's change meets a phone's.
    const alone = late > 0
    if (alone && what === 'log') what = 'finish'
    const at = { wait: pick([2, 5, 20, 30]) * HOUR, by: what === 'log' ? 'mcp' : what === 'finish' || what === 'backfill' || alone ? 'app' : pick(['app', 'app', 'mcp']), phone: alone && what !== 'finish' ? 0 : ri(phones), push: R() >= late }
    if (what === 'import') return file(1 + ri(3), at)
    if (what === 'finish' || what === 'backfill' || what === 'log') {
      const a = { ...at, what, id: 'w' + ++n, entries: entries(), back: what === 'log' ? pick([0, 0, 1, 4]) : 1 + ri(6), hours: ri(4) }
      ids.push(a.id)
      return a
    }
    // Saved by itself: in one push with other steps the server could not tell it from single deletions.
    if (what === 'wipe') return { ...at, by: 'app', what, back: 2 + ri(4), push: true }
    if (what === 'restore') return gone.length ? { ...at, what, on: gone.pop() } : null
    const on = pick(ids.filter(x => !gone.includes(x) && x !== target))
    if (!on) return null
    if (what === 'remove') gone.push(on)
    return { ...at, what, on, n: ri(4), w: pick(LOADS), ex: R() < 0.25 ? pick(EXS) : null, back: pick([1, 3, -1]) }
  }
  let target = null
  const days = Array.from({ length: 3 + ri(4) }, some).filter(Boolean)
  // The assistant's change: a workout of its own, or something done to one nobody touches after.
  const kinds = { log: () => { const a = { what: 'log', id: 'mine', entries: entries(), back: pick([0, 0, 2]), hours: ri(3) }; return a } }
  const here = ids.filter(x => !gone.includes(x))
  if (here.length) for (const what of ['edit', 'edit ', 'remove', 'move']) kinds[what] = () => { target = pick(here); return { what: what.trim(), on: target, n: ri(4), w: pick([...LOADS, 90, 30]), ex: R() < 0.2 ? pick(EXS) : null, back: pick([1, -1]) } }
  const a = kinds[pick(Object.keys(kinds))]()
  const after = Array.from({ length: 1 + ri(7) }, some).filter(Boolean)
  // Too many for a line of the journal (MAX_ITEMS), after the change and before the undo.
  if (big) after.splice(ri(after.length + 1), 0, file(301, { wait: HOUR, phone: 0 }))
  const sync = late ? Array.from({ length: phones }, (_, phone) => ({ what: 'sync', wait: HOUR, phone })) : []
  const other = twice ? { what: 'second', wait: HOUR, a: { what: 'log', id: 'other', entries: entries(), back: pick([0, 0, 1]), hours: 0 } } : null
  const mid = other ? [...after.slice(0, 1), other, ...after.slice(1), ...sync, { what: 'undo second', wait: HOUR }] : [...after, ...sync]
  // What a deletion took is noted by whoever deleted: the change may have hidden it, and an undo cannot
  // put it into that note, so nothing deleted before the undo is put back after it here.
  gone.length = 0
  const more = Array.from({ length: ri(3) }, some).filter(Boolean)
  return { change: (S, now) => DO[a.what](S, a, now), a, unit: pick(['kg', 'kg', 'lb']), plan: [...days, ...sync, { what: 'change', wait: 3 * HOUR }, ...mid, { what: 'undo', wait: HOUR }, ...sync, ...more] }
}

const loads = k => Object.entries(k).map(([id, v]) => id + ': ' + v.w).sort()
const BASE = Number(process.env.SYNC_FUZZ_SEED_BASE) || 0
describe('an undone change leaves the working weights as if it had never been', () => {
  const SCENARIOS = [
    ['every step saved at once', {}, 1500],
    ['with years of training imported meanwhile', { big: true }, 60],
    ['with a second change by the assistant, undone first', { twice: true }, 700],
    ['pushes that wait and meet the change in a merge', { late: 0.6 }, 700],
    ['two phones', { late: 0.5, phones: 2 }, 500],
  ]
  for (const [name, opts, seeds] of SCENARIOS) it(name, () => {
    const bad = []
    let compared = 0, hid = 0
    for (let s = 1; s <= seeds; s++) {
      const p = plan(BASE + s * 7919, opts)
      const free = live(p.plan, { ...opts, unit: p.unit })
      const real = live(p.plan, { ...opts, unit: p.unit, change: p.change, undone: true })
      // Something later changed the same records: the undo said so and took nothing back.
      if (real.blocked) continue
      compared++
      if (real.id) hid++
      if (JSON.stringify([real.training, loads(real.kept), loads(real.phone)]) !== JSON.stringify([free.training, loads(free.kept), loads(free.phone)])) bad.push({ s, a: p.a, real: [real.training, real.kept], free: [free.training, free.kept] })
    }
    expect(compared, 'enough of them were undone').toBeGreaterThan(seeds / 2)
    expect(hid).toBeGreaterThan(seeds / 3)
    // Several steps in one late push reach the server as one, in no order, and the merge with the change
    // may itself give the phone another weight than its own steps did: about one in two thousand of these
    // lives comes out different, which no reading of the pushes could tell. Nowhere else may any.
    const most = opts.late ? Math.floor(compared / 200) : 0
    expect(bad.length > most ? bad.length + ' of ' + compared + ': ' + JSON.stringify(bad.slice(0, 5)) : '').toBe('')
  }, 60000)
})
