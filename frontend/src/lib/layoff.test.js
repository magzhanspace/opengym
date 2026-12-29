// Back after a break (lib/layoff.js). Sessions are built the way the app builds them, so what is
// checked here is what opens on the screen.
import { describe, expect, it } from 'vitest'
import { daysDone, layoffOf, layoffPct } from './layoff.js'
import { buildSessionEntries } from './session-start.js'
import { progressionGuidance } from './progression-copy.js'
import { nextPrescription } from './progression.js'
import { isWarmupRow } from './workout-model.js'

const BENCH = '0025', HACK = '0743', ROW = '0027', PULLUP = '0017', PUSHUP = '0662', CURL = '0294', FLY = '0596'
const TODAY = '2026-10-29'
const ago = n => new Date(Date.parse(TODAY + 'T12:00:00Z') - n * 86400000).toISOString().slice(0, 10)
const at = iso => Date.parse(iso + 'T10:00:00')

const done = (w, r) => ({ w, r, done: true })
const log = (days, id, sets, target = {}, rid = 'r') => ({
  id: 'w' + days + rid + id, d: ago(days), start: at(ago(days)), end: at(ago(days)) + 1, routineIds: [rid],
  entries: [{ id, rid, target: { sets: sets.length, reps: 5, mode: 'reps', ...target }, sets }],
})
const state = (workouts, extra = {}) => ({ unit: 'kg', exWeights: {}, routines: [], week: {}, dayPlan: {}, workouts, ...extra })
const cfg = (id, extra = {}) => ({ id, sets: 2, reps: 5, mode: 'reps', weight: 0, ...extra })
const open = (S, c, { on = TODAY, rid = 'r', routine = {} } = {}) =>
  buildSessionEntries({ ...S, active: { d: on } }, { id: rid, name: 'A', ...routine, ex: [c] })[0]
const rows = e => e.sets.filter(s => !isWarmupRow(s)).map(s => s.w)
const twice = (w, r = 5) => [done(w, r), done(w, r)]

describe('how much comes off', () => {
  it('10 % from two weeks, 15 % from four, 25 % from eight', () => {
    expect([0, 13, 14, 27, 28, 55, 56, 400].map(layoffPct)).toEqual([0, 0, 10, 10, 15, 15, 25, 25])
  })

  it.each([[13, 'up', 102.5], [14, 'comeback', 90], [27, 'comeback', 90], [28, 'comeback', 85], [55, 'comeback', 85], [56, 'comeback', 75]])(
    '100 kg, %i days ago: %s at %d', (days, kind, weight) => {
      const e = open(state([log(days, BENCH, twice(100), { weight: 100 })]), cfg(BENCH, { weight: 100 }))
      expect([e.plan.kind, ...rows(e)]).toEqual([kind, weight, weight])
      expect(e.target.weight).toBe(weight)
    })

  // The user's own case: five weeks off, 75, 110 and 70.
  it('bench 75, hack squat 110 and row 70 after 28 days open lighter, each with its reason', () => {
    const S = state([{ id: 'w', d: ago(28), start: at(ago(28)), routineIds: ['r'], entries: [[BENCH, 75], [HACK, 110], [ROW, 70]].map(([id, w]) =>
      ({ id, rid: 'r', target: { sets: 2, reps: 5, mode: 'reps', weight: w }, sets: twice(w) })) }])
    const got = buildSessionEntries({ ...S, active: { d: TODAY } }, { id: 'r', ex: [cfg(BENCH, { weight: 75 }), cfg(HACK, { weight: 110 }), cfg(ROW, { weight: 70 })] })
    expect(got.map(e => rows(e)[0])).toEqual([65, 95, 60])
    expect(got.map(e => e.plan.layoff)).toMatchObject([{ days: 28, pct: 15, was: 75, now: 65 }, { was: 110, now: 95 }, { was: 70, now: 60 }])
    expect(progressionGuidance(got[0].plan)).toMatchObject({
      policyLabel: 'Back after a break',
      why: ['Days since last time: {0}. It was {1} {2}, start at {3} {2} (about {4} % less).', 28, 75, 'kg', 65, 15],
    })
  })

  it('assistance goes up, never down', () => {
    const e = open(state([log(30, PULLUP, twice(20), { weight: 20 })]), cfg(PULLUP, { weight: 20 }))
    expect(rows(e)[0]).toBeGreaterThan(20)
    expect(e.plan).toMatchObject({ kind: 'comeback', layoff: { of: 'help', was: 20 } })
  })

  it('reps without a load and seconds go down by the same share, never under 1', () => {
    const push = open(state([log(30, PUSHUP, twice(0, 12), { reps: 12 })]), cfg(PUSHUP, { reps: 12 }))
    expect(push.sets.map(s => s.r)).toEqual([10, 10])
    const one = open(state([log(60, PUSHUP, twice(0, 2), { reps: 2 })]), cfg(PUSHUP, { reps: 2 }))
    expect(one.sets.map(s => s.r)).toEqual([1, 1])
    const hold = open(state([log(30, PUSHUP, [{ sec: 40, done: true }], { mode: 'time', sec: 40, reps: undefined })]), cfg(PUSHUP, { mode: 'time', sets: 1, sec: 40, prog: 'time' }))
    expect(hold.plan).toMatchObject({ kind: 'comeback', sec: 34, layoff: { of: 'sec', was: 40 } })
    expect(hold.sets[0].sec).toBe(34)
  })

  it('lands on a dumbbell you own and on a weight of the stack', () => {
    const rack = { dumbbells: { kg: { weights: [3, 6, 8, 9, 11, 13, 15, 17, 18, 19, 21, 24], _ts: 1 } } }
    expect(rows(open(state([log(30, CURL, twice(21), { weight: 21 })], rack), cfg(CURL, { weight: 21 })))[0]).toBe(18)
    const stack = { stackWeights: { [FLY]: { unit: 'kg', weights: [5, 11.3, 18.1, 24.9, 31.7, 38.5, 45.3], _ts: 1 } } }
    expect(rows(open(state([log(30, FLY, twice(38.5), { weight: 38.5 })], stack), cfg(FLY, { weight: 38.5 })))[0]).toBe(31.7)
  })

  it('an empty bar is as light as a bar gets', () => {
    const e = open(state([log(60, BENCH, twice(20), { weight: 20 })]), cfg(BENCH, { weight: 20 }))
    expect(rows(e)).toEqual([20, 20])
    expect(e.plan.why[0]).toBe('Days since last time: {0}. There is nothing lighter to load than {1} {2}, so take it easy.')
  })
})

