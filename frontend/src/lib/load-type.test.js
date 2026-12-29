// How a weight is counted (P1.2): the choice per exercise, what a session stamps, volume, records and
// the suggestion comparing like with like, and nothing logged before it read any differently.
import { describe, expect, it } from 'vitest'
import { canHaveBase, entryLoadType, loadColumn, loadTypeFields, loadTypeOf, loadTypesFor, setLoadType, weightHeading } from './load-type.js'
import { currentDbLoad, entryAs, entryReading, historyAs, withMeaning } from './dumbbells.js'
import { setLabel, workoutVolume, bestWeightFor } from './history.js'
import { exerciseHistory } from './exercise-history.js'
import { best1RM, bestSetOf, e1rmSeries } from './onerm.js'
import { buildPlannedEntry } from './session-start.js'
import { buildCompletedWorkout } from './finish-workout.js'
import { buildLoggedWorkout } from './log-workout.js'
import { basesInUnit, convertStateUnit } from './units.js'
import { patchWorkout } from './workout-patch.js'
import { isWeightPr, sessionPrs } from './finish-workout.js'
import { rebuildPrHistory } from './workout-date.js'
import { recordBaseline, entryRecords } from './set-records.js'
import { storedEntry, viewEntry } from './ex-unit.js'
import { mergeStates, stampChange } from './sync-merge.js'
import { stampPut } from '../../../api/sync-stamps.js'
import { mergeExercise, undoMerge } from './exercise-merge.js'
import { dropGrid, loadKindFor, plateLoadFor } from './plates.js'
import { applyEntryOps } from './entry-ops.js'
import { EXIDX } from './exercises.js'

const SQUAT = '0043'     // barbell
const PRESS = '1463'     // sled 45° leg press
const LEVER = '1029'     // lever parallel chest press
const CABLE = '1046'     // cable
const BELL = '0289'      // dumbbell bench press
const PULLUP = '1367'    // body weight
const ASSIST = '1027'    // assisted single leg press (assistance machine)
const NOW = Date.parse('2026-12-29T09:00:00Z')
const clone = v => JSON.parse(JSON.stringify(v))
const set = (w, r) => ({ w, r, done: true })
const entry = (id, sets, target = {}) => ({ id, sets, target: { id, sets: sets.length, reps: 8, mode: 'reps', ...target } })
const workout = (d, entries) => ({ id: 'w' + d, d, start: Date.parse(d + 'T10:00:00Z'), entries })
const state = (workouts = [], extra = {}) => ({ unit: 'kg', workouts, routines: [], exWeights: {}, ...extra })
const choose = (S, id, mode, now = NOW) => { const n = clone(S); expect(setLoadType(n, id, mode, now)).toBe(true); return n }

