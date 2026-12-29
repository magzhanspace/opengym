import { afterEach, describe, expect, it } from 'vitest'
import { zoneOf, wallOf, momentOf } from './wall-clock.js'
import { buildLoggedWorkout, appendLoggedWorkout } from './log-workout.js'
import { patchWorkout } from './workout-patch.js'

const was = process.env.TZ
afterEach(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was })
const inTz = (tz, fn) => { process.env.TZ = tz; return fn() }
const NY = 'America/New_York', ALMATY = 'Asia/Almaty'

describe('the clock of a zone', () => {
  it('reads as this process would in that zone, through both changes of the clocks', () => {
    const times = Array.from({ length: 48 }, (_, i) => `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`)
    for (const [tz, days] of [
      [NY, ['2026-03-07', '2026-03-08', '2026-03-09', '2026-10-31', '2026-11-01', '2026-11-02']],
      ['Europe/Lisbon', ['2026-03-29', '2026-10-25']], ['Australia/Lord_Howe', ['2026-04-05', '2026-10-04']], [ALMATY, ['2026-12-20']],
    ]) for (const d of days) {
      const there = inTz(tz, () => times.map(t => { const ms = momentOf(d, t); return [ms, wallOf(ms)] }))
      expect(inTz('UTC', () => times.map(t => { const ms = momentOf(d, t, tz); return [ms, wallOf(ms, tz)] }))).toEqual(there)
    }
  })
  it('a zone nobody knows is none', () => {
    expect([zoneOf(ALMATY), zoneOf('Mars/Base'), zoneOf(''), zoneOf(null), zoneOf(5)]).toEqual([ALMATY, null, null, null, null])
  })
})

describe('log_workout in the zone of the person, on a server in UTC', () => {
  const S = () => ({ unit: 'kg', workouts: [], routines: [], customEx: [], exWeights: {} })
  const say = (date, extra = {}) => ({ date, exercises: [{ exercise: 'dumbbell curl', sets: [{ reps: 12, weight: 12 }] }], ...extra })
  const build = (input, now, tz) => inTz('UTC', () => buildLoggedWorkout(S(), input, { now, tz }))
  // 01:30 on the 21st in Almaty, still 20:30 on the 20th in UTC.
  const NIGHT = Date.UTC(2026, 11, 20, 20, 30)

  it('at 01:30 the new day is today there, and yesterday evening is in the past', () => {
    const today = build(say('2026-12-21'), NIGHT, ALMATY)
    expect(today.problems).toBeUndefined()
    expect(today.past).toBe(false)
    expect(today.workout).toMatchObject({ d: '2026-12-21', start: NIGHT - 3600000, end: NIGHT })
    expect(build(say('2026-12-21'), NIGHT).problems[0]).toMatchObject({ field: 'date' })
    const evening = build(say('2026-12-20'), NIGHT, ALMATY)
    expect(evening.past).toBe(true)
    expect(evening.workout.start).toBe(Date.UTC(2026, 11, 20, 13))       // 18:00 there
    expect(build(say('2026-12-22'), NIGHT, ALMATY).problems[0]).toMatchObject({ field: 'date' })
  })
  it('a start is on the clock there, midnight too', () => {
    expect(build(say('2026-12-21', { start: '00:15' }), NIGHT, ALMATY).workout).toMatchObject({ start: Date.UTC(2026, 11, 20, 19, 15), end: Date.UTC(2026, 11, 20, 20, 15) })
    expect(build(say('2026-12-21', { start: '02:00' }), NIGHT, ALMATY).problems[0]).toMatchObject({ field: 'start' })
    // Half an hour after midnight the default hour stops at midnight, and a longer length is a question.
    const early = Date.UTC(2026, 11, 20, 19, 30)
    expect(build(say('2026-12-21'), early, ALMATY).workout.start).toBe(Date.UTC(2026, 11, 20, 19))
    expect(build(say('2026-12-21', { durationMin: 45 }), early, ALMATY).problems[0]).toMatchObject({ field: 'durationMin' })
  })
  it('across the night the clocks change in New York', () => {
    const now = Date.UTC(2026, 2, 9, 12)
    expect(build(say('2026-03-07'), now, NY).workout.start).toBe(Date.UTC(2026, 2, 7, 23))
    expect(build(say('2026-03-08'), now, NY).workout.start).toBe(Date.UTC(2026, 2, 8, 22))
    expect(build(say('2026-03-08', { start: '01:30' }), now, NY).workout.start).toBe(Date.UTC(2026, 2, 8, 6, 30))
    expect(build(say('2026-03-08', { start: '03:30' }), now, NY).workout.start).toBe(Date.UTC(2026, 2, 8, 7, 30))
    // 02:30 was never on the clock that night.
    expect(build(say('2026-03-08', { start: '02:30' }), now, NY).workout.start).toBe(Date.UTC(2026, 2, 8, 7, 30))
  })
  it('is what a process in that zone builds, with the same id, and without a zone nothing changed', () => {
    for (const input of [say('2026-12-21'), say('2026-12-20'), say('2026-12-20', { start: '07:15', durationMin: 40 })]) {
      const there = inTz(ALMATY, () => buildLoggedWorkout(S(), input, { now: NIGHT }))
      expect(build(input, NIGHT, ALMATY)).toEqual(there)
      expect(inTz(ALMATY, () => buildLoggedWorkout(S(), input, { now: NIGHT, tz: 'Mars/Base' }))).toEqual(there)
    }
    expect(build(say('2026-12-20', { start: '07:15' }), NIGHT, ALMATY).workout.id).toBe(build(say('2026-12-20', { start: '07:15' }), NIGHT).workout.id)
  })
  it('what was logged at a time is corrected on the same clock', () => {
    const P = S()
    const built = build(say('2026-12-20', { start: '19:00' }), NIGHT, ALMATY)
    appendLoggedWorkout(P, built, { now: NIGHT })
    const res = inTz('UTC', () => patchWorkout(P, built.workout.id, { start: '20:00' }, { now: NIGHT, tz: ALMATY }))
    expect(res.changes).toEqual([{ what: 'start', before: '19:00', after: '20:00' }])
    expect(res.workout.start).toBe(Date.UTC(2026, 11, 20, 15))
  })
})
