import { describe, expect, it } from 'vitest'
import { daySource, dayView, moveDay, pinSession, profileToday, setDayPlan, setWeekPlan, skipSession, unpinSession } from './day-plan.js'
import { localTZ } from './format.js'
import { effectiveRoutineIds, nextTrainingDay } from './history.js'
import { queueView, queueRemaining, weekTally } from './queue.js'
import { daySessions, daySessionsStatus, nextSessionIds } from './day-sessions.js'
import { workoutsLeft } from './week-left.js'
import { buildReminderNotifications, buildNudgeNotifications } from './mobile.js'
import { buildWidgetSnapshot } from './widgets.js'
import { recoveryHint } from './recovery-hint.js'
import { deleteRoutine, restoreRoutine, routineSnapshot } from './routines.js'
import { saveRotation, refillAfter, startNewPass } from './rotation.js'
import { startProgramme, endProgramme } from './programmes.js'
import { mergeStates, stampChange } from './sync-merge.js'
import { stampPut } from '../../../api/sync-stamps.js'

// 2026-09-09 is a Wednesday.
const TODAY = '2026-09-09', TOMORROW = '2026-09-10', FRI = '2026-09-11'
const at = { today: TODAY, now: Date.parse('2026-09-09T09:00:00Z') }
const clone = v => JSON.parse(JSON.stringify(v))
const ex = [{ id: '0025', sets: 3, reps: 8, weight: 60 }]
const routines = [
  { id: 'push', name: 'Push', ex }, { id: 'pull', name: 'Pull', ex }, { id: 'legs', name: 'Legs', ex }, { id: 'core', name: 'Core', ex },
]
const S = (over = {}) => clone({ unit: 'kg', routines, week: { 3: ['push'], 4: ['pull'], 5: ['legs'] }, dayPlan: {}, workouts: [], bodyweight: [], customEx: [], queue: null, rotation: null, ...over })
const SINCE = Date.parse('2026-09-07T06:00:00Z')
const coach = (over = {}) => S({ week: { 3: ['core'] }, queue: { ids: ['push', 'pull', 'legs'], since: SINCE, startsOn: '2026-09-07', label: 'W1' }, ...over })
const w = (id, d) => ({ id: id + d, d, start: Date.parse(d + 'T10:00:00Z'), end: Date.parse(d + 'T11:00:00Z'), routineIds: [id], routineId: id, name: id, entries: [], prs: [] })
const plan = (s, iso) => effectiveRoutineIds(s, iso, TODAY)
const codes = r => r.problems.map(p => p.code)

