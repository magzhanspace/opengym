// Changing the plan by date: one day, a coach session's day, a skip, a move, and the week itself.
// The day sheet (sheets.jsx) and the MCP server both write through here, so a change asked for in
// a chat lands exactly as the same change made by hand. The one exception is a day that has passed:
// the sheet still puts that right by hand, on its own.
//
// Every function works on a store draft in place and answers
//   { changes: [{ what, ..., before, after }], warnings? }   done; [] when it already was that way
//   { problems: [{ code, field, problem, hint, candidates? }] }   nothing was changed
// A problem's text is English and for the caller of an API; the app checks the code.
//
// THREE LAYERS, never mixed: the weekday plan (S.week, setWeekPlan), one date (S.dayPlan, everything
// else here) and the coach week or loop (S.queue, skipSession). A change of a date never touches
// the weekday plan or a routine, and a change of the weekday plan never touches a date.
//
// `today` is the user's date and always comes from the caller: the app passes nothing and gets the
// device's, a server passes profileToday(S).today, since its own clock may be a day off. A date
// before it is history: what was planned then is what the calendar measures the log against.
import { isoOf, todayISO, localTZ, DAYN } from './format.js'
import { effectiveRoutineIds } from './history.js'
import { queueOf, queueNext, pinState, overrideOn, overrideIds, overrideWithout } from './queue.js'
import { refillIfComplete } from './rotation.js'
import { activeRoutines, isArchived } from './routine-archive.js'

const ISO = /^\d{4}-\d{2}-\d{2}$/
const noon = iso => new Date(iso + 'T12:00:00')
const isDate = v => typeof v === 'string' && ISO.test(v) && !Number.isNaN(noon(v).getTime()) && isoOf(noon(v)) === v
const shift = (iso, n) => { const d = noon(iso); d.setDate(d.getDate() + n); return isoOf(d) }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x))
const list = v => (Array.isArray(v) ? v : v == null ? [] : [v])
const uniq = xs => xs.filter((x, i) => xs.indexOf(x) === i)

/* ------------------------------- today, in the user's zone ------------------------------- */

const dateIn = (ms, tz) => {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms))
    const g = k => parts.find(p => p.type === k)?.value
    return `${g('year')}-${g('month')}-${g('day')}`
  } catch { return null }
}

/**
 * The profile's own date, for a caller whose clock runs in another zone than the user (the MCP
 * container): { today, tz, from }. `from` says how sure that is: 'given' (`tz` passed in),
 * 'profile' (S.tz, the zone of the user's device; an older app does not write it), 'reminder' /
 * 'checkin' (the zone the app stamps on a reminder that is on, renewed on every start) or 'machine'
 * (the profile holds no zone, so this is only the server's date). A zone that does not exist is
 * passed over for the next one.
 */
export function profileToday(S, { now = Date.now(), tz } = {}) {
  for (const [from, zone] of [['given', tz], ['profile', S?.tz], ['reminder', S?.reminder?.tz], ['checkin', S?.checkinReminder?.tz], ['machine', localTZ()]]) {
    const today = typeof zone === 'string' && zone ? dateIn(now, zone) : null
    if (today) return { today, tz: zone, from }
  }
  return { today: isoOf(new Date(now)), tz: 'UTC', from: 'machine' }
}

/* ------------------------------- reading ------------------------------- */

/**
 * How the plan of `iso` came about, the precedence of effectiveRoutineIds in words:
 *   'rest_override' set to rest · 'pinned' coach sessions given this date · 'override' routines
 *   picked for this date · 'coach' the coach week's or loop's next session · 'weekday' the weekday
 *   plan · 'skipped' nothing left, the session pinned here was skipped · 'rest' nothing planned
 */
export function daySource(S, iso, today = todayISO()) {
  const ov = overrideOn(S, iso, today)
  if (ov) return ov.kind === 'rest' ? 'rest_override' : ov.kind
  const ids = effectiveRoutineIds(S, iso, today)
  if (ids.length) return queueNext(S, iso, today) === ids[0] ? 'coach' : 'weekday'
  return overrideIds(S.dayPlan?.[iso]).some(id => pinState(S, id, today) === 'skipped') ? 'skipped' : 'rest'
}

/** A date's plan with its source, as `changes` reports it. */
export const dayView = (S, iso, today = todayISO()) => ({ routine_ids: effectiveRoutineIds(S, iso, today), source: daySource(S, iso, today) })

// The dates a change is measured on: the week ahead and the dates it names. A pin or a skip moves
// the coach session of other days too, and the caller should hear about those as well.
const watched = (today, ...dates) => uniq([...Array.from({ length: 7 }, (_, i) => shift(today, i)), ...dates]).sort()

