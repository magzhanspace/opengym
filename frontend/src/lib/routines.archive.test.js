// A copy, the archive and the order of routines (lib/routines.js), as Plan and the MCP server use them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { archiveRoutine, duplicateRoutine, reorderRoutines, unarchiveRoutine } from './routines.js'
import { activeRoutines, isArchived } from './routine-archive.js'
import { effectiveRoutineIds } from './history.js'
import { endProgramme, programmeRoutineIds, saveProgramme, startProgramme } from './programmes.js'
import { chooseRotation, loopAt, refillAfter, saveRotation, segmentAt, sequenceOf } from './rotation.js'
import { overrideOn, queueOf, weekTally } from './queue.js'
import { loadOfWeeklyPlan } from './muscles.js'
import { setDayPlan, setWeekPlan } from './day-plan.js'
import { buildPlanBundle } from './plan-share.js'
import { mergeStates, stampChange } from './sync-merge.js'

const TODAY = '2026-10-29'   // a Thursday
const now = new Date(2026, 9, 29, 12).getTime()
const at = { today: TODAY, now }
const state = (extra = {}) => ({
  unit: 'kg', workouts: [{ id: 'w1', d: '2026-10-22', start: 1, routineIds: ['B'], name: 'Pull', entries: [] }], exWeights: {}, customEx: [],
  routines: ['A', 'B', 'C', 'D'].map((id, i) => ({ id, name: ['Push', 'Pull', 'Legs', 'Arms'][i], ex: [{ id: '0025', sets: 3, reps: 5 }] })),
  week: { 1: ['A'], 4: ['A', 'B'], 5: 'B' },
  dayPlan: { '2026-10-20': 'B', '2026-10-30': 'B', '2026-11-02': ['C', 'B'], '2026-11-03': 'C' }, ...extra,
})
const ids = S => activeRoutines(S).map(r => r.id)

describe('duplicateRoutine', () => {
  it('puts the copy right below, on no weekday, with everything in it', () => {
    const S = state()
    S.routines[1].folder = 'Block'
    const copy = duplicateRoutine(S, 'B')
    expect(S.routines.map(r => r.name)).toEqual(['Push', 'Pull', 'Pull (Copy)', 'Legs', 'Arms'])
    expect(copy).toMatchObject({ folder: 'Block', ex: S.routines[1].ex })
    expect(copy.id).not.toBe('B')
    expect(copy.ex).not.toBe(S.routines[1].ex)
    expect(S.week).toEqual(state().week)
  })
  it('counts on past a copy there already, or takes the name given', () => {
    const S = state()
    duplicateRoutine(S, 'A')
    expect(duplicateRoutine(S, 'A').name).toBe('Push (Copy 2)')
    expect(duplicateRoutine(S, 'A', { name: 'Heavy push' }).name).toBe('Heavy push')
    expect(new Set(S.routines.map(r => r.id)).size).toBe(S.routines.length)
  })
  it('a copy of an archived routine is one to use; an unknown id makes none', () => {
    const S = state()
    archiveRoutine(S, 'C', at)
    expect(isArchived(duplicateRoutine(S, 'C'))).toBe(false)
    expect(duplicateRoutine(S, 'nope')).toBeNull()
  })
})