describe('the plan of one day', () => {
  it('today changes, and nothing else does: not tomorrow, not the week, not a routine', () => {
    const s = S(), before = clone(s)
    const r = setDayPlan(s, TODAY, { routine_ids: ['legs', 'core'] }, at)
    expect(plan(s, TODAY)).toEqual(['legs', 'core'])
    expect({ ...s, dayPlan: {} }).toEqual(before)
    for (let i = 1; i < 30; i++) {
      const d = new Date(TODAY + 'T12:00:00'); d.setDate(d.getDate() + i)
      const iso = d.toLocaleDateString('en-CA')
      expect(plan(s, iso), iso).toEqual(plan(before, iso))
    }
    expect(r.changes).toEqual([{ what: 'day', date: TODAY, before: { routine_ids: ['push'], source: 'weekday' }, after: { routine_ids: ['legs', 'core'], source: 'override' } }])
  })

  it('stores one id as itself and several as a list', () => {
    const s = S()
    setDayPlan(s, TODAY, { routine_ids: ['legs'] }, at)
    expect(s.dayPlan).toEqual({ [TODAY]: 'legs' })
    setDayPlan(s, TODAY, { routine_ids: ['legs', 'core', 'legs'] }, at)
    expect(s.dayPlan).toEqual({ [TODAY]: ['legs', 'core'] })
    setDayPlan(s, TODAY, { rest: true }, at)
    expect([s.dayPlan, daySource(s, TODAY, TODAY)]).toEqual([{ [TODAY]: 'rest' }, 'rest_override'])
    setDayPlan(s, TODAY, { clear: true }, at)
    expect([s.dayPlan, daySource(s, TODAY, TODAY)]).toEqual([{}, 'weekday'])
  })

  it('a change that is already there reports nothing', () => {
    const s = S()
    setDayPlan(s, TODAY, { rest: true }, at)
    expect(setDayPlan(s, TODAY, { rest: true }, at)).toEqual({ changes: [] })
  })

  it('a coach session with an own routine on that weekday: exactly the session', () => {
    const s = coach()
    setDayPlan(s, TODAY, { routine_ids: ['pull'] }, at)
    expect([plan(s, TODAY), daySource(s, TODAY, TODAY)]).toEqual([['pull'], 'pinned'])
  })

  it('refuses a past date, a date that is none, an unknown routine and a bad choice, all at once, changing nothing', () => {
    const s = S(), before = clone(s)
    expect(codes(setDayPlan(s, '2026-09-08', { rest: true }, at))).toEqual(['past-date'])
    expect(codes(setDayPlan(s, '2026-09-08', { routine_ids: ['nope', 'push', 'no2'] }, at))).toEqual(['past-date', 'unknown-routine', 'unknown-routine'])
    expect(codes(setDayPlan(s, '2026-02-30', { clear: true }, at))).toEqual(['bad-date'])
    expect(codes(setDayPlan(s, undefined, {}, at))).toEqual(['bad-date', 'plan-choice'])
    expect(codes(setDayPlan(s, TODAY, { rest: true, clear: true }, at))).toEqual(['plan-choice'])
    expect(codes(setDayPlan(s, TODAY, { routine_ids: [] }, at))).toEqual(['no-routines'])
    expect(setDayPlan(s, TODAY, { routine_ids: ['nope'] }, at).problems[0]).toMatchObject({ field: 'routine_ids[0]', candidates: expect.arrayContaining([{ id: 'push', name: 'Push' }]) })
    expect(s).toEqual(before)
  })

  it('a session done this week cannot be planned again, and says so', () => {
    const s = coach({ workouts: [w('push', '2026-09-08')] })
    expect(codes(setDayPlan(s, FRI, { routine_ids: ['push'] }, at))).toEqual(['session-done'])
    expect(codes(pinSession(s, 'push', FRI, at))).toEqual(['session-done'])
    expect(codes(skipSession(s, 'push', true, at))).toEqual(['session-done'])
  })
})

describe('two routines on one date, everywhere it is read', () => {
  const two = over => { const s = S(over); setDayPlan(s, TODAY, { routine_ids: ['pull', 'core'] }, at); return s }
  it('the sessions of the day, together or apart', () => {
    const s = two()
    expect(daySessions(s, TODAY, TODAY)).toEqual([['pull', 'core']])
    s.weekApart = { 3: true }
    expect(daySessions(s, TODAY, TODAY)).toEqual([['pull'], ['core']])
    s.workouts = [w('pull', TODAY)]
    expect(daySessionsStatus(s, TODAY, TODAY).map(x => [x.ids, !!x.done])).toEqual([[['pull'], true], [['core'], false]])
    expect(nextSessionIds(s, TODAY, TODAY)).toEqual(['core'])
  })
  it('the reminder and the nudge on the phone name both', () => {
    const s = two({ reminder: { on: true, nudge: true, time: '18:00' }, week: {}, workouts: [w('legs', '2026-09-07')] })
    const now = new Date(TODAY + 'T12:00:00')
    expect(buildReminderNotifications(s, now).map(n => n.body)).toEqual([expect.stringContaining('Pull + Core')])
    expect(buildNudgeNotifications(s, now).map(n => n.body)).toEqual([expect.stringContaining('Pull + Core')])
  })
  it('the widget and the week that is left', () => {
    const snap = buildWidgetSnapshot(two(), { today: TODAY })
    expect(snap.days[0]).toMatchObject({ name: 'Pull + Core', ids: ['pull', 'core'], count: 2 })
    expect(snap.days[1]).toMatchObject({ ids: ['pull'] })
    // The third workout of a week planned for three, with today still open.
    const s = two({ workouts: [w('push', '2026-09-07'), w('pull', '2026-09-08'), w('core', TODAY)] })
    expect(workoutsLeft(s, TODAY)).toMatchObject({ left: 1 })
  })
  it('the recovery tip adds both up', () => {
    const legs = id => ({ id, name: id, ex: [{ id: '0043', sets: 3, reps: 8, weight: 60 }] })
    const day = 86400000, now = Date.parse(TODAY + 'T12:00:00Z')
    const past = [10, 6, 3].map(n => { const d = new Date(now - n * day).toISOString().slice(0, 10); return w('push', d) })
    const s = S({ routines: [legs('l1'), legs('l2')], week: {}, workouts: past, dayPlan: { [TODAY]: ['l1', 'l2'] } })
    expect(recoveryHint(s, { now, today: TODAY, fatigue: { quadriceps: 0.9, gluteal: 0.9, hamstring: 0.9 } })).toMatchObject({ kind: 'lighter', routine: 'l1 + l2' })
  })
  it('the next training day sees a list', () => {
    const s = S({ week: {}, dayPlan: { [FRI]: ['legs', 'core'] } })
    expect(nextTrainingDay(s, TODAY)).toMatchObject({ iso: FRI, routines: [{ id: 'legs' }, { id: 'core' }] })
  })
})

