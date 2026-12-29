// Body weight and body measurements logged for someone who said them, not typed them: the day in the
// person's own time zone, one weigh-in told from another, a check-in changed field by field. For the
// MCP server; the readings and the check-in themselves are weigh-ins.js and measurements.js, which the
// app's sheets write through.
import { addWeighIn, editWeighIn, removeWeighIn, readingsOf, cleanTime } from './weigh-ins.js'
import { bodyweightProblem } from './log-workout.js'
import { wallOf, zoneOf } from './wall-clock.js'
import {
  MEASUREMENT_FIELDS, MEASUREMENT_NOTE_MAX, bpProblem, emptyMeasurement, enabledMeasurementFields, lengthUnitOf,
  measurementEntryHasValues, measurementUnit, measurementValue, normalizeMeasurementsState, setMeasurementValues, toMeasurementDisplay,
  zeroIsReading,
} from './measurements.js'

const LB_TO_KG = 0.45359237
const ISO = /^\d{4}-\d{2}-\d{2}$/
const list = v => (Array.isArray(v) ? v : [])
const problem = (code, field, text, extra) => ({ problems: [{ code, field, problem: text, ...extra }] })
const unitOf = S => (S?.unit === 'lb' ? 'lb' : 'kg')
const newest = days => list(days).map(e => e?.d).filter(Boolean).sort().reverse().slice(0, 5)

/* ---------- body weight ---------- */

// A weigh-in from before several a day (no `ins`) takes its time from when it was typed, on the clock
// of the process that reads it. In a server that is another hour than the person's, so the day gets
// its reading here, in their zone, before anything rewrites it.
function withReading(day, tz) {
  if (!day || Array.isArray(day.ins) || !zoneOf(tz)) return day
  const [r] = readingsOf(day)
  if (!r) return day
  const at = r.t > 0 ? wallOf(r.t, tz) : null
  day.ins = [{ ...r, at: at?.d === day.d ? at.t : null }]
  delete day.src
  return day
}
/** The weigh-ins of a day as [{ id, time, weight, source? }], times on the person's clock. */
export const weighInsOf = (day, tz = null) => readingsOf(day ? withReading({ ...day }, tz) : null)
  .map(r => ({ id: r.id, time: r.at || null, weight: r.w, ...(r.src ? { source: r.src } : {}) }))
/** A day of weigh-ins as the person would tell it: the weights, their times and where they came from,
    without ids, without when they were typed and without what was removed. */
export function saidOfDay(day, tz = null) {
  const { ins, t, gone, ...rest } = withReading({ ...day }, tz)
  if (!Array.isArray(ins)) delete rest.src
  const readings = readingsOf({ ...rest, ins, t, src: day.src }).map(({ id, t: typed, ...r }) => r)
  return { ...rest, readings: readings.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) }
}
const dayOf = (S, d) => list(S?.bodyweight).find(b => b?.d === d)
const dayView = (S, d, tz) => { const day = dayOf(S, d); return day ? { date: d, weight: day.w, readings: weighInsOf(day, tz) } : null }

/**
 * Logs a weigh-in (S mutated): { date?, time?, weight, unit? }. Said again for the same day, it
 * corrects that day's weigh-in; at another `time` it is one more. With several there and no time it is
 * a question which. Readings that came from a scale or the health app are never written over.
 * Returns { before, after, reading, day, unchanged? } or { problems }.
 */
