// Every tool against every right it needs, on the real api: one step short of a right the call is
// refused, says which right and changes nothing; with exactly what it needs it is let through.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { startServer, HAVE_API } from './real-server.mjs'
import { TOOL_NEEDS, CATEGORY_LABEL } from '../src/access.js'

const UID = 'u_rights', at = new Date('2026-10-20T18:00:00').getTime()
const DOC = () => ({
  unit: 'kg', restSec: 120, customEx: [], bodyweight: [{ d: '2026-10-13', w: 80, t: 1000 }], week: { 1: ['r1'] }, dayPlan: {}, deleted: {}, edited: {}, exWeights: {}, _rev: 5, _wid: 'w-seed', _ts: 1000,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 5, mode: 'reps' }] }, { id: 'r2', name: 'Pull', ex: [{ id: '0025', sets: 3, reps: 5, mode: 'reps' }] }],
  queue: { ids: ['r1', 'r2'], since: Date.now() - 1000 },
  bodyNotes: { n1: { d: '2026-10-19', text: 'Shoulder', _ts: 1000 } },
  equipProfiles: [{ id: 'g1', name: 'Gym', equipment: ['barbell'], accV: 3 }],
  workouts: [{ id: 'w1', d: '2026-10-20', start: at, end: at + 36e5, name: 'Push', prs: [], vol: 500, entries: [{ id: '0025', topW: 100, target: { id: '0025' }, sets: [{ w: 100, r: 5, done: true }] }] }],
})
const ARGS = rev => ({
  get_routine: { routine_id: 'r1' }, preview_session: { routine_id: 'r1' }, get_workout: { workout_id: 'w1' }, estimate_1rm: { exercise_id: '0025' }, muscle_balance: { period: 'all' }, search_exercises: { query: 'bench press' }, get_exercise: { exercise_id: '0025' }, get_exercise_history: { exercise_id: '0025' },
  log_workout: { date: '2026-10-21', exercises: [{ exercise: '0025', sets: [{ reps: 5, weight: 50 }] }] },
  update_workout: { workout_id: 'w1', name: 'X' }, replace_exercise: { workout_id: 'w1', from: '0025', exercise: '0289' }, delete_workout: { workout_id: 'w1', confirm: true }, restore_workout: { workout_id: 'w1' },
  create_routine: { name: 'New', exercises: [{ exercise: '0025', sets: 3, reps: 5 }] }, update_routine: { routine_id: 'r1', name: 'X' }, delete_routine: { routine_id: 'r2', confirm: true, expected_revision: rev },
  duplicate_routine: { routine_id: 'r1' }, archive_routine: { routine_id: 'r1', archived: false }, reorder_routines: { routine_ids: ['r2'] },
  set_day_plan: { date: '2099-01-01', rest: true }, pin_session: { routine_id: 'r1', date: '2099-01-02' }, skip_session: { routine_id: 'r1' }, move_day_plan: { from: '2099-01-01', to: '2099-01-03' }, update_week_plan: { days: { friday: ['r1'] } },
  batch: { operations: [{ tool: 'update_workout', params: { workout_id: 'w1', name: 'Y' } }] },
  undo_last_change: { confirm: true }, start_session: { routine_ids: ['r1'] }, finish_session: { confirm: true }, discard_session: { confirm: true },
  log_wellbeing_note: { text: 'Left knee' }, update_wellbeing_note: { note_id: 'n1', level: 2 },
  create_gym: { name: 'Home', dumbbells: { max: 15 } }, update_gym: { gym_id: 'g1', patch: { name: 'Big' } }, set_active_gym: { gym_id: 'g1' }, find_substitutes: { exercise_id: '0025' },
  update_active_session: { operations: [{ op: 'exercise_remove', eid: 'e1' }] },
  log_bodyweight: { date: '2026-10-14', weight: 80.4 }, delete_bodyweight: { date: '2026-10-13', confirm: true },
  log_measurements: { date: '2026-10-14', values: { waist: 84 } }, delete_measurements: { date: '2026-10-14', confirm: true },
  create_exercise: { name: 'Rights sled', body_part: 'upper legs', equipment: 'barbell' }, update_exercise: { exercise: 'Rights sled', description: 'x' },
  set_exercise_settings: { exercise_id: '0025', favourite: true },
})
const BELOW = { apply: 'view', view: 'off' }

