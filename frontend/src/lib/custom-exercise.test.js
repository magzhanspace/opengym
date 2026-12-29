import { describe, expect, it } from 'vitest'
import { checkCustomExercise, customExerciseForm, customMode, sameNamed, saveCustomExercise } from './custom-exercise.js'
import { EXDB, isHold } from './exercises.js'
import { MUSCLES, MUSCLE_NAME, canonicalMuscle, muscleGroupsOf } from './muscles.js'
import { mergeStates } from './sync-merge.js'

const form = over => ({ ...customExerciseForm(null), name: 'Test sled squat', bp: 'upper legs', eq: 'barbell', ...over })
const saved = (over, S = {}) => saveCustomExercise(S, form(over))
const codes = (S, input, opts) => checkCustomExercise(S, input, opts).map(p => p.code)

describe('saving an own exercise', () => {
  it('stores what the form always stored', () => {
    const S = {}
    const r = saveCustomExercise(S, form({ primaries: ['hamstring', 'gluteal', 'trapezius'], taps: ['hamstring', 'gluteal', 'trapezius'], secondaries: ['calves', 'gluteal'], aliases: 'sled, Sled', kit: ['Sled'], url: 'example.com/x', desc: ' cue ' }))
    expect(r.created).toBe(true)
    expect(S.customEx).toEqual([{
      id: expect.stringMatching(/^c/), n: 'Test sled squat', bp: 'upper legs', eq: 'barbell', custom: true, mv: 2, desc: 'cue', tg: 'hamstring',
      primaries: ['trapezius', 'gluteal', 'hamstring'], secondaries: ['calves'], sm: ['calves'], muscleGroups: ['trapezius', 'gluteal', 'hamstring', 'calves'],
      aliases: ['sled'], kit: ['Sled'], url: 'https://example.com/x',
    }])
  })

  it('takes muscles by the names people say and keeps the target while it is still a primary', () => {
    for (const m of MUSCLES) expect(canonicalMuscle(MUSCLE_NAME[m]), m).toBe(m)
    const S = {}
    const { exercise } = saveCustomExercise(S, form({ primaries: ['Quads', 'glutes'], taps: ['Quads', 'glutes'] }))
    expect(exercise).toMatchObject({ primaries: ['gluteal', 'quadriceps'], tg: 'quadriceps' })
    saveCustomExercise(S, { ...customExerciseForm(exercise), primaries: ['chest', 'quads'], taps: ['chest', 'quads'] }, { id: exercise.id })
    expect(exercise.tg).toBe('quadriceps')
  })

  it('cardio is the heart, and leaves with the body part', () => {
    const S = {}
    const { exercise } = saveCustomExercise(S, form({ bp: 'cardio' }))
    expect(exercise).toMatchObject({ primaries: ['cardiovascular system'], tg: 'cardiovascular system' })
    saveCustomExercise(S, { ...customExerciseForm(exercise), bp: 'chest' }, { id: exercise.id })
    expect(exercise.primaries).toEqual([])
    expect(muscleGroupsOf(exercise)).toContain('chest')
  })

  it('says what is wrong, first things first', () => {
    expect(codes({}, form({ name: ' ', bp: '', eq: '' }))).toEqual(['name', 'body_part', 'equipment'])
    expect(codes({}, form({ bp: 'tail', eq: 'spoon', primaries: ['tail'], url: 'not a url', category: 'fun' }))).toEqual(['body_part', 'equipment', 'link', 'muscle', 'category'])
    expect(checkCustomExercise({}, form({ eq: 'spoon' }))[0].allowed).toContain('barbell')
  })

  it('a taken name comes with its candidates, and is allowed when asked for', () => {
    const S = { customEx: [{ id: 'c1', n: 'My row', aliases: ['Garage row'], bp: 'back', eq: 'cable', custom: true }] }
    expect(checkCustomExercise(S, form({ name: 'my  ROW' }))[0]).toMatchObject({ code: 'duplicate', candidates: [{ id: 'c1', own: true }] })
    expect(codes(S, form({ name: EXDB[0].n.toUpperCase() }))).toEqual(['duplicate'])
    // By another name only when the caller asks for it: the form goes by the title.
    expect(codes(S, form({ name: 'Garage row' }))).toEqual([])
    expect(sameNamed(S, 'garage row', { wide: true }).map(e => e.id)).toEqual(['c1'])
    expect(sameNamed({}, 'bench press', { wide: true }).map(e => e.id)).toContain('0025')
    expect(saveCustomExercise(S, form({ name: 'My row' }), { allowDuplicate: true }).created).toBe(true)
    // Kept under its own name it is no duplicate, whatever the catalogue has.
    S.customEx[0].n = EXDB[0].n
    expect(codes(S, customExerciseForm({ ...S.customEx[0] }), { id: 'c1' })).toEqual([])
  })

  it('the mode is the catalogue\'s own mark, and an edit in the form keeps it', () => {
    const S = {}
    const { exercise: c } = saveCustomExercise(S, form({ mode: 'time', category: 'isometric' }))
    expect(c).toMatchObject({ hd: 1, cat: 'isometric' })
    expect(isHold(c)).toBe(true)
    saveCustomExercise(S, { ...customExerciseForm(c), name: 'Other' }, { id: c.id })
    expect([customMode(c), c.cat]).toEqual(['time', 'isometric'])
    saveCustomExercise(S, { ...customExerciseForm(c), mode: 'distance', category: null }, { id: c.id })
    expect([c.hd, c.ds, c.cat, customMode(c)]).toEqual([undefined, 1, undefined, 'distance'])
    expect(codes({}, form({ mode: 'cardio' }))).toEqual(['mode'])
    expect(codes({}, form({ bp: 'cardio', mode: 'reps' }))).toEqual(['mode'])
  })

  it('a change of one field leaves the others, media and imported equipment too', () => {
    const c = { id: 'im1', n: 'Imported', bp: 'chest', eq: 'custom', tg: '', desc: '', custom: true, media: { kind: 'future' }, unknown: 7 }
    const S = { customEx: [structuredClone(c)] }
    expect(saveCustomExercise(S, { ...customExerciseForm(c), desc: 'cue' }, { id: 'im1', fields: ['desc'] }).problems).toBeUndefined()
    expect(S.customEx[0]).toEqual({ ...c, desc: 'cue' })
    expect(saveCustomExercise(S, form(), { id: 'gone' }).problems[0].code).toBe('not_found')
    // Stored muscles this version does not know do not stop the form.
    expect(codes({ customEx: [{ ...c, primaries: ['odd'] }] }, customExerciseForm({ ...c, primaries: ['odd'] }), { id: 'im1' })).toEqual([])
  })

  it('goes through a merge whole', () => {
    const S = { customEx: [], _ts: 5 }
    const { exercise } = saveCustomExercise(S, form({ mode: 'time', category: 'isometric' }))
    exercise._ts = 5
    expect(mergeStates(S, { customEx: [], _ts: 4 }).customEx).toEqual([exercise])
    expect(saved({}).exercise.hd).toBeUndefined()
  })
})
