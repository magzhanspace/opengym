// @vitest-environment happy-dom
// Body weight, measurements and own exercises between two versions: an assistant writes them on the
// new server while a phone still runs the app of before. That app is its real code, commit 933fb38f9
// unpacked with git archive: its store pulls, merges and pushes, and its own sheets make the edits.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEF, useStore } from './store/useStore.js'
import { isoOf } from './lib/format.js'
import { act, HAVE_SERVERS, net, until, usePageNetwork } from './mcp-e2e.js'

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9'
const FRONTEND = path.resolve(import.meta.dirname, '..'), REPO = path.dirname(FRONTEND)
const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true } catch { return false } })()
const clone = v => JSON.parse(JSON.stringify(v))
const day = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return isoOf(d) }
const at = (d, t) => new Date(`${d}T${t}:00`).getTime()
const ALL = { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', session: 'apply', delete: 'apply' }
const D = day(-3), E = day(-2), F = day(-1)
const DOC = () => ({
  ...clone(DEF), active: undefined, _rev: 5, _wid: 'w-seed', _ts: 1000, lang: 'en', unit: 'kg', sound: false, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  routines: [{ id: 'push', name: 'push', ex: [{ id: '0025', sets: 3, reps: 5, weight: 60, mode: 'reps' }] }],
  bodyweight: [{ d: D, w: 82, t: at(D, '07:05') }],
  customMeasurements: [{ id: 'm1', name: 'Muscle ratio', enabled: true, unit: '%' }],
  measurements: [{ d: D, t: 1000, waist: 86, chest: 102 }],
  customEx: [{ id: 'c1', n: 'Garage press', bp: 'chest', eq: 'barbell', custom: true, desc: '', tg: 'chest', sm: [], muscleGroups: ['chest'], primaries: ['chest'], secondaries: [], mv: 2, aliases: [] }],
})

describe.skipIf(!HAVE_SERVERS || !has)('body and own exercises, next to the app of before', () => {
  let dir, old, oldUI, oldSheets, oldMeasure, startServer, srv, ai, original
  const mounted = []
  beforeAll(async () => {
    // In the repository, under an ignored folder: vite loads nothing from outside it.
    fs.mkdirSync(path.join(REPO, 'dist'), { recursive: true })
    dir = fs.mkdtempSync(path.join(REPO, 'dist/old-body-'))
    execFileSync('git', ['archive', '--format=tar', '-o', path.join(dir, 'old.tar'), OLD, 'frontend/src', 'frontend/package.json', 'api/shared', ':(exclude,glob)**/*.test.*'], { cwd: REPO })
    execFileSync('tar', ['-xf', path.join(dir, 'old.tar'), '-C', dir])
    fs.symlinkSync(path.join(FRONTEND, 'node_modules'), path.join(dir, 'frontend/node_modules'), 'dir')
    const from = p => import(/* @vite-ignore */ path.join(dir, 'frontend/src', p))
    old = await from('store/useStore.js')
    oldUI = (await from('store/useUI.js')).useUI
    ;(await from('components/ui.jsx')).bindUI(oldUI)
    oldSheets = await from('sheets.jsx')
    oldMeasure = await from('views/Measurements.jsx')
    startServer = (await import('../../mcp/test/real-server.mjs')).startServer
    original = useStore.getState()
    usePageNetwork()
  }, 90000)
  afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }) })
  beforeEach(async () => {
    localStorage.clear()
    localStorage.setItem('gym_owner', 'me')
    srv = await startServer({ me: DOC() })
    Object.assign(net, { server: srv, uid: 'me', online: true, calls: [] })
    ai = await srv.assistant((await srv.token('me', ALL)).token)
    old.useStore.setState({ S: clone(old.DEF), user: { id: 'me', name: 'me' }, ready: true })
    await old.useStore.getState().pullState()
    expect(O().customEx).toHaveLength(1)
  }, 30000)
  afterEach(async () => {
    mounted.splice(0).forEach(r => r.unmount())
    oldUI.setState({ sheets: [], toastMsg: '' })
    useStore.setState({ ...original, user: null, ready: false })
    old.useStore.setState({ user: null, ready: false })
    net.server = null
    await srv?.stop(); srv = null
    localStorage.clear()
    document.body.innerHTML = ''
  })
  const O = () => old.useStore.getState().S
  const stored = () => srv.stored('me')
  const push = async store => { await store.getState().pushState(); await store.getState().pullState() }
  const weights = (S, d) => (S.bodyweight.find(b => b.d === d)?.ins || []).map(r => [r.at, r.w])
  const checkIn = (S, d) => S.measurements.find(e => e.d === d)
  const ex = (S, id) => S.customEx.find(c => c.id === id)
  // An exercise without the bookkeeping of the sync.
  const bare = ({ _ts, _f, ...c }) => c

  /** Opens a sheet of the old app and gives its element; the sheet saves into the old store. */
  async function sheet(open) {
    open()
    const top = oldUI.getState().sheets.at(-1)
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    mounted.push(root)
    root.render(top.render(() => oldUI.getState().closeSheet(top.id)))
    await until(() => host.querySelectorAll('button').length > 0)
    return {
      host,
      type: (el, v) => act(() => { Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('focusout', { bubbles: true })) }),
      press: text => act(() => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text).click()),
    }
  }
  const field = (s, label) => [...s.host.querySelectorAll('.measure-field')].find(f => f.textContent.includes(label)).querySelector('input')

  /** What the assistant logs: two weigh-ins on a day, a check-in with an own field, an exercise with a mode and a kind. */
  async function assistantWrites() {
    for (const p of [{ date: E, time: '07:10', weight: 81 }, { date: E, time: '21:30', weight: 81.8 }]) expect((await ai('log_bodyweight', p)).saved).toBe(true)
    expect((await ai('log_measurements', { date: E, values: { waist: 85, 'Muscle ratio': 41 }, note: 'after a run' })).saved).toBe(true)
    const made = await ai('create_exercise', { name: 'Sandbag hold', body_part: 'waist', equipment: 'body weight', primary_muscles: ['abs'], mode: 'time', category: 'isometric', own_kit: ['Sandbag'], other_names: ['bag hold'] })
    expect(made, JSON.stringify(made)).toMatchObject({ saved: true })
    return made.exercise_id
  }
  const written = (S, id) => {
    expect(weights(S, E)).toEqual([['07:10', 81], ['21:30', 81.8]])
    expect(checkIn(S, E)).toMatchObject({ waist: 85, note: 'after a run', other: [{ id: 'm1', value: 41, unit: '%' }] })
    expect(ex(S, id)).toMatchObject({ n: 'Sandbag hold', hd: 1, cat: 'isometric', kit: ['Sandbag'], aliases: ['bag hold'], primaries: ['abs'], custom: true })
  }

  it('the old app saves over a copy from before: its merge keeps what the assistant wrote, and the other way round', async () => {
    const id = await assistantWrites()
    const own = bare(ex(stored(), id))
    // The old phone has not pulled: this push meets a conflict and goes through its own merge.
    old.useStore.getState().update(s => {
      s.bodyweight.push({ d: F, w: 80.5, t: at(F, '08:00') })
      s.measurements.push({ d: F, t: Date.now(), waist: 84.5, other: [{ id: 'm1', name: 'Muscle ratio', value: 41.5, unit: '%' }] })
      s.customEx.push({ ...clone(s.customEx[0]), id: 'c2', n: 'Phone press' })
    }, false)
    await push(old.useStore)
    for (const S of [stored(), O()]) {
      written(S, id)
      expect(bare(ex(S, id))).toEqual(own)
      expect(S.bodyweight.map(b => [b.d, b.w])).toEqual([[D, 82], [E, 81], [F, 80.5]])
      expect(checkIn(S, F)).toMatchObject({ waist: 84.5, other: [{ value: 41.5 }] })
      expect(checkIn(S, D)).toMatchObject({ waist: 86, chest: 102 })
      expect(S.customEx.map(c => c.id).sort()).toEqual(['c1', 'c2', id].sort())
    }
    // And the assistant's next change is built on what the old phone saved.
    expect((await ai('log_measurements', { date: F, values: { hips: 99 } })).saved).toBe(true)
    expect(checkIn(stored(), F)).toMatchObject({ waist: 84.5, hips: 99, other: [{ value: 41.5 }] })
    expect((await ai('update_exercise', { exercise: 'c2', mode: 'distance' })).saved).toBe(true)
    await push(old.useStore)
    expect(ex(O(), 'c2')).toMatchObject({ n: 'Phone press', ds: 1 })
    written(O(), id)
  }, 40000)

  it('the new app merges the old one\'s saves without losing either', async () => {
    useStore.setState({ S: clone(DEF), user: { id: 'me', name: 'me' }, ready: true })
    await useStore.getState().pullState()
    const id = await assistantWrites()
    old.useStore.getState().update(s => { s.bodyweight.push({ d: F, w: 80.5, t: at(F, '08:00') }); s.customEx[0].desc = 'from the old phone' }, false)
    await push(old.useStore)
    useStore.getState().update(s => { s.restSec = 77; s.measurements.push({ d: F, t: Date.now(), waist: 84 }) }, false)
    await push(useStore)
    for (const S of [stored(), useStore.getState().S]) {
      written(S, id)
      expect(S.bodyweight.map(b => b.w)).toEqual([82, 81, 80.5])
      expect(checkIn(S, F).waist).toBe(84)
      expect(ex(S, 'c1').desc).toBe('from the old phone')
      expect(S.restSec).toBe(77)
    }
  }, 40000)

  it('an edit in the old app\'s own sheets keeps everything it does not show', async () => {
    const id = await assistantWrites()
    await old.useStore.getState().pullState()
    written(O(), id)
    const before = bare(ex(stored(), id))
    // The exercise: a new name in its form.
    const form = await sheet(() => oldSheets.customExSheet(ex(O(), id)))
    await form.type(form.host.querySelector('input.input'), 'Sandbag bear hug')
    await form.press('Save')
    // The check-in: the waist only, in the form that also shows the own field.
    const log = await sheet(() => oldMeasure.measurementLogSheet(E))
    await log.type(field(log, 'Waist'), '84')
    await log.press('Save')
    // The evening's weigh-in, corrected by half a kilo.
    const evening = O().bodyweight.find(b => b.d === E).ins.find(r => r.at === '21:30')
    const bw = await sheet(() => oldSheets.bwSheet({ edit: { d: E, id: evening.id } }))
    await bw.press('+0.5')
    await bw.press('Save')
    await push(old.useStore)
    for (const S of [stored(), O()]) {
      expect(bare(ex(S, id))).toEqual({ ...before, n: 'Sandbag bear hug', desc: '' })
      expect(checkIn(S, E)).toMatchObject({ waist: 84, note: 'after a run', other: [{ id: 'm1', value: 41, unit: '%' }] })
      expect(weights(S, E)).toEqual([['07:10', 81], ['21:30', 82.3]])
    }
    // The assistant reads the edit, and its next one goes on top of it.
    expect((await ai('get_measurements', { from: E, to: E })).entries[0].values).toEqual({ waist: 84, 'other:m1': 41 })
    expect((await ai('log_bodyweight', { date: E, time: '07:10', weight: 80.9 })).readings).toEqual([expect.objectContaining({ time: '07:10', weight: 80.9 }), expect.objectContaining({ time: '21:30', weight: 82.3 })])
  }, 40000)

  it('both change the same day and the same exercise at once: each keeps its part', async () => {
    // The old phone corrects the morning and renames; the assistant, meanwhile, adds the evening and a mode.
    expect((await ai('log_bodyweight', { date: D, time: '21:00', weight: 82.6 })).saved).toBe(true)
    expect((await ai('update_exercise', { exercise: 'c1', mode: 'time', category: 'isometric' })).saved).toBe(true)
    old.useStore.getState().update(s => { s.customEx[0].n = 'Attic press' }, false)
    const reading = O().bodyweight.find(b => b.d === D)
    expect(reading.ins).toBeUndefined()
    const bw = await sheet(() => oldSheets.bwSheet({ edit: { d: D, id: '0' } }))
    await bw.press('+0.5')
    await bw.press('Save')
    await push(old.useStore)
    for (const S of [stored(), O()]) {
      expect(weights(S, D)).toEqual([['07:05', 82.5], ['21:00', 82.6]])
      expect(ex(S, 'c1')).toMatchObject({ n: 'Attic press', hd: 1, cat: 'isometric' })
    }
  }, 40000)
})
