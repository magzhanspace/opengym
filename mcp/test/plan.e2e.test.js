// One day and the week, end to end: the day changes, the templates and the other days do not.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const UID = 'u_plan'
const DOC = () => ({
  unit: 'kg', customEx: [], workouts: [], exWeights: {}, bodyweight: [], dayPlan: {}, deleted: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  reminder: { on: true, time: '08:00', tz: 'Asia/Almaty' },
  routines: ['Push', 'Pull', 'Legs'].map((name, i) => ({ id: 'r' + (i + 1), name, ex: [{ id: '0025', sets: 3, reps: 5, mode: 'reps' }] })),
  week: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, ['r1']])),
})
const next = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

describe.skipIf(!HAVE_API)('the plan of a day', () => {
  let srv, ai, today
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() })
    ai = await srv.assistant((await srv.token(UID, ALL)).token)
    const w = await ai('get_week_plan')
    today = w.today
    expect(w.time_zone).toBe('Asia/Almaty')
    expect(today).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date()))
  }, 30000)
  afterAll(() => srv?.stop())
  const templates = () => { const { routines, week } = srv.stored(UID); return { routines, week } }

  test('today is legs and pull: tomorrow, the week and the routines are as they were', async () => {
    const before = templates()
    const r = await ai('set_day_plan', { date: today, routine_ids: ['r3', 'r2'] })
    expect(r).toMatchObject({ saved: true, change_id: expect.anything() })
    expect(r.changed).toEqual([expect.objectContaining({ what: 'day', date: today, after: expect.objectContaining({ routine_names: ['Legs', 'Pull'], source: 'override' }) })])
    const w = await ai('get_week_plan')
    expect(w.days[0]).toMatchObject({ routine_ids: ['r3', 'r2'], planned_by: 'override' })
    expect(w.days[1]).toMatchObject({ routine_ids: ['r1'], planned_by: 'weekday' })
    expect(templates()).toEqual(before)
    expect(srv.stored(UID).dayPlan).toEqual({ [today]: ['r3', 'r2'] })
  })

  test('a rest day, back to the week, a move', async () => {
    const t = next(today, 1), u = next(today, 2)
    await ai('set_day_plan', { date: t, rest: true })
    expect((await ai('get_week_plan')).days[1]).toMatchObject({ routine_ids: [], planned_by: 'rest_override' })
    await ai('set_day_plan', { date: t, clear: true })
    expect((await ai('get_week_plan')).days[1].planned_by).toBe('weekday')
    await ai('set_day_plan', { date: t, routine_ids: ['r2'] })
    const r = await ai('move_day_plan', { from: t, to: u, verbose: true })
    expect(r.days[1].routine_ids).toEqual([])
    expect(r.days[2].routine_ids).toEqual(expect.arrayContaining(['r2']))
  })

  test('a past day, an unknown routine, two answers at once: problems, nothing saved', async () => {
    const rev = srv.stored(UID)._rev
    expect((await ai('set_day_plan', { date: next(today, -1), rest: true })).problems[0].code).toBe('past-date')
    expect((await ai('set_day_plan', { date: today, routine_ids: ['zz'] })).problems[0].candidates).toHaveLength(3)
    expect((await ai('set_day_plan', { date: today, rest: true, clear: true })).saved).toBe(false)
    expect((await ai('skip_session', { routine_id: 'r1' })).problems[0].code).toBe('no-coach-week')
    expect((await ai('set_day_plan', { date: today, rest: true, dry_run: true })).dry_run).toBe(true)
    expect(srv.stored(UID)._rev).toBe(rev)
  })

  test('the week: named days change, the others stay; full makes the rest rest', async () => {
    expect((await ai('update_week_plan', { days: { monday: ['r2'], thursday: [] } })).changed).toHaveLength(2)
    expect(srv.stored(UID).week).toMatchObject({ 1: ['r2'], 2: ['r1'] })
    expect(srv.stored(UID).week[4]).toBeUndefined()
    await ai('update_week_plan', { days: { friday: ['r3'] }, full: true })
    expect(srv.stored(UID).week).toEqual({ 5: ['r3'] })
  })

  test('no time zone in the profile: every answer by date names the date it took and warns', async () => {
    await srv.appSave(UID, S => { S.reminder = { on: false } })
    const w = await ai('get_week_plan')
    expect(w.date_warning).toContain(w.today)
    const t = next(w.today, 1)
    const texts = [
      await ai('set_day_plan', { date: t, routine_ids: ['r2', 'r3'], dry_run: true }),
      await ai('set_day_plan', { date: next(w.today, -1), rest: true }),
      await ai('set_day_plan', { date: t, routine_ids: ['r2', 'r3'] }),
      await ai('preview_session', { date: t }),
    ].map(r => r.date_warning)
    expect(texts).toEqual([w.date_warning, w.date_warning, w.date_warning, w.date_warning])
    expect((await ai('preview_session', { date: t })).session_name).toBe('Pull + Legs')
    await srv.appSave(UID, S => { S.reminder = { on: true, time: '08:00', tz: 'Asia/Almaty' } })
  })

  test('a coach week: pin, skip and unpin its sessions', async () => {
    await srv.appSave(UID, S => { S.queue = { label: 'Week 1', ids: ['r2', 'r3'], since: Date.now() - 1000, startsOn: today }; S.dayPlan = {}; S.week = {} })
    const t = next(today, 2)
    expect((await ai('pin_session', { routine_id: 'r3', date: t })).saved).toBe(true)
    expect((await ai('get_week_plan')).days[2]).toMatchObject({ routine_ids: expect.arrayContaining(['r3']), planned_by: 'pinned' })
    expect((await ai('pin_session', { unpin: true, date: t })).saved).toBe(true)
    expect((await ai('skip_session', { routine_id: 'r2' })).saved).toBe(true)
    const w = await ai('get_week_plan')
    expect(w.coach_week.sessions.map(s => s.state)).toEqual(['skipped', 'next'])
    expect(srv.stored(UID).workouts).toEqual([])
    // The weekly plan rides along with a coach week, and the answer says so.
    const wk = await ai('update_week_plan', { days: { monday: ['r1'] }, dry_run: true })
    expect(wk).toMatchObject({ dry_run: true, warnings: [{ code: 'coach-week-running' }] })
    expect(wk.date_warning).toBeUndefined()
    await ai('skip_session', { routine_id: 'r2', skip: false })
    expect((await ai('get_week_plan')).coach_week.sessions[0].state).toBe('next')
  })
})