describe('coach week: a day for a session', () => {
  it('pinning moves it there, and the queue passes over it today', () => {
    const s = coach()
    const r = pinSession(s, 'push', FRI, at)
    expect(s.dayPlan).toEqual({ [FRI]: 'push' })
    expect([daySource(s, FRI, TODAY), daySource(s, TODAY, TODAY)]).toEqual(['pinned', 'coach'])
    expect(plan(s, TODAY)).toEqual(['pull', 'core'])
    // today's plan moved on as well, and the answer says so
    expect(r.changes.map(c => [c.date, c.after.routine_ids])).toEqual([[TODAY, ['pull', 'core']], [FRI, ['push']]])
  })
  it('a session has one day: pinned again, the old pin goes and what else that day holds stays', () => {
    const s = coach()
    pinSession(s, 'push', FRI, at)
    pinSession(s, 'pull', FRI, at)
    expect(s.dayPlan).toEqual({ [FRI]: ['push', 'pull'] })
    pinSession(s, 'push', TOMORROW, at)
    expect(s.dayPlan).toEqual({ [FRI]: ['pull'], [TOMORROW]: 'push' })
    unpinSession(s, FRI, at)
    expect(s.dayPlan).toEqual({ [TOMORROW]: 'push' })
    expect(codes(unpinSession(s, FRI, at))).toEqual(['not-pinned'])
  })
  it('the same where a day is given a whole plan: its sessions leave the days they were pinned to', () => {
    const s = coach({ dayPlan: { [FRI]: ['pull', 'core'], [TOMORROW]: 'legs' } })
    const r = setDayPlan(s, TODAY, { routine_ids: ['pull', 'core'] }, at)
    expect(s.dayPlan).toEqual({ [TODAY]: ['pull', 'core'], [FRI]: ['core'], [TOMORROW]: 'legs' })
    expect(r.changes.map(c => c.date)).toEqual(expect.arrayContaining([TODAY, FRI]))
    // An ordinary routine may be on as many days as one likes; a day that has passed is history.
    const t = coach({ dayPlan: { '2026-09-08': 'pull', [FRI]: 'core' } })
    setDayPlan(t, TODAY, { routine_ids: ['core', 'pull'] }, at)
    expect(t.dayPlan).toMatchObject({ '2026-09-08': 'pull', [FRI]: 'core' })
  })

  it('joins what was picked for the day by hand, in front, and takes over a rest day', () => {
    const s = coach({ dayPlan: { [FRI]: 'core', [TOMORROW]: 'rest' } })
    pinSession(s, 'push', FRI, at)
    expect(s.dayPlan[FRI]).toEqual(['push', 'core'])
    pinSession(s, 'pull', TOMORROW, at)
    expect(s.dayPlan[TOMORROW]).toBe('pull')
    unpinSession(s, FRI, at)
    expect(s.dayPlan[FRI]).toEqual(['core'])
  })
  it('two sessions on today: one is next, the other wears today', () => {
    const s = coach()
    setDayPlan(s, TODAY, { routine_ids: ['pull', 'legs'] }, at)
    expect(queueView(s, TODAY).items.map(i => [i.id, i.state, i.on])).toEqual([['push', 'later', undefined], ['pull', 'next', undefined], ['legs', 'pinned', TODAY]])
    s.workouts = [w('pull', TODAY)]
    expect(plan(s, TODAY)).toEqual(['legs'])
  })
  it('needs a coach week and one of its sessions', () => {
    expect(codes(pinSession(S(), 'push', FRI, at))).toEqual(['no-coach-week'])
    const r = pinSession(coach(), 'core', '2026-09-01', at)
    expect(codes(r)).toEqual(['past-date', 'not-a-session'])
    expect(r.problems[1].candidates.map(c => c.id)).toEqual(['push', 'pull', 'legs'])
  })
})