describe('which days count', () => {
  it('the last work set of this exercise, in any routine', () => {
    const S = state([log(40, BENCH, twice(100), { weight: 100 }), log(3, BENCH, twice(60), { weight: 60 }, 'light')])
    expect(layoffOf(S, BENCH, TODAY)).toBeNull()
    expect(open(S, cfg(BENCH, { weight: 100 })).plan.kind).not.toBe('comeback')
  })

  it('not another exercise, a warm-up, or a set left open', () => {
    const S = state([log(40, BENCH, twice(100)), log(5, ROW, twice(60)), log(4, BENCH, [{ ...done(40, 5), warmup: true }]), log(3, BENCH, [{ w: 100, r: 5, done: false }])])
    expect(daysDone(S, BENCH, TODAY)).toEqual([ago(40)])
    expect(layoffOf(S, BENCH, TODAY)).toEqual({ days: 40, pct: 15 })
  })

  it('counts to the day of the session, not to today', () => {
    const S = state([log(10, BENCH, twice(100), { weight: 100 })])
    expect(open(S, cfg(BENCH, { weight: 100 })).plan.kind).toBe('up')
    expect(open(S, cfg(BENCH, { weight: 100 }), { on: '2026-11-02' }).plan).toMatchObject({ kind: 'comeback', weight: 90 })
  })

  // Review P2: a preview of the 10th read the 150 of the 12th.
  it('nothing logged after the day of the session is read', () => {
    const S = state([log(30, BENCH, twice(100), { weight: 100 }), log(0, BENCH, twice(150), { weight: 150 })], { exWeights: { [BENCH]: { w: 150, d: TODAY } } })
    const e = open(S, cfg(BENCH, { weight: 100 }), { on: ago(2) })
    expect(e.plan).toMatchObject({ kind: 'comeback', weight: 85, layoff: { days: 28, was: 100 } })
    expect(rows(e)).toEqual([85, 85])
    expect(rows(open(S, cfg(BENCH, { weight: 0, sets: 2, pyramid: [8, 5] }), { on: ago(2) }))).toEqual([100, 100])
    // A second session of the same day does read the first.
    expect(rows(open(S, cfg(BENCH, { weight: 100 })))[0]).toBeGreaterThan(145)
  })

  it('seconds come down from what was held, not from what was asked', () => {
    const S = state([log(30, PUSHUP, [{ sec: 30, done: true }], { mode: 'time', sec: 120, reps: undefined })])
    const e = open(S, cfg(PUSHUP, { mode: 'time', sets: 1, sec: 120, prog: 'time' }))
    expect(e.plan).toMatchObject({ kind: 'comeback', sec: 25, layoff: { was: 30, now: 25 } })
    expect(e.sets[0].sec).toBe(25)
  })

  it('without a day the rule alone answers', () => {
    const S = state([log(100, BENCH, twice(100), { weight: 100 })])
    expect(nextPrescription(S, cfg(BENCH, { weight: 100 }), { id: 'r', ex: [] })).toMatchObject({ kind: 'up', weight: 102.5 })
  })

  it('a lift trained every two weeks on purpose is not back from a break', () => {
    const S = state([42, 28, 14].map(d => log(d, BENCH, twice(100), { weight: 100 })))
    const e = open(S, cfg(BENCH, { weight: 100 }))
    expect(e.plan.kind).toBe('up')
    expect(rows(e)).toEqual([102.5, 102.5])
    expect(e.target.comeback).toBeUndefined()
    // It says so all the same, with the lighter weight, and why the plan's own reason stands.
    expect(e.plan.layoff).toMatchObject({ days: 14, pct: 10, rhythm: true, was: 100, now: 90, applied: false })
    const said = progressionGuidance(e.plan)
    expect(said.why).toEqual(e.plan.why)
    expect(said.warn).toEqual(['Days since last time: {0}. That is your usual gap, so nothing is taken off. Consider {1} {2} (about {3} % less).', 14, 90, 'kg', 10])
    // Five weeks on, it is.
    expect(open(S, cfg(BENCH, { weight: 100 }), { on: '2026-11-20' }).plan.kind).toBe('comeback')
  })
})

