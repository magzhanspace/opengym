// The list of routines end to end: a copy, the archive and the order, on the real api.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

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
    expect(doc()).toMatchObject({ week: { 1: ['r1'] }, dayPlan: { '2020-01-01': 'r2', '2099-01-02': 'r1' } })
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