function dayChanges(S, today, dates, run) {
  const days = watched(today, ...dates)
  const before = days.map(d => dayView(S, d, today))
  run()
  return days.map((date, i) => ({ what: 'day', date, before: before[i], after: dayView(S, date, today) })).filter(c => !same(c.before, c.after))
}

/* ------------------------------- checks ------------------------------- */

function checkDate(iso, today, field, out) {
  if (!isDate(iso)) out.push({ code: 'bad-date', field, problem: `${JSON.stringify(iso ?? null)} is not a date.`, hint: 'Use YYYY-MM-DD.' })
  else if (iso < today) {
    out.push({ code: 'past-date', field, problem: `${iso} has passed (today is ${today}). The plan of a past day cannot change.`,
      hint: 'Pick today or a later date. To record training on a past day, log a workout for it.' })
  }
}

function checkRoutines(S, ids, field, out) {
  const known = (S.routines || []).filter(Boolean)
  ids.forEach((id, i) => {
    const r = known.find(x => x.id === id)
    if (r && !isArchived(r)) return
    if (r) {
      out.push({ code: 'archived-routine', field: `${field}[${i}]`, problem: `"${r.name}" is in the archive, so it cannot be planned.`,
        hint: 'Bring it back from the archive first, or use one of the candidate ids.', candidates: activeRoutines(S).slice(0, 30).map(x => ({ id: x.id, name: x.name })) })
      return
    }
    out.push({ code: 'unknown-routine', field: `${field}[${i}]`, problem: `There is no routine with id ${JSON.stringify(id ?? null)}.`,
      hint: 'Use one of the candidate ids.', candidates: activeRoutines(S).slice(0, 30).map(x => ({ id: x.id, name: x.name })) })
  })
}

// A done session cannot be planned again this week: every reader takes it as done, whatever the date says.
function checkNotDone(S, ids, today, field, out) {
  for (const id of ids) {
    if (pinState(S, id, today) !== 'done') continue
    out.push({ code: 'session-done', field, problem: `"${nameOf(S, id)}" is already done in the current ${weekWord(S)}.`,
      hint: 'It can be started again at any time, but it cannot be planned again until the next one.' })
  }
}

const nameOf = (S, id) => (S.routines || []).find(r => r?.id === id)?.name ?? id
const weekWord = S => (queueOf(S)?.rotationId && queueOf(S).rotationId === S.rotation?.id ? 'round of the loop' : 'coach week')

/* ------------------------------- writing one date ------------------------------- */

const isOpen = (S, id, today) => pinState(S, id, today) === 'open'
const coachFirst = (S, ids, today) => [...ids.filter(id => isOpen(S, id, today)), ...ids.filter(id => !isOpen(S, id, today))]
const planMap = S => { if (!S.dayPlan || typeof S.dayPlan !== 'object') S.dayPlan = {}; return S.dayPlan }

// One id is stored as itself, several as a list. A coach session stored alone has the weekday's own
// routines beside it (queue.js overrideOn), so where only that session was asked for and the
// weekday holds more, a list of one says so.
function writeDay(S, iso, ids, today) {
  const map = planMap(S)
  if (!ids.length) { delete map[iso]; return }
  map[iso] = ids.length > 1 ? ids.slice() : ids[0]
  if (ids.length === 1 && !same(effectiveRoutineIds(S, iso, today), ids)) map[iso] = ids.slice()
}

// Naming a skipped session for a day means it is wanted after all.
function unskip(S, ids) {
  if (!Array.isArray(S.queue?.skipped)) return
  const skipped = S.queue.skipped.filter(x => !ids.includes(x?.id))
  if (skipped.length === S.queue.skipped.length) return
  const { skipped: _was, ...q } = S.queue
  S.queue = skipped.length ? { ...q, skipped } : q
}

/**
 * The plan of one date, and of that date only: `{ routine_ids: [...] }` the routines to train, in
 * order; `{ rest: true }` a day off; `{ clear: true }` back to what the week says. A coach week's or
 * loop's session has one day at a time, as in pinSession: named here, its pins on other dates go.
 */
export function setDayPlan(S, iso, plan, { today = todayISO() } = {}) {
  const problems = []
  checkDate(iso, today, 'date', problems)
  const asked = [plan?.routine_ids !== undefined && 'routine_ids', plan?.rest === true && 'rest', plan?.clear === true && 'clear'].filter(Boolean)
  const ids = uniq(list(plan?.routine_ids))
  if (asked.length !== 1) problems.push({ code: 'plan-choice', field: 'plan', problem: 'Say exactly one of routine_ids, rest or clear.', hint: 'rest: true for a day off, clear: true to go back to the weekly plan.' })
  else if (asked[0] === 'routine_ids') {
    if (!ids.length) problems.push({ code: 'no-routines', field: 'routine_ids', problem: 'The list of routines is empty.', hint: 'Use rest: true for a day off, clear: true to go back to the weekly plan.' })
    checkRoutines(S, ids, 'routine_ids', problems)
    checkNotDone(S, ids, today, 'routine_ids', problems)
  }
  if (problems.length) return { problems }
  const sessions = ids.filter(id => queueOf(S)?.ids.includes(id))
  return { changes: dayChanges(S, today, [iso, ...datesOf(S, sessions, today)], () => {
    if (plan.clear) delete planMap(S)[iso]
    else if (plan.rest) planMap(S)[iso] = 'rest'
    else {
      unskip(S, ids)
      sessions.forEach(id => dropPins(S, id, today, iso))
      writeDay(S, iso, ids, today)
    }
  }) }
}

