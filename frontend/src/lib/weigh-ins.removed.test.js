// @vitest-environment happy-dom
//
// A weigh-in that was removed stays removed, whatever became of its day since: taken out one by one or
// with the day, written again, taken out again, undone, by the app, by an assistant over the server, or
// in a merge. Held against every copy of the log there ever was, in both orders of the merge, here and in
// the app from 933fb38f9 (skipped where that commit is not in the clone).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { stampPut } from '../../../api/sync-stamps.js'
import { createJournal, undoState } from '../../../api/changes.js'
import * as merge from './sync-merge.js'
import { GONE_MAX, addWeighIn, editWeighIn, readingsOf, removeWeighIn, restoreWeighIn } from './weigh-ins.js'
import { deleteBodyweight, logBodyweight } from './body-log.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const FRONTEND = path.resolve(import.meta.dirname, '../..'), REPO = path.dirname(FRONTEND)
const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true } catch { return false } })()
let dir, old
beforeAll(async () => {
  if (!has) return
  mkdirSync(path.join(REPO, 'dist'), { recursive: true })
  dir = mkdtempSync(path.join(REPO, 'dist/old-weigh-'))
  const tar = path.join(dir, 'old.tar')
  execFileSync('git', ['archive', '--format=tar', '-o', tar, OLD, 'frontend/src', 'frontend/package.json', 'api', ':(exclude,glob)**/*.test.*'], { cwd: REPO })
  execFileSync('tar', ['-xf', tar, '-C', dir])
  symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(dir, 'frontend/node_modules'), 'dir')
  old = await import(/* @vite-ignore */ path.join(dir, 'frontend/src/lib/sync-merge.js'))
}, 60000)
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

const clone = v => JSON.parse(JSON.stringify(v))
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone
const D = '2026-12-15', E = '2026-12-16'
const T = new Date(E + 'T23:00:00').getTime()
const ids = S => (S.bodyweight || []).flatMap(e => readingsOf(e).map(r => e.d + '|' + r.id)).sort()
const weights = (S, d = D) => readingsOf((S.bodyweight || []).find(e => e.d === d)).map(r => r.w)
const doc = (days = [{ d: D, w: 80, t: T - 2000, ins: [{ id: 'a', at: '07:00', w: 80, t: T - 2000 }, { id: 'b', at: '21:00', w: 82, t: T - 2000 }] }, { d: E, w: 81, t: T - 1500 }]) =>
  ({ _ts: T - 1000, _rev: 1, unit: 'kg', tz: TZ, restSec: 90, bodyweight: days, measurements: [], workouts: [], routines: [], customEx: [] })

// The three that write: the app (stamped here, noted by the server), an assistant with a token (which
// never sees the record of removals), and an undo on the server.
const stored = (cur, next, how) => { stampPut(cur, next, { overRead: true, ...how }); next._rev = cur._rev + 1; return next }
const byApp = (cur, fn, now) => { const next = clone(cur); fn(next); next._ts = merge.stampChange(cur, next, now); return stored(cur, next, { stamped: true, now }) }
const byAi = (cur, fn, now) => { const next = clone(cur); delete next.deleted; delete next.edited; fn(next); return stored(cur, next, { knows: true, now }) }
const undone = (before, after) => {
  let file = null
  const j = createJournal({ fileOf: () => '/nowhere/changes.json', write: (f, x) => { file = x } })
  j.record('u', before, after, { by: { kind: 'mcp', name: 'Claude' } })
  if (!file) return after   // nothing in it to take back
  const { next } = undoState(after, JSON.parse(file).changes.at(-1), merge.highestStamp(after) + 1)
  return next ? stored(after, next, { knows: true, now: merge.highestStamp(after) + 1 }) : after
}
const replaceAll = (S, w, now, d = D) => { deleteBodyweight(S, { date: d, all: true }, { now, tz: TZ }); logBodyweight(S, { date: d, time: '08:00', weight: w }, { now, tz: TZ }) }
// Another setting changed on the copy, now or long ago, so that either of the two is the newer one.
const offline = (S, ts) => { const x = clone(S); x.restSec = 60; merge.stampChange(S, x, ts); x._ts = ts; return x }
const merges = () => [['now', merge.mergeStates], ...(old ? [['933fb38f9', old.mergeStates]] : [])]
const both = (a, b, check, all = merges()) => { for (const [v, m] of all) for (const [x, y, o] of [[a, b, 'a,b'], [b, a, 'b,a']]) check(m(clone(x), clone(y)), v + ' ' + o) }