describe('the usual gap: help, reps and seconds', () => {
  const every2 = (id, sets, target) => state([42, 28, 14].map(d => log(d, id, sets, target)))
  it.each([
    [PULLUP, twice(20), { weight: 20 }, {}, 'help', w => w > 20],
    [PUSHUP, twice(0, 12), { reps: 12 }, { reps: 12 }, 'reps', w => w === 10],
    [PUSHUP, [{ sec: 40, done: true }], { mode: 'time', sec: 40, reps: undefined }, { mode: 'time', sets: 1, sec: 40, prog: 'time' }, 'sec', w => w === 36],
  ])('%s', (id, sets, target, extra, of, right) => {
    const e = open(every2(id, sets, target), cfg(id, { weight: target.weight || 0, ...extra }))
    expect(e.plan.kind).not.toBe('comeback')
    expect(e.plan.layoff).toMatchObject({ of, rhythm: true, applied: false })
    expect(right(e.plan.layoff.now), String(e.plan.layoff.now)).toBe(true)
    expect(e.plan.warn[0]).toMatch(/That is your usual gap/)
  })
})

describe('a target for every set', () => {
  const PYR = { sets: 3, pyramid: [10, 8, 6] }
  const three = (...ws) => ws.map((w, i) => done(w, [10, 8, 6][i]))
  const S = state([log(30, BENCH, three(60, 80, 100), { weight: 60, ...PYR })])
  const EACH = 'Days since last time: {0}. The sets open at {1} {2}. Consider {3} {2} (about {4} % less).'
  it('without weights in the plan: says the ones of last time it opens at, and lighter ones', () => {
    const e = open(S, cfg(BENCH, PYR))
    expect(rows(e)).toEqual([60, 80, 100])
    expect(e.plan.warn).toEqual([EACH, 30, '60 · 80 · 100', 'kg', '50 · 67.5 · 85', 15])
    expect(e.plan.layoff).toMatchObject({ of: 'weight', was: [60, 80, 100], now: [50, 67.5, 85], applied: false })
    expect(open(state(S.workouts, { startFrom: 'last' }), cfg(BENCH, PYR)).plan.warn).toEqual(e.plan.warn)
  })
  it('with weights: the planned ones, and lighter than last time', () => {
    const e = open(S, cfg(BENCH, { ...PYR, pyramidWeight: [62.5, 0, 80] }))
    expect(rows(e)).toEqual([62.5, 80, 80])
    // The last set is planned under the suggestion already.
    expect(e.plan.warn).toEqual([EACH, 30, '62.5 · 80 · 80', 'kg', '50 · 67.5 · 80', 15])
    expect(open(S, cfg(BENCH, { ...PYR, pyramidWeight: [40, 60, 80] })).plan.warn).toBeUndefined()
  })
  it('one weight for all is said once; more help; fewer reps without a load', () => {
    expect(open(state([log(30, BENCH, three(60, 60, 60), { ...PYR })]), cfg(BENCH, PYR)).plan.warn).toEqual([EACH, 30, 60, 'kg', 50, 15])
    const help = open(state([log(30, PULLUP, three(20, 20, 20), PYR)]), cfg(PULLUP, PYR)).plan
    expect(help.layoff.of).toBe('help')
    expect(help.warn[4]).toBeGreaterThan(20)
    const push = open(state([log(30, PUSHUP, three(0, 0, 0), PYR)]), cfg(PUSHUP, PYR)).plan
    expect(push.warn).toEqual(['Days since last time: {0}. The sets open at {1} reps. Consider {2} (about {3} % less).', 30, '10 · 8 · 6', '8 · 6 · 5', 15])
  })
  it('a programme\'s % of 1RM is one weight, and the word is about that one', () => {
    const c = cfg(BENCH, PYR)
    const e = open(state(S.workouts, { routines: [{ id: 'r', name: 'A', ex: [c] }], programmes: { P: { id: 'P', at: 1, name: 'P', days: { 4: ['r'] }, weeks: [{ t: { [BENCH]: { pct: 85 } } }] } }, programme: { id: 'P', startedOn: '2026-10-26', cycle: 1, bump: 0 } }), c)
    expect(new Set(rows(e)).size).toBe(1)
    expect(e.plan.warn).toEqual(['Days since last time: {0}. The plan sets the weight, so it stays. Consider {1} {2} (about {3} % less).', 30, 85, 'kg', 15])
  })
})