describe('what an exercise says', () => {
  it('unknown until somebody says, with the source it comes from', () => {
    expect(loadTypeOf(state(), PRESS)).toEqual({ mode: 'unknown', base: null, source: 'unknown' })
    expect(loadTypeOf(state(), SQUAT)).toEqual({ mode: 'unknown', base: 20, source: 'unknown' })
    expect(loadTypeOf(state([], { barWeights: { [PRESS]: 45 } }), PRESS)).toEqual({ mode: 'unknown', base: 45, source: 'unknown' })
    expect(loadTypeOf(choose(state(), PRESS, 'per_side'), PRESS)).toEqual({ mode: 'per_side', base: null, source: 'own' })
    expect(loadTypeOf(choose(state(), SQUAT, 'total'), SQUAT)).toEqual({ mode: 'total', base: 20, source: 'own' })
    expect(loadTypeOf(state(), PULLUP)).toMatchObject({ mode: 'bodyweight_plus', source: 'catalogue' })
    expect(loadTypeOf(state(), 'gone')).toMatchObject({ mode: 'unknown' })
  })
  it('a dumbbell keeps its own setting', () => {
    const S = choose(state(), BELL, 'per_hand')
    expect([S.dbLoad[BELL], S.loadType]).toEqual([{ mode: 'each', _ts: NOW }, undefined])
    expect(loadTypeOf(S, BELL)).toEqual({ mode: 'per_hand', base: null, source: 'dumbbell' })
    expect(loadTypeOf(S, { id: BELL, dbLoad: 'total' }).mode).toBe('total')
    expect(loadTypeOf(state(), BELL).mode).toBe('unknown')
  })
  it('the catalogue settles assistance and body weight, and they cannot be called a load', () => {
    const assisted = Object.values(EXIDX).find(e => loadTypesFor(e.id)[0] === 'assisted').id
    expect(loadTypeOf(state(), assisted)).toEqual({ mode: 'assisted', base: null, source: 'catalogue' })
    for (const id of [assisted, PULLUP]) {
      const S = state()
      expect(setLoadType(S, id, 'per_side', NOW)).toBe(false)
      expect(S.loadType).toBeUndefined()
    }
    expect(loadTypesFor(BELL)).toEqual(['total', 'per_hand'])
    expect(loadTypesFor(CABLE)).toContain('per_side')
    expect([canHaveBase(SQUAT), canHaveBase(PRESS), canHaveBase(BELL)]).toEqual([true, true, false])
  })
  it('forgetting is a stamped null, so a sync keeps it', () => {
    const S = choose(choose(state(), PRESS, 'per_side'), PRESS, null, NOW + 1)
    expect(S.loadType[PRESS]).toEqual({ mode: null, _ts: NOW + 1 })
    expect(loadTypeOf(S, PRESS).mode).toBe('unknown')
  })
  it('for an answer and for a heading', () => {
    expect(loadTypeFields({ mode: 'per_side', base: 45 })).toEqual({ load_type: 'per_side', base_weight: 45 })
    expect(loadTypeFields({ mode: 'unknown', base: null })).toEqual({ load_type: 'unknown' })
    expect([weightHeading('Weight', 'unknown'), weightHeading('Weight', 'total'), weightHeading('Weight', 'per_side')]).toEqual(['Weight', 'Weight', 'Weight · per side'])
    expect(['unknown', 'total', 'per_side', 'per_hand', 'bodyweight_plus', 'assisted'].map(m => loadColumn(m, 'kg'))).toEqual([null, null, 'Per side (kg)', 'Each (kg)', 'Added (kg)', 'Assistance (kg)'])
    expect(loadColumn('total', 'kg', true)).toBe('Both (kg)')
  })
})

describe('a workout logged before the choice', () => {
  const old = id => state([workout('2026-12-01', [entry(id, [set(60, 8), set(60, 8)])]), workout('2026-12-08', [entry(id, [set(65, 8), set(65, 8)])])],
    { barWeights: { [PRESS]: 45 }, exWeights: { [id]: { w: 65, d: '2026-12-08' } } })
  const cfg = id => ({ id, sets: 2, reps: 8, weight: 60, mode: 'reps', prog: 'linear' })
  const read = (S, id) => {
    const as = currentDbLoad(S, id), H = historyAs(S, id, as), h = exerciseHistory(S, id)
    const { target: { loadType: _t, loadBase: _b, loadUnit: _u, dbLoad: _d, ...target }, sets } = buildPlannedEntry(S, cfg(id), null, {})
    // The numbers: `unsaid` only says that nobody told what these sets counted.
    const { unsaid: _s, ...e1rm } = best1RM(H, id)
    return { volume: S.workouts.map(w => workoutVolume(w)), best: bestWeightFor(H, id), e1rm, history: [h.best, h.sessions.map(s => [s.volume, s.value, s.pr])], next: { target, sets: sets.filter(s => s.phase !== 'warmup' && !s.warmup) } }
  }
  for (const [id, modes] of [[PRESS, ['total', 'per_side', 'per_hand', 'bodyweight_plus']], [SQUAT, ['total', 'per_side']], [LEVER, ['per_side', 'per_hand']], [BELL, ['total', 'per_hand']]]) {
    it('reads the same for ' + EXIDX[id].n, () => {
      const S = old(id), before = read(S, id)
      expect(before.volume).toEqual([960, 1040])
      for (const mode of modes) {
        const after = choose(S, id, mode)
        expect(after.workouts).toEqual(S.workouts)
        expect(after.exWeights).toEqual(S.exWeights)
        expect(read(after, id)).toEqual(before)
      }
    })
  }
})

