// A circuit with per-side stations: left, then right, one round.
import { describe, it, expect } from 'vitest'
import { stationsOf, stepAt, stepCount, startRun, tickRun, doneStep, skipStep, stopRun, runResult, logStation, trimUnlogged, stationSuggestions, plannedLength, lockCues, nextWorkAfter, PREP_SEC } from './circuit.js'
import { cueWords } from './circuit-copy.js'
import { modeOf, buildSets } from './history.js'

const CAT_COW = '4580', PLANK = '0463', SQUAT = '0043'
const hold = (sets, extra = {}, id = PLANK) => { const target = { id, sets, sec: 30, mode: 'time', side: true, ...extra }; return { id, target, sets: buildSets({ workouts: [] }, target) } }
const reps = (sets, extra = {}, id = SQUAT) => { const target = { id, sets, reps: 16, weight: 0, mode: 'reps', side: true, ...extra }; return { id, target, sets: buildSets({ workouts: [] }, target) } }
const plain = (sets, extra = {}) => ({ id: CAT_COW, target: { sets, reps: 10, mode: 'reps', ...extra }, sets: Array.from({ length: sets }, () => ({ w: 0, r: 10, done: false })) })
const stations = entries => stationsOf(entries, entries.map((_, i) => i), modeOf)
const steps = (cfg, st) => Array.from({ length: stepCount(cfg, st) }, (_, i) => stepAt(cfg, st, i)).slice(1).map(s => [s.k + (s.switch ? '!' : ''), s.m, s.side || '', s.r, s.sec])

// Plays the run to its end: `tap(step)` ends an open station after 20 s, or skips it.
function play(cfg, entries, { roundRest = 0, tap = () => 'done' } = {}) {
  const write = events => events.filter(e => e.type === 'work').forEach(e => logStation(entries, run.stations[e.m], e.r, { reps: e.reps, w: e.w, sec: e.sec, at: e.to, side: e.side }))
  let now = 0
  let run = startRun({ wid: 'w', sg: 'g', unit: entries.map((_, i) => i), cfg, stations: stations(entries), roundRest }, now)
  for (let guard = 0; guard < 200 && !run.ended; guard++) {
    const step = stepAt(run.cfg, run.stations, run.i)
    now += step.sec != null ? step.sec * 1000 : 20000
    const how = step.k === 'work' ? tap(step) : 'done'
    if (how === 'stop') now -= 5000
    const out = how === 'skip' ? skipStep(run, now) : how === 'stop' ? stopRun(run, now) : step.sec != null ? tickRun(run, now) : doneStep(run, now)
    run = out.run
    write(out.events)
  }
  return run
}

describe('the plan', () => {
  it('runs a hold twice, with ten seconds to turn over, and never longer than the gap', () => {
    const st = stations([hold(2), plain(2)])
    expect(steps({ mode: 'circuit', rounds: 2, gap: 15, roundRest: 60 }, st)).toEqual([
      ['work', 0, 'L', 0, 30], ['rest!', 0, 'R', 0, 10], ['work', 0, 'R', 0, 30], ['rest', 1, '', 0, 15], ['work', 1, '', 0, null], ['rest', 0, '', 1, 60],
      ['work', 0, 'L', 1, 30], ['rest!', 0, 'R', 1, 10], ['work', 0, 'R', 1, 30], ['rest', 1, '', 1, 15], ['work', 1, '', 1, null],
    ])
    expect(steps({ mode: 'circuit', rounds: 1, gap: 5 }, st)[1]).toEqual(['rest!', 0, 'R', 0, 5])
    expect(steps({ mode: 'circuit', rounds: 1, gap: 0 }, st).map(s => s[0] + s[2])).toEqual(['workL', 'workR', 'work'])
  })
  it('takes the exercise\'s own break between sides, or none', () => {
    const at = extra => steps({ mode: 'circuit', rounds: 1, gap: 15 }, stations([hold(1, extra)]))
    expect(at({ sideRestSec: 20 })[1]).toEqual(['rest!', 0, 'R', 0, 20])
    expect(at({ sideRestOff: true }).map(s => s[0])).toEqual(['work', 'work'])
  })
  it('counts reps per side', () => {
    expect(stations([reps(2)])[0]).toMatchObject({ side: true, reps: 8 })
    expect(steps({ mode: 'amrap', cap: 60, rounds: 1 }, []).length).toBe(0)
    const cfg = { mode: 'amrap', cap: 60 }, st = stations([reps(1), plain(1)])
    expect([1, 2, 3, 4].map(i => { const s = stepAt(cfg, st, i); return [s.m, s.side, s.r] })).toEqual([[0, 'L', 0], [0, 'R', 0], [1, undefined, 0], [0, 'L', 1]])
  })
  it('adds both sides to the planned length, and is unchanged for a run stored before sides', () => {
    const cfg = { mode: 'circuit', rounds: 2, gap: 15 }
    expect(plannedLength(cfg, stations([hold(2)]))).toBe(2 * (30 + 10 + 30))
    const old = stations([hold(2)]).map(({ side: _s, open: _o, rows: _r, ...s }) => s)
    expect(steps(cfg, old)).toEqual([['work', 0, '', 0, 30], ['work', 0, '', 1, 30]])
  })
})

