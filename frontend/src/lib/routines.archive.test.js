// A copy, the archive and the order of routines (lib/routines.js), as Plan and the MCP server use them.
import { describe, expect, it } from 'vitest'
import { archiveRoutine, duplicateRoutine, reorderRoutines, unarchiveRoutine } from './routines.js'
import { activeRoutines, isArchived } from './routine-archive.js'
import { effectiveRoutineIds } from './history.js'
import { endProgramme, programmeRoutineIds, saveProgramme, startProgramme } from './programmes.js'
import { chooseRotation, saveRotation } from './rotation.js'
import { queueOf } from './queue.js'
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
    expect(S.dayPlan).toEqual({ '2026-10-20': 'B', '2026-11-02': 'C', '2026-11-03': 'C' })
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