describe('coach week: skipping a session', () => {
  it('is skipped, not done: the queue moves on, the tally drops it, and it comes back', () => {
    const s = coach()
    const r = skipSession(s, 'push', true, at)
    expect(r.changes[0]).toEqual({ what: 'session', routine_id: 'push', before: 'open', after: 'skipped' })
    expect(queueView(s, TODAY).items.map(i => i.state)).toEqual(['skipped', 'next', 'later'])
    expect(queueRemaining(s, TODAY)).toEqual(['pull', 'legs'])
    expect(weekTally(s, TODAY)).toEqual({ done: 0, planned: 3 })   // two sessions and the Core day
    expect(skipSession(s, 'push', true, at)).toEqual({ changes: [] })
    skipSession(s, 'push', false, at)
    expect(s.queue).toEqual(coach().queue)
  })
  it('a session pinned to a day and skipped leaves that day "skipped"', () => {
    const s = coach({ dayPlan: { [FRI]: 'push' } })
    skipSession(s, 'push', true, at)
    expect([plan(s, FRI), daySource(s, FRI, TODAY)]).toEqual([[], 'skipped'])
    skipSession(s, 'push', false, at)
    expect(daySource(s, FRI, TODAY)).toBe('pinned')
  })
  it('naming it for a day takes the skip back; training it makes it done', () => {
    const s = coach()
    skipSession(s, 'push', true, at)
    pinSession(s, 'push', FRI, at)
    expect(s.queue.skipped).toBeUndefined()
    skipSession(s, 'push', true, at)
    s.workouts = [w('push', TODAY)]
    expect(queueView(s, TODAY).items[0].state).toBe('done')
  })
  it('a new week starts with none, also when the planner copies the old queue', () => {
    const s = coach()
    skipSession(s, 'push', true, at)
    s.queue = { ...s.queue, since: at.now + 1 }
    expect(queueRemaining(s, TODAY)).toEqual(['push', 'pull', 'legs'])
  })
  it('counts on a pass whose clock runs ahead of this device', () => {
    const s = coach()
    s.queue.since = at.now + 60000
    skipSession(s, 'push', true, at)
    expect(queueRemaining(s, TODAY)).toEqual(['pull', 'legs'])
  })
})

describe('your own loop', () => {
  const loop = (ids = ['push', 'pull', 'legs']) => { const s = S({ week: {} }); saveRotation(s, ids, '', '2026-09-07', SINCE); return s }
  it('skipping the last open session starts the next round', () => {
    const s = loop()
    s.workouts = [w('push', '2026-09-07'), w('pull', TODAY)]
    const r = skipSession(s, 'legs', true, at)
    expect(r.changes.map(c => c.what)).toEqual(['session', 'round', 'day', 'day'])   // nothing left today, Push tomorrow
    expect(s.queue).toMatchObject({ ids: ['push', 'pull', 'legs'], startsOn: TOMORROW, rotationId: s.rotation.id })
    expect(s.queue.skipped).toBeUndefined()
  })
  it('a round skipped from end to end starts over today', () => {
    const s = loop(['push', 'pull'])
    skipSession(s, 'push', true, at)
    skipSession(s, 'pull', true, at)
    expect(s.queue).toMatchObject({ ids: ['push', 'pull'], startsOn: TODAY })
    expect(plan(s, TODAY)).toEqual(['push'])
  })
  it('finishing the round after a skip does not offer the skipped one first', () => {
    const s = loop()
    skipSession(s, 'legs', true, at)
    s.workouts = [w('push', '2026-09-08'), w('pull', TODAY)]
    expect(refillAfter(s, s.workouts[1], TODAY, at.now)).toBe(true)
    expect(s.queue.ids).toEqual(['push', 'pull', 'legs'])
  })
  it('an edit of the loop keeps the skips of sessions still in it; starting over drops them', () => {
    const s = loop()
    skipSession(s, 'push', true, at)
    skipSession(s, 'pull', true, at)
    saveRotation(s, ['legs', 'push', 'core'], '', TODAY, at.now)
    expect(s.queue.skipped.map(x => x.id)).toEqual(['push'])
    startNewPass(s, TODAY, at.now)
    expect(s.queue.skipped).toBeUndefined()
  })
  it('a loop with rest days goes on past the rest', () => {
    const s = loop(['push', 'rest', 'pull', 'rest'])
    skipSession(s, 'push', true, at)
    expect(s.queue).toMatchObject({ ids: ['pull'], startsOn: TOMORROW })
  })
  it('a session taken out of the loop leaves a shared date, and only itself', () => {
    const s = loop()
    s.dayPlan = { [FRI]: ['legs', 'core'], '2026-09-08': ['legs', 'core'], [TOMORROW]: 'legs' }
    saveRotation(s, ['push', 'pull'], '', TODAY, at.now)
    expect(s.dayPlan).toEqual({ [FRI]: ['core'], '2026-09-08': ['legs', 'core'] })
  })
})

