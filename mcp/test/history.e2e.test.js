// Correcting the history end to end: replace, correct, delete, bring back and undo, through the real
// api with a scoped token, with the app saving in between.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startServer, HAVE_API, ALL } from './real-server.mjs'
import { convertStateUnit } from '../../frontend/src/lib/units.js'

const UID = 'u_hist', at = (d, hh) => new Date(`${d}T${hh}:00`).getTime()
const set = (w, r) => ({ w, r, done: true })
const workout = (id, d, entries, name = 'Push') => ({ id, d, start: at(d, '18:00'), end: at(d, '19:00'), routineIds: ['r1'], routineId: 'r1', name, prs: [], vol: 0, entries: entries.map(([ex, sets]) => ({ id: ex, sets, topW: Math.max(...sets.map(s => s.w)), target: { id: ex } })) })
// As an app from before the ids left it: no eid, no sid anywhere.
const DOC = () => ({
  unit: 'kg', restSec: 120, customEx: [], bodyweight: [{ d: '2026-10-13', w: 80, t: 1000 }], week: {}, dayPlan: {}, deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '2265', sets: 3, reps: 8, mode: 'reps' }] }],
  exWeights: { 2265: { w: 55, d: '2026-10-20' }, '0025': { w: 120, d: '2026-10-20' } },
  workouts: [
    workout('w1', '2026-10-13', [['0025', [set(100, 5)]], ['2265', [set(50, 8)]]]),
    workout('w2', '2026-10-20', [['2265', [set(55, 5), set(55, 8), set(55, 4)]], ['0025', [set(120, 5), set(60, 10)]]]),
    workout('w3', '2026-10-27', [['0025', [set(100, 5)]], ['0294', [set(12, 12)]], ['0025', [set(80, 10)]]], 'Twice'),
  ],
})