function checkSession(S, rid, today, out) {
  const q = queueOf(S)
  if (!q) {
    out.push({ code: 'no-coach-week', field: 'routine_id', problem: 'There is no coach week or loop running.', hint: 'For a routine of the weekly plan, set the plan of the date instead.' })
    return false
  }
  if (!q.ids.includes(rid)) {
    out.push({ code: 'not-a-session', field: 'routine_id', problem: `${JSON.stringify(rid ?? null)} is not a session of the current ${weekWord(S)}.`,
      hint: 'Use one of the candidate ids, or set the plan of the date for any other routine.', candidates: q.ids.map(id => ({ id, name: nameOf(S, id) })) })
    return false
  }
  return true
}

/** Takes `rid`'s pins off every date from today on but `but`; what else those dates hold stays. */
function dropPins(S, rid, today, but) {
  for (const [iso, v] of Object.entries(planMap(S))) {
    if (iso < today || iso === but || !overrideIds(v).includes(rid)) continue
    const left = overrideWithout(v, [rid])
    if (left === undefined) delete S.dayPlan[iso]; else S.dayPlan[iso] = left
  }
}

/**
 * Gives a coach week's or loop's session a day. It has one day at a time, so an earlier pin of it
 * goes; what is already planned by hand on `iso` stays, and a day set to rest becomes its day.
 */
export function pinSession(S, rid, iso, { today = todayISO() } = {}) {
  const problems = []
  checkDate(iso, today, 'date', problems)
  if (checkSession(S, rid, today, problems)) checkNotDone(S, [rid], today, 'routine_id', problems)
  if (problems.length) return { problems }
  return { changes: dayChanges(S, today, [iso, ...datesOf(S, [rid], today)], () => {
    unskip(S, [rid])
    dropPins(S, rid, today, iso)
    const there = overrideOn(S, iso, today)
    if (!there || there.kind === 'rest') { S.dayPlan[iso] = rid; return }
    if (there.ids.includes(rid)) return
    writeDay(S, iso, coachFirst(S, [...effectiveRoutineIds(S, iso, today), rid], today), today)
  }) }
}
const datesOf = (S, ids, today) => Object.entries(S.dayPlan || {}).filter(([d, v]) => d >= today && overrideIds(v).some(id => ids.includes(id))).map(([d]) => d)

/** The coach sessions pinned to `iso` float again; routines picked for the day by hand stay. */
export function unpinSession(S, iso, { today = todayISO() } = {}) {
  const problems = []
  checkDate(iso, today, 'date', problems)
  const q = queueOf(S)
  const pinned = overrideIds(S.dayPlan?.[iso]).filter(id => q?.ids.includes(id))
  if (!problems.length && !pinned.length) problems.push({ code: 'not-pinned', field: 'date', problem: `No coach session is pinned to ${iso}.`, hint: 'The plan of that date shows how it was decided.' })
  if (problems.length) return { problems }
  return { changes: dayChanges(S, today, [iso], () => {
    const left = overrideWithout(S.dayPlan[iso], pinned)
    delete S.dayPlan[iso]
    // What the weekday brings by itself needs no override.
    if (left !== undefined && !sameSet(overrideIds(left), weekdayOwn(S, iso))) S.dayPlan[iso] = left
  }) }
}
const weekdayOwn = (S, iso) => {
  const q = queueOf(S)
  return [].concat(S.week?.[noon(iso).getDay()] || []).filter(id => activeRoutines(S).some(r => r.id === id) && !q?.ids.includes(id))
}

/**
 * Lets a coach week's or loop's session go for this week: it is not done, but the queue moves on to
 * the next one. `skip: false` brings it back. Skipping the last open session of this app's own loop
 * starts the next round, as finishing it would.
 */
