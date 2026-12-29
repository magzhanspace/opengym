// Notes on how the user feels, end to end on the real api: written, shown with every workout until
// closed, hidden in words from a connection without Notes, and safe from an app that has none.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const UID = 'u_well'
const DOC = () => ({
  unit: 'kg', customEx: [], workouts: [], exWeights: {}, bodyweight: [], dayPlan: {}, dayNotes: {}, deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  reminder: { on: true, time: '08:00', tz: 'Asia/Almaty' },
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 5, mode: 'reps' }] }], week: { 1: ['r1'] },
})
const SHOULDER = { text: 'Aches on overhead work', areas: ['left shoulder'], level: 4 }

describe.skipIf(!HAVE_API)('wellbeing notes', () => {
  let srv, ai, blind, id
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() })
    ai = await srv.assistant((await srv.token(UID, { ...ALL, notes: 'apply' })).token)
    blind = await srv.assistant((await srv.token(UID, ALL)).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const rev = () => srv.stored(UID)._rev

  test('log_wellbeing_note: a dry run saves nothing, then one note, once', async () => {
    const at = rev()
    expect(await ai('log_wellbeing_note', { ...SHOULDER, dry_run: true })).toMatchObject({ dry_run: true, saved: false, would_save: { note: { ...SHOULDER, open: true } } })
    expect(rev()).toBe(at)
    const r = await ai('log_wellbeing_note', { ...SHOULDER, idempotency_key: 'shoulder-1', expected_revision: at })
    expect(r).toMatchObject({ saved: true, note: { ...SHOULDER, date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date()), open: true } })
    expect(await ai('log_wellbeing_note', { ...SHOULDER, idempotency_key: 'shoulder-1' })).toMatchObject({ replayed: true })
    expect((await ai('log_wellbeing_note', SHOULDER)).problems[0].code).toBe('already_noted')
    id = r.note.note_id
    const doc = srv.stored(UID)
    expect(Object.keys(doc.bodyNotes)).toEqual([id])
    expect(doc.dayNotes).toEqual({})
  })

  test('a connection with nothing but the right to write notes knows the day it is for the user', async () => {
    // Somewhere it is another day than here at any hour: 14 hours ahead, or 11 behind.
    const day = tz => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()), here = day('UTC')
    const tz = day('Pacific/Kiritimati') !== here ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago'
    const own = await startServer({ [UID]: { ...DOC(), reminder: undefined, tz } })
    try {
      const only = await own.assistant((await own.token(UID, { notes: 'apply' })).token)
      const r = await only('log_wellbeing_note', { text: 'Slept badly' })
      expect(r).toMatchObject({ saved: true, note: { date: day(tz) } })
      expect(r).not.toHaveProperty('date_warning')
    } finally { await own.stop() }
  })

  test('mistakes are answered: a day to come, an unknown note, nothing named, an old revision, no right to write', async () => {
    expect((await ai('log_wellbeing_note', { text: 'x', date: '2099-01-01' })).problems[0].code).toBe('future_date')
    expect((await ai('update_wellbeing_note', { note_id: 'nope', level: 1 })).problems[0].candidates[0].note_id).toBe(id)
    expect((await ai('update_wellbeing_note', { note_id: id })).problems[0].code).toBe('nothing')
    expect(await ai('update_wellbeing_note', { note_id: id, level: 1, expected_revision: 1 })).toMatchObject({ conflict: true, current: { open_count: 1 } })
    expect(JSON.stringify(await ai('log_wellbeing_note', { text: 'x', level: 11 }))).toMatch(/level/)
    const see = await srv.assistant((await srv.token(UID, { notes: 'view' })).token)
    expect((await see('list_wellbeing_notes')).open_count).toBe(1)
    expect((await see('update_wellbeing_note', { note_id: id, resolved: true })).error).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'notes', level: 'apply' }] })
  })

  test('an open note comes with every tool about the workout, the rest day too', async () => {
    const answers = [
      await ai('preview_session', { routine_id: 'r1' }), await ai('preview_session', { date: '2099-01-01' }),
      await ai('get_active_session'), await ai('start_session', { routine_ids: ['r1'], dry_run: true }),
    ]
    expect(answers[1].rest_day).toBe(true)
    for (const a of answers) {
      expect(a.wellbeing_notes).toEqual([expect.objectContaining({ note_id: id, ...SHOULDER, open: true })])
      expect(a.wellbeing_hint).toMatch(/no medical advice/)
    }
  })

  test('without the right to Notes the same tools say that they are hidden, and none of the text', async () => {
    for (const [tool, args] of [['preview_session', { routine_id: 'r1' }], ['preview_session', { date: '2099-01-01' }], ['get_active_session', {}], ['start_session', { routine_ids: ['r1'], dry_run: true }]]) {
      const a = await blind(tool, args)
      expect(a.wellbeing_notes, tool).toBeNull()
      expect(a.wellbeing_notes_hidden, tool).toMatch(/does not see Notes/)
      expect(JSON.stringify(a), tool).not.toMatch(/Aches|shoulder/)
    }
    expect((await blind('list_wellbeing_notes')).error.code).toBe('ESCOPE')
  })

  test('changed, closed, opened again; the undo of a note', async () => {
    expect((await ai('update_wellbeing_note', { note_id: id, level: 2, areas: null })).changed[0]).toMatchObject({ before: { level: 4 }, after: { level: 2 } })
    expect((await ai('update_wellbeing_note', { note_id: id, level: 2 })).unchanged).toBe(true)
    expect(await ai('update_wellbeing_note', { note_id: id, resolved: true })).toMatchObject({ note: { open: false, resolved_at: expect.any(String) } })
    expect((await ai('preview_session', { routine_id: 'r1' })).wellbeing_notes).toEqual([])
    expect((await ai('list_wellbeing_notes')).notes).toEqual([])
    expect((await ai('list_wellbeing_notes', { status: 'resolved' })).notes).toHaveLength(1)
    await ai('update_wellbeing_note', { note_id: id, resolved: false })
    expect((await ai('list_wellbeing_notes')).open_count).toBe(1)
    const only = await srv.assistant((await srv.token(UID, { notes: 'apply' })).token)
    const extra = await only('log_wellbeing_note', { text: 'Slept badly' })
    expect((await ai('list_wellbeing_notes')).open_count).toBe(2)
    const u = await only('undo_last_change', { confirm: true, change_id: extra.change_id })
    expect(u.error, JSON.stringify(u)).toBeUndefined()
    expect((await ai('list_wellbeing_notes', { status: 'all' })).notes.map(n => n.note_id)).toEqual([id])
  })
})
