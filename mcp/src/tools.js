/* The read-only tools. Each handler returns JSON; labels.js pre-substitutes any
   {0}/{1} template the lib returns so the LLM gets final text, not template strings.
   ISO dates are validated on the way in; the handlers never see 'yesterday'. */
import { z } from 'zod'
import { getState, currentProfile } from './state.js'
import { missingOf, scopeError, scopeAnswer } from './access.js'
import { userToday, hhmm } from './clock.js'
import { openNotes } from './wellbeing.js'
import { setNoteOf } from '../../frontend/src/lib/set-notes.js'
import { setTagCell } from '../../frontend/src/lib/set-tags.js'
import { speedUnitOf } from '../../frontend/src/lib/speed.js'
import {
  fmt, setLabel, exLine, muscleName, policyName, friendlyDuration, ratio, muscleOrder
} from './labels.js'
import {
  modeOf, workoutVolume, setsDone, setUnitsTotal, effectiveRoutines, effectiveRoutineIds, lastEntryFor
} from '../../frontend/src/lib/history.js'
import { queueView, queueOf, queueSkipped } from '../../frontend/src/lib/queue.js'
import { excusedOn } from '../../frontend/src/lib/day-notes.js'
import { yoursRank, lastDoneOf, isFav } from '../../frontend/src/lib/favourites.js'
import { russianWords } from '../../frontend/src/lib/search-words-ru.js'
import { deriveSessionName } from '../../frontend/src/lib/session-merge.js'
import { daySource } from '../../frontend/src/lib/day-plan.js'
import { exOr, registerCustom, allExercises, searchExercises as findExercises, similarExercises, matchGaps, CATEGORIES } from '../../frontend/src/lib/exercises.js'
import { isWarmupRow, isFailureSet, isSideSet, hasCompletedWork } from '../../frontend/src/lib/workout-model.js'
import {
  best1RM, e1rmSeries, DEFAULT_FORMULA, REP_CAP
} from '../../frontend/src/lib/onerm.js'
import { loadOfWorkouts, rankOf, levelsOf } from '../../frontend/src/lib/muscles.js'
import { policyFor, profileRule } from '../../frontend/src/lib/progression.js'
import { buildSessionEntries, startsFromLast } from '../../frontend/src/lib/session-start.js'
import { historyOn } from '../../frontend/src/lib/backfill.js'
import { programmesOf, programmeStatus, programmeRoutineIds } from '../../frontend/src/lib/programmes.js'
import { dailyModeOf } from '../../frontend/src/lib/weigh-ins.js'
import { weighInsOf } from '../../frontend/src/lib/body-log.js'
import { setVideosOf, setVideoCount } from '../../frontend/src/lib/set-videos.js'
import { withIds } from '../../frontend/src/lib/session-ids.js'
import { syncKeyOf } from '../../frontend/src/lib/workout-date.js'
import { activeRoutines, isArchived } from '../../frontend/src/lib/routine-archive.js'
import { workoutsNamed } from '../../frontend/src/lib/workout-patch.js'
import { slotFields } from '../../frontend/src/lib/routine-write.js'
import { loadTypeOf, entryLoadType, loadTypeFields } from '../../frontend/src/lib/load-type.js'
import { readingOf } from '../../frontend/src/lib/dumbbells.js'
import { withOwnNames, namesOf, traitsOf } from './exercise-names.js'

/* ---------- helpers ---------- */

// A 'YYYY-MM-DD' the calendar actually has. The regex alone let 2026-02-30 through, and
// new Date('2026-02-30T12:00:00') rolls over to March 2 — so preview_session answered for
// March 2 while echoing February 30 back as the date it had answered for. Round-trip the string
// through the same local-noon construction the handlers use and insist it comes back unchanged;
// as a zod refine that is a -32602 at the SDK boundary instead of a confident wrong answer.
const localIso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
const todayIso = S => userToday(S).today
export const isoDate = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD').refine(
  v => { const d = new Date(v + 'T12:00:00'); return !Number.isNaN(d.getTime()) && localIso(d) === v },
  { message: 'not a date the calendar has (YYYY-MM-DD)' }
)

// A custom exercise lives in S.customEx and is merged into EXIDX by registerCustom() at
// store load (useStore.js:54). The MCP server deliberately never calls it: http.js serves
// several profiles from one process behind withRemoteState, so mutating the module-global
// index would leak one profile's customs into another's reads.
const customOf = (id, S) => (S.customEx || []).find(ex => ex.id === id)
// exOr's miss is a placeholder object, not null — callers that only need a name are fine
// with it, callers feeding muscle resolution are NOT. Use customOf directly there.
const exerciseOf = (id, S) => customOf(id, S) || exOr(id)
// The session builder, though, reads each exercise's equipment and body part from that global
// index, so preview_session built a custom leg lift with the small load step where the app (which
// registers its customs) takes the larger one. It registers the profile's customs for the length
// of one synchronous build and takes them back out in the same call: nothing else, and no other
// profile's read, can run in between. One read may call another: the outer one's come back after it.
let indexed = []
export function withCustomsIndexed(S, build) {
  const outer = indexed
  registerCustom(indexed = Array.isArray(S.customEx) ? S.customEx : [])
  try { return build() } finally { registerCustom(indexed = outer) }
}

/** One exercise of a workout with its sets. Call it inside withCustomsIndexed: what the weight counts
 *  is looked up there. */
export function entryView(e, S, speedUnit = speedUnitOf(S)) {
  const ex = exerciseOf(e.id, S)
  // Spread id into the cfg the way every call site in the app does (Workout.jsx, Stats.jsx,
  // progression.js) — the sheet saves a cardio target as {sets, min, speed} with no id and no
  // mode, so modeOf needs the id to fall through to isCardio(id).
  const cfg = { ...(e.target || {}), id: e.id }
  const mode = modeOf(cfg)
  return {
    ...(e.eid ? { eid: e.eid } : {}),
    id: e.id,
    name: ex.n,
    body_part: ex.bp || null,
    mode,
    target: e.target || null,
    // As it was logged, whatever the exercise says today.
    ...(mode !== 'cardio' ? loadTypeFields(entryLoadType(e)) : {}),
    ...(e.note ? { note: e.note } : {}),
    sets: (e.sets || []).map(s => ({
      ...(s.sid ? { sid: s.sid } : {}),
      done: !!s.done,
      ...(isWarmupRow(s) ? { type: 'warmup' } : {}),
      // A hold done side after side is a row for each.
      ...(s.side ? { side: s.side } : {}),
      // Cardio in the profile's speed unit (mph on an lb profile that never chose), as the app shows it.
      label: setLabel(e.id, { ...s, done: undefined }, cfg, speedUnit),
      // Taken to failure (the app's "F"): RIR 0 for effort when nothing was rated by hand.
      ...(isFailureSet(s) ? { failure: true } : {}),
      w: Number(s.w) || 0,
      r: Number(s.r) || 0,
      sec: Number(s.sec) || 0,
      min: Number(s.min) || 0,
      speed: Number(s.speed) || 0,
      ...(s.m != null ? { metres: Number(s.m) || 0 } : {}),
      ...(s.incline ? { incline: s.incline } : {}),
      ...(s.rir != null ? { rir: s.rir } : {}),
      ...(s.rpe != null ? { rpe: s.rpe } : {}),
      // The set's own note (set menu → Note in the app), when it has one.
      ...(setNoteOf(s) ? { note: setNoteOf(s) } : {}),
      // The set's colour tag (set menu → Colour tag), the lifter's own code: "red", "blue", …
      ...(setTagCell(s) ? { color_tag: setTagCell(s) } : {})
    })),
    // How many of its sets have a form video (frontend lib/set-videos.js) — the count only. The
    // videos themselves, their files and their refs never reach a client of this server.
    ...(formVideos(e) ? { form_videos: formVideos(e) } : {})
  }
}
const formVideos = e => (Array.isArray(e?.sets) ? e.sets.reduce((n, s) => n + setVideosOf(s).length, 0) : 0)

