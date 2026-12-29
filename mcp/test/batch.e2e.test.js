// Several changes in one save, through the real api with a scoped token: one revision, one entry in
// the journal, one undo, and the very document the same calls leave when they are made one by one.
import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'
import { _resetWriteWindow } from '../src/write-core.js'

const at = (d, hh) => new Date(`${d}T${hh}:00`).getTime()
const set = (w, r) => ({ w, r, done: true })
const workout = (id, d, entries, name = 'Push') => ({ id, d, start: at(d, '18:00'), end: at(d, '19:00'), routineIds: ['r1'], routineId: 'r1', name, prs: [], vol: 0, entries: entries.map(([ex, sets]) => ({ id: ex, sets, topW: Math.max(...sets.map(s => s.w)), target: { id: ex } })) })
const DOC = () => ({
  unit: 'kg', restSec: 120, customEx: [], bodyweight: [], week: { 1: ['r1'] }, dayPlan: {}, deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  tz: 'Asia/Almaty',
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 8, mode: 'reps' }] }, { id: 'r2', name: 'Old', ex: [{ id: '2265', sets: 3, reps: 8, mode: 'reps' }] }],
  exWeights: { 2265: { w: 55, d: '2026-10-20' }, '0025': { w: 120, d: '2026-10-20' } },
  workouts: [
    workout('w1', '2026-10-13', [['0025', [set(100, 5)]], ['2265', [set(50, 8)]]]),
    workout('w2', '2026-10-20', [['2265', [set(55, 5), set(55, 8), set(55, 4)]], ['0025', [set(120, 5), set(60, 10)]]]),
    workout('w3', '2026-10-27', [['0025', [set(100, 5)]]]),
  ],
})
// The document without the sync's own notes, which differ from save to save: revisions, stamps, what each save replaced.
const bare = v => (Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_') && k !== 'edited' && k !== 'deleted').map(([k, x]) => [k, bare(x)])) : v)

describe.skipIf(!HAVE_API)('batch', () => {
  let srv, ai, one, some
  const uid = 'u_batch'
  beforeAll(async () => {
    srv = await startServer({ [uid]: DOC(), u_one: DOC(), u_some: DOC() })
    ai = await srv.assistant((await srv.token(uid, ALL)).token)
    one = await srv.assistant((await srv.token('u_one', ALL)).token)
    some = await srv.assistant((await srv.token('u_some', { workouts: 'apply', plans: 'view', delete: 'off' })).token)
  }, 30000)
  afterAll(() => srv?.stop())
  beforeEach(() => _resetWriteWindow())
  const day = async () => (await ai('get_week_plan')).days[3].date
  const opsOn = async (call, date) => {
    const w = await call('get_workout', { workout_id: 'w2' })
    return [
      { tool: 'update_workout', params: { workout_id: 'w2', operations: [{ op: 'set_remove', eid: w.entries[0].eid, sid: w.entries[0].sets[0].sid }] } },
      // The same workout again, by the ids that were read before the first operation.
      { tool: 'update_workout', params: { workout_id: 'w2', operations: [{ op: 'set_update', eid: w.entries[1].eid, sid: w.entries[1].sets[0].sid, weight: 90 }] } },
      { tool: 'replace_exercise', params: { workout_id: 'w2', from: '2265', exercise: '2664' } },
      { tool: 'delete_workout', params: { workout_id: 'w3', confirm: true } },
      { tool: 'update_routine', params: { routine_id: 'r1', name: 'Press' } },
      { tool: 'set_day_plan', params: { date, routine_ids: ['r1'] } },
      { tool: 'update_week_plan', params: { days: { friday: ['r1'] } } },
      { tool: 'delete_routine', params: { routine_id: 'r2', confirm: true } },
    ]
  }

  test('eight edits: one save, the document of eight single calls, one undo back to where it began', async () => {
    const start = srv.stored(uid), date = await day()
    const { revision } = await ai('list_routines')
    const operations = await opsOn(ai, date)

    const dry = await ai('batch', { operations, expected_revision: revision, dry_run: true })
    expect(dry).toMatchObject({ saved: false, dry_run: true, revision })
    expect(srv.stored(uid)).toEqual(start)

    const r = await ai('batch', { operations, expected_revision: revision })
    expect(r).toMatchObject({ saved: true, revision: revision + 1, change_id: expect.any(String) })
    expect(dry.changed).toEqual(r.changed)
    expect(r.operations.map(o => [o.operation, o.tool])).toEqual(operations.map((o, i) => [i + 1, o.tool]))
    expect([...new Set(r.changed.map(c => c.operation))]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])

    for (const { tool, params } of await opsOn(one, date)) {
      const a = await one(tool, { ...params, ...(tool === 'delete_routine' ? { expected_revision: (await one('list_routines')).revision } : {}) })
      expect(a, tool).toMatchObject({ saved: true })
    }
    expect(bare(srv.stored(uid))).toEqual(bare(srv.stored('u_one')))

    const { changes } = await ai('list_changes')
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ change_id: r.change_id, undoable: true, summary: expect.stringMatching(/^8 changes: Corrected/) })
    // What went with it is in the trash like after a deletion of its own.
    expect((await ai('list_changes', { deleted: true })).deleted.map(d => d.workout_id || d.routine_id).sort()).toEqual(['r2', 'w3'])
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true, undone: r.change_id })
    expect(bare(srv.stored(uid))).toEqual(bare(start))
  })

  test('a problem in one of them, or an old revision, leaves the profile as it was', async () => {
    const start = srv.stored(uid), { revision } = await ai('list_routines')
    const good = { tool: 'update_routine', params: { routine_id: 'r1', name: 'Never' } }
    const r = await ai('batch', { operations: [good, { tool: 'delete_workout', params: { workout_id: 'nope', confirm: true } }] })
    expect(r).toMatchObject({ saved: false, problems: [{ operation: 2, tool: 'delete_workout', code: 'not_found' }] })
    await srv.appSave(uid, S => { S.restSec = 60 })
    expect(await ai('batch', { operations: [good], expected_revision: revision })).toMatchObject({ saved: false, conflict: true, current: [{ operations: [1], now: { routine: { name: 'Push' } } }] })
    expect(bare(srv.stored(uid))).toEqual(bare({ ...start, restSec: 60 }))
  })

  test('repeated with its key: one change, and the operations as they were answered', async () => {
    const p = { idempotency_key: 'batch-key-1', operations: [{ tool: 'create_routine', params: { name: 'Legs', exercises: [{ exercise: '0025' }] } }, { tool: 'update_routine', params: { routine_id: 'r1', name: 'Press day' } }] }
    const a = await ai('batch', p), b = await ai('batch', p)
    expect(a).toMatchObject({ saved: true, operations: [{ routine: { id: expect.any(String), name: 'Legs' } }, {}] })
    expect(b).toMatchObject({ replayed: true, change_id: a.change_id, revision: a.revision, operations: a.operations })
    expect(srv.stored(uid).routines.filter(x => x.name === 'Legs')).toHaveLength(1)
  })

  test('there and back again is no change: the one before it is not what an undo is told to take', async () => {
    const name = () => srv.stored(uid).routines.find(x => x.id === 'r1').name
    const to = n => ({ tool: 'update_routine', params: { routine_id: 'r1', name: n } })
    const first = await ai('update_routine', to('New').params), start = srv.stored(uid)
    const r = await ai('batch', { operations: [to('intermediate'), to('New')] })
    expect(r, JSON.stringify(r)).toMatchObject({ saved: false, unchanged: true, change_id: null, revision: first.revision, undo: expect.stringMatching(/undo_last_change/) })
    expect(srv.stored(uid)).toEqual(start)
    expect((await ai('list_changes')).changes[0].change_id).toBe(first.change_id)
    // One tool with the same two steps in it answers the same.
    const { entries: [{ eid, sets: [{ sid }] }] } = await ai('get_workout', { workout_id: 'w1' })
    const op = weight => ({ op: 'set_update', eid, sid, weight })
    const one = await ai('update_workout', { workout_id: 'w1', operations: [op(90), op(100)] })
    expect(one, JSON.stringify(one)).toMatchObject({ saved: false, unchanged: true, change_id: null })
    expect(srv.stored(uid)).toEqual(start)
    expect(name()).toBe('New')
  })

  test('a token that may not do all of it does none of it, and is told which', async () => {
    const start = srv.stored('u_some')
    const { error } = await some('batch', { operations: [
      { tool: 'update_workout', params: { workout_id: 'w1', name: 'Fine' } },
      { tool: 'update_routine', params: { routine_id: 'r1', name: 'No' } },
      { tool: 'delete_workout', params: { workout_id: 'w3', confirm: true } },
    ] })
    expect(error).toMatchObject({ code: 'ESCOPE', error: expect.stringMatching(/^operation 2 \(update_routine\), operation 3 \(delete_workout\): /), needs: [{ category: 'plans', level: 'apply' }, { category: 'delete', level: 'apply' }] })
    expect(srv.stored('u_some')).toEqual(start)
  })
})
