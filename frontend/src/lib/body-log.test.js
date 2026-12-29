import { describe, expect, it } from 'vitest'
import { deleteBodyweight, deleteMeasurements, logBodyweight, logMeasurements, measurementField, measurementFields, readMeasurements, weighInsOf } from './body-log.js'
import { momentOf } from './wall-clock.js'

const TZ = 'Asia/Almaty', D = '2026-10-15', Y = '2026-10-14'
const now = momentOf(D, '20:00', TZ)
const at = { now, tz: TZ }
const typed = (d, t, w) => ({ d, w, t: momentOf(d, t, TZ) })

describe('logBodyweight', () => {
  it('today is the user\'s day and hour, whatever the clock of this process', () => {
    const S = { unit: 'kg' }
    const late = momentOf(D, '02:30', TZ)   // still the day before in UTC
    expect(logBodyweight(S, { weight: 81.44 }, { now: late, tz: TZ })).toMatchObject({ before: null, after: 81.4, reading: { time: '02:30' } })
    expect(S.bodyweight).toEqual([{ d: D, w: 81.4, t: late, ins: [{ id: expect.any(String), at: '02:30', w: 81.4, t: late }] }])
  })

  it('said again it corrects the only weigh-in, and keeps the hour it was made', () => {
    const S = { unit: 'kg', bodyweight: [typed(Y, '07:05', 82)] }
    expect(logBodyweight(S, { date: Y, weight: 81 }, at)).toMatchObject({ before: 82, after: 81, day: { readings: [{ time: '07:05', weight: 81 }] } })
    expect(S.bodyweight[0].ins).toHaveLength(1)
    const was = structuredClone(S)
    expect(logBodyweight(S, { date: Y, weight: 81 }, at).unchanged).toBe(true)
    expect(S).toEqual(was)
  })

  it('at another time it is one more, and the first is not lost', () => {
    const S = { unit: 'kg', bodyweight: [typed(D, '07:05', 82)] }
    logBodyweight(S, { time: '19:30', weight: 82.9 }, at)
    expect(S.bodyweight[0]).toMatchObject({ w: 82, ins: [{ at: '07:05', w: 82 }, { at: '19:30', w: 82.9 }] })
    const r = logBodyweight(S, { weight: 80 }, at)
    expect(r.problems[0]).toMatchObject({ code: 'several_weigh_ins', candidates: [{ time: '07:05', weight: 82 }, { time: '19:30', weight: 82.9 }] })
    logBodyweight(S, { time: '07:05', weight: 81.8 }, at)
    expect(S.bodyweight[0].ins.map(x => x.w)).toEqual([81.8, 82.9])
  })

  it('a scale\'s reading is never written over', () => {
    const S = { unit: 'kg', bodyweight: [{ d: Y, w: 80.6, t: 5, src: 'health', ins: [{ id: 'h', at: '06:50', w: 80.6, t: 5, src: 'health', sid: 'x' }] }] }
    logBodyweight(S, { date: Y, weight: 81 }, at)
    expect(S.bodyweight[0].ins).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'h', w: 80.6, sid: 'x' }), expect.objectContaining({ at: null, w: 81 })]))
  })

  it('units, and what is refused', () => {
    const S = { unit: 'kg' }
    expect(logBodyweight(S, { weight: 180, unit: 'lb' }, at).after).toBe(81.6)
    expect(logBodyweight({ unit: 'lb' }, { weight: 80, unit: 'kg' }, at).after).toBe(176.4)
    const code = p => logBodyweight({}, p, at).problems[0].code
    expect([code({ date: '2026-10-16', weight: 80 }), code({ time: '21:00', weight: 80 }), code({ weight: 900 }), code({ weight: 80, time: '25:00' })]).toEqual(['date', 'time', 'weight', 'time'])
  })
})