// Best estimate per exercise, mirroring the UI's PR table: every eligible set across history, biggest wins.
// It asks best1RM() rather than scanning the rows here, so this table and the per-exercise answer of
// estimate_1rm are the same reading of the same history. They were not while this scanned: a unilateral
// set is one row carrying both sides, so the row's `r` is L+R and went over the rep cap while bestSetOf
// read each side's own reps, and a row with one side still unchecked is not `done` here but is completed
// work for the limb that finished it. The exercise then had a 1RM and no line in the PR table at once.
// An assistance machine is left out the same way (issue #232): the load is the help you were given.
// Warm-ups are skipped for the same reason bestSetOf() skips them (onerm.js): a heavy ramp row is not a
// record. Without this the coach's PR and the athlete's PR silently disagree for the same exercise.
function prTable(S, formula) {
  const byId = new Map()
  for (const w of (S.workouts || [])) {
    for (const e of (w.entries || [])) {
      if (byId.has(e.id)) continue
      const best = best1RM(S, e.id, formula)
      const ex = exerciseOf(e.id, S)
      // exId as well as exName: the consumer needs an id, not a name — exOr() treats any
      // string as both, so passing exName where exId belongs would silently "work" wrong.
      byId.set(e.id, best && { exId: e.id, exName: ex.n, bp: ex.bp || null, est: best.est, w: best.w, r: best.r, date: best.d, ...meantOf(S, e.id, best) })
    }
  }
  return [...byId.values()].filter(Boolean).sort((a, b) => b.est - a.est)
}
// What the numbers of an estimate mean, where a weight is not simply the load: the history is read in
// it (frontend/src/lib/dumbbells.js readingOf). Said only for an exercise whose weight has a meaning,
// and unknown for a set logged before anybody gave it one, which is taken as it stands.
function meantOf(S, id, best) {
  if (best?.unsaid) return loadTypeFields({ mode: 'unknown' })
  const { as, base } = readingOf(S, id)
  return as === 'as' ? {} : loadTypeFields({ mode: as === 'each' ? 'per_hand' : as, base })
}

/* ---------- the 8 tools ---------- */

/** list_routines — names + counts of each routine in the user's plan. */
export const listRoutines = {
  name: 'list_routines',
  description: 'List the workout routines saved in the user\'s openGym profile (the same list the Plan screen shows). Each routine is a named set of exercises with set/rep targets. Use this to discover the plan structure before diving into a specific routine or today\'s workout. Routines the user archived are left out and only counted (`archived_count`); include_archived: true lists them too, marked archived.',
  schema: { include_archived: z.boolean().optional().describe('Also list the routines in the archive.') },
  handler: ({ include_archived } = {}) => {
    const S = getState()
    if (!S) return noState()
    return {
      unit: S.unit || 'kg',
      // The profile's revision: what update_routine and delete_routine take as expected_revision.
      revision: typeof S._rev === 'number' ? S._rev : null,
      ...(include_archived !== true && (S.routines || []).some(isArchived) ? { archived_count: S.routines.filter(isArchived).length } : {}),
      routines: (include_archived === true ? S.routines || [] : activeRoutines(S)).map(r => ({
        id: r.id,
        name: r.name,
        ...(isArchived(r) ? { archived: true, archived_at: new Date(r.archivedAt).toISOString() } : {}),
        emoji: r.emoji || null,
        exercise_count: (r.ex || []).length,
        superset_groups: [...new Set((r.ex || []).map(e => e.sg).filter(Boolean))].length || 0,
        policy: policyFor(null, r, 'reps', profileRule(S)),
        exclude_from_progression: r.excludeFromProgression === true
      }))
    }
  }
}

/** get_routine — the full exercise list for one routine, including set/rep targets. */
export const getRoutine = {
  name: 'get_routine',
  description: [
    'One routine with everything set on each exercise, as the routine editor shows it. Call it before changing a routine, and to answer what is planned. Use routine_id from list_routines.',
    'Each exercise has position, id, name, mode (reps, time, distance or cardio), sets, reps (the stored number: on an exercise with `side: true` both sides together, with `reps_per_side` beside it, and the same for reps_min and `reps_min_per_side`), weight, rest_sec (absent: the global rest timer) and note. When set: reps_min, seconds, metres (a carry or a sled), minutes, speed with speed_unit, incline, level, warmup_sets, set_targets (a target per set), side, group (superset or circuit), tempo, target_rir or target_rpe, increment.',
    '`policy` is the progression rule in force, `policy_override` the exercise\'s own one, null when it follows the routine.',
    '`load_type` is what the weight counts: total, per_side (plates on one side, with `base_weight` for the empty bar or machine), per_hand, bodyweight_plus, assisted, or unknown: then ask before adding weights up.',
    'The names are those of update_routine: to change one exercise pass its position and the new values in edit_exercises; passing the list back in `exercises` as it is changes nothing.',
    'pyramid, pyramid_rest_sec, pyramid_weight, sec, min and superset_group are the older names of the same values. Weights are in `unit`. Example: { "routine_id": "r1" }. Reads only.',
  ].join(' '),
  schema: { routine_id: z.string().min(1) },
  handler: ({ routine_id }) => {
    const S = getState()
    if (!S) return noState()
    const r = (S.routines || []).find(x => x.id === routine_id)
    if (!r) { const e = new Error(`no routine with id ${JSON.stringify(routine_id)}`); e.code = 'ENOENT'; throw e }
    // An exercise of their own is read as the app reads it: what it is decides the rule in force.
    return withCustomsIndexed(S, () => ({
      id: r.id,
      name: r.name,
      ...(isArchived(r) ? { archived: true } : {}),
      emoji: r.emoji || null,
      policy: policyFor(null, r, 'reps', profileRule(S)),
      policy_name: policyName(policyFor(null, r, 'reps', profileRule(S))),
      exclude_from_progression: r.excludeFromProgression === true,
      unit: S.unit || 'kg',
      revision: typeof S._rev === 'number' ? S._rev : null,
      exercises: (r.ex || []).map((cfg, i) => {
        const ex = exerciseOf(cfg.id, S)
        const mode = modeOf(cfg)
        return {
          position: i + 1,
          id: cfg.id,
          name: ex.n,
          body_part: ex.bp || null,
          mode,
          sets: cfg.sets || 1,
          reps: mode === 'reps' ? (cfg.reps || 0) : undefined,
          reps_min: mode === 'reps' && cfg.repsMin != null ? cfg.repsMin : undefined,
          reps_max: mode === 'reps' && cfg.repsMax != null ? cfg.repsMax : undefined,
          // Pyramid sets: one rep target per set, in order; 'max' is as many reps as possible.
          pyramid: mode === 'reps' && Array.isArray(cfg.pyramid) && cfg.pyramid.length ? cfg.pyramid : undefined,
          // Each pyramid set's own rest in seconds, 0 meaning the exercise's rest.
          pyramid_rest_sec: mode === 'reps' && Array.isArray(cfg.pyramid) && cfg.pyramid.length && Array.isArray(cfg.pyramidRest) && cfg.pyramidRest.length ? cfg.pyramidRest : undefined,
          // Each pyramid set's own planned weight (#445), 0 meaning it starts from that set last time.
          pyramid_weight: mode === 'reps' && Array.isArray(cfg.pyramid) && cfg.pyramid.length && Array.isArray(cfg.pyramidWeight) && cfg.pyramidWeight.length ? cfg.pyramidWeight : undefined,
          sec: mode === 'time' ? (cfg.sec || 0) : undefined,
          min: mode === 'cardio' ? (cfg.min || 0) : undefined,
          speed: mode === 'cardio' ? (cfg.speed || 0) : undefined,
          weight: cfg.weight != null ? cfg.weight : undefined,
          increment: cfg.inc != null ? cfg.inc : undefined,
          deload_factor: cfg.deloadFactor != null ? cfg.deloadFactor : undefined,
          // The exercise's own rest (issue #10). Absent means it inherits the global rest
          // timer; a superset rests once, taking the longest its members ask for.
          rest_sec: cfg.restSec > 0 ? cfg.restSec : undefined,
          note: cfg.note || undefined,
          policy: policyFor(cfg, r, mode, profileRule(S)),
          policy_override: cfg.prog || null,
          superset_group: cfg.sg || null,
          summary: exLine(cfg, S.unit || 'kg'),
          // Every setting under the name update_routine takes it by.
          ...slotFields(S, cfg, r.ex),
          ...(mode !== 'cardio' ? loadTypeFields(loadTypeOf(S, cfg)) : {}),
        }
      })
    }))
  }
}