describe('numbers that are a decision stay, with a suggestion', () => {
  const S = (extra = {}) => state([log(30, BENCH, twice(100), { weight: 100 })], extra)
  const kept = (e, w) => {
    expect(rows(e)[0]).toBe(w)
    expect(e.plan.kind).not.toBe('comeback')
    expect(e.plan.layoff).toMatchObject({ days: 30, applied: false })
    const said = progressionGuidance(e.plan)
    expect((said.warn || said.why)[0]).toMatch(/^Days since last time/)
    expect(e.target.comeback).toBeUndefined()
  }
  it('progression off', () => kept(open(S(), cfg(BENCH, { weight: 100, prog: 'off' })), 100))
  it('pyramid sets', () => kept(open(S(), cfg(BENCH, { weight: 100, sets: 2, pyramid: [8, 5] })), 100))
  it('a weight set in the plan after the last session', () => kept(open(S(), cfg(BENCH, { weight: 95, wAt: at(ago(2)) })), 95))
  it('a weight set before the last session is no decision about today', () => {
    expect(open(S(), cfg(BENCH, { weight: 100, wAt: at(ago(50)) })).plan.kind).toBe('comeback')
  })
  const programme = (week) => ({
    routines: [{ id: 'r', name: 'A', ex: [cfg(BENCH, { weight: 100 })] }],
    programmes: { P: { id: 'P', at: 1, name: 'P', days: { 4: ['r'] }, weeks: [week] } },
    programme: { id: 'P', startedOn: '2026-10-26', cycle: 1, bump: 0 },
  })
  it('a programme\'s % of 1RM', () => {
    const e = open(S(programme({ t: { [BENCH]: { pct: 85 } } })), cfg(BENCH, { weight: 100 }))
    expect(e.plan.kind).toBe('programme')
    kept(e, rows(e)[0])
    expect(rows(e)[0]).toBeGreaterThan(85)
  })
  it('a deload week is one cut, not two', () => {
    const e = open(S(programme({ deload: true })), cfg(BENCH, { weight: 100 }))
    expect(rows(e)[0]).toBe(90)
  })
})

describe('the sessions after it', () => {
  const c = cfg(BENCH, { weight: 100 })
  const first = () => {
    const S = state([log(30, BENCH, twice(100), { weight: 100 })])
    const e = open(S, c)
    return { S, e }
  }
  const train = (S, e, days, r) => ({ ...S, workouts: [...S.workouts, { id: 'n' + days, d: ago(days), start: at(ago(days)), routineIds: ['r'], entries: [{ ...e, rid: 'r', sets: e.sets.map(s => ({ ...s, r, done: true })) }] }] })

  it('go on from what was done', () => {
    const { S, e } = first()
    expect(e.target.comeback).toBe(15)
    const next = open(train(S, e, 0, 5), c, { on: '2026-10-31' })
    expect(next.plan).toMatchObject({ kind: 'up', weight: 87.5 })
    expect(next.target.comeback).toBeUndefined()
  })

  it('a missed day back is no stall', () => {
    const S = state([44, 40].map(d => log(d, BENCH, twice(100, 3), { weight: 100 })))
    const back = open(S, c, { on: ago(8) })
    expect(back.plan.kind).toBe('comeback')
    const next = open(train(S, back, 8, 3), c, { on: ago(5) })
    // Two misses before the break and one on the day back would be three in a row.
    expect(next.plan.kind).toBe('hold')
  })
})
