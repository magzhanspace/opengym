// Floating coach week — the "what's next" rule for web-push reminders. Hand-copied (not
// imported) from frontend/src/lib/queue.js / lib/history.js: the same rules on both sides, kept
// as a tiny standalone module here (rather than inline in server.js) so it can be unit-tested
// without booting the whole server. `S.queue` is written by a planner — any API client that PUTs
// state with a queue (a coaching agent, a script) — or by the frontend's own rotation feature
// (marked by `rotationId`; see frontend/src/lib/rotation.js). Three rules live here:
//
// DONE RULE (shared with the frontend, and the rule a planner has to mirror): a queue session
// counts as done once a finished workout on its routine exists, started at/after the queue was
// applied (`S.queue.since`) — or a "past workout" logged with an early clock but DATED inside the
// week (on or after `startsOn`) whose merged name (`'A + B'`) names the routine under its current
// title. The date bound keeps a past week's workout, which a planner's reused ids and names can
// make look identical, from counting. Only finished workouts (`S.workouts`) count; an in-progress
// session never does. Missed sets are the planner's business, not the queue's. A queue with
// `strict: true` (the app's "Start new pass") drops the dated name clause: only a workout started
// at/after `since` counts, so a session logged earlier that day stays the old pass's. `since` is
// a clock only while it is positive: 0 is no apply time at all, and every workout ever logged
// would start after it. The name clause stops at today: a workout dated later has not happened
// yet (one an API client wrote, or the one that closed the previous rotation pass on a device
// whose calendar runs ahead). Here today is the date the reminder asks about (`iso`).
//
// NEXT RULE (shared with the frontend): once `startsOn` is reached, the day's session is the
// first not-done one in slot order — unless pins say otherwise.
//
// PINS (shared with the frontend; a planner need not read them — `dayPlan` is the athlete's): the
// day sheet can give a session a day by writing the per-date override that already exists,
// `S.dayPlan[iso] = <queue routine id>`; nothing new is stored. An active pin is a dayPlan entry
// dated today or later that names a session still to do. On its day the pinned session is the
// day's session, ahead of the floating order; on every other day from today on the floating rule
// skips it. A pin on a past day is stale (the session floats again), and a pin on a done session
// is fulfilled (`pinState === 'done'`) and reads as no override at all. Pins change which session
// is NEXT, never what counts as DONE, so the tally a planner reads is untouched.
//
// SKIPPED (shared with the frontend): `S.queue.skipped = [{ id, at }]`, sessions let go of this week.
// Neither done nor to do: the queue moves on past them. A skip from before `since` was the old
// week's and says nothing, and a session trained after all is done.
//
// SEVERAL ON ONE DATE (shared with the frontend): `S.dayPlan[iso]` is one routine id, 'rest' or a
// list of ids. One id reads as described above. A list is the whole day as written, nothing added:
// its sessions still to do and its own routines, in that order. overrideOn below is the one reader
// of that value.
//
// The `?.` on each workout is this copy's own, like the one on each routine below: a state file
// written before PUT /api/data dropped null entries can still hold one, and a throw here is
// caught by the tick and logged, so that profile's day reminders stop with nothing to say why.
function routineIdsOf(w) {
  return Array.isArray(w?.routineIds) ? w.routineIds : (w?.routineId ? [w.routineId] : []);
}
// Does this workout's name name this routine? The frontend's namesRoutine: a routine can itself
// be named 'Push + Pull', so the name is looked for at a ' + ' boundary, never split out.
function namesRoutine(w, name) {
  if (!name) return false;
  const n = String(w.name || '');
  return n === name || n.startsWith(name + ' + ') || n.endsWith(' + ' + name) || n.includes(' + ' + name + ' + ');
}
// The reminder tick runs everything below every ten seconds for each profile with a reminder on,
// over whatever its state file holds: a queue, routines and workouts of any length a 5 MB PUT
// allows. So each function reads each list once and looks things up in Sets, never walking one
// list inside a walk of another. The nested walks (indexOf inside filter, the workouts once per
// session, the routines once per weekday entry) held the event loop for minutes on a crafted
// file, and every other user's requests and reminders waited behind it.
//
// The nudge (nudge.js) then asks these functions about up to fifteen days of one state, and each
// answer worked the queue out again: a dedupe over every id in `S.queue.ids`, a Set of every
// routine id, and doneIds' Sets of the same. Near the 5 MB limit that was seconds per nudge, and
// GET /api/nudge-check runs one whenever a signed-in client asks. What they work out depends only
// on the queue, the routines and the zone, so stateQueue does it once per state and keeps it while
// those are the same objects. A state read from disk is never edited in place; the list lengths,
// the week's dates and the zone are compared too, so a caller that adds to a list or moves the
// week between questions gets fresh answers.
//
// An archived routine (`archivedAt`, lib/routine-archive.js) is known no more: nothing plans it from
// today on, and a reminder only asks about days from today on.
const planned = r => !(Number(r?.archivedAt) > 0);
const derived = new WeakMap();
function stateQueue(S) {
  const q = S.queue;
  if (!q || typeof q !== 'object' || !Array.isArray(q.ids)) return null;
  if (q.strict === true && !(q.since > 0)) return null; // a strict pass with no clock, as in the frontend
  const routines = S.routines, tz = S.reminder?.tz;
  const hit = derived.get(q);
  if (hit && hit.routines === routines && hit.routineCount === (routines?.length ?? 0) && hit.ids === q.ids
    && hit.idCount === q.ids.length && hit.rawStartsOn === q.startsOn && hit.since === q.since && hit.tz === tz) return hit;
  const known = new Set((routines || []).filter(planned).map(r => r?.id));
  const startsOn = typeof q.startsOn === 'string' ? q.startsOn : (q.since > 0 ? dayIn(q.since, tz) : null);
  // First valid occurrence of each id — the same normalization as the frontend's queueOf.
  const ids = [...new Set(q.ids)].filter(id => known.has(id));
  const want = new Set(ids), names = new Map();
  for (const r of routines || []) if (want.has(r?.id) && !names.has(r.id)) names.set(r.id, r.name);
  const entry = {
    routines, routineCount: routines?.length ?? 0, ids: q.ids, idCount: q.ids.length,
    rawStartsOn: q.startsOn, since: q.since, tz, known,
    queue: ids.length && startsOn ? { ids, startsOn, want, names } : null,
  };
  derived.set(q, entry);
  return entry;
}
// The sessions of `q` that count as done under the DONE RULE as of `today`, in one pass over the
// workouts. A session's name is that of the first routine with its id, as the rule reads it. The
// pass stops once every session is done.
function doneIds(S, q, today) {
  const { want, names } = q, done = new Set();
  for (const w of S.workouts || []) {
    if (done.size === want.size) break;
    const ids = routineIdsOf(w);
    const byClock = S.queue.since > 0 && (w?.start ?? 0) >= S.queue.since;
    const byName = S.queue.strict !== true && String(w?.d || '') >= q.startsOn && String(w?.d || '') <= today;
    if (!byClock && !byName) continue;
    for (const id of ids) {
      if (!want.has(id) || done.has(id)) continue;
      if (byClock || namesRoutine(w, names.get(id))) done.add(id);
    }
  }
  return done;
}
// The calendar date of an instant where the USER is. The frontend's fallback for a missing
// startsOn is the device's local date of the apply; the closest thing here is the zone the
// reminder already fires by (S.reminder.tz), so the two copies name the same day. UTC when the
// zone is unset or invalid (Intl throws on an unknown zone).
function dayIn(ms, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
    const g = t => parts.find(x => x.type === t)?.value;
    return `${g('year')}-${g('month')}-${g('day')}`;
  } catch { return new Date(ms).toISOString().slice(0, 10); }
}
// Tolerant reader, as in the frontend: a missing or malformed queue reads as none. A missing
// startsOn means active since the day of the apply (dayIn above), and one with no apply time
// either is none, as in the frontend: dated from 0 the week began in 1970 and read as finished.
// A session whose routine was deleted is dropped from the week (the frontend's queue.js does the
// same — it could never be started or logged).
function queueOf(S) {
  return stateQueue(S)?.queue ?? null;
}
// The reminder tick only ever asks "what's next right now" — there is no separate "today" to
// preview a different date against, so `today` in the spec's `next(iso, today)` is just `iso`.
// That collapses `iso === max(today, startsOn)` to the equivalent, simpler `iso >= startsOn`, and
// "pins dated today or later" to "pins dated `iso` or later", and the DONE RULE's "up to today"
// to "up to `iso`".
function queueNext(S, iso) {
  const q = queueOf(S);
  if (!q || iso < q.startsOn) return null;
  const closed = closedIds(S, q, iso);
  const remaining = q.ids.filter(id => !closed.has(id));
  const open = new Set(remaining), pinned = new Set();
  for (const [d, v] of Object.entries(S.dayPlan || {})) {
    if (d < iso) continue;
    for (const id of overrideIds(v)) {
      if (!open.has(id)) continue;
      if (d === iso) return id;
      pinned.add(id);
    }
  }
  return remaining.find(id => !pinned.has(id)) ?? null;
}
// The sessions no longer to do as of `today`: done, or skipped in this week.
function closedIds(S, q, today) {
  const closed = doneIds(S, q, today), since = S.queue.since;
  for (const x of Array.isArray(S.queue.skipped) ? S.queue.skipped : []) {
    if (q.want.has(x?.id) && (!(since > 0) || Number(x.at) >= since)) closed.add(x.id);
  }
  return closed;
}
// The routine ids a per-date override names, each once: one id, a list of them, or none ('rest').
function overrideIds(v) {
  return [...new Set(Array.isArray(v) ? v : [v])].filter(id => typeof id === 'string' && id !== '' && id !== 'rest');
}
// What the override on `iso` says that day, or null when it says nothing (none, only sessions done
// or skipped since, only routines that are gone). `exact` is false for one pinned session alone,
// which has the weekday's own routines beside it; everything else is the whole day.
function overrideOn(S, iso) {
  const v = S.dayPlan?.[iso];
  if (v === 'rest') return { ids: [], exact: true };
  const raw = overrideIds(v);
  if (!raw.length) return null;
  const q = queueOf(S), known = knownIds(S);
  const closed = q && raw.some(id => q.want.has(id)) ? closedIds(S, q, iso) : null;
  const ids = raw.filter(id => known.has(id) && !closed?.has(id));
  if (!ids.length) return null;
  return { ids, exact: Array.isArray(v) || !q?.want.has(ids[0]) };
}
const knownIds = S => stateQueue(S)?.known ?? new Set((S.routines || []).filter(planned).map(r => r?.id));

