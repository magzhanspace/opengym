// A batch over the list of routines: a copy, the archive, the order and the week in one save and one
// undo, as the same calls leave it when they are made one by one.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const DOC = () => ({
  unit: 'kg', tz: 'Asia/Almaty', customEx: [], exWeights: {}, bodyweight: [], workouts: [], deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  dayPlan: { '2099-01-01': 'r2', '2099-01-02': ['r1', 'r2'] }, week: { 1: ['r1', 'r2'], 3: ['r2'] },
  routines: ['Push', 'Pull', 'Legs'].map((name, i) => ({ id: 'r' + (i + 1), name, ex: [{ id: '0025', sets: 3, reps: 5, mode: 'reps', weight: 60 }] })),
})
const OPS = [
  { tool: 'duplicate_routine', params: { routine_id: 'r1', name: 'Push light' } },
  { tool: 'archive_routine', params: { routine_id: 'r2', archived: true } },
  { tool: 'reorder_routines', params: { routine_ids: ['r3', 'r1'] } },
  { tool: 'update_week_plan', params: { days: { wednesday: ['r3'] } } },
]
const says = S => ({ routines: S.routines.map(({ id, _ts, _f, archivedAt, ...r }) => ({ ...r, archived: !!archivedAt })), week: S.week, dayPlan: S.dayPlan })

describe.skipIf(!HAVE_API)('a batch over the list of routines', () => {
  let srv, ai, one
  beforeAll(async () => {
    srv = await startServer({ u_batch: DOC(), u_one: DOC() })
    ai = await srv.assistant((await srv.token('u_batch', ALL)).token)
    one = await srv.assistant((await srv.token('u_one', ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const stored = (uid = 'u_batch') => srv.stored(uid)

  test('one save, as the single calls would leave it, and one undo', async () => {
    const start = stored()
    const dry = await ai('batch', { operations: OPS, dry_run: true })
    expect(dry, JSON.stringify(dry)).toMatchObject({ dry_run: true, revision: start._rev })
    expect(stored()).toEqual(start)
    const r = await ai('batch', { operations: OPS, expected_revision: start._rev })
    expect(r, JSON.stringify(r)).toMatchObject({ saved: true, revision: start._rev + 1 })
    expect(stored().routines.map(x => x.name)).toEqual(['Legs', 'Push', 'Push light', 'Pull'])
    expect(r.operations[0].routine).toEqual({ id: stored().routines[2].id, name: 'Push light' })
    expect(r.changed.filter(c => c.operation === 2).map(c => c.what)).toEqual(['archived', 'weekdays', 'day', 'day'])
    expect(stored()).toMatchObject({ week: { 1: ['r1'], 3: ['r3'] }, dayPlan: { '2099-01-02': ['r1'] } })
    for (const { tool, params } of OPS) expect(await one(tool, params), tool).toMatchObject({ saved: true })
    expect(says(stored())).toEqual(says(stored('u_one')))

    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true, undone: r.change_id })
    expect(says(stored())).toEqual(says(start))
  })

  test('each sees what the one before it did: an archived routine cannot be planned, a name is taken', async () => {
    const start = stored()
    const plan = await ai('batch', { operations: [OPS[1], { tool: 'set_day_plan', params: { date: '2099-01-03', routine_ids: ['r2'] } }] })
    expect(plan.problems).toEqual([expect.objectContaining({ operation: 2, tool: 'set_day_plan', code: 'archived-routine' })])
    expect((await ai('batch', { operations: [OPS[0], OPS[0]] })).problems).toEqual([expect.objectContaining({ operation: 2, code: 'name-taken' })])
    expect(stored()).toEqual(start)
  })
})