describe('a day written again and again', () => {
  for (const [who, by] of [['the app', byApp], ['an assistant', byAi]]) {
    it('by ' + who + ': what each change took out stays out', () => {
      const was = doc()
      let cur = by(was, s => replaceAll(s, 77, T), T)
      cur = by(cur, s => replaceAll(s, 78, T + 10), T + 10)
      both(cur, offline(was, T + 99), (r, v) => expect(weights(r), v).toEqual([78]))
      cur = by(cur, s => replaceAll(s, 79, T + 20), T + 20)
      both(cur, offline(was, T + 99), (r, v) => expect(weights(r), v).toEqual([79]))
    })
    it('by ' + who + ': one taken out first, then the rest replaced', () => {
      const was = doc()
      let cur = by(was, s => removeWeighIn(s, D, 'a', T), T)
      cur = by(cur, s => replaceAll(s, 78, T + 10), T + 10)
      both(cur, offline(was, T + 99), (r, v) => expect(weights(r), v).toEqual([78]))
    })
  }
  it('by one and then the other, with the day away in between', () => {
    const was = doc()
    let cur = byAi(was, s => replaceAll(s, 77, T), T)
    cur = byApp(cur, s => { s.bodyweight = s.bodyweight.filter(b => b.d !== D) }, T + 10)
    cur = byAi(cur, s => logBodyweight(s, { date: D, time: '08:00', weight: 78 }, { now: T + 20, tz: TZ }), T + 20)
    both(cur, offline(was, T + 99), (r, v) => expect(weights(r), v).toEqual([78]))
    cur = byApp(cur, s => replaceAll(s, 79, T + 30), T + 30)
    both(cur, offline(was, T + 99), (r, v) => expect(weights(r), v).toEqual([79]))
  })
})

describe('the removals outlive the day', () => {
  it('two copies that each took out the other one\'s last reading leave none, and a third brings none back', () => {
    const was = doc()
    const a = byApp(was, s => removeWeighIn(s, D, 'a', T), T), b = byApp(was, s => removeWeighIn(s, D, 'b', T), T)
    both(a, b, (none, v) => {
      expect(weights(none), v).toEqual([])
      both(none, offline(was, T + 99), (r, w) => expect(weights(r), v + ' ' + w).toEqual([]), [['now', merge.mergeStates]])
    }, [['now', merge.mergeStates]])
  })
  it('a day removed here and corrected there: the corrected reading stays, the other does not come back with it', () => {
    const was = doc()
    const away = byApp(was, s => { s.bodyweight = s.bodyweight.filter(e => e.d !== D) }, T)
    const there = byApp(was, s => editWeighIn(s, D, 'b', { w: 83 }, T + 50), T + 50)
    both(away, there, (r, v) => expect(weights(r), v).toEqual([83]), [['now', merge.mergeStates]])
  })
  it('a day without readings of its own (an older app wrote it) keeps the marks it had', () => {
    const was = doc()
    let cur = byApp(was, s => removeWeighIn(s, D, 'a', T), T)
    cur = stored(cur, { ...clone(cur), bodyweight: cur.bodyweight.map(e => (e.d === D ? { d: D, w: 79, t: T + 50 } : e)) }, { now: T + 50 })
    both(cur, offline(was, T + 99), (r, v) => expect(ids(r), v).not.toContain(D + '|a'))
  })
  it('an Undo, a restored backup and a second import bring back what they are asked to', () => {
    const was = doc()
    let u
    const gone = byApp(was, s => { u = removeWeighIn(s, D, 'a', T) }, T)
    const back = byApp(gone, s => restoreWeighIn(s, u, T + 10), T + 10)
    both(back, offline(gone, T + 99), (r, v) => expect(weights(r), v).toEqual([80, 82]))
    const none = byApp(was, s => { s.bodyweight = [] }, T)
    const next = clone(was)
    merge.stampRestore(next, [none], T + 20)
    merge.stampReplace(next, [none], T + 20)
    next._ts = T + 20
    both(next, offline(none, T + 99), (r, v) => expect(weights(r), v).toEqual([80, 82]))
    const one = clone(was)
    merge.stampRestore(one, [gone], T + 20)
    merge.stampReplace(one, [gone], T + 20)
    one._ts = T + 20
    both(one, offline(gone, T + 99), (r, v) => expect(weights(r), v).toEqual([80, 82]))
    // The same file read in again: its readings have the ids and the time they had.
    const again = byApp(gone, s => addWeighIn(s, { d: D, at: '07:00', w: 80, t: T - 2000, id: 'a', src: 'import' }), T + 30)
    both(again, offline(gone, T + 99), (r, v) => expect(weights(r), v).toEqual([80, 82]))
  })
  it('a day keeps the newest marks only, the same ones on both sides and in both orders', () => {
    const was = doc()
    let app = clone(was), ai = clone(was)
    for (let i = 0; i < GONE_MAX + 40; i++) {
      const now = T + i * 10
      app = byApp(app, s => replaceAll(s, 70 + (i % 9), now), now)
      ai = byAi(ai, s => replaceAll(s, 70 + (i % 9), now), now)
    }
    for (const S of [app, ai]) expect(Object.keys(S.bodyweight.find(e => e.d === D).gone)).toHaveLength(GONE_MAX)
    const [x, y] = [merge.mergeStates(clone(app), clone(ai)), merge.mergeStates(clone(ai), clone(app))].map(S => S.bodyweight.find(e => e.d === D).gone)
    expect(Object.keys(x)).toHaveLength(GONE_MAX)
    expect(x).toEqual(y)
  }, 60000)
})