export function logBodyweight(S, { date, time, weight, unit } = {}, { now = Date.now(), tz = null } = {}) {
  const here = wallOf(now, zoneOf(tz))
  const d = date || here.d
  if (!ISO.test(d) || d > here.d) return problem('date', 'date', 'a weigh-in is today or earlier', { today: here.d })
  const at = time == null ? null : cleanTime(time)
  if (time != null && !at) return problem('time', 'time', 'HH:MM, 24 h')
  if (at && d === here.d && at > here.t) return problem('time', 'time', `${at} is still ahead: it is ${here.t} for the user`)
  const given = unit === 'kg' || unit === 'lb' ? unit : unitOf(S), own = unitOf(S)
  const why = bodyweightProblem(weight, given)
  if (why) return problem('weight', 'weight', why)
  const w = Math.round((given === own ? weight : given === 'lb' ? weight * LB_TO_KG : weight / LB_TO_KG) * 10) / 10

  const before = dayView(S, d, tz)
  // An import is the person's own log from another app; a scale's reading is not theirs to correct.
  const typed = (before?.readings || []).filter(r => !r.source || r.source === 'import')
  if (!at && typed.length > 1) {
    return problem('several_weigh_ins', 'time', 'that day has several weigh-ins: pass the time of the one to correct, or a new time to add one', { candidates: typed.map(({ time: x, weight: y }) => ({ time: x, weight: y })) })
  }
  const target = at ? typed.find(r => r.time === at) : typed[0]
  const done = id => { const day = dayView(S, d, tz); return { before: target?.weight ?? null, after: w, reading: day.readings.find(r => r.id === id), day } }
  if (target && target.weight === w) return { ...done(target.id), unchanged: true }
  withReading(dayOf(S, d), tz)
  return done(target
    ? editWeighIn(S, d, target.id, { w }, now).id
    : addWeighIn(S, { d, at: at || (d === here.d ? here.t : null), w, t: now }).id)
}

/**
 * Deletes a weigh-in (S mutated): the day's only one, the one at `time` or with `id`, or every one of
 * the day with `all`. Returns { removed: [{ time, weight }], day } (`day`: what is left, or null) or { problems }.
 */
export function deleteBodyweight(S, { date, time, id, all = false } = {}, { now = Date.now(), tz = null } = {}) {
  const day = dayOf(S, date)
  if (!day) return problem('not_found', 'date', `no weigh-in on ${date}`, { candidates: newest(S?.bodyweight).map(d => ({ date: d })) })
  const rs = weighInsOf(day, tz)
  const at = time == null ? null : cleanTime(time)
  const hits = id != null ? rs.filter(r => r.id === String(id)) : time != null ? rs.filter(r => r.time === at) : rs
  if (!hits.length && (id != null || time != null)) return problem('not_found', id != null ? 'reading_id' : 'time', 'no such weigh-in on that day', { candidates: rs })
  if (hits.length > 1 && !all) return problem('several_weigh_ins', 'time', 'that day has several weigh-ins: say which by its time or reading_id, or pass all: true for every one of them', { candidates: rs })
  if (hits.length >= rs.length) S.bodyweight = S.bodyweight.filter(b => b?.d !== date)
  else {
    withReading(day, tz)
    for (const r of hits) removeWeighIn(S, date, r.id, now)
  }
  return { removed: hits, day: dayView(S, date, tz) }
}

/* ---------- body measurements ---------- */

const customsOf = S => list(S?.customMeasurements).filter(c => c?.id && String(c.name || '').trim())
const customKey = o => 'other:' + o.id

/** Every field a check-in can hold: the built-in ones, the profile's own, and own ones an old check-in still names. */
export function measurementFields(S) {
  const enabled = new Set(enabledMeasurementFields({ measurementEnabled: S?.measurementEnabled, customMeasurements: customsOf(S) }).map(f => f.key))
  const own = customsOf(S).map(c => ({ key: customKey(c), label: String(c.name).trim(), group: 'Other', custom: true, ...(c.unit ? { unit: c.unit } : {}) }))
  const known = new Set(own.map(f => f.key))
  for (const e of list(S?.measurements)) for (const o of list(e?.other)) {
    if (!o?.id || known.has(customKey(o))) continue
    known.add(customKey(o))
    own.push({ key: customKey(o), label: String(o.name || 'Other'), group: 'Other', custom: true, ...(o.unit ? { unit: o.unit } : {}) })
  }
  return [...MEASUREMENT_FIELDS, ...own].map(f => ({ ...f, enabled: enabled.has(f.key), shown: measurementUnit(lengthUnitOf(S), f) }))
}