/** get_week_plan — what's scheduled each weekday + today, and the coach week when one is running. */
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const getWeekPlan = {
  name: 'get_week_plan',
  description: 'Show the user\'s training plan. `days` is the authoritative answer to "what is planned when": the next seven dates from today with the routines planned for each (a date can hold several — a combined day) and how each was decided: a coach-week session ("coach"), a session the user pinned to that date ("pinned"), a one-off routine override ("override"), a "rest" override ("rest_override"), the weekday plan ("weekday"), nothing ("rest") or nothing left because the session was skipped ("skipped"). `today` is the user\'s own date; `date_warning` means the profile holds no time zone and the date is only the server\'s. `revision` is what the plan tools take as expected_revision. `coach_week` is the current coach week when one is running (a week written by an external planner through the API, never by the app): its sessions are done IN ORDER on whatever days the user trains (no weekday attached), the first one neither done nor skipped is today\'s session, a session can be pinned to a date or skipped (state "skipped": not done, let go this week), and `waiting` means the week starts on `starts_on`. `weekdays` is the user\'s own weekly plan keyed by JS getDay() (Sunday=0 … Saturday=6, the openGym state convention) — in a coach week it holds only the routines the user planned themselves, which ride along beside the coach-week session; its `override_for_today_or_null` is what was set for today alone: a routine id, a list of ids, or "rest".',
  schema: {},
  handler: () => {
    const S = getState()
    if (!S) return noState()
    // The user's own date, where the profile says its time zone: this server's clock may be a day off.
    const { today: isoToday, tz, note } = userToday(S)
    const today = new Date(isoToday + 'T12:00:00')
    const todayWd = today.getDay()
    const routines = S.routines || []
    const nameOf = id => routines.find(x => x.id === id)?.name || null
    // A weekday holds a routine-id list (combine routines); older states hold one id.
    const weekdayIds = d => [].concat(S.week?.[d] || []).filter(id => activeRoutines(S).some(x => x.id === id))
    const todayIds = effectiveRoutineIds(S, isoToday, isoToday)
    const view = queueView(S, isoToday)
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i, 12)
      const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
      const ids = effectiveRoutineIds(S, iso, isoToday)
      return { date: iso, weekday: d.getDay(), weekday_name: DAY_NAMES[d.getDay()], routine_ids: ids, routine_names: ids.map(nameOf), planned_by: daySource(S, iso, isoToday) }
    })
    return {
      today: isoToday,
      time_zone: tz,
      ...note,
      revision: typeof S._rev === 'number' ? S._rev : null,
      today_routine_id: todayIds[0] ?? null,
      today_routine_name: todayIds.length ? nameOf(todayIds[0]) : null,
      today_routine_ids: todayIds,
      today_routine_names: todayIds.map(nameOf),
      coach_week: view ? {
        label: view.label,
        starts_on: view.startsOn,
        waiting: view.waiting,
        complete: view.complete,
        // state: done | next (today's session) | pinned (to `pinned_to`) | skipped | later
        sessions: view.items.map(i => ({ routine_id: i.id, routine_name: i.name, state: i.state, pinned_to: i.on ?? null }))
      } : null,
      days,
      weekdays: [0, 1, 2, 3, 4, 5, 6].map(d => {
        const ids = weekdayIds(d)
        // Surface today's override only (not the whole dayPlan dict — usually empty, but might
        // have grown from repeated "move this day" actions).
        // A routine id, a list of them (the whole day as written) or 'rest'.
        const overrideForToday = d === todayWd ? (S.dayPlan?.[isoToday] ?? null) : null
        return {
          weekday: d,
          weekday_name: DAY_NAMES[d],
          routine_ids: ids,
          routine_names: ids.map(nameOf),
          routine_id: ids[0] ?? null,
          routine_name: ids.length ? nameOf(ids[0]) : null,
          routine_emoji: ids.length ? (routines.find(x => x.id === ids[0])?.emoji || null) : null,
          override_for_today_or_null: overrideForToday
        }
      })
    }
  }
}

/** list_workouts — newest-first summary of recent sessions. */
export const listWorkouts = {
  name: 'list_workouts',
  description: [
    'List recent finished workouts, newest first. Each item summarises the date, exercise count, sets done / planned, total volume (in the user\'s unit), duration and whether PRs were set. Use this before drilling into a specific date with get_workout.',
    'With `include` it also answers "what did I not finish" and "what did I miss", next to the same list.',
    '"unfinished" adds `unfinished`: saved workouts with working sets never ticked and which exercises those are in, and `in_progress`: the workout going on now, if any, with how sure that is (`state` as in get_active_session: "stale" and "unknown" do not mean there is none).',
    '"skipped" adds `skipped`: the sessions of the coach week or loop the user let go, and `missed_days`: past days that had a plan and no workout, in the range asked for or the last 28 days. Those are measured against the plan as it is now, so for days before the plan was changed say "by the current plan".',
    'Example: { "from": "2026-03-01", "include": ["unfinished", "skipped"] }. Weights are in `unit`. Reads only.',
  ].join(' '),
  schema: {
    from: isoDate().optional().describe('Inclusive start date YYYY-MM-DD. Defaults to no lower bound (list most recent).'),
    to: isoDate().optional().describe('Inclusive end date YYYY-MM-DD. Defaults to today.'),
    limit: z.number().int().min(1).max(200).optional().describe('Max items to return. Defaults to 25.'),
    include: z.array(z.enum(['unfinished', 'skipped'])).max(2).optional().describe('Also list what was not finished, or not done at all. Omit for the finished workouts alone.')
  },
  handler: ({ from, to, limit, include }, ctx) => {
    const S = getState()
    if (!S) return noState()
    const lim = Math.min(Math.max(limit || 25, 1), 200)
    // `to` is documented as defaulting to today, and had no default at all. A row dated in the
    // future — another device with a wrong clock — was listed first as the most recent session.
    const hi = to || todayIso(S)
    const all = (S.workouts || []).slice().sort((a, b) => (b.d || '').localeCompare(a.d || ''))
    const matching = all.filter(w => {
      if (from && w.d < from) return false
      if (w.d > hi) return false
      return true
    })
    const filtered = matching.slice(0, lim)
    const answer = {
      unit: S.unit || 'kg',
      revision: typeof S._rev === 'number' ? S._rev : null,
      // total_count is all-time and predates the filter — kept as it is, since callers read it
      // that way. matching_count is how many are in the from/to range, and truncated says the
      // limit cut the list: without them "how many sessions did I do in March" was unanswerable,
      // because 25 rows and a total of 340 say nothing about the 40 in March.
      total_count: all.length,
      matching_count: matching.length,
      returned_count: filtered.length,
      truncated: filtered.length < matching.length,
      // The volume of an own exercise depends on what it is, so it is counted with them indexed.
      workouts: withCustomsIndexed(S, () => filtered.map(w => ({
        // The only thing that identifies a session uniquely. Two workouts on one day is
        // ordinary — a lifting session and an evening run — and without an id here the second
        // one cannot be asked about at all. One from before workouts had ids goes by its day and
        // start, as the sync names it.
        id: syncKeyOf(w),
        date: w.d,
        routine_id: w.routineId || null,
        routine_name: w.name || null,
        exercise_count: (w.entries || []).length,
        sets_done: setsDone(w),
        sets_planned: setUnitsTotal(w.entries),
        sets_ratio: ratio(setsDone(w), setUnitsTotal(w.entries)),
        volume: workoutVolume(w),
        duration_ms: w.end && w.start ? (w.end - w.start) : null,
        duration: w.end && w.start ? friendlyDuration(w.end - w.start) : null,
        prs: (w.prs || []).length,
        bodyweight_at_workout: w.bw || null,
        // The gym (equipment profile) it was done at, since 1.4.4; null before, or with no gyms.
        gym: gymOf(w)
      })))
    }
    if (include?.includes('skipped')) Object.assign(answer, skippedView(S, from, hi))
    if (!include?.includes('unfinished')) return answer
    Object.assign(answer, unfinishedView(S, matching, lim))
    return inProgress(ctx).then(in_progress => ({ ...answer, in_progress }))
  }
}