describe('moving a day', () => {
  it('takes the whole plan along, leaves a rest day, and keeps what is there', () => {
    const s = S({ week: { 3: ['push', 'core'], 4: ['pull'] } })
    const week = clone(s.week)
    const r = moveDay(s, TODAY, TOMORROW, at)
    expect([plan(s, TODAY), plan(s, TOMORROW)]).toEqual([[], ['pull', 'push', 'core']])
    expect(s.dayPlan).toEqual({ [TODAY]: 'rest', [TOMORROW]: ['pull', 'push', 'core'] })
    expect(s.week).toEqual(week)
    expect(plan(s, '2026-09-16')).toEqual(['push', 'core'])
    expect(r.changes.map(c => c.date)).toEqual([TODAY, TOMORROW])
  })
  it('a day planned by hand on a free weekday leaves nothing behind', () => {
    const s = S({ week: {}, dayPlan: { [TODAY]: ['push', 'core'] } })
    moveDay(s, TODAY, FRI, at)
    expect(s.dayPlan).toEqual({ [FRI]: ['push', 'core'] })
  })
  it('today\'s coach session becomes that day\'s', () => {
    const s = coach({ week: {} })
    moveDay(s, TODAY, FRI, at)
    expect(s.dayPlan).toEqual({ [FRI]: 'push', [TODAY]: 'rest' })
    expect([daySource(s, FRI, TODAY), plan(s, TODAY)]).toEqual(['pinned', []])
  })
  it('a pinned session moved to today joins today\'s', () => {
    const s = coach({ week: { 3: ['core'] }, dayPlan: { [FRI]: 'legs' } })
    moveDay(s, FRI, TODAY, at)
    expect(plan(s, TODAY)).toEqual(['push', 'legs', 'core'])
    expect(plan(s, FRI)).toEqual([])
  })
  it('says why not', () => {
    const s = S()
    expect(codes(moveDay(s, '2026-09-08', '2026-09-07', at))).toEqual(['past-date', 'past-date'])
    expect(codes(moveDay(s, TODAY, TODAY, at))).toEqual(['same-day'])
    expect(codes(moveDay(s, '2026-09-12', '2026-09-13', at))).toEqual(['nothing-planned'])
    expect(s).toEqual(S())
  })
})

describe('the weekday plan', () => {
  it('changes the days it names; full replaces the week; dates keep their own plan', () => {
    const s = S({ dayPlan: { [TODAY]: ['legs', 'core'] } })
    const r = setWeekPlan(s, { monday: ['push', 'core'], thursday: [] }, at)
    expect(s.week).toEqual({ 1: ['push', 'core'], 3: ['push'], 5: ['legs'] })
    expect(r.changes).toEqual([
      { what: 'weekday', weekday: 'monday', before: [], after: ['push', 'core'] },
      { what: 'weekday', weekday: 'thursday', before: ['pull'], after: [] },
    ])
    setWeekPlan(s, { sunday: ['pull'], full: true }, at)
    expect(s.week).toEqual({ 0: ['pull'] })
    expect(plan(s, TODAY)).toEqual(['legs', 'core'])
    expect(setWeekPlan(s, { sunday: ['pull'] }, at)).toEqual({ changes: [] })
  })
  it('reads a day from before lists, and refuses what it does not know', () => {
    const s = S({ week: { 3: 'push' } })
    expect(setWeekPlan(s, { wednesday: ['push'] }, at)).toEqual({ changes: [] })
    expect(codes(setWeekPlan(s, { funday: [], monday: ['nope'] }, at))).toEqual(['unknown-day', 'unknown-routine'])
    expect(codes(setWeekPlan(s, {}, at))).toEqual(['no-days'])
    expect(s.week).toEqual({ 3: 'push' })
  })
  it('beside a coach week and under a programme it warns what else decides', () => {
    const s = coach()
    expect(setWeekPlan(s, { friday: ['core'] }, at).warnings.map(x => x.code)).toEqual(['coach-week-running'])
    expect(plan(s, TODAY)).toEqual(['push', 'core'])
    const p = S({ programmes: { p: { id: 'p', name: 'Block', weeks: [{}, {}], days: { 3: ['legs'] } } } })
    startProgramme(p, 'p', TODAY, at.now)
    expect(setWeekPlan(p, { friday: ['core'] }, at).warnings.map(x => x.code)).toEqual(['programme-running'])
    // One date under a programme: the date wins, and outlives the programme's end.
    setDayPlan(p, TODAY, { routine_ids: ['pull', 'core'] }, at)
    expect(plan(p, TODAY)).toEqual(['pull', 'core'])
    endProgramme(p, TODAY, at.now)
    expect([plan(p, TODAY), p.week]).toEqual([['pull', 'core'], S().week])
  })
})