describe('a workout logged with the choice', () => {
  const S = choose(state([], { barWeights: { [PRESS]: 45 } }), PRESS, 'per_side')
  it('stamps the meaning and the base, and keeps them when the choice changes', () => {
    const e = buildPlannedEntry(S, { id: PRESS, sets: 2, reps: 8, weight: 60, mode: 'reps' }, null, {})
    expect(e.target).toMatchObject({ loadType: 'per_side', loadBase: 45 })
    e.sets.forEach(s => { s.done = true })
    const w = { d: '2026-12-29', ...buildCompletedWorkout(workout('2026-12-29', [{ ...e, id: PRESS }]), { end: NOW + 1000 }) }
    expect(entryLoadType(w.entries[0])).toMatchObject({ mode: 'per_side', base: 45 })
    const kept = workoutVolume(w)
    const later = choose({ ...S, workouts: [w], barWeights: { [PRESS]: 50 } }, PRESS, 'total', NOW + 5)
    expect(workoutVolume(later.workouts[0])).toBe(kept)
    expect(entryLoadType(later.workouts[0].entries[0])).toMatchObject({ mode: 'per_side', base: 45 })
  })
  it('says it for an exercise deleted since, too', () => {
    expect(entryLoadType(entry('c-gone', [set(20, 8)], { loadType: 'per_side', loadBase: 10 }))).toMatchObject({ mode: 'per_side', base: 10 })
    expect(entryLoadType(entry('c-gone', [set(20, 8)])).mode).toBe('unknown')
  })
  it('counts both sides and the base once, both hands, and a total as typed', () => {
    const vol = (id, target) => workoutVolume(workout('2026-12-29', [entry(id, [set(20, 10)], target)]))
    expect(vol(PRESS, { loadType: 'per_side', loadBase: 45 })).toBe(850)
    expect(vol(PRESS, { loadType: 'per_side' })).toBe(400)
    expect(vol(CABLE, { loadType: 'per_hand' })).toBe(400)
    expect(vol(PRESS, { loadType: 'total', loadBase: 45 })).toBe(200)
    expect(vol(PRESS, { loadType: 'bodyweight_plus' })).toBe(200)
    expect(vol(PRESS, {})).toBe(200)
  })
  it('is described with what it means', () => {
    const say = target => setLabel(PRESS, set(20, 8), { mode: 'reps', ...target })
    expect([say({ loadType: 'per_side' }), say({ loadType: 'per_hand' }), say({ loadType: 'total' }), say({ loadType: 'bodyweight_plus' }).replace(/[\u2066-\u2069\u200e]/g, ''), say({})])
      .toEqual(['20 per side × 8', '20 each × 8', say({}), '+20 × 8', say({})])
  })
  it('two sessions with different meanings compare by the same load', () => {
    const e = entry(PRESS, [set(145, 8)], { loadType: 'total' })
    expect(entryAs(e, 'per_side', 45).sets[0].w).toBe(50)
    const back = entryAs(entry(PRESS, [set(50, 8)], { loadType: 'per_side', loadBase: 45 }), 'total')
    expect([back.sets[0].w, back.target.loadType, back.target.loadBase]).toEqual([145, 'total', undefined])
    const H = historyAs({ ...S, workouts: [workout('2026-12-01', [e])] }, PRESS, 'per_side')
    expect(bestWeightFor(H, PRESS)).toBe(50)
    const plain = entry(PRESS, [set(145, 8)])
    expect(entryAs(plain, 'per_side', 45)).toBe(plain)   // nobody said what it meant
  })
  it('a copied target does not bring another exercise\'s meaning along', () => {
    expect(withMeaning(state(), { id: CABLE, reps: 8, loadType: 'per_side', loadBase: 45 })).toEqual({ id: CABLE, reps: 8 })
  })
  it('log_workout stamps it too', () => {
    const r = buildLoggedWorkout(S, { date: '2026-12-28', exercises: [{ exercise: PRESS, sets: [{ weight: 60, reps: 8 }] }] }, { now: NOW })
    expect(r.workout.entries[0].target).toMatchObject({ loadType: 'per_side', loadBase: 45 })
  })
})