// A working set saved without a tick, or with only one of its sides done.
const isLeft = s => !isWarmupRow(s) && !(isSideSet(s) ? s.sides.L?.done === true && s.sides.R?.done === true : hasCompletedWork(s))
function unfinishedView(S, workouts, limit) {
  const all = workouts.map(w => ({ w, left: withIds(w).entries.map(e => ({ e, n: (e.sets || []).filter(isLeft).length })).filter(x => x.n) })).filter(x => x.left.length)
  return {
    unfinished_count: all.length,
    unfinished: all.slice(0, limit).map(({ w, left }) => ({
      id: syncKeyOf(w), date: w.d, routine_name: w.name || null, sets_done: setsDone(w), sets_planned: setUnitsTotal(w.entries),
      exercises: left.map(({ e, n }) => ({ eid: e.eid, id: e.id, name: exerciseOf(e.id, S).n, sets_left: n, not_started: !(e.sets || []).some(hasCompletedWork) })),
    })),
  }
}

// The workout on the phone. It is behind a right of its own and behind the api, so without either
// the finished ones are still answered, and this says why it cannot.
async function inProgress(ctx) {
  const missing = missingOf([['session', 'view']], currentProfile()?.scopes)
  if (missing.length) return { state: 'not_allowed', ...scopeAnswer(scopeError(missing)) }
  try {
    const { getActiveSession } = await import('./session-tools.js')
    const l = await getActiveSession.handler({}, ctx)
    const sets = (l.workout?.exercises || []).flatMap(e => e.sets.filter(s => s.type !== 'warmup'))
    return {
      state: l.state, session_revision: l.session_revision, ...(l.as_of ? { as_of: l.as_of } : {}), ...(l.message ? { message: l.message } : {}),
      ...(l.workout ? { name: l.workout.name, date: l.workout.date, started_at: l.workout.started_at, sets_done: sets.filter(s => s.done).length, sets_left: sets.filter(s => !s.done).length } : {}),
    }
  } catch (e) {
    return { state: 'unknown', message: `The workout in progress could not be read here, so there may be one: ${e.message}` }
  }
}

const daysBefore = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() - n); return localIso(d) }
// What was let go: skipped sessions of the coach week, and past days with a plan and nothing logged.
function skippedView(S, from, to) {
  const answer = { skipped: null, missed_days: null }
  // The plan is a right of its own: without it nothing here can be told, which is not "nothing".
  const missing = missingOf([['plans', 'view']], currentProfile()?.scopes)
  if (missing.length) return { ...answer, skipped_not_allowed: scopeAnswer(scopeError(missing)) }
  const today = todayIso(S), nameOf = id => (S.routines || []).find(r => r.id === id)?.name || null
  const q = queueOf(S)
  answer.skipped = queueSkipped(S, today).map(id => {
    const at = Math.max(...q.skipped.filter(x => x?.id === id).map(x => Number(x.at) || 0))
    return { routine_id: id, routine_name: nameOf(id), week: q.label || null, skipped_on: at > 0 ? localIso(new Date(at)) : null }
  })
  const done = new Set((S.workouts || []).map(w => w.d))
  // Before the first workout there was no log to miss from, and a year is as far as this looks.
  const first = [...done].sort()[0]
  const start = [from || daysBefore(today, 28), first || today, daysBefore(today, 366)].sort().at(-1)
  const missed = []
  for (let iso = daysBefore(today, 1); iso >= start; iso = daysBefore(iso, 1)) {
    if (iso > to || done.has(iso)) continue
    // The sessions of a coach week have no weekday: pointers to them on the week are not a day's plan.
    const ids = effectiveRoutineIds(S, iso, today).filter(id => !(q && iso >= q.startsOn && q.ids.includes(id)))
    if (ids.length) missed.push({ date: iso, weekday_name: DAY_NAMES[new Date(iso + 'T12:00:00').getDay()], routine_ids: ids, routine_names: ids.map(nameOf), ...(excusedOn(S, iso) ? { has_day_note: true } : {}) })
  }
  return { ...answer, missed_days: missed, missed_days_from: start }
}

// Where a workout was done: the name of the gym (equipment profile) the app recorded (#808).
const gymOf = w => (w && w.gym && typeof w.gym === 'object' && String(w.gym.name || '').trim()) || null

/** One finished workout as get_workout reads it, with the ids update_workout names its parts by:
 *  `eid` for an exercise in it, `sid` for a set. A workout from before the app stored them gets
 *  the ids its first edit will store (lib/session-ids.js), the same every time it is read. */
export function workoutView(stored, S) {
  const w = withIds(stored)
  return withCustomsIndexed(S, () => ({
    id: syncKeyOf(w),
    date: w.d,
    start: w.start ? hhmm(w.start, userToday(S).tz) : null,
    routine_id: w.routineId || null,
    routine_name: w.name || null,
    unit: S.unit || 'kg',
    bodyweight_at_workout: w.bw || null,
    gym: gymOf(w),
    ...(w.note ? { note: w.note } : {}),
    volume: workoutVolume(w),
    sets_done: setsDone(w),
    sets_planned: setUnitsTotal(w.entries),
    duration: w.end && w.start ? friendlyDuration(w.end - w.start) : null,
    prs: (w.prs || []).map(id => {
      const ex = exerciseOf(id, S)
      return ex.missing ? id : ex.n
    }),
    entries: (w.entries || []).map(e => entryView(e, S)),
    // The number of sets filmed that day (form videos), nothing about the videos themselves.
    ...(setVideoCount(w) ? { form_videos: setVideoCount(w) } : {}),
    // What update_workout and delete_workout take as expected_revision.
    revision: typeof S._rev === 'number' ? S._rev : null,
  }))
}

// Workouts from before ids with the same day and start: no id tells them apart, so all are shown.
const twinsAnswer = (hits, S) => ({
  ambiguous: true,
  message: `${hits.length} workouts from before workouts had ids share this day and start, so one workout_id names them all. Here they are; they cannot be corrected or deleted from here.`,
  workouts: hits.map(w => workoutView(w, S)),
})

