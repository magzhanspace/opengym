// A batch of gyms and wellbeing notes beside a workout and a weigh-in: one save, one undo, and the
// document the same calls leave when they are made one by one.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API, ALL } from './real-server.mjs'

const T = Date.now() - 1e7, D = '2026-10-13'
const DOC = () => ({
  unit: 'kg', tz: 'Asia/Almaty', customEx: [], workouts: [], week: {}, dayPlan: {}, exWeights: {}, bodyweight: [], deleted: {}, edited: {}, _rev: 5, _wid: 'w-seed', _ts: T,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 8, mode: 'reps' }] }],
  equipProfiles: [{ id: 'big', name: 'Big gym', equipment: ['barbell', 'dumbbell', 'bench'], accV: 3, _ts: T, plates: { kg: { 20: 4, _ts: T } }, dumbbells: { kg: { weights: [10, 20], _ts: T } }, barDefaults: { kg: { barbell: 15 } }, stackWeights: {} }],
  activeEquipId: 'big', invGym: 'big', equipFilterOn: false,
  plates: { kg: { 20: 4, _ts: T } }, dumbbells: { kg: { weights: [10, 20], _ts: T } }, barDefaults: { kg: { barbell: 15 } }, stackWeights: {},
  bodyNotes: { n1: { d: '2026-10-12', text: 'Aches on overhead work', areas: ['left shoulder'], level: 4, _ts: T } },
})
const OPS = [
  { tool: 'create_gym', params: { name: 'Home', equipment: ['dumbbells', 'bench'], dumbbells: { min: 5, max: 15, step: 5 } } },
  // The new gym has no id to name yet: its name is enough, once it is there.
  { tool: 'set_active_gym', params: { gym_id: 'Home' } },
  { tool: 'update_gym', params: { gym_id: 'big', patch: { dumbbells: { weights: [10, 20, 30] } } } },
  { tool: 'log_wellbeing_note', params: { date: D, text: 'Slept badly' } },
  { tool: 'log_wellbeing_note', params: { date: D, text: 'Knee', areas: ['right knee'], level: 2 } },
  { tool: 'update_wellbeing_note', params: { note_id: 'n1', resolved: true } },
  { tool: 'log_bodyweight', params: { date: D, time: '07:10', weight: 81 } },
]
// The document without the sync's notes and what every save makes anew: stamps, times and ids.
const says = S => {
  const bare = v => (Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_') && !['edited', 'deleted', 't', 'id', 'resolvedAt', 'deletedAt'].includes(k)).map(([k, x]) => [k, bare(x)])) : v)
  const gym = id => S.equipProfiles.find(g => g.id === id)?.name
  const notes = Object.values(S.bodyNotes).filter(n => n.text).map(n => ({ ...n, open: !n.resolvedAt })).sort((a, b) => (a.text < b.text ? -1 : 1))
  return bare({ ...S, activeEquipId: gym(S.activeEquipId), invGym: gym(S.invGym), bodyNotes: notes })
}

describe.skipIf(!HAVE_API)('a batch with gyms and wellbeing notes', () => {
  let srv, ai, one, some
  beforeAll(async () => {
    srv = await startServer({ u_batch: DOC(), u_one: DOC(), u_some: DOC() })
    const all = { ...ALL, notes: 'apply' }
    ai = await srv.assistant((await srv.token('u_batch', all)).token)
    one = await srv.assistant((await srv.token('u_one', all)).token)
    some = await srv.assistant((await srv.token('u_some', { plans: 'view', notes: 'apply' })).token)
  }, 30000)
  afterAll(() => srv?.stop())
  const stored = (uid = 'u_batch') => srv.stored(uid)

  test('one save, as the single calls would leave it, and one undo', async () => {
    const start = stored(), revision = start._rev
    const dry = await ai('batch', { operations: OPS, expected_revision: revision, dry_run: true })
    expect(dry, JSON.stringify(dry)).toMatchObject({ dry_run: true, revision })
    expect(stored()).toEqual(start)
    const r = await ai('batch', { operations: OPS, expected_revision: revision, idempotency_key: 'gym-batch-1' })
    expect(r, JSON.stringify(r)).toMatchObject({ saved: true, revision: revision + 1, change_id: expect.any(String) })
    expect([...new Set(r.changed.map(c => c.operation))]).toEqual([1, 2, 3, 4, 5, 6, 7])
    // Every operation says which gym or note it touched, by the id the document has.
    const home = stored().equipProfiles.find(g => g.name === 'Home').id
    expect(r.operations.slice(0, 3).map(o => o.gym)).toEqual([{ gym_id: home, name: 'Home' }, { gym_id: home, name: 'Home' }, { gym_id: 'big', name: 'Big gym' }])
    const [slept, knee, old] = r.operations.slice(3, 6).map(o => o.note.note_id)
    expect([stored().bodyNotes[slept].text, stored().bodyNotes[knee].text, old]).toEqual(['Slept badly', 'Knee', 'n1'])
    expect(stored()).toMatchObject({ activeEquipId: home, invGym: home, dumbbells: { kg: { weights: [5, 10, 15] } } })
    expect(await ai('batch', { operations: OPS, expected_revision: revision, idempotency_key: 'gym-batch-1' })).toMatchObject({ replayed: true, change_id: r.change_id })

    for (const { tool, params } of OPS) expect(await one(tool, params), tool).toMatchObject({ saved: true })
    expect(says(stored())).toEqual(says(stored('u_one')))

    expect((await ai('list_changes')).changes).toHaveLength(1)
    expect(await ai('undo_last_change', { confirm: true })).toMatchObject({ saved: true, undone: r.change_id })
    expect(says(stored())).toEqual(says(start))
    expect((await ai('list_wellbeing_notes', { status: 'all' })).notes.map(n => [n.note_id, n.open])).toEqual([['n1', true]])
  })

  test('one that cannot be, or lacks its right, and nothing is saved', async () => {
    const start = stored(), some0 = stored('u_some')
    const bad = await ai('batch', { operations: [OPS[0], { tool: 'set_active_gym', params: { gym_id: 'Garage' } }, OPS[3]] })
    expect(bad.problems).toEqual([expect.objectContaining({ operation: 2, tool: 'set_active_gym', code: 'unknown_gym' })])
    expect((await ai('batch', { operations: [OPS[3], { tool: 'find_substitutes', params: { exercise_id: '0025' } }] })).problems[0]).toMatchObject({ operation: 2, code: 'not_in_batch' })
    expect(stored()).toEqual(start)
    // Notes without the gyms: the whole batch waits for the right, and says which operation needs it.
    const { error } = await some('batch', { operations: [OPS[3], OPS[0]] })
    expect(error).toMatchObject({ code: 'ESCOPE', needs: [{ category: 'setup', level: 'apply' }], hint: expect.stringContaining('Exercise settings & gyms at "Allowed"') })
    expect(error.error).toContain('operation 2 (create_gym)')
    expect(stored('u_some')).toEqual(some0)
    const r = await some('batch', { operations: [OPS[3], OPS[4]] })
    expect(r, JSON.stringify(r)).toMatchObject({ saved: true })
    expect((await some('list_changes')).changes[0].change_id).toBe(r.change_id)
    expect(await some('undo_last_change', { confirm: true })).toMatchObject({ saved: true, undone: r.change_id })
    expect(says(stored('u_some'))).toEqual(says(some0))
  })
})