export function skipSession(S, rid, skip = true, { today = todayISO(), now = Date.now() } = {}) {
  const problems = []
  if (checkSession(S, rid, today, problems) && skip) checkNotDone(S, [rid], today, 'routine_id', problems)
  if (problems.length) return { problems }
  const was = pinState(S, rid, today)
  if (skip ? was === 'skipped' : was !== 'skipped') return { changes: [] }
  let round = null
  const days = dayChanges(S, today, datesOf(S, [rid], today), () => {
    if (!skip) { unskip(S, [rid]); return }
    unskip(S, [rid])
    const q = S.queue
    // Never before the week it belongs to: `since` can run ahead of this device's clock (rotation.js).
    S.queue = { ...q, skipped: [...(Array.isArray(q.skipped) ? q.skipped : []), { id: rid, at: Math.max(now, Number(q.since) || 0) }] }
    const before = { ids: q.ids.slice(), startsOn: q.startsOn ?? null }
    if (refillIfComplete(S, today, now)) round = { what: 'round', before, after: { ids: S.queue.ids.slice(), startsOn: S.queue.startsOn } }
  })
  return { changes: [
    { what: 'session', routine_id: rid, before: skip ? 'open' : 'skipped', after: skip ? 'skipped' : 'open' },
    ...(round ? [round] : []), ...days,
  ] }
}

/**
 * Moves everything planned on `from` to `to`: `from` becomes a day off, and what `to` already holds
 * stays, so nothing planned is lost. Both dates only: the weekday plan is not touched.
 */
export function moveDay(S, from, to, { today = todayISO() } = {}) {
  const problems = []
  checkDate(from, today, 'from', problems)
  checkDate(to, today, 'to', problems)
  if (!problems.length && from === to) problems.push({ code: 'same-day', field: 'to', problem: 'Both dates are the same.', hint: 'Pick another date to move the plan to.' })
  const ids = problems.length ? [] : effectiveRoutineIds(S, from, today)
  if (!problems.length && !ids.length) problems.push({ code: 'nothing-planned', field: 'from', problem: `Nothing is planned on ${from}.`, hint: 'Set the plan of the other date directly.' })
  if (problems.length) return { problems }
  return { changes: dayChanges(S, today, [from, to], () => {
    const there = effectiveRoutineIds(S, to, today)
    const map = planMap(S)
    const free = !overrideOn(S, to, today)
    delete map[from]
    const all = uniq([...there, ...ids])
    // A coach session on a day of its own is an ordinary pin, wherever that says the whole day.
    if (free && ids.length === 1 && isOpen(S, ids[0], today)) map[to] = ids[0]
    if (!(free && sameSet(effectiveRoutineIds(S, to, today), all))) writeDay(S, to, coachFirst(S, all, today), today)
    if (effectiveRoutineIds(S, from, today).length) map[from] = 'rest'
  }) }
}

/* ------------------------------- the week itself ------------------------------- */

export const WEEK_DAYS = DAYN.map(n => n.toLowerCase())

/**
 * The weekday plan, for every week from now on: `{ monday: [ids], thursday: [] }` changes the days
 * it names, [] or null is a rest day, and `full: true` makes every day it does not name a rest day.
 * Dates planned one by one keep their own plan. `warnings` say what else decides the plan now.
 */
export function setWeekPlan(S, plan, { today = todayISO() } = {}) {
  const { full, ...days } = plan && typeof plan === 'object' && !Array.isArray(plan) ? plan : {}
  const problems = []
  for (const [k, v] of Object.entries(days)) {
    if (!WEEK_DAYS.includes(k)) { problems.push({ code: 'unknown-day', field: k, problem: `${JSON.stringify(k)} is not a weekday.`, hint: 'Name days in English.', candidates: WEEK_DAYS }); continue }
    checkRoutines(S, uniq(list(v)), k, problems)
  }
  if (!Object.keys(days).length && full !== true) problems.push({ code: 'no-days', field: 'plan', problem: 'No weekday is named.', hint: 'For example { "monday": ["<routine id>"], "thursday": [] }.' })
  if (problems.length) return { problems }
  const before = WEEK_DAYS.map((_, d) => [].concat(S.week?.[d] || []))
  const week = { ...(S.week || {}) }
  WEEK_DAYS.forEach((k, d) => {
    if (!(k in days) && full !== true) return
    const ids = uniq(list(days[k]))
    if (same(ids, before[d])) return
    if (ids.length) week[d] = ids; else delete week[d]
  })
  S.week = week
  const changes = WEEK_DAYS.map((k, d) => ({ what: 'weekday', weekday: k, before: before[d], after: [].concat(week[d] || []) })).filter(c => !same(c.before, c.after))
  const warnings = []
  if (S.programme) warnings.push({ code: 'programme-running', text: 'A programme is running. When it ends, the weekday plan from before it comes back.' })
  if (queueOf(S)) warnings.push({ code: 'coach-week-running', text: `A ${weekWord(S)} is running. The weekday plan adds to its sessions and does not replace them.` })
  return { changes, ...(warnings.length ? { warnings } : {}) }
}