/** get_workout — full entry/set breakdown for one date. */
export const getWorkout = {
  name: 'get_workout',
  description: 'Get the full breakdown of one workout: every exercise with its `eid`, its mode (reps/time/distance/cardio) and target, every set with its `sid` and a label (e.g. "5 @ 60 kg", "1:30 · 20 kg") and, on a hold done side after side, its `side`, `load_type`: what its weights counted when logged (total, per_side with `base_weight` for the empty bar or machine, per_hand, bodyweight_plus, assisted, unknown), the `revision` a correction can be held to, and form_videos: how many sets the user filmed (a count only; the videos are never shared). Identify it by workout_id (from list_workouts) or by date. Use list_workouts first if you don\'t know either. To correct what it shows, pass the eid and sid to update_workout.',
  schema: {
    date: isoDate().optional().describe('The workout date as YYYY-MM-DD. If two sessions share that date, the answer lists them instead and asks for a workout_id.'),
    workout_id: z.string().min(1).optional().describe('The id from list_workouts. Preferred: it names one session even on a day with two.')
  },
  handler: ({ date, workout_id }) => {
    const S = getState()
    if (!S) return noState()
    const workouts = S.workouts || []
    let w
    if (workout_id) {
      const hits = workoutsNamed(workouts, workout_id)
      if (hits.length > 1) return twinsAnswer(hits, S)
      w = hits[0]
      if (!w) { const e = new Error(`no workout with id ${workout_id}`); e.code = 'ENOENT'; throw e }
    } else if (date) {
      const sameDay = workouts.filter(x => x.d === date)
      if (!sameDay.length) { const e = new Error(`no workout on ${date}`); e.code = 'ENOENT'; throw e }
      // Answering with the first of two is how a question about the evening run gets the
      // morning's lifting numbers, stated with total confidence. Say there are two instead.
      if (sameDay.length > 1) {
        // One id for all of them would only lead back here.
        if (new Set(sameDay.map(syncKeyOf)).size === 1) return twinsAnswer(sameDay, S)
        return {
          ambiguous: true,
          date,
          message: `${sameDay.length} workouts were logged on ${date} — call get_workout again with one of these workout_id values.`,
          workouts: withCustomsIndexed(S, () => sameDay.map(x => ({
            id: syncKeyOf(x),
            routine_name: x.name || null,
            sets_done: setsDone(x),
            volume: workoutVolume(x),
            duration: x.end && x.start ? friendlyDuration(x.end - x.start) : null
          })))
        }
      }
      w = sameDay[0]
    } else {
      const e = new Error('get_workout needs either workout_id or date'); e.code = 'EINVAL'; throw e
    }
    return workoutView(w, S)
  }
}

/** get_bodyweight — recent weigh-ins with the goal line. */
export const getBodyweight = {
  name: 'get_bodyweight',
  description: 'Get the body-weight log: one entry per day, chronological, with the day\'s weight, current goal, deltas vs goal (signed positive = above goal), and a latest summary. A day can hold several weigh-ins: each entry lists them under `readings` with their local time (HH:MM, null when unknown), and the day\'s `weight` is the one the profile\'s daily-value setting picks (`daily_value`: first = morning, avg = average of the day, last). `revision` is what log_bodyweight and delete_bodyweight take as expected_revision. Useful for "am I trending toward my weight goal?" questions.',
  schema: {
    from: isoDate().optional().describe('Inclusive start date YYYY-MM-DD.'),
    to: isoDate().optional().describe('Inclusive end date YYYY-MM-DD. Defaults to today.')
  },
  handler: ({ from, to }) => {
    const S = getState()
    if (!S) return noState()
    const goal = S.targetW || null, { zone } = userToday(S)
    // Same documented default as list_workouts: a future-dated weigh-in is not "latest".
    const hi = to || todayIso(S)
    const bw = (S.bodyweight || []).filter(b => {
      if (from && b.d < from) return false
      if (b.d > hi) return false
      return true
    }).sort((a, b) => (a.d || '').localeCompare(b.d || ''))
    const latest = bw.length ? bw[bw.length - 1] : null
    return {
      unit: S.unit || 'kg',
      goal,
      daily_value: dailyModeOf(S),
      count: bw.length,
      latest: latest ? { date: latest.d, weight: latest.w, delta_vs_goal: goal != null ? Math.round((latest.w - goal) * 10) / 10 : null } : null,
      entries: bw.map(b => ({
        date: b.d,
        weight: b.w,
        delta_vs_goal: goal != null ? Math.round((b.w - goal) * 10) / 10 : null,
        // On the user's clock: a weigh-in from before they had a time takes it from when it was typed.
        readings: weighInsOf(b, zone).map(({ id, ...r }) => r)
      })),
      revision: typeof S._rev === 'number' ? S._rev : null
    }
  }
}

/** estimate_1rm — best-ever 1RM for one exercise or a PR table across all reps-mode exercises. */
export const estimate1rm = {
  name: 'estimate_1rm',
  description: `Estimate one-rep max using Epley, Brzycki or Lombardi formulas. If an exercise_id is given, returns the all-time best estimate for that exercise with the source set (weight × reps + date) and the trend across history. If no exercise_id is given, returns a PR table across all reps-mode exercises (sorted highest first). Refuses to guess above ${REP_CAP} reps — above that, formulas diverge past 10% and "work capacity" is read instead of "maximal strength".`,
  schema: {
    // .min(1): an empty string is falsy, so it used to fall through to "no exercise_id given" and
    // answer a question about one exercise with the whole PR table.
    exercise_id: z.string().min(1).optional().describe('An exercise id from list_routines or get_workout entries. If omitted, returns a full PR table.'),
    formula: z.enum(['epley', 'brzycki', 'lombardi']).optional().describe(`Formula to use. Defaults to ${DEFAULT_FORMULA}.`)
  },
  handler: ({ exercise_id, formula }) => {
    const S = getState()
    if (!S) return noState()
    const f = formula || DEFAULT_FORMULA
    if (exercise_id) {
      const ex = exerciseOf(exercise_id, S)
      const best = best1RM(S, exercise_id, f)
      const series = e1rmSeries(S, exercise_id, f)
      // A null best has two very different causes: never trained, or trained only above the
      // rep cap. Without saying which, an exercise logged for years at 15 reps reads as "no
      // records for calf raise" — a confident statement about the opposite of the truth.
      const trainedAtAll = (S.workouts || []).some(w =>
        (w.entries || []).some(e => e.id === exercise_id && (e.sets || []).some(s => s.done)))
      // exOr's miss is a placeholder named "Unknown exercise", not null. A typo'd or made-up id
      // therefore came back as "No completed sets logged for this exercise" — a statement about
      // the athlete's training, when the truth is that no such exercise exists. A deleted custom
      // is unknown to the catalogue too, but it has logged sets, so it keeps the real answer.
      const unknown = !!ex.missing && !trainedAtAll
      // w/r (not weight/reps) matches pr_table and entry-view — every set in the API surface uses the same couple.
      return {
        exercise: { id: exercise_id, name: ex.n, body_part: ex.bp || null, ...(unknown ? { unknown: true } : {}) },
        formula: f,
        formula_note: `Estimates use the ${f} formula. Cap at ${REP_CAP} reps applies; r=1 is treated as the measurement, not an estimate.`,
        ...meantOf(S, exercise_id, best),
        best: best ? { est: best.est, w: best.w, r: best.r, date: best.d } : null,
        no_estimate_reason: best ? null
          : trainedAtAll
            ? `This exercise has logged sets, but none of them qualify: every set was above the ${REP_CAP}-rep cap, or carried no weight. That is not the same as never having trained it.`
            : unknown
              ? `No exercise with id ${JSON.stringify(exercise_id)} exists — not in the catalogue, not among this profile's custom exercises, and nothing is logged against it. Check the id against list_routines or a get_workout entry.`
              : 'No completed sets logged for this exercise.',
        trend: series.map(p => ({ date: p.d, est: p.y, w: p.w, r: p.r, ...(p.unsaid ? { load_type: 'unknown' } : {}) }))
      }
    }
    return {
      formula: f,
      formula_note: `Estimates use the ${f} formula. Cap at ${REP_CAP} reps applies; r=1 is treated as the measurement, not an estimate.`,
      pr_table: prTable(S, f)
    }
  }
}

