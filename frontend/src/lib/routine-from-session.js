// "And in the template too": a change just asked for in the workout in progress, made in the routine
// the exercise came from as well (the MCP server's update_active_session with save_to_routine). Pure
// and beside its test, because it decides what the next session opens with.
//
// A session has a row per set and a routine one target per exercise, so not everything carries
// over. What does goes through updateRoutine, the same as an edit of the routine: a slot keeps its
// rest, warm-ups, progression and superset. What does not is listed in `skipped` with its reason and
// is never approximated: "the third set at 50" does not make the plan 50 for every set.
import { updateRoutine } from './routine-write.js'
import { resolveExercise } from './log-workout.js'
import { cleanupSg, pickedExerciseConfig } from './history.js'
import { isCardio } from './exercises.js'
import { isPyramid } from './pyramid.js'
import { toSpeed, speedUnitOf } from './speed.js'
import { isWarmupRow } from './workout-model.js'

// What a set says, and where a slot keeps it.
const FIELDS = { weight: 'weight', reps: 'reps', seconds: 'sec', metres: 'm', minutes: 'min', speed: 'speed', incline: 'incline' }
// Without one of these a slot would open at the app's own number, which nobody asked for.
const TARGETS = ['reps', 'seconds', 'metres', 'minutes', 'speed']
const same = xs => xs.every(x => x === xs[0])

// The routine slot a session entry came from: the same exercise, the same occurrence of it.
function slotOf(session, entry, slots) {
  const nth = session.entries.filter(e => e.rid === entry.rid && e.id === entry.id).indexOf(entry)
  return slots.filter(s => s.id === entry.id)[nth] || null
}

// The superset of a slot, or its circuit: updateRoutine takes a swapped slot out of it, and its partner too.
const groupOf = slot => Object.fromEntries(Object.entries(slot).filter(([k]) => k.startsWith('sg')))

// What a replaced slot keeps: how much of it is done, not how heavy, which is another exercise's.
function keptFor(S, slot, ref) {
  const hit = resolveExercise(S, ref)
  if (!hit.id || isCardio(hit.id) || isCardio(slot.id) || isPyramid(slot)) return {}
  const mode = pickedExerciseConfig(hit.id, undefined, S).mode, both = m => mode === m && slot.mode === m, plain = m => m !== 'time' && m !== 'distance'
  return { sets: slot.sets || 1, ...(slot.restSec > 0 ? { rest_sec: slot.restSec } : {}), ...(plain(mode) && plain(slot.mode) && slot.reps ? { reps: slot.reps } : {}), ...(both('distance') && slot.m > 0 ? { metres: slot.m } : {}), ...(both('time') && slot.sec > 0 ? { seconds: slot.sec } : {}) }
}

/**
 * `ops` (entry-ops.js and session-ops.js, weights in the profile's unit) of `session`, a snapshot
 * from before them, made in the routines of `S` (mutated).
 * → { routines: [{ id, name }], skipped: [{ op, eid?, reason }] } or { problems } with S as it was.
 */