describe('a routine deleted and put back', () => {
  it('leaves each date it shares, and returns to its place there', () => {
    const s = S({ dayPlan: { [TODAY]: ['pull', 'legs', 'core'], [TOMORROW]: ['legs', 'core'], [FRI]: 'legs', '2026-09-12': 'push' } })
    const before = clone(s)
    const snap = routineSnapshot(s, 'legs')
    expect(deleteRoutine(s, 'legs')).toEqual({ [TODAY]: 'legs', [TOMORROW]: 'legs', [FRI]: 'legs' })
    expect(s.dayPlan).toEqual({ [TODAY]: ['pull', 'core'], [TOMORROW]: ['core'], '2026-09-12': 'push' })
    restoreRoutine(s, snap)
    expect(s).toEqual(before)
  })
  it('a date planned again since stays as it is', () => {
    const s = S({ dayPlan: { [TODAY]: ['legs', 'core'], [TOMORROW]: 'legs', [FRI]: 'legs' } })
    const snap = routineSnapshot(s, 'legs')
    deleteRoutine(s, 'legs')
    s.dayPlan[TODAY] = ['push', 'pull']
    s.dayPlan[TOMORROW] = 'rest'
    restoreRoutine(s, snap)
    expect(s.dayPlan).toEqual({ [TODAY]: ['push', 'pull'], [TOMORROW]: 'rest', [FRI]: 'legs' })
  })
})

describe('two devices', () => {
  const T0 = at.now
  const change = (prev, wall, fn) => { const n = clone(prev); fn(n); n._ts = stampChange(prev, n, wall); return n }
  const shared = () => change({ ...S(), _ts: T0 - 9e6 }, T0 - 8e6, s => { s.restSec = 90 })
  it('each date from the device that changed it last, whichever copy merges', () => {
    const base = shared()
    const phone = change(base, T0 + 1000, s => { setDayPlan(s, TODAY, { routine_ids: ['legs', 'core'] }, at); setDayPlan(s, FRI, { rest: true }, at) })
    let desk = change(base, T0 + 2000, s => { setDayPlan(s, TOMORROW, { routine_ids: ['push', 'pull'] }, at) })
    desk = change(desk, T0 + 3000, s => { setDayPlan(s, FRI, { routine_ids: ['push', 'core'] }, at) })
    for (const m of [mergeStates(phone, desk), mergeStates(desk, phone)]) {
      expect(m.dayPlan).toEqual({ [TODAY]: ['legs', 'core'], [TOMORROW]: ['push', 'pull'], [FRI]: ['push', 'core'] })
      expect(m.week).toEqual(base.week)
    }
  })
  it('a date cleared on one stays cleared, and a skip meets an unrelated change', () => {
    const base = change({ ...coach({ dayPlan: { [FRI]: ['legs', 'core'] } }), _ts: T0 - 9e6 }, T0 - 8e6, s => { s.restSec = 90 })
    const phone = change(base, T0 + 1000, s => { setDayPlan(s, FRI, { clear: true }, at); skipSession(s, 'push', true, at) })
    const desk = change(base, T0 + 2000, s => { s.restSec = 120 })
    for (const m of [mergeStates(phone, desk), mergeStates(desk, phone)]) {
      expect(m.dayPlan).toEqual({})
      expect(m.queue.skipped.map(x => x.id)).toEqual(['push'])
      expect(m.restSec).toBe(120)
    }
  })
  it('the server stamps a list written by an API client per date', () => {
    const cur = shared(), next = clone(cur)
    next.dayPlan = { [TODAY]: ['legs', 'core'] }
    stampPut(cur, next, { overRead: true, now: T0 })
    expect(next.edited['dayPlan.' + TODAY]).toBe(T0)
    const phone = change(cur, T0 + 5000, s => { s.dayPlan[TOMORROW] = 'legs' })
    expect(mergeStates(phone, next).dayPlan).toEqual({ [TODAY]: ['legs', 'core'], [TOMORROW]: 'legs' })
  })
})