/** muscle_balance — training distribution per muscle over a period (week/month/all). */
export const muscleBalance = {
  name: 'muscle_balance',
  description: 'Show which muscles the user has trained in a period, ranked by "effective sets" (volume in kg is intentionally not used — 100 kg leg press vs 12 kg lateral raise say nothing about which muscle worked harder). Reports worked muscles with a 0-4 relative level (1 = some work, 4 = most worked) and the muscles trained zero times in that period — useful for "what am I neglecting?" questions.',
  schema: {
    period: z.enum(['week', 'month', 'all']).describe('window: last 7 days, last 30 days, or all-time')
  },
  handler: ({ period }) => {
    const S = getState()
    if (!S) return noState()
    // Whole days of the user, counting today: a week is the 7 dates ending today, a month the 30.
    // Dates are compared, as in list_workouts, and not moments: this server's clock and zone say
    // nothing about which day a workout was on, and one without a clock has only its date.
    const { today, note } = userToday(S)
    const daysBack = n => { const d = new Date(today + 'T12:00:00'); d.setDate(d.getDate() - n); return localIso(d) }
    const cutoff = period === 'week' ? daysBack(6) : period === 'month' ? daysBack(29) : null
    const workouts = (S.workouts || []).filter(w => cutoff === null || w.d >= cutoff)
    // loadOf() resolves each entry through EXIDX, which holds the catalogue only, so a
    // custom exercise's sets score zero here. Attaching the custom itself lets loadOf's own
    // `historical` branch resolve it. Only a *found* custom: exOr's miss placeholder carries
    // no muscle metadata and no muscleSnapshot, so attaching that would displace the entry
    // and silently zero a *deleted* custom, whose snapshot loadOf reads off the entry
    // (muscles.js:245 → metadataOf, snapshot written at sheets.jsx:421-426).
    const load = loadOfWorkouts(workouts.map(w => ({
      ...w,
      entries: (w.entries || []).map(e => {
        const c = e.exercise ? null : customOf(e.id, S)
        return c ? { ...e, exercise: c } : e
      })
    })))
    const { worked, missed } = rankOf(load)
    const levels = levelsOf(load)
    return {
      period,
      cutoff_iso: cutoff,
      ...(cutoff ? note : {}),
      workouts_in_period: workouts.length,
      worked: worked.map(slug => ({ slug, name: muscleName(slug), level: levels[slug], effective_sets: Math.round((load[slug] || 0) * 10) / 10 })),
      neglected: missed.map(slug => ({ slug, name: muscleName(slug) })),
      muscle_order_head_to_toe: muscleOrder()
    }
  }
}

/* ---------- preview_session ---------- */

// Where a number on the session screen actually came from. A routine's own weight is the LAST
// fallback, not the first: buildSets() takes the weight of this routine's last session of the
// exercise (any routine's, when this one never trained it), then the confirmed working weight,
// and applyPrescription() then overwrites it with whatever the progression policy decided. The
// reps are the routine's own unless the profile starts planned sessions from the last session
// (startFrom 'last'), or a policy that moves reps moved them. Reporting the winner is the whole
// point of this tool — "the plan says 60" is not an answer to "what will the app show me".
function sourceOf(S, cfg, plan, field, routine) {
  // Progression off (or a deload routine): the session is built from the routine's own target,
  // exactly as session-start.js does with useTarget — history and the confirmed weight are ignored.
  // Except progression off under "start from your last session" (#217): there both the weight and
  // the reps are last time's, when there is a last time. A deload routine keeps its own numbers.
  if (!plan) return 'routine_plan'
  // A running programme's %1RM set the weight (lib/programmes.js); its reps are the routine's.
  if (plan.kind === 'programme') {
    if (field === 'weight' && plan.prog?.pct != null && plan.weight != null) return 'programme'
    if (field === 'reps') return 'routine_plan'
  }
  if (plan.kind === 'off') {
    const fromLast = startsFromLast(S) && routine?.excludeFromProgression !== true
    return fromLast && lastEntryFor(S, cfg.id, routine && routine.id) ? 'last_session' : 'routine_plan'
  }
  const decided = plan.kind !== 'first' && plan[field] != null
  // A policy that settles on the routine's own reps or hold — a restart after the plan was
  // edited, a bodyweight hold at the plan's count — is the plan speaking, not an override.
  if (decided) return field !== 'weight' && plan[field] === cfg[field] ? 'routine_plan' : 'progression'
  const last = lastEntryFor(S, cfg.id, routine && routine.id)
  if (field === 'reps') return startsFromLast(S) && last ? 'last_session' : 'routine_plan'
  if (last) return 'last_session'
  const conf = (S.exWeights || {})[cfg.id]
  return conf && conf.w > 0 ? 'confirmed_weight' : 'routine_plan'
}

const SOURCE_TEXT = {
  programme: 'the running programme\'s %1RM target for this week, from the best estimated 1RM',
  progression: 'the progression policy overrode the routine',
  confirmed_weight: 'your confirmed working weight for this exercise',
  last_session: 'carried over from the last time this routine had this exercise (or any routine, if this one never has)',
  routine_plan: "the routine's own target"
}

