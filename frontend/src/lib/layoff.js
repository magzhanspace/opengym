// Back after a break: an exercise not done for two weeks or more opens lighter, with the reason.
//
//   14 to 27 days  10 % less      28 to 55 days  15 % less      56 days and more  25 % less
//
// The days run from the last workout with a done work set of THIS exercise, in any routine, to the
// day of the session. Nothing is stored about the break itself: the prescription is derived from the
// log like every other one (progression.js nextPrescription ends in withLayoff), so the preview, a
// session started from a chat and the workout screen all open at the same numbers.
//
// What goes down is what was lifted last time, not what the rule would have asked for now: 75 kg five
// weeks ago opens at 65, also when that session had earned 77.5. Load goes down, help on an
// assistance machine goes up, reps without a load and seconds go down by the same share.
//
// Some numbers are a decision and stay: progression off, pyramid sets, a weight set in the plan after
// the last session, a programme's target, a deload week. Those get a warning with the suggestion
// (`layoff` on the plan, layoffWarning), never a second cut on top.
//
// A lift trained every two or three weeks on purpose is not back from a break each time: when its last
// two intervals were that long as well, nothing is taken off (isRhythm).
import { modeOf, isBw, repStep, barFloor } from './history.js'
import { isAssisted, exerciseOf } from './exercises.js'
import { isWarmupRow, hasCompletedWork } from './workout-model.js'
import { isPyramid } from './pyramid.js'
import { gymSplitView } from './gym-split.js'
import { ownedWeightsFor, ownedDeload } from './dumbbells.js'

/** The share taken off, by days without the exercise; the longest break first. */
export const LAYOFF_STEPS = [{ days: 56, pct: 25 }, { days: 28, pct: 15 }, { days: 14, pct: 10 }]
export const layoffPct = days => LAYOFF_STEPS.find(s => days >= s.days)?.pct ?? 0

const dayNo = iso => Math.round(Date.parse(iso + 'T12:00:00Z') / 86400000)

/** The days on which a work set of the exercise was done, up to `iso`, oldest first, each once. */
export function daysDone(S, exId, iso) {
  const out = new Set()
  for (const w of S?.workouts || []) {
    if (typeof w?.d !== 'string' || w.d > iso) continue
    if ((w.entries || []).some(e => e?.id === exId && (e.sets || []).some(s => !isWarmupRow(s) && hasCompletedWork(s)))) out.add(w.d)
  }
  return [...out].sort()
}

// How far an interval may stray from the usual one and still be the usual one.
const RHYTHM_SLACK = 7
const isRhythm = (done, days) => {
  const gaps = done.slice(-3).map(dayNo).map((d, i, all) => (i ? d - all[i - 1] : 0)).slice(1)
  return gaps.length === 2 && gaps.every(g => layoffPct(g) > 0) && days <= Math.max(...gaps) + RHYTHM_SLACK
}

/** The break before a session on day `iso`: { days, pct }, or null when there is none to speak of. */
export function layoffOf(S, exId, iso) {
  const done = daysDone(S, exId, iso)
  if (!done.length) return null
  const days = dayNo(iso) - dayNo(done.at(-1))
  const pct = layoffPct(days)
  return pct && !isRhythm(done, days) ? { days, pct } : null
}

// Nobody loses strength for a cat cow: with progression off and no load there is nothing to suggest.
const GENTLE = new Set(['yoga', 'stretching', 'mobility'])

const WHY = {
  weight: ['Days since last time: {0}. It was {1} {2}, start at {3} {2} (about {4} % less).', 'Days since last time: {0}. The plan sets the weight, so it stays. Consider {1} {2} (about {3} % less).'],
  help: ['Days since last time: {0}. It was {1} {2} of help, start with {3} {2} (about {4} % more).', 'Days since last time: {0}. The plan sets the help, so it stays. Consider {1} {2} (about {3} % more).'],
  reps: ['Days since last time: {0}. It was {1} reps, aim for {2} (about {3} % less).', 'Days since last time: {0}. The plan sets the reps, so they stay. Consider {1} (about {2} % less).'],
  sec: ['Days since last time: {0}. It was {1}s, aim for {2}s (about {3} % less).', 'Days since last time: {0}. The plan sets the time, so it stays. Consider {1}s (about {2} % less).'],
}
const loadOf = l => l.of === 'weight' || l.of === 'help'
const whyOf = l => (loadOf(l) ? [WHY[l.of][0], l.days, l.was, l.unit, l.now, l.pct] : [WHY[l.of][0], l.days, l.was, l.now, l.pct])
/** The line for a session that keeps its numbers all the same, as a [template, ...args]; null without a break. */
export function layoffWarning(l) {
  if (!l) return null
  if (l.now == null) return ['Days since last time: {0}. The plan sets every weight, so they stay. Consider about {1} % less.', l.days, l.pct]
  return loadOf(l) ? [WHY[l.of][1], l.days, l.now, l.unit, l.pct] : [WHY[l.of][1], l.days, l.now, l.pct]
}