// What a per-date override pointing at `id` means for the queue: 'open' — a pin on a session
// still to do (its day's session, passed over elsewhere); 'done' — a fulfilled pin, and 'skipped' —
// a session let go of this week, both to be read as no override; null — not a queue session (no
// queue, a malformed one, a routine override, 'rest', a deleted routine), so the plain override rules apply. As of `today`: by default the user's
// date in the zone the reminder fires by, as the frontend's copy defaults to the device's.
export function pinState(S, id, today = dayIn(Date.now(), S.reminder?.tz)) {
  const q = queueOf(S);
  if (!q || !id || !q.ids.includes(id)) return null;
  if (doneIds(S, q, today).has(id)) return 'done';
  return closedIds(S, q, today).has(id) ? 'skipped' : 'open';
}

// The routines planned for `iso`, in merge order; [] on a rest day. The frontend's
// effectiveRoutineIds (lib/history.js) asked with `today` = `iso`, as a reminder does.
// The `?.` on each routine entry is this copy's own: it reads whatever is on disk, including a
// file written before PUT /api/data dropped null entries.
// Per-date overrides: 'rest' -> nothing; a list -> what of it is still to do; a pin on an open queue
// session -> that session and the weekday's own routines; a pin on a done or skipped one is
// ignored; an explicit routine id -> that id. Otherwise a live queue's next session comes first,
// with the weekday's own routines after it, and the weekday alone once the queue is finished, not
// yet started, or absent.
export function effectiveRoutineIds(S, iso) {
  const ov = overrideOn(S, iso);
  if (ov?.exact) return ov.ids;
  const q = ov ? ov.ids[0] : queueNext(S, iso);
  const wd = new Date(iso + 'T12:00:00').getDay();
  // The planner's weekday pointers stay hidden on a live queue day even when it has no session for
  // it (every remaining one pinned to another day): those sessions have their days.
  const live = !!q || queueLiveOn(S, iso);
  const list = [].concat(S.week?.[wd] || []);
  if (!list.length) return q ? [q] : [];
  const known = knownIds(S);
  // A live queue has its known ids in `want`, and only known ids are looked up in it.
  const queued = live ? queueOf(S).want : null;
  const own = list.filter(id => known.has(id) && !(live && queued.has(id)));
  return q ? [q, ...own] : own;
}
/** The first routine planned for `iso`, or null on a rest day. */
export const effectiveRoutineId = (S, iso) => effectiveRoutineIds(S, iso)[0] ?? null;
// The planned day as one routine for a notification: "Push + Core" with the first one's icon. Null
// when nothing is planned.
export function dayRoutine(S, ids) {
  const want = new Set(ids || []), found = new Map();
  for (const r of want.size ? S.routines || [] : []) if (want.has(r?.id) && !found.has(r.id)) found.set(r.id, r);
  const day = [...want].map(id => found.get(id)).filter(Boolean);
  return day.length > 1 ? { emoji: day[0].emoji, name: day.map(r => r.name).filter(Boolean).join(' + ') } : day[0] ?? null;
}

// Is `iso` a day the queue speaks for, with sessions still to do? (`today === iso` here, so
// "the queue's day" is any day from startsOn on.)
export function queueLiveOn(S, iso) {
  const q = queueOf(S);
  if (!q || iso < q.startsOn) return false;
  const closed = closedIds(S, q, iso);
  return q.ids.some(id => !closed.has(id));
}