describe.skipIf(!HAVE_API)('the right of every tool', () => {
  let srv, made, ai
  beforeAll(async () => {
    srv = await startServer({ [UID]: DOC() })
    made = await srv.token(UID, { workouts: 'view' })
    ai = await srv.assistant(made.token)
  }, 30000)
  afterAll(() => srv?.stop())
  const allow = async scopes => expect((await srv.app(UID, 'POST', '/api/tokens/scopes', { id: made.id, scopes: { delete: 'off', ...scopes } })).status).toBe(200)
  const disk = () => fs.readdirSync(srv.dir).filter(f => /^(state|changes|active)-/.test(f)).sort().map(f => [f, fs.readFileSync(path.join(srv.dir, f), 'utf8')])

  test('every tool of the server has its rights written down, and is listed whatever the token holds', async () => {
    expect((await ai.client.listTools()).tools.map(t => t.name).sort()).toEqual(Object.keys(TOOL_NEEDS).sort())
  })
  // The document does not change with the rights, so its revision says nothing of them.
  const settings = call => async () => {
    await allow({ plans: 'view' })
    expect((await call('list_routines')).routines).toHaveLength(2)
    expect((await call('list_workouts')).error).toMatchObject({ code: 'ESCOPE' })
    await allow({ plans: 'view', workouts: 'view' })
    expect((await call('list_workouts')).workouts).toHaveLength(1)
    await allow({ workouts: 'view' })
    expect((await call('list_routines')).error).toMatchObject({ code: 'ESCOPE' })
    expect((await call('list_workouts')).workouts).toHaveLength(1)
  }
  test('rights changed in Settings count from the next call, over HTTP', () => settings(ai)())
  test('and over stdio, in the process that is already running', async () => {
    const { OPENGYM_DATA, ...env } = process.env
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [fileURLToPath(new URL('../src/index.js', import.meta.url))], stderr: 'ignore',
      env: { ...env, OPENGYM_URL: srv.base, OPENGYM_TOKEN: made.token },
    }))
    try {
      await settings(async (name, args = {}) => {
        const r = await client.callTool({ name, arguments: args }), text = r.content[0].text
        return r.isError ? { error: text.startsWith('{') ? JSON.parse(text) : text } : JSON.parse(text)
      })()
    } finally { await client.close() }
  }, 30000)
  for (const [tool, needs] of Object.entries(TOOL_NEEDS)) {
    test(tool, async () => {
      const args = ARGS(srv.stored(UID)._rev)[tool] || {}, before = disk()
      // Any one of several is enough: then all of them have to be short.
      const must = needs.map(n => (n.any ? n.any : [n]))
      const grant = Object.fromEntries(must.map(([[cat, lv]]) => [cat, lv]))
      // Any category a token can see is enough for the list of changes, so none is without it.
      for (const some of tool === 'list_changes' ? [] : must) {
        const short = { ...grant, ...Object.fromEntries(some.map(([cat, lv]) => [cat, cat === 'delete' ? 'off' : BELOW[lv]])) }
        // A token has to see something, and what it sees must not open the tool.
        await allow({ ...(tool === 'list_wellbeing_notes' ? { bodyweight: 'view' } : { notes: 'view' }), ...short })
        const { error } = await ai(tool, args)
        expect(error, tool).toMatchObject({ code: 'ESCOPE', needs: expect.arrayContaining([{ category: some[0][0], level: some[0][1] }]) })
        expect(error.hint).toContain(CATEGORY_LABEL[some[0][0]])
        if (some[0][0] === 'delete') expect(error.hint).toContain('Delete entries at "Allowed"')
        expect(disk(), tool).toEqual(before)
      }
      // An undo takes the right to what the change touched: the last one here was to an exercise's settings.
      await allow({ notes: 'view', ...grant, ...(tool === 'undo_last_change' ? { setup: 'apply' } : {}) })
      const r = await ai(tool, args)
      expect(JSON.stringify(r), tool).not.toMatch(/ESCOPE|"scope"/)
    })
  }
})