describe('the user\'s today', () => {
  const now = Date.parse('2026-09-09T20:30:00Z')   // already the 10th in Almaty, still the 9th in New York
  it('comes from the profile\'s zone, not from the machine', () => {
    expect(profileToday({ reminder: { on: true, tz: 'Asia/Almaty' } }, { now })).toEqual({ today: '2026-09-10', tz: 'Asia/Almaty', from: 'reminder' })
    expect(profileToday({ reminder: { on: false, tz: 'America/New_York' } }, { now }).today).toBe('2026-09-09')
    expect(profileToday({ reminder: { tz: 'Mars/Olympus' }, checkinReminder: { tz: 'Asia/Almaty' } }, { now })).toMatchObject({ today: '2026-09-10', from: 'checkin' })
    expect(profileToday({ reminder: { tz: 'Asia/Almaty' } }, { now, tz: 'America/New_York' })).toMatchObject({ today: '2026-09-09', from: 'given' })
    expect(profileToday(null, { now }).from).toBe('machine')
  })
  it('takes the first zone it finds: given, S.tz, the reminder, the check-in reminder, the machine', () => {
    const all = { tz: 'Asia/Tokyo', reminder: { tz: 'Asia/Almaty' }, checkinReminder: { tz: 'America/New_York' } }
    const { tz: _tz, ...older } = all
    expect(profileToday(all, { now, tz: 'Europe/London' })).toEqual({ today: '2026-09-09', tz: 'Europe/London', from: 'given' })
    expect(profileToday(all, { now })).toEqual({ today: '2026-09-10', tz: 'Asia/Tokyo', from: 'profile' })
    expect(profileToday(older, { now })).toEqual({ today: '2026-09-10', tz: 'Asia/Almaty', from: 'reminder' })
    expect(profileToday({ checkinReminder: older.checkinReminder }, { now })).toEqual({ today: '2026-09-09', tz: 'America/New_York', from: 'checkin' })
    expect(profileToday({}, { now })).toMatchObject({ tz: localTZ(), from: 'machine' })
  })
  it('passes over a zone that does not exist, wherever it stands', () => {
    const next = { reminder: { tz: 'Asia/Almaty' } }
    for (const bad of ['Mars/Olympus', '', 5, null, {}]) {
      expect(profileToday({ tz: 'Asia/Tokyo' }, { now, tz: bad }).from).toBe('profile')
      expect(profileToday({ tz: bad, ...next }, { now })).toMatchObject({ today: '2026-09-10', from: 'reminder' })
      expect(profileToday({ tz: bad, reminder: { tz: bad }, checkinReminder: { tz: 'America/New_York' } }, { now })).toMatchObject({ today: '2026-09-09', from: 'checkin' })
      expect(profileToday({ tz: bad, reminder: { tz: bad }, checkinReminder: { tz: bad } }, { now }).from).toBe('machine')
    }
  })
  it('decides what is past', () => {
    const s = S(), { today } = profileToday({ reminder: { tz: 'Asia/Almaty' } }, { now })
    expect(codes(setDayPlan(s, TODAY, { rest: true }, { today }))).toEqual(['past-date'])
    expect(setDayPlan(s, TOMORROW, { rest: true }, { today }).changes).toHaveLength(1)
  })
  it('a plan read for another date than the clock\'s', () => {
    expect(dayView(coach(), TODAY, TODAY)).toEqual({ routine_ids: ['push', 'core'], source: 'coach' })
    expect(dayView(coach(), TODAY, '2026-09-08')).toEqual({ routine_ids: ['core'], source: 'weekday' })
  })
})
