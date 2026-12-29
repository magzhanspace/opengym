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
 * small and outlives its line, so a full journal loses none of it; past its line it keeps only the
 * exercises an undo may still ask for (narrowRows). Where the rows do not reach back to the change (too
 * many, or one of them unreadable), the weight goes back to what it was, or to the best set left in the
 * history when that is lighter, never to one nobody can say was lifted; and what was trained since the
 * change and is still there counts on top. */
import { bestLoadOf, objectOf, isSideSet } from './shared/logged-set.js';

const list = v => (Array.isArray(v) ? v : []);
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v);
const num = v => Number(v) || 0;
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isWeight = v => isMap(v) && isNum(v.w) && (v.d === undefined || typeof v.d === 'string');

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
  return { d: String(w.d ?? ''), start: num(w.start), l };
}
// What an import seeds the weights from: the heaviest number of an entry, whatever the set was.
function topsOf(w) {
  const tops = {};
  for (const e of list(w?.entries)) {
    const top = Math.max(0, num(e?.topW), ...list(e?.sets).map(s => num(s?.w)));
    if (top > 0 && e?.id != null) tops[e.id] = top;
  }
  return tops;
}
// The order of the history: by day, then by start.
const before = (a, b) => a.d < b.d || (a.d === b.d && num(a.start) < num(b.start));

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

const LATER_MAX = 20, MANY = 50;

/**
 * What the write of "next" over "cur" did to the loads, null when it touched no workout:
 * { w: [{ k, was, is, ... }], kw }, "w" in the order the steps were done. "items" are its changes
 * (diffState), "bin" gives a deleted workout as the journal kept it, "by" is who wrote. kw: the working
 * weights before it, of those it changed.
 */
export function weightRow(cur, next, items, { by, now, bin }) {
  const w = [], kw = {};
  let any = false;
  for (const { key, id, before: old, value } of items) {
    any ||= key === 'workouts' || key === 'exWeights';
    if (key === 'exWeights') kw[id] = isWeight(old) ? { w: old.w, d: old.d } : null;
    if (key !== 'workouts') continue;
    const was = old ? brief(cur, old) : null, is = value ? brief(next, value) : null;
    if (was && is && JSON.stringify(was) === JSON.stringify(is)) continue;
    // When it was done: a push can bring several, and a deletion reads what was there then.
    const t = num(!is ? next.deleted?.workouts?.[id] : was || value._ts != null ? value._ts : value.end);
    const x = { k: id, t, was, is };
    if (was && is) {
      // The sets of one exercise corrected to another's: the same entry (eid) under a new exercise.
      const eid = (e, i) => e?.eid ?? 'e~' + i, had = new Map(list(old.entries).map((e, i) => [eid(e, i), e?.id]));
      const from = {};
      list(value.entries).forEach((e, i) => { const ex = had.get(eid(e, i)); if (ex != null && e?.id != null && ex !== e.id) (from[e.id] ||= []).push(String(ex)); });
      if (Object.keys(from).length) x.from = from;
      // An assistant's edit corrects the sets first and moves the day after (workout-patch.js).
      if (by === 'mcp' && was.d !== is.d) x.on = was.d;
    } else if (is) {
      // Out of the bin again, unless it was only reopened there and finished anew.
      const gone = bin(id);
      if (gone && !(num(value.end) > gone.at)) x.back = Object.fromEntries(Object.entries(gone.exWeights || {}).filter(([, v]) => isWeight(v)));
      else {
        const c = counting(cur, next, value, is, by, now);
        if (c) x.c = c;
        if (c === 'import') x.top = topsOf(value);
        if (c === 'last') {
          const past = list(cur.workouts).filter(o => isMap(o) && o.id !== value.id && before(is, o)).map(o => String(o.id));
          x.later = past.length > LATER_MAX ? true : past;
        }
      }
    }
    w.push(x);
  }
  // "Delete workouts only" (Settings) takes all of them up to a day and leaves the weights as they are.
  const out = w.filter(x => !x.is), last = out.reduce((d, x) => (x.was.d > d ? x.was.d : d), '');
  const wiped = out.length > 1 && !out.some(x => Object.keys(x.was.l).some(id => id in kw)) && !list(next.workouts).some(x => x?.d <= last);
  w.sort((a, b) => a.t - b.t || !a.was - !b.was || (before(a.is || a.was, b.is || b.was) ? -1 : 1));
  return any ? { w: w.map(({ t, ...x }) => x), kw, ...(wiped ? { wiped } : {}) } : null;
}

