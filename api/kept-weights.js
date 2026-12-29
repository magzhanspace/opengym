/* The working weights (exWeights) an undo gives back: what the app itself would have made of them had
 * the undone change never been. A better weight hides what the training after it was worth, so the
 * journal (changes.js) keeps, beside its lines, what every write did to the logged loads (weightRow),
 * and an undo goes through those writes again without the undone one (weightsWithout), by the rules the
 * app moves a working weight with, and no others:
 *
 *   a finished workout       raises it to its best load; so does one an assistant logs, unless it is
 *                            filed into the past or before a later one (log-workout.js)
 *   one logged into the past moves nothing
 *   an edit                  takes the weight along that came from it, and only lowers any other
 *                            (session-edit.js settleKeptWeights)
 *   a deletion               lowers a weight that came from it to the best left (lowerKeptWeights)
 *   "Delete workouts only"   moves nothing (delete-workouts.js)
 *   one put back             gives back what its deletion took (workout-patch.js putWorkoutBack)
 *   an import                takes the newest day's (import-csv.js)
 *
 * frontend/src/lib/kept-weight-replay.test.js holds this against the app's own functions. A row is
 * small and outlives its line, so a full journal loses none of it. Where the rows do not reach back to
 * the change (they were too many), the weight goes back to what it was, or to the best set left in the
 * history when that is lighter: never to one nobody can say was lifted. */
import { bestLoadOf, objectOf, isSideSet } from './shared/logged-set.js';

const list = v => (Array.isArray(v) ? v : []);
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v);
const num = v => Number(v) || 0;

// A hand copy of isAssisted and beatsWeight (exercises.js): the ids are the catalogue's assistance
// machines. kept-weight-parity.test.js compares the two.
const ASSISTED = new Set(['0009', '0015', '0017', '0019', '0572', '1027', '1431', '1432', '2364', '2749']);
function assisted(S, id) {
  const own = list(S.customEx).find(e => String(e?.id) === id);
  if (!own) return ASSISTED.has(id);
  return typeof own.assisted === 'boolean' ? own.assisted : own.eq === 'leverage machine' && /\bassist(ed)?\b/i.test(String(own.n || ''));
}
const beats = (less, w, prev) => w > 0 && (!(prev > 0) || (less ? w < prev : w > prev));

/** The best load "workout" holds for the exercise, 0 for none. */
export function bestLoad(S, workout, id) {
  const less = assisted(S, id);
  let best = 0;
  for (const e of list(workout?.entries)) {
    if (String(e?.id) !== id) continue;
    const w = bestLoadOf(e, less);
    if (beats(less, w, best)) best = w;
  }
  return best;
}
const idsOf = w => [...new Set(list(w?.entries).filter(e => e?.id != null).map(e => String(e.id)))];
// What of a workout moves a working weight: its place in the history and its best loads.
function brief(S, w) {
  const l = {};
  for (const id of idsOf(w)) { const top = bestLoad(S, w, id); if (top > 0) l[id] = top; }
  return { d: w.d, start: num(w.start), l };
}