describe('deleteBodyweight', () => {
  it('one of several, by its time; the day only when asked', () => {
    const S = { unit: 'kg', bodyweight: [typed(D, '07:05', 82), typed(Y, '07:00', 81)] }
    logBodyweight(S, { time: '19:30', weight: 82.9 }, at)
    expect(deleteBodyweight(S, { date: D }, at).problems[0].candidates).toHaveLength(2)
    expect(deleteBodyweight(S, { date: D, time: '08:00' }, at).problems[0].code).toBe('not_found')
    expect(deleteBodyweight(S, { date: D, time: '07:05' }, at)).toMatchObject({ removed: [{ time: '07:05', weight: 82 }], day: { weight: 82.9 } })
    expect(S.bodyweight.find(b => b.d === D).gone).toEqual({ 0: expect.any(Number) })
    expect(deleteBodyweight(S, { date: D }, at).day).toBeNull()
    expect(S.bodyweight.map(b => b.d)).toEqual([Y])
    expect(deleteBodyweight(S, { date: D }, at).problems[0].candidates).toEqual([{ date: Y }])
  })
  it('all of a day', () => {
    const S = { bodyweight: [{ d: D, w: 80, t: 5, ins: [{ id: 'a', at: null, w: 80, t: 4 }, { id: 'b', at: null, w: 81, t: 5 }] }] }
    expect(deleteBodyweight(S, { date: D, id: 'b' }, at).day.readings).toEqual([{ id: 'a', time: null, weight: 80 }])
    expect(deleteBodyweight(S, { date: D, all: true }, at).day).toBeNull()
    expect(weighInsOf(null)).toEqual([])
  })
})

const OWN = [{ id: 'm1', name: 'Muscle ratio', enabled: true, unit: '%' }, { id: 'm2', name: 'Обхват голени', enabled: true }, { id: 'm3', name: 'Vest', enabled: false, unit: 'lb' }]
const doc = over => ({ unit: 'kg', customMeasurements: structuredClone(OWN), measurements: [], ...over })
const VALUES = S => S.measurements[0]

describe('logMeasurements', () => {
  it('by key, by name and an own field, in the units of the app', () => {
    const S = doc()
    const r = logMeasurements(S, { values: { waist: 84, 'left upper arm': 37.5, bodyFat: 17.55, 'muscle ratio': 0, 'обхват голени': 38, 'other:m3': 11 } }, at)
    expect(r).toMatchObject({ date: D, before: null })
    expect(VALUES(S)).toMatchObject({ d: D, t: now, waist: 84, upperArmLeft: 37.5, chest: null, bodyFat: 17.6 })
    expect(VALUES(S).other).toEqual([{ id: 'm1', name: 'Muscle ratio', value: 0, unit: '%' }, { id: 'm2', name: 'Обхват голени', value: 38 }, { id: 'm3', name: 'Vest', value: 4.99, unit: 'lb' }])
    expect(r.after.values).toMatchObject({ waist: 84, 'other:m1': 0, 'other:m3': 11 })
  })

  it('changes what is named, clears what is null and keeps the rest', () => {
    const S = doc({ measurements: [{ d: Y, t: 5, waist: 85, chest: 102, note: 'keep', other: [{ id: 'gone', name: 'Old field', value: 3, unit: 'none' }] }, { d: '2026-10-01', t: 1, waist: 86 }] })
    const r = logMeasurements(S, { date: Y, values: { waist: 84, chest: null, neck: null } }, at)
    expect(r.changes).toEqual([{ what: 'waist', name: 'Waist', unit: 'cm', before: 85, after: 84 }, { what: 'chest', name: 'Chest', unit: 'cm', before: 102, after: null }])
    expect(S.measurements.map(e => e.d)).toEqual(['2026-10-01', Y])
    expect(S.measurements[1]).toMatchObject({ waist: 84, chest: null, note: 'keep', t: now })
    expect(S.measurements[1].other.find(o => o.id === 'gone').value).toBe(3)
    const was = structuredClone(S)
    expect(logMeasurements(S, { date: Y, values: { waist: 84 } }, at).changes).toEqual([])
    expect(S).toEqual(was)
    expect(logMeasurements(S, { date: Y, note: null }, at).changes).toEqual([{ what: 'note', before: 'keep', after: null }])
  })

  // A backup or an older sync can hold readings of a field whose definition is gone.
  it('a field only old check-ins still name is logged on a new day too', () => {
    const S = doc({ measurements: [{ d: '2026-10-01', t: 1, waist: 86, other: [{ id: 'old', name: 'Grip', value: 11, unit: 'kg' }, { id: 'cm', name: 'Calf', value: 38 }] }] })
    const r = logMeasurements(S, { values: { waist: 87, 'other:old': 12, Calf: 39, neck: null } }, at)
    expect(r.changes.map(c => [c.what, c.after])).toEqual([['waist', 87], ['other:old', 12], ['other:cm', 39]])
    expect(S.measurements[1].other.filter(o => o.value != null)).toEqual([{ id: 'old', name: 'Grip', value: 12, unit: 'kg' }, { id: 'cm', name: 'Calf', value: 39 }])
    expect(readMeasurements(S, { keys: ['Grip'] }).fields[0]).toMatchObject({ latest: { date: D, value: 12 }, change: 1 })
    // Nothing to clear leaves nothing behind, and alone it is no check-in.
    expect(logMeasurements(S, { date: Y, values: { 'other:old': null } }, at).problems[0].code).toBe('empty')
    // Entries stay apart: the old check-in is as it was.
    expect(S.measurements[0].other[0].value).toBe(11)
  })

  it('two rows a sync left for one day are one check-in', () => {
    const S = doc({ measurements: [{ d: Y, t: 5, waist: 85 }, { d: Y, t: 9, chest: 100 }] })
    logMeasurements(S, { date: Y, values: { hips: 98 } }, at)
    expect(S.measurements).toHaveLength(1)
    expect(VALUES(S)).toMatchObject({ waist: 85, chest: 100, hips: 98 })
  })

  it('the unit the user said, and inches in a profile that has them', () => {
    const S = doc()
    logMeasurements(S, { values: { waist: 33, Vest: 5 }, units: { length: 'in', mass: 'kg' } }, at)
    expect(VALUES(S).waist).toBe(83.8)
    expect(VALUES(S).other[2]).toMatchObject({ value: 5, unit: 'lb' })
    const I = doc({ measureUnit: 'in' })
    expect(logMeasurements(I, { values: { waist: 33 } }, at).after.values.waist).toBe(33)
  })

  it('what is refused saves nothing', () => {
    const S = doc({ measurements: [{ d: Y, t: 5, waist: 85 }] }), was = structuredClone(S)
    const code = p => logMeasurements(S, p, at).problems.map(x => x.code)
    expect(code({ values: { waste: 1, waist: -2, bodyFat: 101, chest: 0 } })).toEqual(['unknown_field', 'value', 'percent', 'value'])
    // Too small to be kept: not a way to clear what is there.
    expect(code({ date: Y, values: { waist: 0.04 }, note: 'x' })).toEqual(['value'])
    expect(code({ values: { waist: 80, Vest: 0.04, 'muscle ratio': 0.04 } })).toEqual(['value'])
    expect(code({ values: { waist: 1, Waist: 2 } })).toEqual(['twice'])
    expect(code({ values: { bpSys: 120 } })).toEqual(['blood_pressure'])
    expect(code({ values: { bpSys: 80, bpDia: 120 } })).toEqual(['blood_pressure'])
    expect(code({ date: Y, values: { waist: null } })).toEqual(['empty'])
    expect(code({ values: {} })).toEqual(['empty'])
    expect(code({ date: '2026-10-16', values: { waist: 80 } })).toEqual(['date'])
    expect(S).toEqual(was)
    expect(measurementField(measurementFields(S), 'waste').problem.candidates.map(c => c.key)).toContain('other:m2')
  })
})

