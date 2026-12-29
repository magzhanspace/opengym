/* What each tool needs of a scoped token, and what the assistant is told about it.

   Every tool is listed for every token. A tool that was hidden looked to the assistant like one
   openGym does not have, so it told people "I cannot edit workouts" instead of "you have not
   allowed me to". A call the token does not cover answers ESCOPE: what is missing, and where the
   person turns it on. The api checks every read and write again on its side (api/tokens.js); this
   is so the answer is useful, not so it is safe. */

// Named as Settings names them (frontend/src/lib/scope-labels.js), so the person finds the row.
export const CATEGORY_LABEL = {
  workouts: 'Workouts', plans: 'Plans & routines', bodyweight: 'Body weight', measurements: 'Body measurements',
  notes: 'Notes', session: 'Workout in progress', setup: 'Exercise settings & gyms', delete: 'Delete entries',
}
export const LEVEL_LABEL = { view: 'See', apply: 'Change directly' }

const all = (...needs) => needs
const any = (...needs) => ({ any: needs })
const W = ['workouts', 'view'], W2 = ['workouts', 'apply'], P = ['plans', 'view'], P2 = ['plans', 'apply']
const L = ['session', 'view'], L2 = ['session', 'apply'], D = ['delete', 'apply'], G = ['setup', 'apply']

// A list is everything the tool needs; { any } is met by one of its own.
export const TOOL_NEEDS = {
  list_routines: all(P), get_routine: all(P), preview_session: all(P), get_week_plan: all(P), get_programme: all(P),
  list_workouts: all(W), get_workout: all(W), estimate_1rm: all(W), muscle_balance: all(W),
  get_bodyweight: all(['bodyweight', 'view']),
  // The library is not the user's data: any token that may see workouts or plans gets it.
  search_exercises: all(any(W, P)), get_exercise: all(any(W, P)),
  get_exercise_history: all(W),
  log_workout: all(W2), update_workout: all(W2), replace_exercise: all(W2), restore_workout: all(W2),
  delete_workout: all(W2, D),
  create_routine: all(P2), update_routine: all(P2), delete_routine: all(P2, D),
  duplicate_routine: all(P2), archive_routine: all(P2), reorder_routines: all(P2),
  set_day_plan: all(P2), pin_session: all(P2), skip_session: all(P2), move_day_plan: all(P2), update_week_plan: all(P2),
  set_exercise_settings: all(G),
  // The server shows only the changes of the categories the token reads, and undoes only what it may write.
  list_changes: all(any(W, P, ['bodyweight', 'view'], ['measurements', 'view'], ['notes', 'view'], L)),
  undo_last_change: all(any(W2, P2, ['bodyweight', 'apply'], ['measurements', 'apply'], ['notes', 'apply'], G, L2)),
  // Each operation in it is held against its own tool's needs as well (batch-tools.js).
  batch: all(any(W2, P2, ['bodyweight', 'apply'], ['measurements', 'apply'], ['notes', 'apply'], G)),
  get_active_session: all(L),
  update_active_session: all(L2), start_session: all(L2), finish_session: all(L2), discard_session: all(L2),
  log_bodyweight: all(['bodyweight', 'apply']), delete_bodyweight: all(['bodyweight', 'apply'], D),
  get_measurements: all(['measurements', 'view']), log_measurements: all(['measurements', 'apply']), delete_measurements: all(['measurements', 'apply'], D),
  // The user's own exercises belong to plans and to workouts alike (api/tokens.js customEx).
  create_exercise: all(any(P2, W2)), update_exercise: all(any(P2, W2)),
  // Every token reads the gyms (they are settings, api/tokens.js); changing them is a right of its own.
  list_gyms: all(any(P, W)), find_substitutes: all(any(P, W)),
  create_gym: all(G), update_gym: all(G), set_active_gym: all(G),
  list_wellbeing_notes: all(['notes', 'view']), log_wellbeing_note: all(['notes', 'apply']), update_wellbeing_note: all(['notes', 'apply']),
}

const RANK = { off: 0, view: 1, apply: 2 }
function has(scopes, [cat, lv]) {
  // A token made before deleting was a permission of its own has no such key, and keeps deleting
  // what it always could (api/tokens.js); one made since has it, off unless the person ticked it.
  if (cat === 'delete' && !Object.hasOwn(scopes, 'delete')) return true
  return (RANK[scopes[cat]] || 0) >= RANK[lv]
}

/** What a token holding `scopes` still lacks for `needs`: [[category, level]], empty when it may.
 *  No scopes (the data folder, a paired session): nothing is missing. */
export function missingOf(needs, scopes) {
  if (!scopes) return []
  const out = []
  for (const n of needs || []) {
    if (n.any) { if (!n.any.some(x => has(scopes, x))) out.push(n.any[0]) } else if (!has(scopes, n)) out.push(n)
  }
  return out
}

/** Whether a token holding `scopes` can use tool `name`. A tool not in TOOL_NEEDS is never
 *  allowed to a scoped token. */
export function toolAllowed(name, scopes) {
  if (!scopes) return true
  return !!TOOL_NEEDS[name] && !missingOf(TOOL_NEEDS[name], scopes).length
}

// Deleting, and exercise settings and gyms, are on or off there: Settings shows "Allowed", not a level.
const say = ([cat, lv]) => `${CATEGORY_LABEL[cat] || cat} at "${cat === 'delete' || cat === 'setup' ? 'Allowed' : LEVEL_LABEL[lv] || lv}"`
const WHERE = 'openGym → Settings → Integrations → API tokens, on the token or connection this assistant uses'