describe('the running workout', () => {
  const live = target => ({ id: 'a1', entries: [entry(PRESS, [{ ...set(60, 8) }, { w: 60, r: 8, done: false }], target)] })
  it('a choice made after the first set is what its numbers meant', () => {
    const S = choose(state([], { active: live({}), barWeights: { [PRESS]: 45 } }), PRESS, 'per_side')
    expect(S.active.entries[0].target).toMatchObject({ loadType: 'per_side', loadBase: 45 })
  })
  it('a changed choice leaves an exercise with ticked sets, and takes an untouched one', () => {
    const S = state([], { active: live({ loadType: 'total' }) })
    expect(choose(S, PRESS, 'per_side').active.entries[0].target.loadType).toBe('total')
    S.active.entries[0].sets.forEach(s => { s.done = false })
    expect(choose(S, PRESS, 'per_side').active.entries[0].target.loadType).toBe('per_side')
  })
  it('a saved workout being corrected is not touched', () => {
    const S = state([], { active: { ...live({}), editingWorkoutId: 'w1' } })
    expect(choose(S, PRESS, 'per_side').active).toEqual(S.active)
  })
})

describe('plates', () => {
  const S = state([], { barWeights: { [PRESS]: 45 }, loadType: { [PRESS]: { mode: 'per_side', _ts: 1 }, [SQUAT]: { mode: 'per_side', _ts: 1 } }, plates: { kg: { 20: 2, 5: 1, _ts: 1 } } })
  it('a per-side weight is the plates on one side', () => {
    expect(loadKindFor(S, PRESS)).toBe('pairs')
    expect(plateLoadFor(S, { id: PRESS }).of(25)).toMatchObject({ kind: 'pairs', perSide: 25, plates: [20, 5], missing: 0 })
    expect(plateLoadFor(S, { id: SQUAT }).of(20)).toMatchObject({ perSide: 20, plates: [20] })
    expect(plateLoadFor(S, { id: PRESS }).of(0)).toBeNull()
    expect(loadKindFor({ ...S, loadKind: { [PRESS]: { kind: 'none', _ts: 1 } } }, PRESS)).toBe('none')
  })
  it('a drop lands on plates you own, per side', () => {
    expect(dropGrid(S, { id: PRESS })(24)).toBe(20)
    expect(dropGrid({ ...S, loadType: {} }, { id: SQUAT })(64)).toBe(60)
  })
})

describe('kg and lb', () => {
  it('the base in use and the stamped one are converted, the choice holds no weight', () => {
    const S = { ...choose(state([workout('2026-12-01', [entry(PRESS, [set(50, 8)], { loadType: 'per_side', loadBase: 45 })])], { barWeights: { [PRESS]: 45 } }), PRESS, 'per_side') }
    const lb = convertStateUnit(S, 'lb')
    expect(lb.loadType).toEqual(S.loadType)
    expect(loadTypeOf(lb, PRESS).base).toBeCloseTo(99.2, 0)
    expect(lb.workouts[0].entries[0].target.loadBase).toBeCloseTo(99.2, 0)
    expect(workoutVolume(lb.workouts[0]) / workoutVolume(S.workouts[0])).toBeCloseTo(2.2046, 1)
    expect(S.workouts[0].entries[0].target.loadBase).toBe(45)
  })
})

