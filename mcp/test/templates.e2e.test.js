// The list of routines end to end: a copy, the archive and the order, on the real api.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'
import { mergeStates, stampChange } from '../../frontend/src/lib/sync-merge.js'

const UID = 'u_templates'
const at = new Date('2026-10-20T18:00:00').getTime()
const DOC = () => ({
  unit: 'kg', customEx: [], exWeights: {}, bodyweight: [], dayPlan: { '2020-01-01': 'r2', '2099-01-01': 'r2', '2099-01-02': ['r1', 'r2'] }, deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  reminder: { on: true, time: '08:00', tz: 'Asia/Almaty' },
  routines: ['Push', 'Pull', 'Legs'].map((name, i) => ({ id: 'r' + (i + 1), name, ex: [{ id: '0025', sets: 3, reps: 5, mode: 'reps', weight: 60, restSec: 150 }] })),
  week: { 1: ['r1', 'r2'], 3: ['r2'] },
  workouts: [{ id: 'w1', d: '2026-10-20', start: at, end: at + 36e5, name: 'Pull', routineIds: ['r2'], prs: [], vol: 500, entries: [{ id: '0025', rid: 'r2', topW: 100, target: { id: '0025' }, sets: [{ w: 100, r: 5, done: true }] }] }],
})

describe.skipIf(!HAVE_API)('copy, archive and order of routines', () => {
  let srv, ai
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() })
    ai = await srv.assistant((await srv.token(UID, ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const doc = () => srv.stored(UID)
  const names = () => doc().routines.map(r => r.name)

  test('duplicate_routine: dry run, once per key, and a name nobody has', async () => {
    const dry = await ai('duplicate_routine', { routine_id: 'r1', name: 'Push light', dry_run: true })
    expect(dry).toMatchObject({ saved: false, dry_run: true, would_save: { routine: { name: 'Push light', weekdays: [] } } })
    expect(names()).toEqual(['Push', 'Pull', 'Legs'])
    const key = { routine_id: 'r1', name: 'Push light', idempotency_key: 'copy-push-1' }
    const r = await ai('duplicate_routine', key)
    expect(r).toMatchObject({ saved: true, summary: 'Copied "Push" as "Push light"' })
    expect(r.routine.exercises[0]).toMatchObject({ sets: 3, reps: 5, weight: 60, rest_sec: 150 })
    expect(await ai('duplicate_routine', key)).toMatchObject({ replayed: true })
    expect(names()).toEqual(['Push', 'Push light', 'Pull', 'Legs'])
    expect((await ai('duplicate_routine', { routine_id: 'r1', name: 'legs' })).problems[0].code).toBe('name-taken')
    expect((await ai('duplicate_routine', { routine_id: 'zz' })).problems[0].candidates).toHaveLength(4)
  })

  test('archive_routine: the dry run says every day, then it is off them and out of the list', async () => {
    const before = doc()
    const dry = await ai('archive_routine', { routine_id: 'r2', archived: true, dry_run: true })
    expect(dry.changed).toEqual([
      { what: 'archived', before: false, after: true },
      { what: 'weekdays', before: ['monday', 'wednesday'], after: [] },
      { what: 'day', date: '2099-01-01', before: ['Pull'], after: [] },
      { what: 'day', date: '2099-01-02', before: ['Push', 'Pull'], after: ['Push'] },
    ])
    expect(doc()).toEqual(before)
    // Decided on an older profile: nothing is saved, and what is there now comes back.
    expect(await ai('archive_routine', { routine_id: 'r2', archived: true, expected_revision: dry.revision - 1 })).toMatchObject({ conflict: true, current: { routines: expect.any(Array) } })
    const r = await ai('archive_routine', { routine_id: 'r2', archived: true, expected_revision: dry.revision })
    expect(r).toMatchObject({ saved: true, routine: { archived: true, weekdays: [] } })
    expect(doc()).toMatchObject({ week: { 1: ['r1'] }, dayPlan: { '2020-01-01': 'r2', '2099-01-02': ['r1'] } })
    // A phone that planned a day before this and syncs after it: its day stays, less the routine,
    // word for word as the same plan archived here, whichever copy the merge starts from.
    const phone = structuredClone(before), wall = Date.now() - 60000
    phone.week = { ...phone.week, 1: ['r3', 'r2'] }; phone.dayPlan = { ...phone.dayPlan, '2099-01-02': ['r3', 'r2'] }
    phone._ts = stampChange(before, phone, wall)
    for (const m of [mergeStates(phone, doc()), mergeStates(doc(), phone)]) expect(m).toMatchObject({ week: { 1: ['r3'] }, dayPlan: { '2099-01-02': ['r3'] } })
    expect(doc().workouts[0]).toMatchObject({ id: 'w1', routineIds: ['r2'] })

    const list = await ai('list_routines')
    expect(list).toMatchObject({ archived_count: 1 })
    expect(list.routines.map(x => x.name)).toEqual(['Push', 'Push light', 'Legs'])
    expect((await ai('list_routines', { include_archived: true })).routines[2]).toMatchObject({ name: 'Pull', archived: true, archived_at: expect.stringMatching(/^20/) })
    expect((await ai('set_day_plan', { date: '2099-01-03', routine_ids: ['r2'] })).problems[0].code).toBe('archived-routine')
    expect((await ai('update_routine', { routine_id: 'r2', weekdays: ['friday'] })).problems[0].code).toBe('archived-routine')
    expect(await ai('archive_routine', { routine_id: 'r2', archived: true })).toMatchObject({ saved: false, unchanged: true })
    // Nor started: refused before the phone is asked, with the way back.
    for (const dry_run of [true, false]) {
      const start = await ai('start_session', { routine_ids: ['r1', 'r2'], dry_run })
      expect(start).toMatchObject({ saved: false, problems: [{ code: 'archived-routine', field: 'routine_ids', problem: expect.stringContaining('Pull'), hint: expect.stringMatching(/archive_routine \{routine_id: "r2", archived: false\}/) }] })
      expect(start.problems).toHaveLength(1)
      expect(start.problems[0].candidates.map(x => x.name)).toEqual(['Push', 'Push light', 'Legs'])
    }
    // An id nobody has: only routines that can be started are offered instead.
    expect((await ai('start_session', { routine_ids: ['nope'], dry_run: true })).problems).toMatchObject([{ code: 'unknown-routine', candidates: [{ name: 'Push' }, { name: 'Push light' }, { name: 'Legs' }] }])
    expect((await ai('get_active_session')).waiting).toEqual([])
  })

  test('back from the archive it is listed again, on no day; undo takes the last change back', async () => {
    const r = await ai('archive_routine', { routine_id: 'r2', archived: false })
    expect(r).toMatchObject({ saved: true, changed: [{ what: 'archived', before: true, after: false }] })
    expect('archivedAt' in doc().routines.find(x => x.id === 'r2')).toBe(false)
    expect(doc().week).toEqual({ 1: ['r1'] })
    expect((await ai('list_routines')).routines).toHaveLength(4)
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true })
    expect((await ai('list_routines')).archived_count).toBe(1)
    await ai('archive_routine', { routine_id: 'r2', archived: false })
  })

  test('undo_last_change puts each of them back, days and order included', async () => {
    const plan = () => { const { routines, week, dayPlan } = doc(); return { routines: routines.map(({ _ts, _f, ...r }) => r), week, dayPlan } }
    await ai('set_day_plan', { date: '2099-01-05', routine_ids: ['r2'] })
    const was = plan()
    for (const [tool, args] of [['duplicate_routine', { routine_id: 'r1' }], ['archive_routine', { routine_id: 'r2', archived: true }], ['archive_routine', { routine_id: 'r1', archived: true }], ['reorder_routines', { routine_ids: ['r3', 'r2'] }]]) {
      const r = await ai(tool, args)
      expect(plan(), tool).not.toEqual(was)
      expect(await ai('undo_last_change', { confirm: true }), tool).toMatchObject({ saved: true, undone: r.change_id })
      expect(plan(), tool).toEqual(was)
    }
  })

  test('archive_routine: the dry run says what becomes of the loop, its running round and the plan after a programme', async () => {
    const own = doc()
    await srv.appSave(UID, s => {
      Object.assign(s, { week: {}, dayPlan: { '2099-12-30': 'r1', '2099-12-31': 'r2' }, scheduleMode: 'rotation', rotation: { id: 'L', sequence: ['r1', 'rest', 'r2', 'r3'], label: '', at: 2 },
        queue: { ids: ['r2', 'r3'], since: at + 9e7, startsOn: '2099-01-01', label: '', rotationId: 'L' },
        programme: { id: 'gone', startedOn: '2026-10-19', saved: { week: { 1: ['r1', 'r2'] }, scheduleMode: null, rotation: { id: 'M', sequence: ['r1', 'r3'], label: '' }, pass: false } } })
    })
    const dry = await ai('archive_routine', { routine_id: 'r1', archived: true, dry_run: true })
    expect(dry.changed).toEqual([
      { what: 'archived', before: false, after: true },
      { what: 'day', date: '2099-12-30', before: ['Push'], after: [] },
      { what: 'loop', before: ['Push', 'rest day', 'Pull', 'Legs'], after: ['rest day', 'Pull', 'Legs'] },
      { what: 'plan_after_programme', before: { weekdays: { monday: ['Push', 'Pull'] }, loop: ['Push', 'Legs'] }, after: { weekdays: { monday: ['Pull'] }, loop: ['Legs'] } },
    ])
    // A session of the running round itself: that is said too.
    const now = await ai('archive_routine', { routine_id: 'r2', archived: true, dry_run: true })
    expect(now.changed).toContainEqual({ what: 'round', before: { sessions: ['Pull', 'Legs'], starts_on: '2099-01-01' }, after: { sessions: ['Legs'], starts_on: '2099-01-01' } })
    expect(now.changed).toContainEqual({ what: 'day', date: '2099-12-31', before: ['Pull'], after: [] })
    expect(await ai('archive_routine', { routine_id: 'r1', archived: true })).toMatchObject({ saved: true, changed: dry.changed })
    expect(doc()).toMatchObject({ dayPlan: { '2099-12-31': 'r2' }, rotation: { sequence: ['rest', 'r2', 'r3'], at: 1 }, queue: { ids: ['r2', 'r3'], startsOn: '2099-01-01' } })
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true })
    expect(doc()).toMatchObject({ dayPlan: { '2099-12-30': 'r1', '2099-12-31': 'r2' }, rotation: { sequence: ['r1', 'rest', 'r2', 'r3'], at: 2 } })
    // Archived here, planned on another device: get_week_plan does not say it either.
    const wd = new Date(new Date().getTime() + 864e5)
    await srv.appSave(UID, s => { for (const k of ['week', 'dayPlan', 'scheduleMode', 'rotation', 'queue', 'programme']) s[k] = own[k] ?? null; s.week = { [wd.getDay()]: ['r1', 'r2'] }; s.routines.find(r => r.id === 'r1').archivedAt = 5 })
    const plan = await ai('get_week_plan')
    expect(JSON.stringify([plan.days.map(d => d.routine_ids), plan.weekdays.map(d => d.routine_ids)])).not.toContain('r1')
    expect(plan.weekdays[wd.getDay()].routine_ids).toEqual(['r2'])
    await srv.appSave(UID, s => { s.week = own.week; s.dayPlan = own.dayPlan })
    await ai('archive_routine', { routine_id: 'r1', archived: false })
  })

  test('archive_routine: a day whose plan stays as it was is not listed, and one back from the archive is on no hidden day', async () => {
    const own = doc()
    // r1 of the round is done; without r2 the round is complete, which takes r1's used-up pin along.
    await srv.appSave(UID, s => {
      Object.assign(s, { week: {}, dayPlan: { '2099-12-30': ['r1', 'r3'] }, scheduleMode: 'rotation', rotation: { id: 'L', sequence: ['r1', 'r2'], label: '' },
        queue: { ids: ['r1', 'r2'], since: 1000, startsOn: '2026-10-19', label: '', rotationId: 'L' }, programme: null })
      s.workouts = [...s.workouts, { ...s.workouts[0], id: 'w-r1', name: 'Push', routineIds: ['r1'], d: '2026-10-21', start: at + 864e5, end: at + 9e7 }]
      s.workouts[0].start = 10; s.workouts[0].d = '2026-10-01'
    })
    const dry = await ai('archive_routine', { routine_id: 'r2', archived: true, dry_run: true })
    expect(dry.changed.map(c => c.what)).toContain('archived')
    for (const c of dry.changed) expect(c.after, JSON.stringify(c)).not.toEqual(c.before)
    await srv.appSave(UID, s => { for (const k of ['scheduleMode', 'rotation', 'queue', 'programme']) s[k] = own[k] ?? null; s.week = { 1: ['r1', 'r3'], 5: ['r1'] }; s.dayPlan = { '2020-01-01': 'r1', '2099-12-31': 'r1' }; s.routines.find(r => r.id === 'r1').archivedAt = 5 })
    const back = await ai('archive_routine', { routine_id: 'r1', archived: false })
    expect(back.changed).toEqual([{ what: 'archived', before: true, after: false }, { what: 'weekdays', before: ['monday', 'friday'], after: [] }])
    expect(doc()).toMatchObject({ week: { 1: ['r3'] }, dayPlan: { '2020-01-01': 'r1' } })
    expect(doc().dayPlan['2099-12-31']).toBeUndefined()
    await srv.appSave(UID, s => { s.week = own.week; s.dayPlan = own.dayPlan; s.workouts = own.workouts })
  })

  test('a routine of the running programme stays', async () => {
    await srv.appSave(UID, s => {
      s.programmes = { P: { id: 'P', name: 'Block', at: 1, days: { 1: ['r1'] }, weeks: [{}, {}] } }
      s.programme = { id: 'P', startedOn: '2026-10-19', cycle: 1, bump: 0 }
    })
    const r = await ai('archive_routine', { routine_id: 'r1', archived: true })
    expect(r).toMatchObject({ saved: false, problems: [{ code: 'in-programme', problem: expect.stringContaining('Block') }] })
  })

  test('reorder_routines: the named first, the rest as they were, stamped so it syncs', async () => {
    const dry = await ai('reorder_routines', { routine_ids: ['r3'], dry_run: true })
    expect(dry.changed).toEqual([{ what: 'order', before: ['Push', 'Push light', 'Pull', 'Legs'], after: ['Legs', 'Push', 'Push light', 'Pull'] }])
    expect(await ai('reorder_routines', { routine_ids: ['r3'], expected_revision: dry.revision })).toMatchObject({ saved: true })
    expect(names()).toEqual(['Legs', 'Push', 'Push light', 'Pull'])
    expect(doc().edited.routineOrder).toBeGreaterThan(0)
    expect(await ai('reorder_routines', { routine_ids: ['r3'] })).toMatchObject({ unchanged: true })
    expect((await ai('reorder_routines', { routine_ids: ['r3', 'zz'] })).problems[0]).toMatchObject({ code: 'unknown-routine', field: 'routine_ids[1]' })
  })

  test('without the right to change plans: ESCOPE, nothing changed', async () => {
    const reader = await srv.assistant((await srv.token(UID, { plans: 'view' })).token)
    const before = doc()
    for (const [tool, args] of [['duplicate_routine', { routine_id: 'r1' }], ['archive_routine', { routine_id: 'r2', archived: true }], ['reorder_routines', { routine_ids: ['r1'] }]]) {
      expect((await reader(tool, args)).error, tool).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'plans', level: 'apply' }] })
    }
    expect(doc()).toEqual(before)
  })
})
