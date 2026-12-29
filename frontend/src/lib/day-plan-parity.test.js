// api/queue.js and api/nudge.js are hand copies of the rules here (queue.js, history.js, nudge.js).
// They must name the same routines for the same date, or the reminder asks for one session and Home
// shows another. The named cases also run on the server's side (api/test/day-plan.test.js).
import { describe, expect, it } from 'vitest'
import * as api from '../../../api/queue.js'
import { nudgeIdsFor } from '../../../api/nudge.js'
import { CASES, routines } from '../../../api/test/day-plan-cases.mjs'
import { effectiveRoutineIds } from './history.js'
import { pinState, queueLiveOn } from './queue.js'
import { nudgeFor } from './nudge.js'

describe('the shared cases', () => {
  for (const [name, S, iso, plan, nudge = plan.length ? plan : null] of CASES) {
    it(name, () => {
      expect(effectiveRoutineIds(S, iso, iso)).toEqual(plan)
      expect(nudgeFor(S, iso)).toEqual(nudge)
    })
  }
})

describe('both copies agree', () => {
  function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 } }
  const DAYS = Array.from({ length: 12 }, (_, i) => `2026-09-${String(4 + i).padStart(2, '0')}`)
  it('on random plans, coach weeks, skips and logs', () => {
    for (let seed = 1; seed <= 600; seed++) {
      const R = rng(seed * 7919)
      const pick = xs => xs[Math.floor(R() * xs.length)]
      const IDS = ['a', 'b', 'c', 'own', 'gone']
      const some = () => IDS.filter(() => R() < 0.4)
      const since = pick([0, Date.parse('2026-09-05T12:00:00Z'), Date.parse('2026-09-07T12:00:00Z')])
      const S = {
        routines: routines.filter(() => R() < 0.9).map(r => (R() < 0.15 ? { ...r, archivedAt: pick([5, 0, '9']) } : r)),
        week: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].filter(() => R() < 0.5).map(d => [d, R() < 0.3 ? pick(IDS) : some()])),
        dayPlan: Object.fromEntries(DAYS.filter(() => R() < 0.4).map(d => [d, pick(['rest', pick(IDS), some(), some()])])),
        workouts: DAYS.filter(() => R() < 0.3).map(d => ({ id: d, d, start: Date.parse(d + 'T10:00:00Z'), routineIds: some(), name: pick(['Push', 'Pull + Core', '']) })),
        queue: R() < 0.7 ? {
          ids: some(), since, ...(R() < 0.8 ? { startsOn: pick(['2026-09-05', '2026-09-08']) } : {}), ...(R() < 0.2 ? { strict: true } : {}),
          ...(R() < 0.6 ? { skipped: some().map(id => ({ id, at: since + pick([-1, 0, 5]) })) } : {}),
        } : null,
      }
      // The missing startsOn falls back to a zone's date: pinned to noon UTC, where both agree.
      for (const d of DAYS) {
        const at = `seed ${seed}, ${d}`
        expect(api.effectiveRoutineIds(S, d), at).toEqual(effectiveRoutineIds(S, d, d))
        expect(api.queueLiveOn(S, d), at).toBe(queueLiveOn(S, d, d))
        expect(nudgeIdsFor(S, d), at).toEqual(nudgeFor(S, d))
        for (const id of IDS) expect(api.pinState(S, id, d), at).toBe(pinState(S, id, d))
      }
    }
  })
})
