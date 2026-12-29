// The archive and the weigh-ins in one document: each settles a merge in its own way (routines.js
// settleArchive, weigh-ins.js `gone`), on the phone and in the server's stamping. An assistant and a phone
// that was away change both at random: a removed weigh-in stays out, nothing plans what is in the
// archive, both orders of the merge agree and a second merge finds nothing to do.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stampPut } from '../../../api/sync-stamps.js'
import { mergeStates, stampChange } from './sync-merge.js'
import { archiveRoutine, unarchiveRoutine } from './routines.js'
import { isArchived } from './routine-archive.js'
import { setDayPlan } from './day-plan.js'
import { deleteBodyweight, logBodyweight } from './body-log.js'
import { readingsOf } from './weigh-ins.js'

const TODAY = '2026-10-29', T0 = new Date(2026, 9, 29, 12).getTime(), TZ = Intl.DateTimeFormat().resolvedOptions().timeZone
const DAYS = ['2026-10-26', '2026-10-27'], AHEAD = ['2026-11-05', '2026-11-06']
beforeEach(() => { vi.useFakeTimers({ now: T0 }) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
const clone = v => JSON.parse(JSON.stringify(v))
const rng = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
const base = () => ({
  unit: 'kg', tz: TZ, _ts: T0 - 9000, _rev: 1, workouts: [], exWeights: {}, customEx: [], measurements: [],
  routines: ['A', 'B', 'C'].map(id => ({ id, name: id, ex: [{ id: '0025', sets: 3, reps: 5 }] })),
  week: { 1: ['A', 'B'], 5: ['C'] }, dayPlan: { [AHEAD[0]]: ['A', 'C'], [AHEAD[1]]: 'B' },
  bodyweight: DAYS.map((d, i) => ({ d, w: 80, t: T0 - 8000, ins: [{ id: 'a' + i, at: '07:00', w: 80, t: T0 - 8000 }, { id: 'b' + i, at: '21:00', w: 82, t: T0 - 8000 }] })),
})
const planned = S => [...Object.values(S.week), ...Object.entries(S.dayPlan).filter(([d]) => d >= TODAY).map(([, v]) => v)].flat()
const ids = S => S.bodyweight.flatMap(e => readingsOf(e).map(x => e.d + '|' + x.id))
const acts = {
  archive: (S, r, now) => archiveRoutine(S, pick(r, ['A', 'B', 'C']), { today: TODAY, now }),
  back: (S, r, now) => { const away = S.routines.filter(isArchived); if (away.length) unarchiveRoutine(S, pick(r, away).id, { today: TODAY, now }) },
  plan: (S, r) => { const on = S.routines.filter(x => !isArchived(x)); if (on.length) setDayPlan(S, pick(r, AHEAD), { routine_ids: [pick(r, on).id] }, { today: TODAY }) },
  rewrite: (S, r, now) => { const date = pick(r, DAYS); deleteBodyweight(S, { date, all: true }, { now, tz: TZ }); logBodyweight(S, { date, time: '08:00', weight: 70 + Math.floor(r() * 20) }, { now, tz: TZ }) },
  remove: (S, r, now) => { const day = pick(r, DAYS), x = readingsOf(S.bodyweight.find(e => e.d === day))[0]; if (x) deleteBodyweight(S, { date: day, id: x.id }, { now, tz: TZ }) },
}
// The assistant never sees the records of the sync and leaves the marks to the server.
const byAi = (cur, fn, now) => {
  const next = clone(cur), was = cur.undone
  delete next.deleted; delete next.edited
  fn(next)
  if (was) next.undone = clone(was); else delete next.undone
  stampPut(cur, next, { overRead: true, knows: true, now })
  return next
}
const byApp = (cur, fn, now) => { const next = clone(cur); fn(next); next._ts = stampChange(cur, next, now); return next }

describe('at random, the archive and the weigh-ins together', () => {
  it('an assistant on the server and a phone that was away', () => {
    const ROUNDS = Number(globalThis.process?.env?.SEAM_ROUNDS) || 300
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const r = rng(seed), log = []
      vi.spyOn(Math, 'random').mockImplementation(r)
      let server = base(), phone = base()
      const gone = new Set()
      for (let n = 1; n <= 8; n++) {
        const ai = r() < 0.6, name = pick(r, Object.keys(acts)), now = T0 + n * 10, was = ai ? server : phone
        const next = (ai ? byAi : byApp)(was, S => acts[name](S, r, now), now)
        for (const id of ids(was)) if (!ids(next).includes(id)) gone.add(id)
        if (ai) server = next; else phone = next
        log.push([ai ? 'ai' : 'phone', name])
        if (r() < 0.2) {
          const met = mergeStates(phone, server); met._ts = Math.max(phone._ts, server._ts)
          stampPut(server, met, { overRead: true, stamped: true, now }); server = met; phone = clone(met); log.push('sync')
        }
      }
      const why = `seed ${seed}: ${JSON.stringify(log)}`, m = mergeStates(phone, server)
      expect(mergeStates(server, phone), why).toEqual(m)
      for (const S of [phone, server]) for (const x of [mergeStates(m, S), mergeStates(S, m)]) expect(x, why).toEqual(m)
      expect(ids(m).filter(id => gone.has(id)), why).toEqual([])
      for (const x of m.routines) if (isArchived(x)) expect(planned(m), why).not.toContain(x.id)
      vi.restoreAllMocks()
    }
  }, 120000)
})