describe('reading and deleting a check-in', () => {
  const S = doc({ measurements: [{ d: Y, t: 5, waist: 84, other: [{ id: 'm1', name: 'Muscle ratio', value: 41, unit: '%' }] }, { d: '2026-10-01', t: 1, waist: 86, note: 'start' }, { d: '2027-01-01', t: 9, waist: 1 }] })
  it('says the latest, the one before and the change', () => {
    const r = readMeasurements(S, {}, { today: D })
    expect(r.entries).toEqual([{ date: '2026-10-01', values: { waist: 86 }, note: 'start' }, { date: Y, values: { waist: 84, 'other:m1': 41 } }])
    expect(r.fields.find(f => f.key === 'waist')).toEqual({ key: 'waist', name: 'Waist', unit: 'cm', latest: { date: Y, value: 84 }, previous: { date: '2026-10-01', value: 86 }, change: -2 })
    expect(readMeasurements(S, { keys: ['muscle ratio'] }, { today: D })).toMatchObject({ fields: [{ own: true, latest: { value: 41 } }], entries: [{ date: Y }] })
    expect(readMeasurements(S, { keys: ['nope'] }).problems[0].code).toBe('unknown_field')
  })
  it('deletes the day and nothing else', () => {
    const P = structuredClone(S)
    expect(deleteMeasurements(P, Y)).toEqual({ removed: { date: Y, values: { waist: 84, 'other:m1': 41 } } })
    expect(P.measurements.map(e => e.d)).toEqual(['2026-10-01', '2027-01-01'])
    expect(deleteMeasurements(P, Y).problems[0].code).toBe('not_found')
  })
})