describe('the session', () => {
  it('ticks each side of a hold, and one round is one round', () => {
    const entries = [hold(3), plain(3)]
    const run = play({ mode: 'circuit', rounds: 3, gap: 15 }, entries, { roundRest: 60 })
    expect(run.ended).toBe('done')
    expect(entries[0].sets.map(s => [s.side, s.sec, s.done])).toEqual([['L', 30, true], ['R', 30, true], ['L', 30, true], ['R', 30, true], ['L', 30, true], ['R', 30, true]])
    expect(entries[1].sets.map(s => s.done)).toEqual([true, true, true])
    const res = runResult(run)
    expect(res).toMatchObject({ rounds: 3, extra: 0, stations: [{ id: PLANK, done: 3 }, { id: CAT_COW, done: 3 }] })
    expect(res.roundTimes).toHaveLength(3)
  })
  it('ticks each side of a rep set with that side\'s reps', () => {
    const entries = [reps(2)]
    const run = play({ mode: 'circuit', rounds: 2, gap: 0 }, entries)
    expect(entries[0].sets.map(s => [s.r, s.done, s.sides.L.r, s.sides.L.done, s.sides.R.r, s.sides.R.done])).toEqual([[16, true, 8, true, 8, true], [16, true, 8, true, 8, true]])
    expect(runResult(run).rounds).toBe(2)
  })
  it('keeps the side that was done when the other was not', () => {
    const cfg = { mode: 'circuit', rounds: 2, gap: 0 }
    for (const make of [hold, reps]) {
      const entries = [make(2)]
      const run = play(cfg, entries, { tap: s => (s.r === 1 && s.side === 'R' ? 'stop' : 'done') })
      trimUnlogged(entries, [0])
      expect(runResult(run)).toMatchObject({ rounds: 1, stations: [{ done: 1 }] })
      if (make === hold) expect(entries[0].sets.map(s => s.side)).toEqual(['L', 'R', 'L'])
      else expect(entries[0].sets.map(s => [s.sides.L.done, s.sides.R.done])).toEqual([[true, true], [true, false]])
    }
  })
  it('a side ticked by hand before the clock stays as it was logged', () => {
    const entries = [reps(2)]
    entries[0].sets[0].sides.L = { w: 12, r: 11, done: true }
    play({ mode: 'circuit', rounds: 2, gap: 0 }, entries)
    const [a, b, c] = entries[0].sets
    expect(a.sides.L).toEqual({ w: 12, r: 11, done: true })
    expect([a.sides.R.done, b.sides.L.done, b.sides.R.done, c.sides.L.done, c.sides.R.done]).toEqual([true, true, true, true, false])
  })
  it('grows the rows of an AMRAP two sides at a time', () => {
    const entries = [hold(1), reps(1)]
    play({ mode: 'amrap', cap: 210 }, entries)
    trimUnlogged(entries, [0, 1])
    expect(entries[0].sets.map(s => s.side)).toEqual(['L', 'R', 'L', 'R'])
    expect(entries[1].sets).toHaveLength(2)
    expect(entries[1].sets.every(s => s.sides.L.done && s.sides.R.done && s.r === 16)).toBe(true)
  })
  it('one step for both sides (an EMOM minute) logs both', () => {
    const entries = [reps(2)]
    play({ mode: 'emom', every: 60, count: 2 }, entries)
    expect(entries[0].sets.map(s => [s.sides.L.r, s.sides.R.r, s.done])).toEqual([[8, 8, true], [8, 8, true]])
  })
})

describe('after and around it', () => {
  it('suggests a rep a side more, stored for both, and nothing for what stays as planned', () => {
    const cfg = { mode: 'circuit', rounds: 1, gap: 0 }
    const after = entry => { const e = [entry]; return stationSuggestions(play(cfg, e), e) }
    expect(after(reps(1))).toEqual([{ idx: 0, id: SQUAT, field: 'reps', from: 8, to: 9, value: 18 }])
    expect(after(reps(1, { prog: 'off' }))).toEqual([])
    expect(after(reps(1, {}, CAT_COW))).toEqual([])
    expect(after(hold(1, {}, CAT_COW))).toEqual([])
    expect(after(plain(1))).toEqual([])
  })
  it('says the side, and to turn over', () => {
    const cfg = { mode: 'circuit', rounds: 2, gap: 15 }, st = stations([hold(2)])
    const run = { ...startRun({ wid: 'w', sg: 'g', unit: [0], cfg, stations: st }, 0) }
    const plan = lockCues(run, cueWords, () => 'Side plank')
    expect([plan.title, ...plan.cues.map(c => c.title)].slice(0, 5)).toEqual(['Go! Side plank, Left', 'Switch sides', 'Go! Side plank, Right', 'Round 2. Go! Side plank, Left', 'Switch sides'])
    expect(plan.at).toBe(PREP_SEC * 1000)
    expect(nextWorkAfter(cfg, st, 1)).toMatchObject({ side: 'R', r: 0 })
  })
})