/** preview_session — what starting this routine will actually put on screen. */
export const previewSession = {
  name: 'preview_session',
  description:
    'Preview the session a routine will actually open with — the numbers the user will see after the progression policy and their training history have overridden the routine\'s own targets. This is NOT the same as get_routine: a routine storing "squat 3x8 @ 60kg" can open at 75kg because the policy progressed or deloaded from that routine\'s last logged session. The reps are the routine\'s own unless a policy that moves reps moved them, or the profile starts planned sessions from the last session (starts_from). Always call this (not get_routine) before telling someone what weight they are about to lift, or before judging whether an edit to a routine had any effect. Returns, per exercise, the planned target, `load_type` (what the weight counts: total, per_side with `base_weight`, per_hand, bodyweight_plus, assisted, unknown), the policy\'s decision and its stated reason, the opening set rows, and where each number came from. After 14 days or more without an exercise it opens lighter: `after_break` says how many days, what it was and what is suggested (both in its `unit`), and `warning` says it where the numbers stay (the plan sets them, or `usual_gap`: the user trains it that rarely anyway); tell the user why. Defaults to what is planned today. A day can hold several routines: `exercises` is then the whole session in the order the app opens it, each with its routine_id, and `routines` lists them; routine_id, routine_name and policy at the top are the first one\'s. `wellbeing_notes` are the user\'s open notes on pain and how they feel: bring them up; null means this connection may not see them.',
  schema: {
    routine_id: z.string().min(1).optional().describe('Routine to preview. Defaults to every routine planned for `date`.'),
    date: isoDate().optional().describe('Date the session would be started on, YYYY-MM-DD. Affects which routine is scheduled and any one-off day override. Defaults to today.')
  },
  handler: ({ routine_id, date }) => {
    const S = getState()
    if (!S) return noState()
    const { today, note } = userToday(S)
    const iso = date || today

    let routines
    if (routine_id) {
      const r = (S.routines || []).find(x => x.id === routine_id)
      routines = [r]
      if (!r) { const e = new Error(`no routine with id ${JSON.stringify(routine_id)}`); e.code = 'ENOENT'; throw e }
    } else {
      routines = effectiveRoutines(S, iso, today)
      if (!routines.length) {
        const planned_by = daySource(S, iso, today)
        return {
          date: iso, ...note, routine_id: null, routine_name: null, routines: [], rest_day: true, planned_by, ...openNotes(S),
          note: planned_by === 'skipped' ? 'the session of this date was skipped, nothing else is scheduled' : 'no routine is scheduled for this date (rest day)',
          exercises: [],
        }
      }
    }
    const r = routines[0]

    const unit = S.unit || 'kg'
    // The same builder the app starts a session with (sheets.jsx beginWorkout → session-start.js):
    // prescription, step, progression-off targets, deload routines and warm-up ramps all come from
    // there, so the preview cannot drift from what the screen shows.
    // Several routines are one session, one after the other (session-merge.js).
    const past = historyOn(S, iso)
    const slots = withCustomsIndexed(S, () => routines.flatMap(from => {
      // As on the date asked about: a break, a deload week and a programme's week are counted to it.
      const built = buildSessionEntries({ ...past, active: { d: iso } }, from)
      return (from.ex || []).map((cfg, i) => ({ cfg, from, plan: built[i].plan, rows: built[i].sets, load: loadTypeOf(S, cfg) }))
    }))
    const exercises = slots.map(({ cfg, from, plan, rows, load }, i) => {
      const ex = exerciseOf(cfg.id, S)
      const mode = modeOf({ ...cfg, id: cfg.id })
      const work = rows.filter(s => !isWarmupRow(s))
      const openW = work.length ? (work[0].w || 0) : 0
      const openR = work.length ? (work[0].r || 0) : 0
      const openSec = work.length ? (work[0].sec || 0) : 0
      const openMin = work.length ? (work[0].min || 0) : 0
      const openM = work.length ? (work[0].m || 0) : 0, planM = mode === 'distance' ? slotFields(S, cfg).metres : 0
      const changed = [
        ...((mode === 'reps' || mode === 'distance') && cfg.weight != null && openW !== cfg.weight ? ['weight'] : []),
        ...(mode === 'reps' && (cfg.reps || 0) > 0 && openR !== cfg.reps ? ['reps'] : []),
        ...(mode === 'time' && (cfg.sec || 0) > 0 && openSec !== cfg.sec ? ['sec'] : []),
        ...(mode === 'cardio' && (cfg.min || 0) > 0 && openMin !== cfg.min ? ['min'] : []),
        ...(planM > 0 && openM !== planM ? ['metres'] : []),
      ]
      const wSrc = sourceOf(past, cfg, plan, 'weight', from)
      const rSrc = sourceOf(past, cfg, plan, 'reps', from)
      return {
        position: i + 1,
        routine_id: from.id,
        id: cfg.id,
        name: ex.n,
        mode,
        policy: plan.policy,
        policy_name: policyName(plan.policy),
        ...(mode !== 'cardio' ? loadTypeFields(load) : {}),
        planned: {
          sets: cfg.sets || 1,
          reps: mode === 'reps' ? (cfg.reps || 0) : undefined,
          sec: mode === 'time' ? (cfg.sec || 0) : undefined,
          min: mode === 'cardio' ? (cfg.min || 0) : undefined,
          metres: planM || undefined,
          weight: cfg.weight != null ? cfg.weight : undefined,
          summary: exLine(cfg, unit)
        },
        prescription: {
          kind: plan.kind,
          weight: plan.weight != null ? plan.weight : undefined,
          reps: plan.reps != null ? plan.reps : undefined,
          sets: plan.sets != null ? plan.sets : undefined,
          // Triple progression aims each set on its own ("12, 12, 12, 9"); `reps` is the first set's.
          row_reps: Array.isArray(plan.rowReps) ? plan.rowReps : undefined,
          sec: plan.sec != null ? plan.sec : undefined,
          why: plan.why ? fmt(plan.why[0], plan.why.slice(1)) : null,
          // Back after 14 days or more without this exercise (lib/layoff.js). applied: the numbers here
          // are the lowered ones; otherwise they stayed as planned and `warning` has the suggestion.
          // usual_gap: the last sessions were as far apart. A target for every set: was and suggested are lists.
          after_break: plan.layoff ? { days: plan.layoff.days, percent: plan.layoff.pct, ...(plan.layoff.rhythm ? { usual_gap: true } : {}), was: plan.layoff.was, suggested: plan.layoff.now, of: plan.layoff.of, unit: { sec: 'sec', reps: 'reps' }[plan.layoff.of] || plan.layoff.unit, applied: plan.layoff.applied === true } : undefined,
          warning: plan.warn ? fmt(plan.warn[0], plan.warn.slice(1)) : undefined,
          // This week's target of a running programme, when it speaks to this exercise.
          programme: plan.prog ? { week: plan.prog.week, weeks: plan.prog.weeks, pct_1rm: plan.prog.pct, target_rpe: plan.prog.rpe, deload: plan.prog.deload === true } : undefined
        },
        opening_sets: rows.map(s => ({
          phase: isWarmupRow(s) ? 'warmup' : 'work',
          type: s.type || 'straight',
          ...(isFailureSet(s) ? { failure: true } : {}),
          label: setLabel(cfg.id, { ...s, done: undefined }, { ...cfg, id: cfg.id }),
          w: Number(s.w) || 0,
          r: Number(s.r) || 0,
          sec: Number(s.sec) || 0,
          min: Number(s.min) || 0,
          speed: Number(s.speed) || 0,
          ...(s.m != null ? { metres: Number(s.m) || 0 } : {}),
        })),
        weight_source: wSrc,
        weight_source_text: SOURCE_TEXT[wSrc],
        reps_source: mode === 'reps' ? rSrc : undefined,
        reps_source_text: mode === 'reps' ? SOURCE_TEXT[rSrc] : undefined,
        // The headline: did editing the routine change anything the user will see? Tracked per
        // dimension — a bodyweight exercise whose weight is 0 either way still counts when the
        // rep target moved, and saying which one moved saves the caller diffing it themselves.
        changed,
        differs_from_plan: changed.length > 0
      }
    })

    const differing = exercises.filter(e => e.differs_from_plan)
    return {
      date: iso,
      ...(routine_id && date ? {} : note),
      ...(routine_id ? {} : { planned_by: daySource(S, iso, today) }),
      routine_id: r.id,
      routine_name: r.name,
      session_name: deriveSessionName(routines.map(x => x.name)),
      routines: routines.map(x => ({ routine_id: x.id, routine_name: x.name, policy: policyFor(null, x, 'reps', profileRule(S)), exercise_count: (x.ex || []).length })),
      unit,
      // The profile's "Planned sessions start from" setting: 'plan' opens at the routine's own
      // reps, 'last_session' carries them over from the last time.
      starts_from: startsFromLast(S) ? 'last_session' : 'plan',
      policy: policyFor(null, r, 'reps', profileRule(S)),
      policy_name: policyName(policyFor(null, r, 'reps', profileRule(S))),
      ...openNotes(S),
      exercises,
      // Surfaced separately so a coach reading this cannot miss it: these are the exercises
      // where what the routine stores and what the athlete will see are two different numbers.
      overridden_count: differing.length,
      overridden: differing.map(e => ({
        routine_id: e.routine_id,
        name: e.name,
        planned_weight: e.planned.weight,
        opening_weight: e.opening_sets.filter(s => s.phase === 'work')[0]?.w ?? null,
        planned_reps: e.planned.reps,
        opening_reps: e.opening_sets.filter(s => s.phase === 'work')[0]?.r ?? null,
        planned_sec: e.planned.sec,
        opening_sec: e.opening_sets.filter(s => s.phase === 'work')[0]?.sec ?? null,
        planned_min: e.planned.min,
        opening_min: e.opening_sets.filter(s => s.phase === 'work')[0]?.min ?? null,
        changed: e.changed,
        reason: e.prescription.why || e.weight_source_text
      }))
    }
  }
}