describe('archiveRoutine', () => {
  it('comes off every weekday and the dates from today on, and keeps itself, the past and its workouts', () => {
    const S = state()
    const r = archiveRoutine(S, 'B', at)
    expect(r).toMatchObject({ changed: true, weekdays: [4, 5], dates: ['2026-10-30', '2026-11-02'], loop: false })
    expect(S.week).toEqual({ 1: ['A'], 4: ['A'] })
    expect(S.dayPlan).toEqual({ '2026-10-20': 'B', '2026-11-02': ['C'], '2026-11-03': 'C' })
    expect(S.routines.find(x => x.id === 'B')).toEqual({ ...state().routines[1], archivedAt: now })
    expect(ids(S)).toEqual(['A', 'C', 'D'])
    expect(S.workouts).toEqual(state().workouts)
    expect(archiveRoutine(S, 'B', at).changed).toBe(false)
  })

  it('back from the archive it is in its place, on no day', () => {
    const S = state()
    archiveRoutine(S, 'B', at)
    expect(unarchiveRoutine(S, 'B')).toMatchObject({ changed: true })
    expect(ids(S)).toEqual(['A', 'B', 'C', 'D'])
    expect(S.week).toEqual({ 1: ['A'], 4: ['A'] })
    expect('archivedAt' in S.routines[1]).toBe(false)
    expect(unarchiveRoutine(S, 'B').changed).toBe(false)
  })

  it('is refused while the running programme uses it, and taken out of the plan that comes back after one', () => {
    const S = state()
    saveProgramme(S, { id: 'P', name: 'Block', at: 1, days: { 1: ['A'], 3: ['C'] }, weeks: [{}, {}] })
    startProgramme(S, 'P', TODAY, now)
    const no = archiveRoutine(S, 'A', at)
    expect(no.problems).toMatchObject([{ code: 'in-programme', field: 'routine_id' }])
    expect(no.problems[0].problem).toContain('Block')
    expect(isArchived(S.routines[0])).toBe(false)
    expect(archiveRoutine(S, 'B', at).changed).toBe(true)
    endProgramme(S, TODAY, now)
    expect(S.week).toEqual({ 1: ['A'], 4: ['A'] })
    // A programme that is not running does not hold it, and starts without it.
    expect(archiveRoutine(S, 'A', at).changed).toBe(true)
    expect(programmeRoutineIds(S, S.programmes.P)).toEqual(['C'])
    startProgramme(S, 'P', TODAY, now)
    expect(S.week).toEqual({ 3: ['C'] })
  })

  it('leaves the loop, whose round goes on, and a loop with rest days', () => {
    const S = state({ week: {}, dayPlan: {}, workouts: [] })
    saveRotation(S, ['A', 'B', 'C'], '', TODAY, now)
    const since = queueOf(S).since
    expect(archiveRoutine(S, 'B', at).loop).toBe(true)
    expect(S.rotation.sequence).toEqual(['A', 'C'])
    expect(queueOf(S)).toMatchObject({ ids: ['A', 'C'], since })

    const L = state({ week: {}, dayPlan: {}, workouts: [] })
    saveRotation(L, ['A', 'B', 'rest', 'B', 'C'], '', TODAY, now)
    archiveRoutine(L, 'B', at)
    expect(L.rotation.sequence).toEqual(['A', 'rest', 'C'])
    archiveRoutine(L, 'A', at)
    archiveRoutine(L, 'C', at)
    expect(L.rotation.sequence).toEqual([])
    expect(effectiveRoutineIds(L, TODAY, TODAY)).toEqual([])
    expect(chooseRotation(L, TODAY, now)).toBe(false)
  })

  describe('the running segment of a loop goes on', () => {
    const loop = (sequence, at, ids, extra = {}) => state({ week: {}, dayPlan: {}, workouts: [], rotation: { id: 'L', sequence, label: '', at }, queue: { ids, since: now - 1000, startsOn: '2026-10-28', label: '', rotationId: 'L' }, ...extra })
    const runs = S => segmentAt(S.rotation.sequence, S.rotation.at).ids

    it('a session of another segment gone: the pass, its start and the dates of the others stay', () => {
      const S = loop(['A', 'rest', 'B', 'C'], 2, ['B', 'C'], { dayPlan: { '2026-10-20': 'A', '2026-11-05': 'A', '2026-12-31': 'B' } })
      const r = archiveRoutine(S, 'A', at)
      expect(r).toMatchObject({ changed: true, loop: true, dates: ['2026-11-05'] })
      expect(S.rotation).toMatchObject({ sequence: ['rest', 'B', 'C'], at: 1 })
      expect(S.queue).toEqual({ ids: ['B', 'C'], since: now - 1000, startsOn: '2026-10-28', label: '', rotationId: 'L' })
      expect(S.dayPlan).toEqual({ '2026-10-20': 'A', '2026-12-31': 'B' })
      // The round goes on where it was: C is still to do, then the rest day, then B again.
      const done = id => { const w = { id: 'w' + id, d: TODAY, start: now + 5, routineIds: [id], name: id, entries: [] }; S.workouts.push(w); return refillAfter(S, w, TODAY, now + 10) }
      expect(done('B')).toBe(false)
      expect(done('C')).toBe(true)
      expect(S.queue).toMatchObject({ ids: ['B', 'C'], startsOn: '2026-10-31' })
    })
    it('a session of the running segment gone: the rest of it stays', () => {
      const S = loop(['A', 'rest', 'B', 'C', 'rest', 'D'], 2, ['B', 'C'], { dayPlan: { '2026-11-01': ['D', 'B'], '2026-11-02': 'C' } })
      archiveRoutine(S, 'B', at)
      expect(S.rotation).toMatchObject({ sequence: ['A', 'rest', 'C', 'rest', 'D'], at: 2 })
      expect(S.queue).toMatchObject({ ids: ['C'], since: now - 1000 })
      expect(S.dayPlan).toEqual({ '2026-11-01': ['D'], '2026-11-02': 'C' })
    })
    it('the whole running segment gone: the next one, not the first', () => {
      const S = loop(['A', 'rest', 'B', 'rest', 'C'], 2, ['B'])
      archiveRoutine(S, 'B', at)
      expect(runs(S)).toEqual(['C'])
      expect(S.queue.ids).toEqual(['C'])
      const last = loop(['A', 'rest', 'B'], 2, ['B'])
      archiveRoutine(last, 'B', at)
      expect([runs(last), last.queue.ids]).toEqual([['A'], ['A']])
    })
    it('a loop left with neither rest nor repeat begins with the session that was next', () => {
      const S = loop(['A', 'B', 'A', 'C'], 2, ['A', 'C'], { dayPlan: { '2026-12-31': 'B' } })
      archiveRoutine(S, 'A', at)
      expect(S.rotation.sequence).toEqual(['C', 'B'])
      expect(queueOf(S).ids).toEqual(['C', 'B'])
      expect(S.dayPlan).toEqual({ '2026-12-31': 'B' })
    })
    it('a pass the archive completes moves on, and the dates of the others stay', () => {
      const S = loop(['A', 'rest', 'B', 'C'], 2, ['B', 'C'], { dayPlan: { '2026-11-02': 'A', '2026-12-30': 'A', '2026-12-31': 'D' } })
      S.workouts.push({ id: 'x', d: TODAY, start: now - 10, routineIds: ['B'], name: 'Pull', entries: [] })
      archiveRoutine(S, 'C', at)
      expect(S.queue).toMatchObject({ ids: ['A'], startsOn: '2026-10-30' })
      expect(S.dayPlan).toEqual({ '2026-11-02': 'A', '2026-12-30': 'A', '2026-12-31': 'D' })
      const L = state({ week: {}, workouts: [{ id: 'x', d: TODAY, start: now + 5, routineIds: ['A'], name: 'Push', entries: [] }], dayPlan: {} })
      saveRotation(L, ['A', 'B', 'C'], '', TODAY, now)
      L.dayPlan = { '2026-12-31': 'C', '2026-11-01': 'A' }
      archiveRoutine(L, 'B', { today: TODAY, now: now + 9 })
      expect(L.dayPlan['2026-12-31']).toBe('C')
    })
    it('a loop that is not running keeps its place too, also the one a programme puts back', () => {
      const S = state({ week: {}, dayPlan: {}, workouts: [], rotation: { id: 'L', sequence: ['A', 'rest', 'B', 'rest', 'C'], label: '', at: 4 },
        programme: { id: 'gone', saved: { week: { 1: ['A', 'B'] }, scheduleMode: 'rotation', rotation: { id: 'M', sequence: ['A', 'rest', 'B', 'C'], label: '', at: 2 }, pass: true } } })
      const r = archiveRoutine(S, 'A', at)
      expect(runs(S)).toEqual(['C'])
      expect(S.programme.saved).toMatchObject({ week: { 1: ['B'] }, rotation: { sequence: ['rest', 'B', 'C'], at: 1 } })
      expect(r.saved).toBe(true)
    })
  })

  describe('planned on another device meanwhile', () => {
    // The merge asks the device's clock for the day.
    beforeEach(() => { vi.useFakeTimers({ now }) })
    afterEach(() => { vi.useRealTimers() })
    // One device archives, the other plans the same routine; the merge keeps both.
    const merged = (base, plan) => {
      const mine = structuredClone({ ...base, _ts: 1000 }), theirs = structuredClone({ ...base, _ts: 1000 }), from = structuredClone(mine)
      archiveRoutine(mine, 'A', at); stampChange(from, mine, 2000); mine._ts = 2000
      plan(theirs); stampChange(from, theirs, 3000); theirs._ts = 3000
      const out = mergeStates(mine, theirs)
      expect(isArchived(out.routines[0])).toBe(true)
      return out
    }
    it('it is on no day from today on, and a past date keeps it, back from the archive too', () => {
      const S = merged(state({ week: {}, dayPlan: {} }), s => { s.dayPlan = { '2026-10-20': 'A', '2026-10-29': 'A', '2026-11-05': 'A', '2026-11-06': ['A', 'C'] }; s.week = { 1: ['A', 'B'], 5: ['A'] } })
      expect(S.dayPlan).toEqual({ '2026-10-20': 'A', '2026-11-06': ['C'] })
      expect(S.week).toEqual({ 1: ['B'] })
      expect(['2026-10-20', '2026-10-29', '2026-11-05', '2026-11-06', '2026-11-02', '2026-11-13'].map(d => effectiveRoutineIds(S, d, TODAY))).toEqual([['A'], [], [], ['C'], ['B'], []])
      expect(overrideOn(S, '2026-11-05', TODAY)).toBeNull()
      expect(weekTally(S, TODAY).planned).toBe(1)
      expect(loadOfWeeklyPlan(S)).toEqual(loadOfWeeklyPlan({ ...S, week: { 1: ['B'] } }))
      expect(buildPlanBundle(S, '').week).toEqual({ 1: ['B'] })
      unarchiveRoutine(S, 'A', at)
      expect(['2026-10-20', '2026-10-29', '2026-11-05', '2026-11-06', '2026-11-02', '2026-11-13'].map(d => effectiveRoutineIds(S, d, TODAY))).toEqual([['A'], [], [], ['C'], ['B'], []])
    })
    it('it is no session of the coach week or the loop, which runs on without it', () => {
      const S = merged(state({ week: {}, dayPlan: {}, workouts: [] }), s => { s.queue = { ids: ['A', 'B'], since: now, startsOn: TODAY, label: 'W1' } })
      expect(queueOf(S).ids).toEqual(['B'])
      expect(effectiveRoutineIds(S, TODAY, TODAY)).toEqual(['B'])
      unarchiveRoutine(S, 'A', at)
      expect(queueOf(S).ids).toEqual(['B'])
      const L = merged(state({ week: {}, dayPlan: {}, workouts: [] }), s => { saveRotation(s, ['A', 'rest', 'B', 'C', 'rest', 'D'], '', TODAY, now); s.rotation.at = 2; s.queue = { ...s.queue, ids: ['B', 'C'] } })
      expect(sequenceOf(L)).toEqual(['rest', 'B', 'C', 'rest', 'D'])
      expect(segmentAt(sequenceOf(L), loopAt(L)).ids).toEqual(['B', 'C'])
      for (const id of ['B', 'C']) { const w = { id, d: TODAY, start: now + 5, routineIds: [id], name: id, entries: [] }; L.workouts.push(w); refillAfter(L, w, TODAY, now + 10) }
      expect(L.queue.ids).toEqual(['D'])
      expect(segmentAt(sequenceOf(L), loopAt(L)).ids).toEqual(['D'])
    })
  })

  it('leaves a coach week, and the rest of that week stays', () => {
    const S = state({ week: {}, dayPlan: {}, workouts: [], queue: { ids: ['A', 'B'], since: now, startsOn: TODAY, label: 'W1' } })
    archiveRoutine(S, 'B', at)
    expect(S.queue).toMatchObject({ ids: ['A'], label: 'W1' })
    archiveRoutine(S, 'A', at)
    expect(S.queue).toBeNull()
  })

  it('cannot be planned, and stays out of a shared plan', () => {
    const S = state()
    archiveRoutine(S, 'D', at)
    expect(setDayPlan(S, '2026-11-05', { routine_ids: ['D'] }, { today: TODAY }).problems).toMatchObject([{ code: 'archived-routine', field: 'routine_ids[0]' }])
    const week = setWeekPlan(S, { monday: ['D'] }, { today: TODAY })
    expect(week.problems[0].candidates.map(c => c.id)).toEqual(['A', 'B', 'C'])
    expect(buildPlanBundle(S, '').routines.map(r => r.id)).toEqual(['A', 'B', 'C'])
  })

  it('an unknown id is named with the ones there are', () => {
    expect(archiveRoutine(state(), 'x', at).problems).toMatchObject([{ code: 'unknown-routine', candidates: [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: 'D' }] }])
    expect(unarchiveRoutine(state(), 'x').problems[0].code).toBe('unknown-routine')
  })

  it('syncs: archived on one device and trained on another, both stay', () => {
    const base = state({ _ts: 1000 })
    const mine = structuredClone(base)
    archiveRoutine(mine, 'B', at)
    stampChange(base, mine, 2000); mine._ts = 2000
    const theirs = structuredClone(base)
    theirs.routines[1].name = 'Pull day'
    stampChange(base, theirs, 3000); theirs._ts = 3000
    const out = mergeStates(mine, theirs)
    expect(out.routines[1]).toMatchObject({ id: 'B', name: 'Pull day', archivedAt: now })
  })
})

describe('reorderRoutines', () => {
  it('the named first, the rest in the order they had, each once', () => {
    const S = state()
    expect(reorderRoutines(S, ['D', 'B', 'D'])).toEqual({ before: ['A', 'B', 'C', 'D'], after: ['D', 'B', 'A', 'C'] })
    expect(S.routines.map(r => r.id)).toEqual(['D', 'B', 'A', 'C'])
    const same = S.routines
    reorderRoutines(S, ['D', 'B'])
    expect(S.routines).toBe(same)
  })
  it('an unknown id or no list changes nothing', () => {
    const S = state()
    expect(reorderRoutines(S, ['A', 'x']).problems).toMatchObject([{ code: 'unknown-routine', field: 'routine_ids[1]' }])
    expect(reorderRoutines(S, []).problems[0].code).toBe('no-routines')
    expect(S).toEqual(state())
  })
  it('is stamped as the order of the list, so it syncs', () => {
    const base = state({ _ts: 1000 }), next = structuredClone(base)
    reorderRoutines(next, ['C'])
    stampChange(base, next, 2000)
    expect(next.edited.routineOrder).toBe(2000)
  })
})