/**
 * The prescription after a break, for a session `on` a day. `plan` is what the exercise's rule came to; `tools` are the
 * progression helpers it is measured with (progression.js, which calls this). Answers `plan` itself
 * when there is no break, else a copy with
 *   layoff: { days, pct, of: 'weight' | 'help' | 'reps' | 'sec', was, now, unit, applied }
 * and, where the numbers may move, kind 'comeback' with those numbers and why.
 */
export function withLayoff(S, cfg, routine, plan, on, { sessionsFor, weightIncrement, deloadTo, addStep, snapWeight, sessionTime }) {
  const mode = modeOf(cfg)
  if (!plan || mode === 'cardio' || mode === 'distance') return plan
  const gap = layoffOf(S, cfg.id, on)
  if (!gap) return plan
  const view = gymSplitView(S, cfg.id)
  const last = sessionsFor(view, cfg.id, cfg, routine?.id).filter(s => s.mode === mode).at(-1)
  if (!last) return plan
  const factor = 1 - gap.pct / 100
  const unit = S.unit || 'kg'
  const layoff = { ...gap, unit }
  const off = plan.policy === 'off'
  // One line for the plans that keep their numbers: said only when they ask for more than the suggestion.
  const keep = (l, opens) => (l.of === 'help' ? opens >= l.now : opens <= l.now) ? plan : { ...plan, layoff: { ...l, applied: false }, warn: layoffWarning(l) }

  if (isPyramid(cfg)) return { ...plan, layoff: { ...layoff, applied: false }, warn: layoffWarning(layoff) }

  if (mode === 'time') {
    const was = last.goal || last.best
    const l = { ...layoff, of: 'sec', was, now: Math.max(1, Math.floor(was * factor)) }
    if (!(was > 1)) return plan
    if (off) return GENTLE.has(exerciseOf(cfg.id)?.cat) ? plan : keep(l, S.startFrom === 'last' ? was : cfg.sec || was)
    return { ...plan, kind: 'comeback', sec: l.now, why: whyOf(l), layoff: { ...l, applied: true } }
  }

  if (last.weight > 0) {
    const assisted = isAssisted(cfg)
    const inc = weightIncrement(cfg, unit)
    const owned = assisted ? null : ownedWeightsFor(S, cfg)
    // A day of undulating progression has a weight of its own: the heavy day is not the light one's.
    const was = plan.policy === 'undulating' && plan.weight > 0 ? plan.weight : last.weight
    const more = snapWeight(was * (2 - factor), inc)
    const floor = Math.min(was, barFloor(S, cfg.id))
    const now = assisted ? (more > was ? more : addStep(was, inc, inc)) : owned ? ownedDeload(owned, was, factor) : Math.max(floor, deloadTo(was, inc, factor))
    const l = { ...layoff, of: assisted ? 'help' : 'weight', was, now }
    // Set by hand after that session (progression.js planW): a decision about today.
    const byHand = cfg.weight > 0 && plan.weight === cfg.weight && Number(cfg.wAt) > sessionTime(last)
    if (off || byHand) return keep(l, off && (S.startFrom === 'last' || !(cfg.weight > 0)) ? was : cfg.weight)
    // Already at or under it: a deload, or a plan that asks for less.
    if (plan.weight != null && (assisted ? plan.weight >= now : plan.weight <= now)) return plan
    const { next: _next, target1RM: _target, deloadFactor: _factor, ...rest } = plan
    const back = { ...rest, kind: 'comeback', weight: now, layoff: { ...l, applied: true }, ...asLast(plan, last) }
    return !assisted && now >= was
      ? { ...back, weight: was, why: ['Days since last time: {0}. There is nothing lighter to load than {1} {2}, so take it easy.', l.days, was, unit] }
      : { ...back, why: whyOf(l) }
  }

  // Work without a load. A bar or a stack logged at 0 only had its weight not typed in: nothing to go by.
  if (!off && !(plan.reps > 0 && (plan.weight === 0 || plan.policy === 'ladder'))) return plan
  if (off && (!isBw(cfg) || GENTLE.has(exerciseOf(cfg.id)?.cat))) return plan
  const step = repStep(cfg)
  const best = Math.max(0, ...(last.reps || []))
  const was = last.goal > 0 && best > 0 ? Math.min(last.goal, best) : best || last.goal || 0
  const l = { ...layoff, of: 'reps', was, now: Math.max(step, Math.floor((was * factor) / step) * step) }
  if (!(was > step)) return plan
  if (off) return keep(l, S.startFrom === 'last' ? was : cfg.reps || was)
  const { next: _next, rowReps: _rows, ...rest } = plan
  return { ...rest, kind: 'comeback', ...asLast(plan, last), reps: l.now, rowReps: undefined, why: whyOf(l), layoff: { ...l, applied: true } }
}

// Not the day for an added set or a shorter rest either: those stay as they were last time.
function asLast(plan, last) {
  const t = last.target || {}
  return {
    ...(plan.sets > t.sets ? { sets: t.sets, ...(Array.isArray(plan.rowReps) ? { rowReps: plan.rowReps.slice(0, t.sets) } : {}) } : {}),
    ...(plan.rest > 0 && t.restSec > plan.rest ? { rest: t.restSec } : {}),
  }
}