/* ---------- registration list ---------- */

/* ---------- get_programme ---------- */

/** get_programme — the programmes saved, and where the running one stands (#159). */
export const getProgramme = {
  name: 'get_programme',
  description: 'Show the user\'s programmes: routines run as a block of 1 to 16 calendar weeks, each week with optional targets (a %1RM per exercise, an RPE per exercise or for the whole week, a deload week). `running` is the one in progress, or null: its current week (1-based) of how many, whether it is paused or done, and this week\'s targets. While one runs, its schedule IS the user\'s weekday plan or rotation (get_week_plan shows it), and preview_session already opens sessions at its targets. `programmes` lists every saved one with its schedule and weeks. Targets are keyed by exercise id, or by "routineId:exerciseId" for one routine only.',
  schema: {},
  handler: () => {
    const S = getState()
    if (!S) return noState()
    const nameOf = id => (S.routines || []).find(r => r.id === id)?.name || null
    const weekOut = w => ({
      deload: w.deload === true,
      rpe: w.rpe ?? null,
      targets: Object.entries(w.t || {}).map(([key, v]) => {
        const i = key.indexOf(':')
        const exId = i < 0 ? key : key.slice(i + 1)
        return { exercise_id: exId, exercise_name: exerciseOf(exId, S).n, routine_id: i < 0 ? null : key.slice(0, i), pct_1rm: v.pct ?? null, rpe: v.rpe ?? null }
      }),
    })
    const st = programmeStatus(S, todayIso(S))
    return {
      today: todayIso(S),
      running: st ? {
        id: st.programme.id, name: st.programme.name, week: st.week, weeks: st.weeks,
        paused: st.paused, done: st.done, round: st.cycle, started_on: st.run.startedOn,
        extra_pct_1rm: Number(st.run.bump) || 0,
        this_week: st.current ? weekOut(st.current) : null,
      } : null,
      programmes: programmesOf(S).map(p => ({
        id: p.id, name: p.name, weeks: p.weeks.length,
        schedule: p.sequence
          ? { kind: 'rotation', sequence: p.sequence.map(id => (id === 'rest' ? 'rest' : nameOf(id))) }
          : { kind: 'weekdays', days: Object.fromEntries(Object.entries(p.days || {}).map(([d, ids]) => [DAY_NAMES[d], ids.map(nameOf).filter(Boolean)])) },
        routine_ids: programmeRoutineIds(S, p),
        week_targets: p.weeks.map(weekOut),
      })),
    }
  }
}

/* ---------- search_exercises ---------- */

const BODY_PARTS = ['back', 'cardio', 'chest', 'lower arms', 'lower legs', 'neck', 'shoulders', 'upper arms', 'upper legs', 'waist']
// `equipment` as the results spell it, or as the user says it in Russian ("гантели").
const equipmentTest = said => {
  const eq = String(said || '').toLowerCase().trim()
  if (!eq) return null
  const words = [eq, ...russianWords(eq.replaceAll('ё', 'е').replaceAll('й', 'и')).always]
  return ex => words.some(w => String(ex.eq || '').toLowerCase().includes(w))
}

/** search_exercises — the exercise library (thousands built in, plus the user's own), with ids. */
export const searchExercises = {
  name: 'search_exercises',
  description: [
    'Search openGym\'s exercise library (the built-in catalogue plus the user\'s own exercises) by name, muscle or equipment, in English or Russian, e.g. "romanian deadlift", "rear delt dumbbell", "жим гантелей лёжа", "тяга верхнего блока". Part of the words, gym slang, typos and the names the user gave an exercise are understood.',
    'Use it before create_routine, update_routine or log_workout whenever a name could mean several exercises (there are many curls and presses): pass the id you picked as `exercise`, and the save cannot land on the wrong one.',
    '`exercises` are the matches, best first; among equally good ones those the user has done lead (`last_done`), then favourites (`favourite`), so prefer them. `exact` lists the ids of the matches again: when it is empty nothing matched every word, and `similar` holds the nearest, each with `missing_words` (what it lacks) or `read_as` (a typo and the word it was taken for). Offer those to the user as options, never as the exercise they named.',
    'Each has id, name, name_ru for a Russian question or profile, shown_name when the user named it, body part, target muscle, equipment and category.',
    'Filter with body_part, equipment (as the results spell it: "barbell", "dumbbell", "body weight", "cable", "leverage machine", "band"...), category or favourites to build a plan from what the user owns and likes. Example: { "query": "reverse grip pulldown", "limit": 5 }. Reads only.',
  ].join(' '),
  schema: {
    query: z.string().max(80).optional().describe('Words to look for. Omit to list by the filters alone.'),
    body_part: z.enum(BODY_PARTS).optional(),
    equipment: z.string().max(40).optional(),
    category: z.enum(CATEGORIES).optional(),
    favourites: z.boolean().optional().describe('true: only the exercises the user starred.'),
    limit: z.number().int().min(1).max(50).optional().describe('How many to return, 15 by default.'),
  },
  handler: p => {
    const S = getState() || {}
    const onKit = equipmentTest(p.equipment), query = String(p.query || '').trim(), limit = p.limit || 15
    const list = allExercises(S).filter(ex => ex && ex.id && ex.n
      && (!p.body_part || ex.bp === p.body_part) && (!onKit || onKit(ex))
      && (!p.category || (ex.cat || 'strength') === p.category) && (!p.favourites || isFav(S, ex.id)))
    // Without the right to workouts there are none here, and nothing says when it was last done.
    const last = lastDoneOf(S), yours = yoursRank(S, last), ru = S.lang === 'ru' || /[а-яё]/i.test(query)
    const row = ex => ({ ...namesOf(S, ex, { ru }), ...traitsOf(ex), ...(last[ex.id] ? { last_done: last[ex.id] } : {}) })
    const { found, near } = withOwnNames(S, () => {
      if (!query) return { near: [], found: list.map(ex => [yours(ex) || 9, ex]).sort((a, b) => a[0] - b[0] || String(a[1].n).localeCompare(String(b[1].n))).map(x => x[1]) }
      const found = findExercises(list, query, yours)
      // A handful of matches is worth a look at what is near them; a full answer is not.
      const near = found.length < 5 ? similarExercises(list, query, found, found.length ? 5 : Math.min(limit, 10), yours) : []
      return { found, near: near.map(ex => {
        const { missing, typos } = matchGaps(ex, query)
        return { ...row(ex), ...(missing.length ? { missing_words: missing } : {}), ...(typos.length ? { read_as: Object.fromEntries(typos.map(t => [t.typed, t.name])) } : {}) }
      }) }
    })
    const shown = found.slice(0, limit)
    return {
      total: found.length,
      exercises: shown.map(row),
      ...(query ? { exact: shown.map(ex => ex.id), similar: near } : {}),
      ...(found.length > limit ? { more: `${found.length - limit} more: narrow the query or add a filter` } : {}),
      ...(query && !found.length ? { message: near.length ? 'Nothing matches every word. These come close: ask the user which one they mean.' : 'Nothing like that in the library. Try other words, or ask the user what it looks like.' } : {}),
    }
  }
}

export const TOOLS = [
  listRoutines, getRoutine, previewSession, getWeekPlan, listWorkouts, getWorkout, getBodyweight, estimate1rm, muscleBalance, getProgramme, searchExercises
]

export function noState() {
  return {
    error: 'no synced state yet — sign in at least once from a device so the openGym api can save a state file for this profile',
    unit: 'kg'
  }
}