export function sessionOpsToRoutines(S, session, ops) {
  const skipped = [], plans = new Map()
  const skip = (o, reason) => { skipped.push({ op: o.op, ...(o.eid ? { eid: o.eid } : {}), reason }) }
  const planOf = rid => {
    if (plans.has(rid)) return plans.get(rid)
    const routine = (S.routines || []).find(r => r?.id === rid)
    if (!routine) return null
    const items = (routine.ex || []).map(slot => ({ slot, patch: {}, values: [], adds: [] }))
    plans.set(rid, { routine, items, order: items.slice() })
    return plans.get(rid)
  }

  for (const o of ops) {
    if (o.op === 'timer') continue
    if (o.op === 'exercise_add') {
      const ids = [].concat(session.routineIds || [])
      const plan = ids.length === 1 ? planOf(ids[0]) : null
      if (!plan) { skip(o, 'which routine it belongs to is not clear: use update_routine'); continue }
      const work = (o.sets || []).filter(s => s.type !== 'warmup')
      if (o.sets && !work.length) { skip(o, 'not added to the routine: it plans working sets, and these are warm-ups'); continue }
      const given = Object.keys(FIELDS).filter(k => work.some(s => s[k] != null && !(k === 'speed' && !s[k])))
      const mixed = given.filter(k => !same(work.map(s => s[k] ?? null))), target = mixed.find(k => TARGETS.includes(k))
      if (target) { skip(o, `not added to the routine: it has one ${target} for all sets, and these differ. Ask the user which it should be, then add it with update_routine${target === 'reps' ? ' (set_targets holds different reps)' : ''}`); continue }
      if (mixed.length) skip(o, `added to the routine without a ${mixed.join(' and ')}: it has one for all sets, and these differ`)
      if (given.includes('minutes') && !given.includes('speed')) skip(o, "added to the routine at the app's usual speed, since no speed was given: update_routine changes it")
      const item = { slot: null, values: [], adds: [], patch: { exercise: o.exercise, ...(work.length ? { sets: work.length } : {}) } }
      for (const k of given) if (!mixed.includes(k)) item.patch[k] = work[0][k]
      plan.items.push(item)
      plan.order.splice(Number.isInteger(o.at) ? Math.min(o.at, plan.order.length) : plan.order.length, 0, item)
      continue
    }
    const entry = (session.entries || []).find(e => e.eid === o.eid)
    const plan = entry && planOf(entry.rid)
    const slot = plan && slotOf(session, entry, plan.routine.ex || [])
    const item = slot && plan.items.find(i => i.slot === slot)
    if (!item) { skip(o, 'this exercise is not in the routine'); continue }
    const row = o.sid && entry.sets?.find(s => s.sid === o.sid)
    const warm = row && isWarmupRow(row)
    if (o.op === 'exercise_replace') { item.patch = { ...keptFor(S, slot, o.exercise), ...(item.patch.rest_sec != null ? { rest_sec: item.patch.rest_sec } : {}), exercise: o.exercise }; item.values = []; item.adds = []; item.replaced = true } else if (o.op === 'exercise_remove') item.gone = true
    else if (o.op === 'exercise_move') {
      if (plan.order.length !== session.entries.length) { skip(o, 'the workout has other exercises than the routine, so the place is not the same'); continue }
      plan.order.splice(plan.order.indexOf(item), 1)
      plan.order.splice(Math.min(o.to, plan.order.length), 0, item)
    } else if (o.op === 'exercise_update') item.patch.note = o.note ?? ''
    else if (o.op === 'rest_set') item.patch.rest_sec = o.seconds
    else if (isPyramid(slot)) skip(o, 'this exercise has a target per set in the routine: change it there')
    else if (o.op === 'set_count') item.patch.sets = o.count
    else if (o.op === 'set_add' && o.type !== 'warmup') { item.patch.sets = (item.patch.sets ?? slot.sets ?? 1) + 1; item.adds.push(o) }
    else if (o.op === 'set_remove' && !warm) item.patch.sets = Math.max(1, (item.patch.sets ?? slot.sets ?? 1) - 1)
    else if (o.op === 'set_update' && !warm && o.type !== 'warmup' && Object.keys(FIELDS).some(k => o[k] != null)) item.values.push({ o, entry })
    else skip(o, 'the routine does not hold this')
  }

  // One target per exercise: taken when every set still to do got it, and the same one.
  for (const { items } of plans.values()) {
    for (const item of items) {
      const entry = item.values[0]?.entry
      const open = !entry ? [] : entry.sets.filter(s => !isWarmupRow(s) && !s.done).map(s => s.sid)
      for (const k of Object.keys(FIELDS)) {
        const with_ = item.values.filter(v => v.o[k] != null)
        if (!with_.length) continue
        if (same(with_.map(v => v.o[k])) && open.every(sid => with_.some(v => v.o.sid === sid))) item.patch[k] = with_[0].o[k]
        else skip(with_[0].o, `the routine has one ${k} for all sets, and this was for some of them: use update_routine if all should change`)
      }
      const planned = k => item.patch[k] ?? (item.replaced ? 0 : k === 'speed' ? toSpeed(item.slot.speed || 0, speedUnitOf(S)) : item.slot[FIELDS[k]] || 0)
      for (const o of item.adds) {
        const own = Object.keys(FIELDS).filter(k => o[k] != null && Math.abs(o[k] - planned(k)) > 0.051)
        if (own.length) skip(o, `the routine has one more set, like its others: its own ${own.join(' and ')} is left out`)
      }
    }
  }

  // Tried on the side first: a problem in the second routine must not leave the first one changed.
  const draft = { ...S, week: { ...(S.week || {}) } }
  const routines = [], problems = []
  for (const [rid, { routine, items, order }] of plans) {
    const kept = items.filter(i => i.slot), added = items.filter(i => !i.slot)
    if (!items.some(i => Object.keys(i.patch).length || i.gone) && order.every((x, i) => x === items[i])) continue
    if (items.every(i => i.gone)) { problems.push({ code: 'empty', field: 'operations', problem: `"${routine.name}" would have no exercise left; delete the routine instead if that is what the user wants` }); continue }
    const r = updateRoutine(draft, rid, {
      ...(kept.length ? { exercises: kept.map(i => ({ exercise: i.slot.id, ...i.patch })) } : {}),
      ...(added.length ? { add_exercises: added.map(i => i.patch) } : {}),
    })
    if (r.problems) { problems.push(...r.problems); continue }
    const built = new Map([...kept, ...added].map((i, n) => [i, { ...r.routine.ex[n], ...(i.slot?.sg ? groupOf(i.slot) : {}) }]))
    const next = { ...r.routine, ex: order.filter(i => !i.gone).map(i => built.get(i)) }
    cleanupSg(next.ex)   // a superset of two that lost one, or was pulled apart
    draft.routines = draft.routines.map(x => (x?.id === rid ? next : x))
    routines.push({ id: rid, name: next.name })
  }
  if (problems.length) return { problems }
  S.routines = draft.routines
  return { routines, skipped }
}