const loadsOf = v => Object.keys(v?.l || {});
const only = (m, ids) => Object.fromEntries(Object.entries(m).filter(([id]) => ids.has(id)));
/**
 * The rows without what no undo may ask for any more. "asks(row)": the exercises of the line the row
 * belongs to, null when that line can no longer be undone. Such a row keeps the exercises an older line
 * can still give a weight back for, and drops the workouts without any; of many workouts added at once
 * (an import) it only names each, their loads are read off the document when they are needed. A row
 * nothing changed in is returned as it was.
 */
export function narrowRows(rows, asks) {
  const ids = new Set();
  const narrow = r => {
    const own = asks(r);
    if (own) {
      for (const id of [...own, ...Object.keys(r.kw), ...r.w.flatMap(x => [...loadsOf(x.was), ...loadsOf(x.is), ...Object.keys(x.top || {})])]) ids.add(id);
      return r;
    }
    // The sets of one exercise corrected to another's take its weight along.
    for (const x of r.w) for (const [id, from] of Object.entries(x.from || {})) if (from.some(f => ids.has(f))) ids.add(id);
    const fits = m => Object.keys(m || {}).every(id => ids.has(id));
    if (fits(r.kw) && r.w.every(x => fits(x.was?.l) && fits(x.is?.l) && fits(x.top) && (!x.is || x.was || loadsOf(x.is).length || x.top))) return r;
    const w = r.w.map(x => ({ ...x, ...(x.was ? { was: { ...x.was, l: only(x.was.l, ids) } } : {}), ...(x.is ? { is: { ...x.is, l: only(x.is.l, ids) } } : {}), ...(x.top ? { top: only(x.top, ids) } : {}) }))
      .filter(x => (!x.was && !x.is) || loadsOf(x.was).length || loadsOf(x.is).length || Object.keys(x.top || {}).length);
    return { ...r, w, kw: only(r.kw, ids) };
  };
  const added = x => !!x.is && !x.was && !x.back;
  const pack = r => (r.w.filter(added).length > MANY ? { ...r, w: r.w.map(x => { if (!added(x)) return x; const { is, top, ...named } = x; return named; }) } : r);
  return rows.map(r => (asks(r) ? narrow(r) : pack(narrow(r))));
}

/** Whether "r", as read from the file, is a row an undo can go by. */
export function isRow(r) {
  const every = (m, ok) => isMap(m) && Object.values(m).every(ok);
  const text = v => typeof v === 'string', texts = v => Array.isArray(v) && v.every(text);
  const side = v => v == null || (isMap(v) && text(v.d) && isNum(v.start) && every(v.l, n => isNum(n) && n > 0));
  return isMap(r) && text(r.id) && isNum(r.rev) && ['kg', 'lb', null].includes(r.unit) && (r.undoes === undefined || text(r.undoes))
    && every(r.kw, v => v === null || isWeight(v)) && Array.isArray(r.w) && r.w.every(x => isMap(x) && text(x.k) && side(x.was) && side(x.is)
      && [undefined, 'yes', 'last', 'import'].includes(x.c) && (x.on === undefined || text(x.on)) && (x.from === undefined || every(x.from, texts))
      && (x.back === undefined || every(x.back, isWeight)) && (x.top === undefined || every(x.top, isNum)) && (x.later === undefined || x.later === true || texts(x.later)));
}