describe('records and the 1RM compare the same load', () => {
  // The whole load: 120, then 40 a side on a frame of 45 = 125, then 45 a side on one of 20 = 110.
  const total = workout('2026-12-01', [entry(PRESS, [set(120, 8)], { loadType: 'total' })])
  const heavy = { ...workout('2026-12-08', [entry(PRESS, [set(40, 8)], { loadType: 'per_side', loadBase: 45 })]), prs: [PRESS] }
  const light = workout('2026-12-15', [entry(PRESS, [set(45, 8)], { loadType: 'per_side', loadBase: 20 })])
  const S = (...ws) => choose(state(ws, { barWeights: { [PRESS]: 45 } }), PRESS, 'per_side')
  it('moving a workout to another day keeps the record it set over another meaning', () => {
    const s = S(clone(total), clone(heavy))
    expect(patchWorkout(s, heavy.id, { date: '2026-12-10' }, { now: NOW }).problems ?? []).toEqual([])
    expect(s.workouts.map(w => [w.d, w.prs || []])).toEqual([['2026-12-01', []], ['2026-12-10', [PRESS]]])
  })
  it('a lighter machine under more plates is no record, and takes none away', () => {
    const ws = rebuildPrHistory([total, heavy, { ...light, prs: [PRESS] }], [PRESS])
    expect(ws.map(w => w.prs || [])).toEqual([[], [PRESS], []])
    const H = S(total, heavy), e = light.entries[0]
    expect(isWeightPr(H, PRESS, 45, entryReading(e))).toBe(false)
    expect(sessionPrs(H, [e])).toEqual({ prs: [], e1prs: [] })
    expect(entryRecords(e, recordBaseline(H, PRESS, { as: entryReading(e) }))).toEqual([[]])
    expect(sessionPrs(S(total, light), heavy.entries).prs).toEqual([PRESS])
  })
  it('the best weight is the heaviest load, in the numbers of the machine as it is now', () => {
    expect(bestWeightFor(S(total, heavy, light), PRESS, 'per_side')).toBe(40)
    expect(bestWeightFor(S(total, heavy, light), PRESS)).toBe(40)
    expect(bestWeightFor(S(total, light), PRESS, 'per_side')).toBe(37.5)
  })
  it('a base nobody gave leaves the plates as they are', () => {
    const bare = workout('2026-12-09', [entry(PRESS, [set(42, 8)], { loadType: 'per_side' })])
    expect(bestWeightFor(S(heavy, bare), PRESS)).toBe(42)
  })
  it('the 1RM is of the whole load, said in plates on one side', () => {
    // 125 × (1 + 8 / 30) = 158.3, less the frame, on two sides.
    expect(best1RM(S(total, heavy, light), PRESS, 'epley')).toMatchObject({ est: 56.7, w: 40, r: 8, d: heavy.d })
    expect(e1rmSeries(S(total, heavy, light), PRESS, 'epley').map(p => p.y)).toEqual([53.5, 56.7, 47.2])
    expect(bestSetOf(entry(PRESS, [set(40, 1)], { loadType: 'per_side', loadBase: 45 }))).toMatchObject({ est: 40 })
    expect(bestSetOf(entry(PRESS, [set(40, 8)], { loadType: 'per_side' }))).toMatchObject({ est: 50.7 })
    // Fewer plates for more reps can be the better estimate once the frame counts.
    const best = best1RM(S(workout('2026-12-01', [entry(PRESS, [set(40, 12)], { loadType: 'per_side', loadBase: 45 })]), workout('2026-12-02', [entry(PRESS, [set(50, 5)], { loadType: 'per_side', loadBase: 45 })])), PRESS, 'epley')
    expect(best).toMatchObject({ w: 40, r: 12 })
  })
})