const wordKey = v => String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
/** The field a key, a name ("left upper arm") or an own field's id means: { field } or { problem }. */
export function measurementField(fields, ref) {
  const text = String(ref ?? '').trim()
  const exact = fields.find(f => f.key === text || f.key === 'other:' + text)
  if (exact) return { field: exact }
  const hits = wordKey(text) ? fields.filter(f => wordKey(f.key) === wordKey(text) || wordKey(f.label) === wordKey(text)) : []
  if (hits.length === 1) return { field: hits[0] }
  return { problem: {
    code: hits.length ? 'ambiguous' : 'unknown_field', field: `values.${text}`,
    problem: hits.length ? 'several measurements have this name: pass the key' : 'no such measurement; the user adds a field of their own in the app (Body measurements, Fields)',
    candidates: (hits.length ? hits : fields).map(f => ({ key: f.key, name: f.label, unit: f.shown === 'none' ? null : f.shown })),
  } }
}

/** One check-in in the units the app shows it in: { date, values: { key: number }, note? }. */
export function measurementView(entry, fields) {
  const values = {}
  for (const f of fields) {
    const v = measurementValue(entry, f.key)
    if (v != null) values[f.key] = toMeasurementDisplay(v, f.shown, f.custom ? { unit: f.shown } : f)
  }
  return { date: entry.d, values, ...(entry.note ? { note: entry.note } : {}) }
}

// The check-in of a day the way the app holds it: complete, and one even where a sync left two rows.
function entryOn(S, d) {
  const rows = list(S?.measurements).filter(e => e?.d === d)
  if (!rows.length) return null
  return normalizeMeasurementsState({ customMeasurements: structuredClone(customsOf(S)), measurements: structuredClone(rows) }).measurements[0]
}

const BP_SAYS = {
  pair: 'blood pressure takes both numbers, bpSys and bpDia', order: 'the systolic number is the higher one, like 120 over 80',
  range: 'that blood pressure is out of range: check it again', pulse: 'that pulse is out of range: check it again',
}

/**
 * Logs a check-in, or changes the one of that day (S mutated): `values` { key or name: number | null },
 * what is not named stays, null clears. Numbers are in the units the app shows, or in
 * `units` { length: 'cm'|'in', mass: 'kg'|'lb' }. `note`: text, null clears, undefined leaves it.
 * Returns { date, before, after, changes: [{ what, name, unit, before, after }] } or { problems }.
 */