/* One write on "world" { kept, history }, by the app's rules (see the top). */
function apply(S, world, row) {
  const { kept, history, gone } = world;
  const better = (id, w, prev) => beats(assisted(S, id), w, prev);
  const load = (h, id) => (h ? (h.l ? h.l[id] || 0 : bestLoad(S, h, id)) : 0);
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
  // None was later then, of those that were there in this world.
  const last = (is, later = []) => later !== true && ![...later, ...world.undone].some(k => history.has(k) && before(is, history.get(k)));
  const add = ({ k, is, c, back, top, later }) => {
    if (back) {
      for (const [id, { d } = {}] of Object.entries(gone.get(k) || back)) {
        const w = is.l[id];
        if (w > 0 && (w === kept[id]?.w || better(id, w, kept[id]?.w))) kept[id] = { w, d };
      }
    } else if (c === 'import') {
      for (const [id, w] of Object.entries(top || {})) if (!kept[id] || is.d >= kept[id].d) kept[id] = { w, d: is.d };
    } else if (c === 'yes' || (c === 'last' && last(is, later))) {
      for (const [id, w] of Object.entries(is.l)) if (better(id, w, kept[id]?.w)) kept[id] = { w, d: is.d };
    }
    history.set(k, is);
  };
  for (const x of row.w) (x.was ? change : add)(x);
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
    // Trained since the change: not one plainly filed into the past, which would have raised nothing.
    const day = dayIn(entry.at, next.tz);
    const since = h => (num(h.end) > entry.at || h.d >= day) && (h._ts == null || tickedLive(h));
    for (const id of touched) {
      const less = assisted(next, id), had = entry.items.find(i => i.key === 'exWeights' && String(i.id) === id)?.before;
      const best = pick => {
        let top;
        for (const h of is.values()) { const w = pick(h) ? bestLoad(next, h, id) : 0; if (beats(less, w, top?.w)) top = { w, d: h.d }; }
        return top;
      };
      const all = best(() => true), after = best(since);
      const was = isWeight(had) && had.w > 0 && all && !beats(less, had.w, all.w) ? had : own.has(id) && had === undefined ? undefined : all;
      out[id] = after && beats(less, after.w, was?.w) ? after : was;
    }
    return out;
  }
  // Back to before the first of them, and forward again, with the change and without it.
  const kept = Object.fromEntries(Object.entries(cur.exWeights || {}).filter(([, v]) => isWeight(v))), history = new Map(was);
  const steps = rows.slice(first).reverse().map(r => {
    // What a packed row only names is as it stood after that write.
    const full = x => { const h = history.get(x.k); return h ? { ...x, is: h.l ? h : brief(next, h), ...(x.c === 'import' ? { top: h.l || topsOf(h) } : {}) } : null; };
    const w = r.w.map(x => (x.was || x.is ? x : full(x))).filter(Boolean);
    for (const x of w) if (x.was) history.set(x.k, x.was); else history.delete(x.k);
    for (const [id, v] of Object.entries(r.kw)) if (v === null) delete kept[id]; else kept[id] = v;
    return { ...r, w };
  }).reverse();
  const undone = steps.filter(r => r.id === entry.id || never.has(r.id)).flatMap(r => r.w.map(x => x.k));
  const run = without => {
    const world = { kept: { ...kept }, history: new Map(history), gone: new Map(), undone };
    for (const r of steps) if (!never.has(r.id) && !(without && r.id === entry.id)) apply(next, world, r);
    return world.kept;
  };
  const real = run(false), free = run(true);
  // A weight the change itself did not set is only touched where the rules explain it, or where a merge
  // got it wrong because the change had touched the same exercise (sync-merge.js correctedExWeight): it
  // kept the one a later edit or deletion had lowered, or read one off a workout that was not to count.
  const its = new Set(entry.items.filter(i => i.key === 'workouts').flatMap(i => [...idsOf(i.before), ...idsOf(was.get(i.id))]));
  const merged = (id, now) => {
    if (!its.has(id) || !beats(assisted(cur, id), now, free[id]?.w)) return false;
    const later = steps.slice(at - first + 1), after = later.flatMap(r => r.w), edited = x => x.was && (id in x.was.l || id in (x.is?.l || {}));
    const n = after.findIndex(x => !x.was && !x.c && x.is.l[id] === now);
    return later.some(r => !r.wiped && r.w.some(x => x.was?.l[id] === now)) || (n >= 0 && !after.slice(0, n).some(edited));
  };
  for (const id of new Set([...touched, ...Object.keys(cur.exWeights || {}), ...Object.keys(real), ...Object.keys(free)])) {
    const { w: now, d } = cur.exWeights?.[id] || {};
    // Its day counts too: an import takes over from an older one.
    const day = free[id]?.w === now && free[id]?.d !== d && real[id]?.w === now && real[id]?.d === d;
    if (touched.includes(id) || day || (free[id]?.w !== now && (real[id]?.w === now || merged(id, now)))) out[id] = free[id];
  }
  return out;
}