describe('a base keeps its own unit', () => {
  const S = () => choose(state([{ ...workout('2026-12-01', [entry(PRESS, [set(20, 10)], { loadType: 'per_side', loadBase: 45, loadUnit: 'kg' })]), vol: 850 }], { barWeights: { [PRESS]: 45 } }), PRESS, 'per_side')
  it('a session stamps it, and a switch of the unit moves both', () => {
    expect(withMeaning(S(), { id: PRESS })).toMatchObject({ loadBase: 45, loadUnit: 'kg' })
    const lb = convertStateUnit(S(), 'lb'), t = lb.workouts[0].entries[0].target
    expect([t.loadBase, t.loadUnit, lb.workouts[0].vol]).toEqual([99, 'lb', 1870])
    expect(convertStateUnit(lb, 'kg').workouts).toEqual(S().workouts)
    expect(basesInUnit(lb)).toBe(lb)
  })
  it('a switch by an app that left the base is put right, once', () => {
    const lb = convertStateUnit(S(), 'lb')
    const left = { ...lb, workouts: lb.workouts.map(w => ({ ...w, vol: 440, entries: S().workouts[0].entries.map((e, i) => ({ ...e, sets: w.entries[i].sets })) })) }
    expect(basesInUnit(left).workouts).toEqual(lb.workouts)
    expect(convertStateUnit(left, 'kg').workouts).toEqual(S().workouts)
  })
  // "Keep the numbers, change the label": 45 was pounds all along. An older app writes the same
  // `unitSet`, and leaves the unit of the base.
  const relabelled = (over = {}) => ({ ...S(), unit: 'lb', unitSet: { at: 5, convert: false }, ...over })
  it('a switch that keeps the numbers keeps the base too, in the workout going on as well', () => {
    const active = { id: 'a', entries: S().workouts[0].entries }
    const lb = basesInUnit(relabelled({ active }))
    for (const s of [lb.workouts[0], lb.active]) expect(s.entries[0].target).toMatchObject({ loadBase: 45, loadUnit: 'lb' })
    expect([lb.workouts[0].vol, workoutVolume(lb.workouts[0]), lb.barWeights[PRESS]]).toEqual([850, 850, 45])
    expect(basesInUnit(lb)).toBe(lb)
    // Converted after that, from an older app's copy too, it moves with the rest.
    for (const from of [lb, relabelled()]) expect(convertStateUnit(from, 'kg').workouts[0].entries[0].target).toMatchObject({ loadBase: 20.5, loadUnit: 'kg' })
  })
  it('a merge brings a copy in the unit before along: relabelled or converted, as the switch was', () => {
    const own = { ...S(), _ts: 900, workouts: [...S().workouts, { ...clone(S().workouts[0]), id: 'w-own' }] }
    const read = m => { const b = basesInUnit(m); return b.workouts.map(w => [w.id, w.entries[0].target.loadBase, w.entries[0].target.loadUnit, workoutVolume(w)]) }
    const old = convert => ({ ...(convert ? convertStateUnit(S(), 'lb') : S()), unit: 'lb', unitSet: { at: 500, convert }, _ts: 500 })
    // The older app's copy: the base as it was before its switch.
    const left = convert => { const o = old(convert); return { ...o, workouts: o.workouts.map(w => ({ ...w, entries: w.entries.map(e => ({ ...e, target: { ...e.target, loadBase: 45, loadUnit: 'kg' } })) })) } }
    for (const theirs of [old, left]) for (const [convert, base, vol] of [[false, 45, 850], [true, 99, 1870]]) {
      for (const m of [mergeStates(own, theirs(convert)), mergeStates(theirs(convert), own)]) {
        expect(read(m).sort((a, b) => a[0].localeCompare(b[0]))).toEqual([['w-own', base, 'lb', vol], ['w2026-12-01', base, 'lb', vol]])
      }
    }
    // Two copies in one unit, each switched its own way: each base goes by the switch of its copy.
    const other = { ...left(false), unitSet: { at: 100, convert: false }, workouts: [{ ...left(false).workouts[0], id: 'w-own' }] }
    expect(read(mergeStates(old(true), other)).find(r => r[0] === 'w-own')).toEqual(['w-own', 45, 'lb', 850])
  })
  it('one from before says no unit and is read as it is', () => {
    const old = { ...S(), unit: 'lb', workouts: [workout('2026-12-01', [entry(PRESS, [set(20, 10)], { loadType: 'per_side', loadBase: 45 })])] }
    expect(basesInUnit(old)).toBe(old)
  })
  it('an exercise shown in its own unit says that one meanwhile, and the profile\'s when stored', () => {
    const s = { ...S(), exUnit: { [PRESS]: { unit: 'lb', _ts: 1 } } }, e = s.workouts[0].entries[0], v = viewEntry(s, e)
    expect([v.target.loadUnit, Math.round(v.target.loadBase)]).toEqual(['lb', 99])
    expect(storedEntry(s, v, e).target).toMatchObject({ loadBase: 45, loadUnit: 'kg' })
  })
})