const dayIn = (ms, tz) => {
  const f = zone => new Intl.DateTimeFormat('en-CA', { ...(zone ? { timeZone: zone } : {}), year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  try { return f(tz); } catch { return f(); }
};
// A live set is ticked before its workout ends; one logged into the past, after.
const tickedLive = w => list(w.entries).some(e => list(e?.sets).some(s => num(s?.at) > 0 && num(s.at) <= num(w.end)));
/* How an added workout counts: "yes" (finished), "last" (while none is later), "import", or not at all.
   The app stamps (_ts) one logged into the past, and one it changed since. */
function counting(cur, next, w, is, by, now) {
  if (/^iw/.test(String(w.id))) return 'import';
  if (by === 'mcp') return w._ts == null || w.d >= dayIn(now, next.tz) ? 'last' : null;
  const less = id => assisted(next, id);
  // Raised by it, and moved to another day before it was saved here: the weight kept its first day.
  const raised = () => Object.entries(is.l).some(([id, x]) => next.exWeights?.[id]?.w === x && cur.exWeights?.[id]?.w !== x
    && !list(next.workouts).some(o => o?.d === next.exWeights[id].d && bestLoad(next, o, id) === x));
  if (w._ts != null && !tickedLive(w) && !raised()) return null;
  // Better than the weight kept beside it, so whoever wrote it did not count it.
  return Object.entries(is.l).some(([id, x]) => beats(less(id), x, next.exWeights?.[id]?.w)) ? null : 'yes';
}

/**
 * What the write of "next" over "cur" did to the loads, null when it touched no workout: { w: [{ k, was, is, ... }], kw }.
 * "items" are its changes (diffState), "bin" gives a deleted workout as the journal kept it, "by" is
 * who wrote. kw: the working weights before it, of those it changed.
 */
export function weightRow(cur, next, items, { by, now, bin }) {
  const w = [], kw = {};
  let any = false;
  for (const { key, id, before, value } of items) {
    any ||= key === 'workouts' || key === 'exWeights';
    if (key === 'exWeights') kw[id] = before ?? null;
    if (key !== 'workouts') continue;
    const was = before ? brief(cur, before) : null, is = value ? brief(next, value) : null;
    if (was && is && JSON.stringify(was) === JSON.stringify(is)) continue;
    // When it was done: a push can bring several, and a deletion reads what was there then.
    const t = num(!is ? next.deleted?.workouts?.[id] : was || value._ts != null ? value._ts : value.end);
    const x = { k: id, t, was, is };
    if (was && is) {
      // The sets of one exercise corrected to another's: the same entry (eid) under a new exercise.
      const eid = (e, i) => e?.eid ?? 'e~' + i, had = new Map(list(before.entries).map((e, i) => [eid(e, i), e?.id]));
      const from = {};
      list(value.entries).forEach((e, i) => { const old = had.get(eid(e, i)); if (old != null && e?.id != null && old !== e.id) (from[e.id] ||= []).push(String(old)); });
      if (Object.keys(from).length) x.from = from;
      // An assistant's edit corrects the sets first and moves the day after (workout-patch.js).
      if (by === 'mcp' && was.d !== is.d) x.on = was.d;
    } else if (is) {
      // Out of the bin again, unless it was only reopened there and finished anew.
      const gone = bin(id);
      if (gone && !(num(value.end) > gone.at)) x.back = gone.exWeights || {};
      else {
        const c = counting(cur, next, value, is, by, now);
        if (c) x.c = c;
        if (c === 'import') for (const e of list(value.entries)) {
          const top = Math.max(0, num(e?.topW), ...list(e?.sets).map(s => num(s?.w)));
          if (top > 0 && e?.id != null) (x.top ||= {})[e.id] = top;
        }
      }
    }
    w.push(x);
  }
  // "Delete workouts only" (Settings) takes all of them up to a day and leaves the weights as they are.
  const out = w.filter(x => !x.is), last = out.reduce((d, x) => (x.was.d > d ? x.was.d : d), '');
  const wiped = out.length > 1 && !out.some(x => Object.keys(x.was.l).some(id => id in kw)) && !list(next.workouts).some(x => x?.d <= last);
  return any ? { w, kw, ...(wiped ? { wiped } : {}) } : null;
}

/* One write on "world" { kept, history }, by the app's rules (see the top). */
function apply(S, world, row) {
  const { kept, history, gone } = world;
  const better = (id, w, prev) => beats(assisted(S, id), w, prev);
  const load = (h, id) => (h ? (h.l ? h.l[id] || 0 : bestLoad(S, h, id)) : 0);
  const before = (a, b) => a.d < b.d || (a.d === b.d && num(a.start) < num(b.start));
  const bestLeft = id => {
    let best = null;
    for (const h of history.values()) {
      const w = load(h, id);
      if (better(id, w, best?.w) || (best && w === best.w && before(h, best.h))) best = { w, d: h.d, h };
    }
    return best && { w: best.w, d: best.d };
  };
  const change = ({ k, was, is, on, from = {} }) => {
    if (is) history.set(k, is); else { history.delete(k); gone.set(k, {}); }
    const own = new Set(Object.keys(was.l).filter(id => kept[id]?.w === was.l[id] && kept[id].d === was.d));
    if (!is && row.wiped) return;
    for (const id of Object.keys(was.l)) {
      if (kept[id]?.w !== was.l[id] || !better(id, was.l[id], load(is, id))) continue;
      if (!is) gone.get(k)[id] = kept[id];
      const best = bestLeft(id);
      if (best) kept[id] = best; else delete kept[id];
    }
    if (is && own.size) for (const [id, w] of Object.entries(is.l)) {
      if ((own.has(id) || list(from[id]).some(x => own.has(x))) && better(id, w, kept[id]?.w)) kept[id] = { w, d: on || is.d };
    }
  };
  const add = ({ k, is, c, back, top }) => {
    if (back) {
      for (const [id, { d } = {}] of Object.entries(gone.get(k) || back)) {
        const w = is.l[id];
        if (w > 0 && (w === kept[id]?.w || better(id, w, kept[id]?.w))) kept[id] = { w, d };
      }
    } else if (c === 'import') {
      for (const [id, w] of Object.entries(top || {})) if (!kept[id] || is.d >= kept[id].d) kept[id] = { w, d: is.d };
    } else if (c === 'yes' || (c === 'last' && ![...history.values()].some(h => before(is, h)))) {
      for (const [id, w] of Object.entries(is.l)) if (better(id, w, kept[id]?.w)) kept[id] = { w, d: is.d };
    }
    history.set(k, is);
  };
  for (const x of [...row.w].sort((a, b) => a.t - b.t || !a.was - !b.was || (before(a.is || a.was, b.is || b.was) ? -1 : 1))) (x.was ? change : add)(x);
}

/**
 * The working weights without the change "entry": { exercise: weight or undefined }, only those that
 * are to be set. "cur" is the document with it, "next" the one the undo makes; both as maps of their
 * workouts too ("was", "is": key -> workout). "rows": what the writes did, oldest first.
 */
export function weightsWithout(cur, next, entry, rows, was, is) {
  const own = new Set(entry.items.filter(i => i.key === 'exWeights').map(i => String(i.id)));
  const mine = entry.items.filter(i => i.key === 'workouts').map(i => [was.get(i.id), is.get(i.id)]).filter(([w]) => w);
  // A weight a merge took from the entry's workout, though the entry itself set none (sync-merge.js).
  const taken = id => mine.some(([w, now]) => cur.exWeights?.[id]?.d === w.d && cur.exWeights[id].w === bestLoad(cur, w, id) && bestLoad(next, now, id) !== cur.exWeights[id].w);
  const touched = [...new Set([...own, ...mine.flatMap(([w]) => idsOf(w).filter(taken))])];

  const at = rows.findIndex(r => r.id === entry.id);
  // A later change that was undone, and its undo, never were either; an undo of that undo brings it back.
  const never = new Set();
  let first = at;
  for (let i = rows.length - 1; at >= 0 && i > at; i--) {
    const n = rows[i].undoes && !never.has(rows[i].id) ? rows.findIndex(r => r.id === rows[i].undoes) : -1;
    if (n < 0) continue;
    never.add(rows[i].id).add(rows[n].id);
    first = Math.min(first, n);
  }
  const out = {};
  if (at < 0 || rows.slice(first).some(r => r.unit !== entry.unit)) {
    const left = { kept: {}, history: is, gone: new Map() };
    for (const id of touched) {
      const less = assisted(next, id), before = entry.items.find(i => i.key === 'exWeights' && String(i.id) === id)?.before;
      let best;
      for (const h of left.history.values()) { const w = bestLoad(next, h, id); if (beats(less, w, best?.w)) best = { w, d: h.d }; }
      out[id] = before?.w > 0 && best && !beats(less, before.w, best.w) ? before : own.has(id) && before === undefined ? undefined : best;
    }
    return out;
  }
  // Back to before the first of them, and forward again, with the change and without it.
  const kept = { ...cur.exWeights }, history = new Map(was);
  for (const r of rows.slice(first).reverse()) {
    for (const x of r.w) if (x.was) history.set(x.k, x.was); else history.delete(x.k);
    for (const [id, v] of Object.entries(r.kw)) if (v === null) delete kept[id]; else kept[id] = v;
  }
  const run = without => {
    const world = { kept: { ...kept }, history: new Map(history), gone: new Map() };
    for (const r of rows.slice(first)) if (!never.has(r.id) && !(without && r === rows[at])) apply(next, world, r);
    return world.kept;
  };
  const real = run(false), free = run(true);
  // A weight the change itself did not set is only touched where the rules explain it, or where a merge
  // got it wrong because the change had touched the same exercise (sync-merge.js correctedExWeight): it
  // kept the one a later edit or deletion had lowered, or read one off a workout that was not to count.
  const its = new Set(entry.items.filter(i => i.key === 'workouts').flatMap(i => [...idsOf(i.before), ...idsOf(was.get(i.id))]));
  const merged = (id, now) => {
    if (!its.has(id) || !beats(assisted(cur, id), now, free[id]?.w)) return false;
    const later = rows.slice(at + 1), after = later.flatMap(r => r.w), edited = x => x.was && (id in x.was.l || id in (x.is?.l || {}));
    const n = after.findIndex(x => !x.was && !x.c && x.is.l[id] === now);
    return later.some(r => !r.wiped && r.w.some(x => x.was?.l[id] === now)) || (n >= 0 && !after.slice(0, n).some(edited));
  };
  for (const id of new Set([...touched, ...Object.keys(cur.exWeights || {}), ...Object.keys(real), ...Object.keys(free)])) {
    const now = cur.exWeights?.[id]?.w;
    if (touched.includes(id) || (free[id]?.w !== now && (real[id]?.w === now || merged(id, now)))) out[id] = free[id];
  }
  return out;
}