/** The error of a call a token does not cover. `needs`: [[category, level]]. */
export function scopeError(needs, { said } = {}) {
  const err = new Error(said || `the user has not allowed this: it needs ${needs.map(say).join(' and ')}. Nothing was changed.`)
  err.code = 'ESCOPE'
  err.needs = needs.map(([category, level]) => ({ category, level }))
  return err
}

/** An ESCOPE error as the JSON a client reads. */
export function scopeAnswer(err) {
  const needs = err.needs || []
  const what = needs.map(n => say([n.category, n.level])).join(' and ')
  return {
    code: 'ESCOPE',
    error: err.message,
    needs,
    hint: `Tell the user what is missing and where to allow it: ${WHERE}${what ? `, set ${what}` : ''}. The same token then works from the next call, so just try again. If they connected by signing in and it is still refused, they disconnect and connect openGym again in the assistant's own settings.`,
  }
}

/* What the assistant reads once when it connects (MCP `instructions`): how the tools fit together,
   so Claude, ChatGPT or Gemini plan with the library's ids and ask before they write, then what this
   connection may do and what it may not. */
const GENERAL = [
  'openGym is the user\'s own gym tracker: their routines, weekly plan, logged workouts, the workout they are doing right now, and body weight.',
  'Read before you advise: list_routines and get_week_plan for the plan, list_workouts and estimate_1rm for how training went, muscle_balance for what is under- or over-trained.',
  'Pass exercise ids from search_exercises, and the eid and sid that get_workout or get_active_session give, rather than names or positions.',
  'Every write takes dry_run: use it when you had to interpret anything, show the user the result, and save once they agree. Pass expected_revision when the change was agreed on what they saw, and idempotency_key when a call may be repeated.',
  'Weights are in the profile\'s unit (kg or lb) unless you say otherwise.',
  'Deleting, finishing or discarding a workout and undoing need the user\'s explicit request in this conversation (confirm: true).',
]
const GROUPS = [
  ['correct a logged workout: update_workout, replace_exercise, log_workout, restore_workout', 'update_workout'],
  ['delete a logged workout: delete_workout', 'delete_workout'],
  ['change the workout in progress on the phone: get_active_session first, then update_active_session; start_session, finish_session, discard_session', 'update_active_session'],
  ['see the workout in progress: get_active_session', 'get_active_session'],
  ['change one day or the week without touching the templates: set_day_plan, pin_session, skip_session, move_day_plan, update_week_plan', 'set_day_plan'],
  ['change the templates: create_routine, update_routine, with every setting of an exercise in one call (warm-ups with exact weights, a target per set, per side, supersets and circuits, target RIR or RPE, tempo, how it progresses)', 'update_routine'],
  ['copy a routine, put it in the archive or change the order of the list: duplicate_routine, archive_routine, reorder_routines', 'archive_routine'],
  ['delete a routine: delete_routine', 'delete_routine'],
  ['say how the weight of an exercise is counted, its other names and favourites: set_exercise_settings', 'set_exercise_settings'],
  ['see what was changed: list_changes', 'list_changes'],
  ['take a change back: undo_last_change', 'undo_last_change'],
  ['save several of these changes as one, all or none: batch', 'batch'],
  ['read training: list_workouts, get_workout, get_exercise_history, estimate_1rm, muscle_balance', 'list_workouts'],
  ['look up exercises: search_exercises, get_exercise', 'search_exercises'],
  ['read the plan: list_routines, get_routine, preview_session, get_week_plan, get_programme', 'list_routines'],
  ['read body weight: get_bodyweight', 'get_bodyweight'],
  ['log or correct body weight: log_bodyweight', 'log_bodyweight'],
  ['delete a weigh-in: delete_bodyweight', 'delete_bodyweight'],
  ['read body measurements: get_measurements', 'get_measurements'],
  ['log or change body measurements: log_measurements', 'log_measurements'],
  ['delete a check-in of measurements: delete_measurements', 'delete_measurements'],
  ['add or change the user\'s own exercises: create_exercise, update_exercise', 'create_exercise'],
  ['see the user\'s gyms with their limits and find what to do instead of an exercise there: list_gyms, find_substitutes', 'list_gyms'],
  ['say where they train and what is there: set_active_gym, create_gym, update_gym', 'set_active_gym'],
  ['see notes on pain and how the user feels: list_wellbeing_notes', 'list_wellbeing_notes'],
  ['write such a note down, change or close it: log_wellbeing_note, update_wellbeing_note', 'log_wellbeing_note'],
]

export function instructionsFor(scopes = null) {
  const may = GROUPS.filter(([, tool]) => toolAllowed(tool, scopes)).map(([text]) => text)
  const not = GROUPS.filter(([, tool]) => !toolAllowed(tool, scopes))
    .map(([text, tool]) => `${text.split(':')[0]} (needs ${missingOf(TOOL_NEEDS[tool], scopes).map(say).join(' and ')})`)
  return [
    ...GENERAL,
    ...(may.length ? [`This connection may: ${may.join('; ')}.`] : []),
    ...(not.length ? [`Not allowed yet: ${not.join('; ')}. These tools answer ESCOPE. Do not say openGym cannot do it: say the user can allow it in ${WHERE}.`] : []),
  ].join(' ')
}