describe('two devices', () => {
  const base = { ...state([], { loadType: { [PRESS]: { mode: 'total', _ts: 5 } } }), _ts: 10 }
  const change = (fn, now) => { const n = clone(base); fn(n); n._ts = stampChange(base, n, now); return n }
  it('each keeps its own exercise, and the later choice of the same one wins', () => {
    const a = change(s => { setLoadType(s, PRESS, 'per_side', 100) }, 100)
    const b = change(s => { setLoadType(s, LEVER, 'per_hand', 90); setLoadType(s, PRESS, 'per_hand', 90) }, 90)
    for (const m of [mergeStates(a, b), mergeStates(b, a)]) {
      expect(Object.fromEntries(Object.entries(m.loadType).map(([k, v]) => [k, v.mode]))).toEqual({ [PRESS]: 'per_side', [LEVER]: 'per_hand' })
    }
  })
  it('a writer that knows nothing of the map does not take it away', () => {
    const { loadType: _none, ...next } = clone(base)
    next.restSec = 77
    stampPut(base, next, { overRead: true, stamped: false })
    expect([next.loadType, next.restSec]).toEqual([base.loadType, 77])
  })
  it('the server keeps a later choice over an older copy, and takes an undo that knows', () => {
    const cur = clone(base), older = clone(base)
    setLoadType(cur, PRESS, 'per_side', 50); setLoadType(cur, LEVER, 'per_hand', 50)
    const put = opts => { const n = clone(older); stampPut(clone(cur), n, { overRead: true, ...opts }); return n.loadType }
    expect(put({ stamped: true })).toEqual(cur.loadType)
    expect(put({ knows: true })).toEqual(base.loadType)
  })
  it('a choice is always later than the one before, on a clock that runs behind too', () => {
    const S = clone(base)
    setLoadType(S, PRESS, 'per_side', 1)
    expect(S.loadType[PRESS]).toEqual({ mode: 'per_side', _ts: 6 })
  })
})

describe('an exercise that turns into another', () => {
  it('a saved workout keeps what its numbers meant when the exercise is put right', () => {
    const fix = (target, to, S = choose(state(), LEVER, 'per_hand')) => {
      const w = { ...workout('2026-12-01', [{ ...entry(PRESS, [set(50, 8)], target), eid: 'e1' }]), end: NOW }
      expect(applyEntryOps(S, w, [{ op: 'exercise_replace', eid: 'e1', exercise: to }]).problems).toEqual([])
      const { loadType, loadBase, dbLoad } = w.entries[0].target
      return { loadType, loadBase, dbLoad }
    }
    expect(fix({ loadType: 'per_side', loadBase: 45 }, LEVER)).toEqual({ loadType: 'per_side', loadBase: 45 })
    expect(fix({}, LEVER)).toEqual({ loadType: 'per_hand' })
    expect(fix({ loadType: 'per_side', loadBase: 45 }, PULLUP)).toEqual({})
    expect(fix({ loadType: 'per_side', loadBase: 45 }, BELL)).toEqual({})
  })
  it('a merge moves the choice to a target without one', () => {
    const S = choose(state([workout('2026-12-01', [entry(PRESS, [set(50, 8)])])], { customEx: [], week: {}, active: null }), PRESS, 'per_side')
    mergeExercise(S, PRESS, LEVER, { now: NOW })
    expect(S.loadType[LEVER].mode).toBe('per_side')
    expect(S.workouts[0].entries[0].target.loadType).toBeUndefined()
  })
  it('and its Undo gives it back, on every device', () => {
    const S = { ...choose(state([workout('2026-12-01', [entry(PRESS, [set(50, 8)])])], { customEx: [], week: {}, active: null }), PRESS, 'per_side'), _ts: NOW }
    const merged = clone(S), { undo } = mergeExercise(merged, PRESS, LEVER, { now: NOW + 10 })
    const back = clone(merged)
    undoMerge(back, undo, { now: NOW + 20 })
    back._ts = stampChange(merged, back, NOW + 20)
    for (const m of [back, mergeStates(back, merged), mergeStates(merged, back)]) {
      expect([loadTypeOf(m, PRESS).mode, loadTypeOf(m, LEVER).mode]).toEqual(['per_side', 'unknown'])
    }
  })
})