export function logMeasurements(S, { date, values = {}, units = {}, note } = {}, { now = Date.now(), tz = null } = {}) {
  const today = wallOf(now, zoneOf(tz)).d
  const d = date || today
  if (!ISO.test(d) || d > today) return problem('date', 'date', 'measurements are for today or earlier', { today })
  const fields = measurementFields(S)
  const problems = [], set = new Map(), typed = {}
  const unitFor = f => (['cm', 'in'].includes(f.shown) && units?.length) || (['kg', 'lb'].includes(f.shown) && units?.mass) || f.shown
  for (const [ref, v] of Object.entries(values || {})) {
    const { field, problem: why } = measurementField(fields, ref)
    if (why) { problems.push(why); continue }
    const at = `values.${ref}`
    if (set.has(field.key)) { problems.push({ code: 'twice', field: at, problem: `${field.label} is given twice` }); continue }
    if (v != null) {
      const unit = unitFor(field)
      // Values are kept to a tenth: one that rounds to 0 is refused like 0, it must not clear what is there.
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (Math.round(v * 10) === 0 && !zeroIsReading(unit))) { problems.push({ code: 'value', field: at, problem: `${field.label} must be a number of 0.1 or more; null clears it` }); continue }
      if (unit === '%' && v > 100) { problems.push({ code: 'percent', field: at, problem: `${field.label} must be between 0 and 100%` }); continue }
    }
    set.set(field.key, field); typed[field.key] = v
  }
  if (problems.length) return { problems }
  const old = entryOn(S, d)
  const entry = old ? structuredClone(old) : emptyMeasurement(d, customsOf(S).map(c => ({ ...c })))
  setMeasurementValues(entry, typed, [...set.values()], lengthUnitOf(S), unitFor)
  if ([...set.values()].some(f => f.pair === 'bp')) {
    const why = bpProblem({ sys: entry.bpSys, dia: entry.bpDia, pulse: entry.pulse })
    if (why) return problem('blood_pressure', why === 'pulse' ? 'values.pulse' : 'values.bpSys', BP_SAYS[why])
  }
  if (note !== undefined) {
    const clean = String(note ?? '').trim().slice(0, MEASUREMENT_NOTE_MAX)
    if (clean) entry.note = clean; else delete entry.note
  }
  const before = old && measurementView(old, fields), after = measurementView(entry, fields)
  const changes = [...set.values()]
    .map(f => ({ what: f.key, name: f.label, unit: f.shown === 'none' ? null : f.shown, before: before?.values[f.key] ?? null, after: after.values[f.key] ?? null }))
    .filter((c, i) => measurementValue(old, [...set.keys()][i]) !== measurementValue(entry, [...set.keys()][i]))
  if ((before?.note || null) !== (after.note || null)) changes.push({ what: 'note', before: before?.note || null, after: after.note || null })
  if (!measurementEntryHasValues(entry) && !entry.note) {
    return problem('empty', 'values', old ? 'that would leave the check-in empty: use delete_measurements to remove it' : 'give at least one measurement')
  }
  if (changes.length) {
    // `t` is when it was last saved: the newer one of a day wins a sync merge.
    entry.t = Math.max(now, old ? (Number(old.t) || 0) + 1 : 0)
    S.measurements = [...list(S.measurements).filter(e => e?.d !== d), entry].sort((a, b) => String(a?.d).localeCompare(String(b?.d)))
  }
  return { date: d, before, after, changes }
}

/** Deletes the check-in of a day (S mutated). Returns { removed } as measurementView, or { problems }. */
export function deleteMeasurements(S, date) {
  const old = entryOn(S, date)
  if (!old) return problem('not_found', 'date', `no measurements on ${date}`, { candidates: newest(S?.measurements).map(d => ({ date: d })) })
  const removed = measurementView(old, measurementFields(S))
  S.measurements = S.measurements.filter(e => e?.d !== date)
  return { removed }
}

/**
 * The check-ins between two days, oldest first, and of every field with a value the latest, the one
 * before it and the change. `keys`: only these fields (keys or names).
 */
export function readMeasurements(S, { from, to, keys } = {}, { today } = {}) {
  let fields = measurementFields(S)
  if (keys?.length) {
    const hits = keys.map(k => measurementField(fields, k))
    const problems = hits.filter(h => h.problem).map(h => h.problem)
    if (problems.length) return { problems }
    fields = fields.filter(f => hits.some(h => h.field.key === f.key))
  }
  const days = [...new Set(list(S?.measurements).map(e => e?.d).filter(d => ISO.test(d || '') && (!from || d >= from) && d <= (to || today || d)))].sort()
  const entries = days.map(d => measurementView(entryOn(S, d), fields)).filter(e => Object.keys(e.values).length || (!keys?.length && e.note))
  const summary = fields.map(f => {
    const pts = entries.filter(e => e.values[f.key] != null)
    const [prev, last] = [pts.at(-2), pts.at(-1)]
    const own = { key: f.key, name: f.label, unit: f.shown === 'none' ? null : f.shown, ...(f.custom ? { own: true } : {}) }
    if (!last) return f.enabled || keys?.length ? { ...own, latest: null } : null
    return { ...own, latest: { date: last.date, value: last.values[f.key] }, ...(prev ? { previous: { date: prev.date, value: prev.values[f.key] }, change: Math.round((last.values[f.key] - prev.values[f.key]) * 10) / 10 } : {}) }
  }).filter(Boolean)
  return { fields: summary, entries }
}