describe.skipIf(!HAVE_API)('a workout from before workouts had an id', () => {
  let srv, ai
  const KEY = `2026-10-20|${at('2026-10-20', '18:00')}`
  beforeAll(async () => {
    const doc = DOC()
    delete doc.workouts[1].id
    srv = await startServer({ u_old: doc })
    ai = await srv.assistant((await srv.token('u_old', ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const days = () => srv.stored('u_old').workouts.map(w => w.d)

  test('is listed and read by its day and start, deleted and brought back', async () => {
    expect((await ai('list_workouts')).workouts.map(w => w.id)).toEqual(['w3', KEY, 'w1'])
    expect(await ai('get_workout', { workout_id: KEY })).toMatchObject({ id: KEY, date: '2026-10-20' })
    expect((await ai('get_workout', { date: '2026-10-20' })).id).toBe(KEY)
    expect(await ai('delete_workout', { workout_id: KEY, confirm: true })).toMatchObject({ saved: true, workout_id: KEY })
    expect(days()).toEqual(['2026-10-13', '2026-10-27'])
    expect((await ai('list_changes', { deleted: true })).deleted).toMatchObject([{ workout_id: KEY }])
    expect(await ai('restore_workout', { workout_id: KEY })).toMatchObject({ saved: true, workout_id: KEY })
    expect(days()).toEqual(['2026-10-13', '2026-10-20', '2026-10-27'])
    expect(await ai('restore_workout', { workout_id: KEY })).toMatchObject({ unchanged: true, workout_id: KEY })
  })

  test('is corrected under the same id, which it keeps from then on', async () => {
    const eid = (await ai('get_workout', { workout_id: KEY })).entries[0].eid
    expect(await ai('replace_exercise', { workout_id: KEY, eid, exercise: '2664' })).toMatchObject({ saved: true, workout_id: KEY })
    expect(await ai('update_workout', { workout_id: KEY, date: '2026-10-21' })).toMatchObject({ saved: true, workout_id: KEY })
    expect(srv.stored('u_old').workouts[1]).toMatchObject({ id: KEY, d: '2026-10-21', entries: [{ id: '2664' }, { id: '0025' }] })
  })
})

describe.skipIf(!HAVE_API)('two workouts from before the ids with one day and start', () => {
  let srv, ai
  const KEY = `2026-10-20|${at('2026-10-20', '18:00')}`
  beforeAll(async () => {
    const doc = DOC()
    delete doc.workouts[1].id
    const { id: _, ...other } = workout('x', '2026-10-20', [['0294', [set(12, 12)]]], 'Arms')
    doc.workouts.splice(2, 0, other)
    srv = await startServer({ u_twins: doc })
    ai = await srv.assistant((await srv.token('u_twins', ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const names = () => srv.stored('u_twins').workouts.map(w => w.name)
  const refused = { saved: false, problems: [{ code: 'ambiguous', field: 'workout_id', candidates: [{ name: 'Push', exercises: [expect.stringContaining('5'), expect.any(String)] }, { name: 'Arms', exercises: [expect.any(String)] }] }] }

  test('reading shows both, and nothing that writes picks one', async () => {
    for (const by of [{ workout_id: KEY }, { date: '2026-10-20' }]) {
      const r = await ai('get_workout', by)
      expect(r).toMatchObject({ ambiguous: true, workouts: [{ routine_name: 'Push', entries: [{ id: '2265' }, { id: '0025' }] }, { routine_name: 'Arms', entries: [{ id: '0294' }] }] })
    }
    const was = srv.stored('u_twins')
    for (const dry_run of [true, false]) {
      expect(await ai('delete_workout', { workout_id: KEY, confirm: true, dry_run })).toMatchObject(refused)
      expect(await ai('update_workout', { workout_id: KEY, note: 'x', dry_run })).toMatchObject(refused)
      expect(await ai('replace_exercise', { workout_id: KEY, from: '0294', exercise: '2664', dry_run })).toMatchObject(refused)
    }
    expect(srv.stored('u_twins')).toEqual(was)
  })

  test('nor does restoring, with one of them deleted in the app or both', async () => {
    await srv.appSave('u_twins', S => { S.workouts = S.workouts.filter(w => w.name !== 'Arms') })
    expect(await ai('restore_workout', { workout_id: KEY })).toMatchObject(refused)
    expect(names()).toEqual(['Push', 'Push', 'Twice'])
    await srv.appSave('u_twins', S => { S.workouts = S.workouts.filter(w => w.id) })
    const r = await ai('restore_workout', { workout_id: KEY })
    expect(r).toMatchObject({ saved: false, problems: [{ code: 'ambiguous' }] })
    expect(r.problems[0].candidates.map(c => c.name).sort()).toEqual(['Arms', 'Push'])
    expect(names()).toEqual(['Push', 'Twice'])
  })
})

describe.skipIf(!HAVE_API)('deleting where the unit changes, or the journal fails', () => {
  let srv, ai
  beforeAll(async () => {
    srv = await startServer({ u_unit: DOC(), u_full: DOC() })
    ai = await srv.assistant((await srv.token('u_unit', ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())

  test('deleted in kg, back in lb: the numbers follow the profile, and an undo says why it cannot', async () => {
    const gone = await ai('delete_workout', { workout_id: 'w3', confirm: true })
    expect(gone.saved).toBe(true)
    await srv.appSave('u_unit', S => { const lb = convertStateUnit(S, 'lb'); Object.assign(S, lb, { unitSet: { at: Date.now(), convert: true } }) })
    const undo = await ai('undo_last_change', { change_id: gone.change_id, confirm: true })
    expect(undo).toMatchObject({ saved: false, problems: [{ code: 'EUNIT', problem: expect.stringContaining('kg'), hint: expect.stringContaining('restore_workout') }] })
    expect(await ai('restore_workout', { workout_id: 'w3' })).toMatchObject({ saved: true, workout_id: 'w3' })
    const w = srv.stored('u_unit').workouts.find(x => x.id === 'w3')
    expect(w.entries.map(e => e.sets[0].w)).toEqual([220.5, 26.5, 176.5])
  })

  test('the profile is reset: what was deleted before does not come back', async () => {
    expect((await ai('delete_workout', { workout_id: 'w1', confirm: true })).saved).toBe(true)
    await srv.appSave('u_unit', S => { S.workouts = []; S.exWeights = {}; S.resetAt = Date.now() })
    expect(await ai('restore_workout', { workout_id: 'w1' })).toMatchObject({ saved: false, problems: [{ code: 'not_found' }] })
    expect(srv.stored('u_unit').workouts).toEqual([])
  })

  test('the journal cannot be written: a workout stays, an ordinary correction goes in', async () => {
    fs.mkdirSync(path.join(srv.dir, 'changes-u_full.json'))
    const full = await srv.assistant((await srv.token('u_full', ALL)).token)
    expect((await full('delete_workout', { workout_id: 'w1', confirm: true })).error).toMatch(/^ENOJOURNAL: .*nothing was deleted/)
    expect(srv.stored('u_full').workouts).toHaveLength(3)
    expect(await full('update_workout', { workout_id: 'w1', name: 'X' })).toMatchObject({ saved: true, change_id: null })
    const rev = srv.stored('u_full')._rev
    expect(await full('delete_routine', { routine_id: 'r1', confirm: true, expected_revision: rev })).toMatchObject({ saved: true, undoable: false, warning: expect.any(String) })
  })
})

describe.skipIf(!HAVE_API)('correcting the history', () => {
  let srv, ai
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() })
    ai = await srv.assistant((await srv.token(UID, ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const saved = id => srv.stored(UID).workouts.find(w => w.id === id)
  const numbers = w => w.entries.map(e => [e.id, e.sets.map(s => [s.w, s.r])])

  test('reading gives every exercise and set an id and writes nothing', async () => {
    const before = srv.stored(UID)
    const a = await ai('get_workout', { workout_id: 'w3' }), b = await ai('get_workout', { workout_id: 'w3' })
    expect(a.entries.map(e => e.eid)).toEqual(b.entries.map(e => e.eid))
    expect(new Set(a.entries.map(e => e.eid)).size).toBe(3)
    expect(a.entries.every(e => e.sets.every(s => s.sid))).toBe(true)
    expect(a.revision).toBe(before._rev)
    expect(srv.stored(UID)).toEqual(before)
  })

  test('the wrong machine: 2265 becomes 2664, its three sets stay as logged', async () => {
    const seen = await ai('get_workout', { workout_id: 'w2' })
    const args = { workout_id: 'w2', eid: seen.entries[0].eid, exercise: '2664' }
    const dry = await ai('replace_exercise', { ...args, dry_run: true })
    expect(dry).toMatchObject({ saved: false, dry_run: true })
    expect(dry.changed.length).toBeGreaterThan(0)
    expect(srv.stored(UID)._rev).toBe(5)
    const r = await ai('replace_exercise', { ...args, expected_revision: seen.revision })
    expect(r).toMatchObject({ saved: true, revision: 6, change_id: expect.any(String) })
    expect(numbers(saved('w2'))[0]).toEqual(['2664', [[55, 5], [55, 8], [55, 4]]])
    expect(numbers(saved('w1'))[1]).toEqual(['2265', [[50, 8]]])
    // The next weight and the best sets follow on both sides.
    expect(srv.stored(UID).exWeights['2265']?.w ?? 0).toBeLessThanOrEqual(50)
    expect(JSON.stringify(await ai('estimate_1rm', { exercise_id: '2664' }))).toContain('55')
    expect(srv.stored(UID).routines[0].ex[0].id).toBe('2265')
  })

  test('one exercise twice in a workout: the set of the second one, by its ids', async () => {
    const seen = await ai('get_workout', { workout_id: 'w3' })
    const e = seen.entries[2]
    const r = await ai('update_workout', { workout_id: 'w3', operations: [{ op: 'set_update', eid: e.eid, sid: e.sets[0].sid, weight: 82.5, reps: 9 }], note: 'felt good', verbose: true })
    expect(r).toMatchObject({ saved: true, workout: { id: 'w3', note: 'felt good' } })
    expect(numbers(saved('w3'))).toEqual([['0025', [[100, 5]]], ['0294', [[12, 12]]], ['0025', [[82.5, 9]]]])
    const again = await ai('get_workout', { workout_id: 'w3' })
    expect(again.entries.map(x => x.eid)).toEqual(seen.entries.map(x => x.eid))
  })

  test('from an ambiguous name: the candidates with their eid, nothing saved; a wrong field is refused', async () => {
    const rev = srv.stored(UID)._rev
    const r = await ai('replace_exercise', { workout_id: 'w3', from: '0025', exercise: '0289' })
    expect(r).toMatchObject({ saved: false, problems: [{ code: 'ambiguous' }] })
    expect(r.problems[0].candidates).toHaveLength(2)
    expect((await ai('update_workout', { workout_id: 'w3', operations: [{ op: 'set_update', eid: 'x', sid: 'y', weigth: 5 }] })).error).toMatch(/weigth/)
    expect((await ai('update_workout', { workout_id: 'gone', name: 'x' })).saved).toBe(false)
    expect(srv.stored(UID)._rev).toBe(rev)
  })

  test('the app saves in between: the correction and its setting both stay', async () => {
    const seen = await ai('get_workout', { workout_id: 'w1' })
    expect((await srv.appSave(UID, S => { S.restSec = 75 })).status).toBe(200)
    const op = { workout_id: 'w1', name: 'Morning' }
    const stale = await ai('update_workout', { ...op, expected_revision: seen.revision })
    expect(stale).toMatchObject({ conflict: true, code: 'CONFLICT', current: { workout: { id: 'w1' } } })
    expect((await ai('update_workout', { ...op, expected_revision: stale.revision })).saved).toBe(true)
    expect(srv.stored(UID)).toMatchObject({ restSec: 75 })
    expect(saved('w1').name).toBe('Morning')
  })

  test('the same key twice is one change', async () => {
    const args = { date: '2026-10-28', exercises: [{ exercise: '0294', sets: [{ reps: 12, weight: 14 }] }], idempotency_key: 'log-the-28th' }
    const a = await ai('log_workout', args), rev = srv.stored(UID)._rev
    const b = await ai('log_workout', args)
    expect(a).toMatchObject({ logged: true, saved: true })
    expect(b).toMatchObject({ logged: true, replayed: true, workout_id: a.workout_id, change_id: a.change_id })
    expect(srv.stored(UID)._rev).toBe(rev)
    expect((await ai('log_workout', { ...args, date: '2026-10-29' })).error).toMatch(/EIDEMPOTENCY/)
  })

  test('start is on the user\'s clock, or with a warning when the profile holds no zone', async () => {
    const before = saved('w1').start
    const bare = await ai('update_workout', { workout_id: 'w1', start: '07:15', dry_run: true })
    expect(bare.date_warning).toContain('no time zone')
    expect((await ai('update_workout', { workout_id: 'w1', note: 'n', dry_run: true })).date_warning).toBeUndefined()
    await srv.appSave(UID, S => { S.tz = 'Asia/Almaty' })
    const r = await ai('update_workout', { workout_id: 'w1', start: '07:15' })
    expect(r.saved).toBe(true)
    expect(r.date_warning).toBeUndefined()
    expect(saved('w1').start).toBe(Date.parse('2026-10-13T07:15:00+05:00'))
    expect((await ai('get_workout', { workout_id: 'w1' })).start).toBe('07:15')
    expect((await ai('undo_last_change', { confirm: true, change_id: r.change_id })).saved).toBe(true)
    expect(saved('w1').start).toBe(before)
    await srv.appSave(UID, S => { delete S.tz })
  })

  test('delete needs the yes, is listed, and comes back whole', async () => {
    const before = saved('w3')
    expect((await ai('delete_workout', { workout_id: 'w3' })).error).toMatch(/confirm/)
    expect((await ai('delete_workout', { workout_id: 'w3', confirm: true })).saved).toBe(true)
    expect(saved('w3')).toBeUndefined()
    const list = await ai('list_changes', { deleted: true })
    expect(list.deleted).toEqual([expect.objectContaining({ kind: 'workout', workout_id: 'w3', date: before.d, exercises: before.entries.length, by: { kind: 'mcp', name: 'Claude' } })])
    const r = await ai('restore_workout', { workout_id: 'w3' })
    expect(r).toMatchObject({ saved: true, workout_id: 'w3' })
    expect(numbers(saved('w3'))).toEqual(numbers(before))
    // The removal on record is marked as taken back (a negative time, sync-merge.js), so no device takes it out again.
    expect(srv.stored(UID).deleted?.workouts?.w3 ?? -1).toBeLessThan(0)
    expect((await ai('list_changes', { deleted: true })).deleted).toEqual([])
  })

  test('a deleted workout that held the working weight gives it back exactly', async () => {
    const S = srv.stored(UID)
    const day = saved('w2').d, kept = Object.fromEntries(Object.entries(S.exWeights).filter(([, v]) => v.d === day))
    expect(Object.keys(kept).length).toBeGreaterThan(0)
    await ai('delete_workout', { workout_id: 'w2', confirm: true })
    expect(srv.stored(UID).exWeights).not.toEqual(S.exWeights)
    expect((await ai('restore_workout', { workout_id: 'w2' })).saved).toBe(true)
    expect(srv.stored(UID).exWeights).toEqual(S.exWeights)
  })

  test('a token for workouts alone knows the user\'s day as well', async () => {
    await srv.appSave(UID, S => { S.tz = 'Pacific/Kiritimati' })
    const only = await srv.assistant((await srv.token(UID, { workouts: 'apply' })).token)
    const r = await only('log_workout', { dry_run: true, exercises: [{ exercise: '0294', sets: [{ reps: 12, weight: 14 }] }] })
    expect(r.date_warning).toBeUndefined()
    expect(r.would_log.date).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(new Date()))
    await srv.appSave(UID, S => { delete S.tz })
  })

  test('undo takes back the assistant\'s last change, not a later edit of the user', async () => {
    await ai('update_workout', { workout_id: 'w1', name: 'By the assistant' })
    await srv.appSave(UID, S => { S.restSec = 90 })
    expect(await ai('undo_last_change', { confirm: true, dry_run: true })).toMatchObject({ dry_run: true, would_undo: { by: { kind: 'mcp' } } })
    expect((await ai('undo_last_change', { confirm: true })).saved).toBe(true)
    expect(saved('w1').name).toBe('Morning')
    expect(srv.stored(UID).restSec).toBe(90)

    const c = await ai('update_workout', { workout_id: 'w1', name: 'Again' })
    await srv.appSave(UID, S => { const w = S.workouts.find(x => x.id === 'w1'); w.name = 'By hand'; w._ts = Date.now() + 5 })
    expect(await ai('undo_last_change', { confirm: true, change_id: c.change_id })).toMatchObject({ saved: false, conflict: true, code: 'UNDO_CONFLICT' })
    expect(saved('w1').name).toBe('By hand')

    // What cannot be undone says why, and nothing is read as a moved revision.
    const d = await ai('update_workout', { workout_id: 'w1', note: 'x' })
    expect((await ai('undo_last_change', { confirm: true, change_id: d.change_id })).undone).toBe(d.change_id)
    expect((await ai('undo_last_change', { confirm: true, change_id: d.change_id })).problems[0].code).toBe('already-undone')
    expect((await ai('undo_last_change', { confirm: true, change_id: 'c_nope' })).problems[0].code).toBe('unknown-change')
    expect((await ai('undo_last_change', { confirm: true, change_id: c.change_id, expected_revision: 1 })).code).toBe('CONFLICT')
  })

  test('rights: a token without deleting corrects but does not delete, and is told what to allow', async () => {
    const some = await srv.assistant((await srv.token(UID, { workouts: 'apply' })).token)
    expect((await some('update_workout', { workout_id: 'w1', name: 'Fine' })).saved).toBe(true)
    expect((await some('delete_workout', { workout_id: 'w1', confirm: true })).error).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'delete', level: 'apply' }] })
    expect((await some('set_day_plan', { date: '2099-01-01', rest: true })).error).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'plans', level: 'apply' }] })
    expect(saved('w1')).toBeTruthy()
  })
})