function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 } }
describe('any chain of changes', () => {
  afterEach(() => vi.restoreAllMocks())
  // Every state the log was in is kept as a phone that has been away since. Whatever is in one of them
  // and not in the log now was removed, so a merge has to come to exactly the readings of now.
  const step = (R, S, now) => {
    const d = R() < 0.75 ? D : E, some = (S.bodyweight || []).filter(e => e.d === d).flatMap(readingsOf)
    const pick = some[Math.floor(R() * some.length)], w = 70 + Math.floor(R() * 200) / 10
    const at = '0' + Math.floor(R() * 10) + ':' + (R() < 0.5 ? '00' : '30')
    const how = R()
    if (how < 0.3 || !pick) addWeighIn(S, { d, at, w, t: now })
    else if (how < 0.5) removeWeighIn(S, d, pick.id, now)
    else if (how < 0.65) editWeighIn(S, d, pick.id, { w, ...(R() < 0.3 ? { at } : {}), ...(R() < 0.2 ? { d: d === D ? E : D } : {}) }, now)
    else if (how < 0.75) S.bodyweight = S.bodyweight.filter(e => e.d !== d)
    else replaceAll(S, w, now, d)
  }
  it('against every copy from before, in both orders, a third copy too', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const R = rng(seed * 7919), log = [doc()]
      vi.spyOn(Math, 'random').mockImplementation(R)   // the ids of new readings
      const trail = []
      let last = null
      for (let i = 1; i <= 9; i++) {
        const cur = log.at(-1), now = T + i * 1000 - Math.floor(R() * 3000), who = R()
        let next
        const fn = s => { for (let n = 1 + Math.floor(R() * 3); n > 0; n--) step(R, s, now) }
        if (who < 0.4) { next = byApp(cur, fn, now); trail.push('app') }
        else if (who < 0.8 || !last) { next = byAi(cur, fn, now); trail.push('ai') }
        else { next = undone(last, cur); trail.push('undo') }
        last = cur
        log.push(next)
        const third = offline(log[Math.floor(R() * log.length)], now + 5)
        for (const was of log.slice(0, -1)) {
          const away = offline(was, R() < 0.5 ? T + 1e6 : T - 1e6)
          both(next, away, (r, v) => {
            const say = 'seed ' + seed + ' ' + trail.join(' ') + ' ' + v
            expect(ids(r), say).toEqual(ids(next))
            both(r, third, (q, u) => expect(ids(q), say + ' then ' + u).toEqual(ids(next)), [['now', merge.mergeStates]])
          }, [['now', merge.mergeStates]])
          // An older app knows the marks on a day and not the ones of a day that is gone.
          if (old) both(next, away, (r, v) => {
            const days = new Set(next.bodyweight.map(e => e.d)), of = S => ids(S).filter(k => days.has(k.slice(0, 10)))
            expect(of(r), 'seed ' + seed + ' ' + trail.join(' ') + ' ' + v).toEqual(of(next))
          }, merges().slice(1))
        }
      }
    }
  }, 120000)
  it('a phone that corrected one reading while away brings back that one at most', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const R = rng(seed * 104729), start = doc()
      vi.spyOn(Math, 'random').mockImplementation(R)
      let cur = start
      for (let i = 1; i <= 5; i++) { const now = T + i * 1000; cur = (R() < 0.5 ? byApp : byAi)(cur, s => step(R, s, now), now) }
      const mine = R() < 0.5 ? 'a' : 'b'
      const away = byApp(start, s => editWeighIn(s, D, mine, { w: 90 }, T + Math.floor(R() * 6000)), T)
      both(cur, away, (r, v) => {
        const extra = ids(r).filter(k => !ids(cur).includes(k))
        expect(extra.filter(k => k !== D + '|' + mine), 'seed ' + seed + ' ' + v).toEqual([])
        expect(ids(cur).filter(k => !ids(r).includes(k)), 'seed ' + seed + ' ' + v).toEqual([])
      }, [['now', merge.mergeStates]])
    }
  }, 60000)
})
