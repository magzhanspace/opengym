/* The journal of a profile: who changed what, when, and what it was before (docs/API_TOKENS.md).
 *
 *   diffState(cur, next)      what one write changed, record by record
 *   createJournal(...)        the stored list: record, replay (idempotency), list, undo
 *
 * Kept beside the document in DATA_DIR/changes-<uid>.json, by the server alone. commitState notes
 * every write here before it writes the document, so an entry is on disk whenever its write is.
 * The file also holds what that last step replaced (`prev`) and which write it went with, by revision
 * and write id (`_wid`): when that write never came (a crash in between) the journal is read back as
 * it stood before, also once another write has taken the same revision.
 * And it says which reset of the profile it was kept under (`reset`): a later one in the document,
 * made by a server that knows no journal, empties it when it is next read.
 * A journal that cannot be written costs its entry, never the write itself, unless the writer asked
 * for the entry (`require_journal`): then nothing is written at all.
 *
 * A record is one entry of a list (a workout, a routine, a day's weigh-in), one key of a map (one
 * day of the plan) or a whole setting. An undo puts the records of one entry back, and only while
 * each still is what that entry left: a later change of any of them, by the app or anyone, is a
 * conflict, never written over. Keys no token ever reads (tokens.js) are not noted at all. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { DEL_LISTS, PER_KEY, STAMPED_MAPS, orderMoved } from './sync-stamps.js';
import { categoriesOf, isPrivateKey, allows, guardsDeletes, DELETE_GUARDED } from './tokens.js';

export const KEEP = 200;
const KEEP_APP = 100;                          // what of it the app's own pushes may take from the rest
export const MAX_ITEMS = 300;                  // past it (an import, a unit switch) only counts are kept
const MAX_ENTRY = 256 * 1024;
const MAX_BEFORE = 1536 * 1024;
export const TRASH_MS = 90 * 86400000;
const TRASH_MAX = 500;
const TRASH_BYTES = 2 * 1024 * 1024;
const MAX_RESULT = 32 * 1024;
const TRASHED = new Set(['workouts', 'routines']);
const DAILY = new Set(['bodyweight', 'measurements']);
const { favEx: _stars, ...LISTS } = DEL_LISTS;
const STAMPED = new Set(STAMPED_MAPS);
const MAPS = new Set([...PER_KEY, ...STAMPED_MAPS, 'exWeights']);
const SKIP = new Set(['_rev', '_wid', '_wids', '_ts', '_unstamped', '_prior', 'active', 'deleted', 'edited', 'undone', 'unitSet', 'resetAt', 'resetIds']);
const ORDER = 'routineOrder';

const TYPES = { workout: 'workouts', routine: 'routines' };   // what "restores" may name

const unitOf = S => (S?.unit === 'lb' ? 'lb' : 'kg');
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v);
const list = v => (Array.isArray(v) ? v : []);
const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const META = new Set(['_ts', '_f', '_u']);

/** Whether two values say the same, whatever the order of their keys. "skip": keys left out at the top. */
function equal(a, b, skip = null) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!equal(a[i], b[i])) return false;
    return true;
  }
  let n = 0;
  for (const k in a) {
    if (skip?.has(k)) continue;
    n++;
    if (!Object.hasOwn(b, k) || !equal(a[k], b[k])) return false;
  }
  for (const k in b) if (!skip?.has(k)) n--;
  return n === 0;
}
const DAILY_META = new Set([...META, 't']);
const metaOf = key => (DAILY.has(key) ? DAILY_META : key in LISTS || STAMPED.has(key) ? META : null);
const canon = v => (Array.isArray(v) ? v.map(canon) : isMap(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
/** What a record says, as a hash: without its stamps; null for one that is not there. */
function hashOf(key, v) {
  if (v === undefined) return null;
  const skip = metaOf(key);
  const bare = skip && isMap(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !skip.has(k))) : v;
  return crypto.createHash('sha256').update(JSON.stringify(canon(bare))).digest('base64url').slice(0, 22);
}

// A working weight without the day it is from, see undoState.
const loadHash = v => hashOf('exWeights', { w: v.w });

// A list by record key; a key that comes twice (two old workouts without an id) gets a number.
function byKey(key, xs) {
  const m = new Map();
  list(xs).forEach((x, at) => {
    if (!isMap(x)) return;
    let k = String(LISTS[key](x));
    if (m.has(k)) { let n = 2; while (m.has(k + '#' + n)) n++; k += '#' + n; }
    m.set(k, { x, at });
  });
  return m;
}
const label = (key, id, x) => {
  const name = typeof x?.name === 'string' ? x.name : '';
  const day = typeof x?.d === 'string' ? x.d : '';
  return [name, day].filter(Boolean).join(', ').slice(0, 120) || (key in LISTS || MAPS.has(key) ? String(id).slice(0, 80) : '');
};

/** What "next" changed of "cur": [{ key, id, what, label, before, at, value }], before undefined when new. */
export function diffState(cur, next) {
  const out = [];
  const a = cur || {};
  const note = (key, id, before, value, at) => out.push({
    key, id, what: before === undefined ? 'added' : value === undefined ? 'removed' : 'changed',
    label: label(key, id, value ?? before), before, value, ...(at != null ? { at } : {}),
    ...(key === ORDER ? { after: value } : {}),
  });
  for (const key of new Set([...Object.keys(a), ...Object.keys(next)])) {
    if (SKIP.has(key) || isPrivateKey(key)) continue;
    const p = a[key], n = next[key];
    if (key in LISTS) {
      const pm = byKey(key, p), nm = byKey(key, n), skip = metaOf(key);
      for (const [id, { x, at }] of pm) {
        const y = nm.get(id);
        if (!y) note(key, id, x, undefined, at);
        else if (!equal(x, y.x, skip)) note(key, id, x, y.x);
      }
      for (const [id, { x }] of nm) if (!pm.has(id)) note(key, id, undefined, x);
      if (key === 'routines' && cur && orderMoved(p, n)) note(ORDER, null, [...pm.keys()], [...nm.keys()]);
    } else if (MAPS.has(key)) {
      const pm = isMap(p) ? p : {}, nm = isMap(n) ? n : {}, skip = metaOf(key);
      for (const id of new Set([...Object.keys(pm), ...Object.keys(nm)])) {
        if (!equal(pm[id], nm[id], isMap(pm[id]) ? skip : null)) note(key, id, pm[id], nm[id]);
      }
    } else if (!equal(p, n)) note(key, null, p, n);
  }
  return out;
}

const WORDS = { workouts: 'workout', routines: 'routine', customEx: 'exercise', bodyweight: 'weigh-in', measurements: 'check-in', gymCards: 'gym card', equipProfiles: 'gym', dayPlan: 'day plan', week: 'week plan', exWeights: 'working weight', session: 'workout in progress', bodyNotes: 'wellbeing note' };
/** A line for a write nobody described: "workout changed: Push, 2026-12-29 (+2)". */
export function summaryOf(items, counts = null) {
  if (counts) return Object.entries(counts).map(([k, n]) => (WORDS[k] || k) + ': ' + n).join(', ').slice(0, 300);
  if (!items.length) return 'nothing changed';
  const x = items.find(i => i.key in LISTS) || items[0];
  const more = items.length - 1;
  return ((WORDS[x.key] || x.key) + ' ' + x.what + (x.label ? ': ' + x.label : '') + (more ? ' (+' + more + ')' : '')).slice(0, 300);
}

const catsOf = key => (key === 'session' ? ['session'] : key === ORDER ? ['plans'] : categoriesOf(key));
const seen = (key, scopes) => !scopes || catsOf(key).some(c => allows(scopes, c, 'view'));
/** The first right an undo of "entry" takes that "scopes" lack: { category, level }, or null. */
function lacking(entry, scopes) {
  if (!scopes) return null;
  for (const i of entry.items) {
    const cats = catsOf(i.key);
    if (!cats.some(c => allows(scopes, c, 'apply'))) return { category: cats[0] || null, level: 'apply' };
    if (i.what === 'added' && DELETE_GUARDED.has(i.key) && guardsDeletes(scopes)) return { category: 'delete', level: 'apply' };
  }
  // Only counts of it were kept: nothing to judge the rights by, and nothing to undo either.
  return null;
}

/** The working weights the write that deleted "workout" lowered, as they were, for putting the
 *  workout back exactly. Of several deleted at once each gets those set on its own day. */
function weightsWith(items, workout, several) {
  const ids = new Set(list(workout?.entries).map(e => String(e?.id)));
  const out = {};
  for (const i of items) {
    if (i.key === 'exWeights' && i.before !== undefined && ids.has(String(i.id)) && (!several || i.before?.d === workout.d)) out[i.id] = i.before;
  }
  return Object.keys(out).length ? out : null;
}

/** "fileOf(uid)" names the file, "write(file, text)" writes it durably. What reads or adds takes the
 *  profile's document "S" (or "cur") as it is stored, null when there is none. */
export function createJournal({ fileOf, write, now = Date.now }) {
  const books = new Map();                     // uid -> { changes, trash, reset }, each row with its own text
  const row = v => ({ v, s: JSON.stringify(v) });

  /* What a step from "a" to "b" replaced, small enough to go with every save: where the rows are
     that "a" did not have, and the rows (with their places) that "b" no longer has. */
  const lostBy = (a, b) => {
    const had = new Set(a), has = new Set(b);
    return { fresh: b.flatMap((r, i) => (had.has(r) ? [] : [i])), lost: a.flatMap((r, i) => (has.has(r) ? [] : [[i, r]])) };
  };
  const stepBack = (rows, d) => {
    const fresh = new Set(list(d?.fresh)), out = rows.filter((_, i) => !fresh.has(i));
    for (const [i, x] of list(d?.lost)) out.splice(i, 0, x);
    return out;
  };

  /* Whether the write that step "prev" went with is part of the history of the document "S". It is one
     of the write ids S names, unless it lies further back than S remembers. */
  const happened = (prev, S) => {
    const past = (S?._rev || 0) - prev.rev, ids = [...list(S?._wids), S?._wid].filter(Boolean);
    return past >= 0 && (typeof prev.wid !== 'string' || ids.includes(prev.wid) || past >= ids.length);
  };
  const resetOf = S => Number(S?.resetAt) || 0;
  /* Nothing from before "Reset everything" comes back out of here, whoever wrote the reset. Only that
     it is a later one than the journal knows counts, never how it compares to a line's own time: the
     stamp is of the clock of the device that asked. "reset" null: noted while no document could be read. */
  const heed = (b, S) => {
    if (S && b.reset === null) b.reset = resetOf(S);
    else if (S && resetOf(S) > b.reset) Object.assign(b, { changes: [], trash: [], reset: resetOf(S), stale: true });
    return b;
  };
  /* "S" is the document as it is stored: what the file says beyond it never happened (see the top). */
  function load(uid, S) {
    let b = books.get(uid);
    if (b) { books.delete(uid); books.set(uid, b); return heed(b, S); }
    let d = null;
    try { d = JSON.parse(fs.readFileSync(fileOf(uid), 'utf8')); } catch { /* none yet, or unreadable: starts over */ }
    const rev = S?._rev || 0;
    const ok = x => isMap(x) && (x.rev == null || x.rev <= rev);
    let changes = list(d?.changes), trash = list(d?.trash);
    const undone = isMap(d?.prev) && !happened(d.prev, S);
    if (undone) { changes = stepBack(changes, d.prev.changes); trash = stepBack(trash, d.prev.trash); }
    // "stale": the file still says what did not happen, and is put right before the next write.
    const said = changes.length + trash.length;
    changes = changes.filter(x => ok(x) && Array.isArray(x.items));
    trash = trash.filter(ok);
    const reset = undone ? d.prev.reset : d ? d.reset : null;
    b = heed({ changes: changes.map(row), trash: trash.map(row), reset: reset === null ? null : Number(reset) || 0, stale: undone || changes.length + trash.length < said }, S);
    // Without a document to hold it against (one that cannot be read just now) nothing is kept of this.
    if (!S && d) return b;
    books.set(uid, b);
    while (books.size > 50) books.delete(books.keys().next().value);
    return b;
  }
  function trim(b) {
    while (b.changes.length > KEEP) {
      const app = b.changes.filter(r => r.v.by.kind === 'app');
      b.changes.splice(b.changes.indexOf(app.length > KEEP_APP ? app[0] : b.changes[0]), 1);
    }
    // What the older ones held goes first, the app's before the rest; the lines themselves stay.
    let size = b.changes.reduce((n, r) => n + r.s.length, 0);
    for (const kind of ['app', null]) {
      b.changes = b.changes.map(r => {
        if (size <= MAX_BEFORE || r.v.lost || (kind && r.v.by.kind !== kind)) return r;
        const less = row(lose(r.v));
        size += less.s.length - r.s.length;
        return less;
      });
    }
    while (size > 2 * MAX_BEFORE && b.changes.length > 1) size -= b.changes.shift().s.length;
    const t = now();
    b.trash = b.trash.filter(r => t - r.v.at < TRASH_MS).slice(-TRASH_MAX);
    let held = b.trash.reduce((n, r) => n + r.s.length, 0);
    while (held > TRASH_BYTES) held -= b.trash.shift().s.length;
  }
  // Rows are never changed in place, only replaced: what a step back needs is the rows as they were.
  const lose = ({ inverse, discarded, result, ...v }) => ({ ...v, lost: true, items: v.items.map(({ before, after, at, h, hw, ...i }) => i) });
  const joined = rows => '[' + rows.map(r => r.s).join(',') + ']';
  const delta = ({ fresh, lost }) => '{"fresh":' + JSON.stringify(fresh) + ',"lost":[' + lost.map(([i, r]) => '[' + i + ',' + r.s + ']').join(',') + ']}';
  const text = (b, prev = '') => '{"v":1,"reset":' + b.reset + ',"changes":' + joined(b.changes) + ',"trash":' + joined(b.trash) + prev + '}';

  /* Makes "next" of the book and saves it, with the way back from the document "doc" beside it (null: a
     line that goes with no write of one). → { kept: on disk or not, rollback, commit }. What is not on
     disk is not in the book either, as after a restart; but with "wiped" (a reset) what was there
     before goes all the same, and from the disk before the next write. */
  function save(uid, b, next, doc = null, wiped = false) {
    const was = { changes: b.changes, trash: b.trash, reset: b.reset };
    Object.assign(b, next, doc && { reset: resetOf(doc) });
    trim(b);
    const prev = !doc ? '' : ',"prev":{"rev":' + doc._rev + ',"wid":' + JSON.stringify(doc._wid ?? null) + ',"reset":' + was.reset + ',"changes":' + delta(lostBy(was.changes, b.changes)) + ',"trash":' + delta(lostBy(was.trash, b.trash)) + '}';
    let kept = true;
    try { write(fileOf(uid), text(b, prev)); b.stale = false; }
    catch (e) {
      kept = false;
      if (wiped) b.stale = true; else Object.assign(b, was);
      console.error('journal: could not be written', e.message);
    }
    return {
      kept,
      rollback() {
        Object.assign(b, was);
        if (kept) { b.stale = true; tidy(uid, b); }
      },
      // The document is written: the way back goes with the next save, or now where it holds what
      // was meant to be gone.
      commit(now = false) { if (now && kept) try { write(fileOf(uid), text(b)); } catch { /* with the next */ } },
    };
  }
  /* Puts right a file that says what did not happen. Where that fails it is read back by its write, see the top. */
  function tidy(uid, b) {
    if (b.stale) try { write(fileOf(uid), text(b)); b.stale = false; } catch (e) { console.error('journal: could not be written', e.message); }
  }
  /* The lines with "v" in at its time, and what it undid marked. */
  function withLine(changes, v) {
    const undone = v.undoes ? changes.find(r => r.v.id === v.undoes) : null;
    // The undo of an undo: what that one took back stands again.
    const first = undone?.v.undoes;
    const out = changes.map(r => {
      if (r === undone) return row({ ...r.v, undone: v.id });
      if (first && r.v.id === first) { const { undone: _u, ...x } = r.v; return row(x); }
      return r;
    });
    const later = out.findIndex(r => r.v.at > v.at);
    out.splice(later < 0 ? out.length : later, 0, row(v));
    return out;
  }
  const newId = () => 'c_' + crypto.randomBytes(9).toString('base64url');

  /**
   * Notes the write of "next" over "cur" (both as stored). → { id, written, kept, rollback, commit },
   * or null when it changed nothing worth a line. "written": the line is on disk. "kept": so is a
   * copy of everything taken out. "by" { kind, name, id }, "change" what the writer says of it.
   */
  function record(uid, cur, next, { by, change = null, undoes = null } = {}) {
    const b = load(uid, cur);
    const reset = resetOf(next) > resetOf(cur);
    let items = reset ? [] : diffState(cur, next);
    // The write takes the revision of the one that never came, so nothing may speak of that any more.
    if (!items.length && !reset && !change?.idem) { tidy(uid, b); return null; }
    const removedElse = items.some(i => i.what === 'removed' && !TRASHED.has(i.key));
    const id = newId(), t = now();
    let v = { id, at: t, rev: next._rev, by: { kind: by.kind, name: by.name || '', id: by.id || null }, unit: unitOf(cur) };
    // "Reset everything" is meant: nothing from before it may come back out of here.
    let held = reset ? [] : b.trash, trash = [];
    if (!reset) {
      const out = items.filter(i => i.what === 'removed' && TRASHED.has(i.key));
      const several = out.filter(i => i.key === 'workouts').length > 1;
      trash = out.map(i => {
        const weights = i.key === 'workouts' ? weightsWith(items, i.before, several) : null;
        return { key: i.key, id: i.id, at: t, rev: next._rev, by: v.by, change: id, label: i.label, unit: v.unit, value: i.before, ...(weights ? { exWeights: weights } : {}) };
      });
      if (items.some(i => i.what === 'added' && TRASHED.has(i.key))) {
        const back = new Set(items.filter(i => i.what === 'added').map(i => i.key + '|' + i.id));
        held = held.filter(r => !back.has(r.v.key + '|' + r.v.id));
      }
    }
    if (items.length > MAX_ITEMS || !cur) {
      v.counts = {};
      for (const i of items) v.counts[i.key] = (v.counts[i.key] || 0) + 1;
      items = [];
      v.lost = true;
    }
    v.items = items.map(({ value, ...i }) => ({ ...i, h: hashOf(i.key, value), ...(i.key === 'exWeights' && isMap(value) ? { hw: loadHash(value) } : {}) }));
    v.summary = change?.summary || (reset ? 'profile reset' : !cur ? 'first sync' : summaryOf(v.items, v.counts));
    // A switch of the unit is the app's to take back: every load in the profile goes with it.
    if (reset || (cur && unitOf(cur) !== unitOf(next))) v = lose(v);
    if (change?.tool) v.tool = change.tool;
    if (undoes) v.undoes = undoes;
    if (JSON.stringify(v).length > MAX_ENTRY) v = lose(v);
    if (change?.idem) { v.idem = change.idem; if (change.result !== undefined) v.result = change.result; }
    const taken = trash.map(row);
    const saved = save(uid, b, { changes: withLine(reset ? [] : b.changes, v), trash: [...held, ...taken] }, next, reset);
    // Removed workouts and routines have their copy in the bin, anything else only in the line.
    const line = b.changes.find(r => r.v.id === id);
    const copied = taken.every(r => b.trash.includes(r)) && !!line && (!line.v.lost || !removedElse);
    return { id, ...saved, written: saved.kept, kept: saved.kept && copied, commit: () => saved.commit(reset) };
  }

  /** What a phone made of a batch (active-session.js), as a line of its own; undone through it too.
   *  Told twice it is one line. Throws when it cannot be kept, to be told again later. */
  function recordSession(uid, S, r) {
    const b = load(uid, S);
    const known = b.changes.find(x => x.v.batch === r.id);
    if (known) return known.v.id;
    // The key an undo was asked with stays with it: a repeat finds it here, whatever came since.
    const idem = r.undoes && r.idem ? { key: r.idem.key, hash: r.idem.hash } : null;
    let v = {
      id: newId(), at: r.at || now(), rev: null, by: { kind: r.by?.kind || 'mcp', name: r.by?.name || '', id: idem ? r.idem.by : null },
      ...(r.unit ? { unit: r.unit } : {}), ...(idem ? { idem } : {}),
      summary: r.summary || r.ops.map(o => o.op).slice(0, 5).join(', '),
      items: [{ key: 'session', id: r.sessionId || null, what: r.discarded ? 'removed' : 'changed', label: '' }],
      batch: r.id, ...(r.status === 'partial' ? { partial: true } : {}),
      ...(list(r.inverse).length ? { inverse: r.inverse } : {}), ...(r.discarded ? { discarded: r.discarded } : {}),
      ...(r.undoes ? { undoes: r.undoes } : {}),
    };
    if (!v.inverse && !v.discarded) v.lost = true;
    if (JSON.stringify(v).length > 4 * MAX_ENTRY) v = lose(v);
    const saved = save(uid, b, { changes: withLine(b.changes, v) });
    if (!saved.kept) { saved.rollback(); throw new Error('not written'); }
    return v.id;
  }

  const find = (b, pick) => { for (let i = b.changes.length - 1; i >= 0; i--) if (pick(b.changes[i].v)) return b.changes[i].v; return null; };
  const visible = (v, scopes) => {
    const items = v.items.filter(i => seen(i.key, scopes));
    const counts = v.counts && Object.fromEntries(Object.entries(v.counts).filter(([k]) => seen(k, scopes)));
    return { items, counts, all: items.length === v.items.length && (!counts || Object.keys(counts).length === Object.keys(v.counts).length) };
  };
  function show(v, scopes) {
    const { items, counts, all } = visible(v, scopes);
    return {
      id: v.id, at: v.at, rev: v.rev, by: { kind: v.by.kind, name: v.by.name }, ...(v.tool ? { tool: v.tool } : {}),
      // The writer's own words may name what this token does not see.
      summary: all ? v.summary : summaryOf(items, counts && Object.keys(counts).length ? counts : null),
      items: items.map(({ key, id, what, label: l }) => ({ key, id, what, label: l })), ...(counts && Object.keys(counts).length ? { counts } : {}),
      undoable: !v.lost && !v.undone, ...(v.undone ? { undone: v.undone } : {}), ...(v.undoes ? { undoes: v.undoes } : {}), ...(v.partial ? { partial: true } : {}),
    };
  }

  /** GET .../changes, newest first, as far as "scopes" see (null: the owner's session). */
  function read(uid, S, { limit = 20, idem = null, deleted = false, scopes = null, who = null } = {}) {
    const b = load(uid, S);
    trim(b);
    const n = Math.min(KEEP, Math.max(1, Math.floor(+limit) || 20));
    let rows = b.changes.map(r => r.v).reverse();
    if (idem != null) rows = rows.filter(v => v.idem?.key === idem && v.by.id === who);
    const out = rows.filter(v => { const s = visible(v, scopes); return !scopes || s.items.length || (s.counts && Object.keys(s.counts).length); })
      .slice(0, n).map(v => ({ ...show(v, scopes), ...(idem != null ? { idem: v.idem, result: v.result ?? null } : {}) }));
    if (!deleted) return { changes: out };
    return {
      changes: out,
      deleted: b.trash.map(r => r.v).reverse().filter(v => seen(v.key, scopes)).slice(0, n)
        .map(v => ({ key: v.key, id: v.id, at: v.at, until: v.at + TRASH_MS, by: { kind: v.by.kind, name: v.by.name }, change_id: v.change, label: v.label, unit: v.unit || null, value: v.value, ...(v.exWeights ? { exWeights: v.exWeights } : {}) })),
    };
  }

  /** A request already answered: null, { mismatch } or { entry }. "who" is the credential it came with. */
  function replay(uid, S, idem, who) {
    if (!idem) return null;
    const v = find(load(uid, S), x => x.idem?.key === idem.key && x.by.id === who);
    if (!v) return null;
    return v.idem.hash === idem.hash ? { entry: v } : { mismatch: true };
  }

  /**
   * The entry an undo is about, checked: { entry, since: those after it } or { refuse: { status, body } }.
   * Without an id, the last change by MCP that still stands.
   */
  function target(uid, S, { id = null, scopes = null } = {}) {
    const no = (status, code, error, extra) => ({ refuse: { status, body: { error, code, ...extra } } });
    const v = find(load(uid, S), x => (id != null ? x.id === id : x.by.kind === 'mcp' && !x.undone && !x.undoes));
    if (!v || (id != null && scopes && !visible(v, scopes).items.length && v.items.length)) return id != null ? no(404, 'unknown-change', 'no such change') : no(404, 'nothing-to-undo', 'there is no change by an assistant to undo');
    const miss = lacking(v, scopes);
    if (miss) return { miss, entry: v };
    if (v.undone) return no(409, 'already-undone', 'this change was undone already', { undone: v.undone });
    if (v.lost || (!v.items.length && !v.inverse)) return no(409, 'not-undoable', 'what this change replaced is no longer kept', { change_id: v.id });
    const rows = load(uid, S).changes;
    return { entry: v, since: rows.slice(rows.findIndex(r => r.v === v) + 1).map(r => r.v) };
  }

  /** Whether { type, id } still lies in the bin beside the document "S", as far as "scopes" see it. */
  function holds(uid, S, { type, id }, scopes = null) {
    const t = now(), key = TYPES[type];
    return seen(key, scopes) && load(uid, S).trash.some(r => r.v.key === key && r.v.id === id && t - r.v.at < TRASH_MS);
  }

  function drop(uid) {
    books.delete(uid);
    try { fs.unlinkSync(fileOf(uid)); } catch { /* never had one */ }
  }
  /** Whether "scopes" see all of an entry, so its stored answer may go to them. */
  const sees = (v, scopes) => !scopes || visible(v, scopes).all;
  return { record, recordSession, read, replay, target, holds, drop, sees };
}

/** The records of a document as undo looks them up: value by key and id. */
function valueOf(S, key, id) {
  if (key === ORDER) return list(S.routines).map(r => String(r?.id));
  if (key in LISTS) return byKey(key, S[key]).get(id)?.x;
  if (MAPS.has(key)) return isMap(S[key]) && Object.hasOwn(S[key], id) ? S[key][id] : undefined;
  return S[key];
}

/** Whether an entry was made in another unit than the profile has now. */
export const otherUnit = (cur, entry) => !!entry.unit && entry.unit !== unitOf(cur);

// The history is read by its order, by day and start: a workout that moves goes to its own place.
const later = (a, b) => (a.d !== b.d ? String(a.d) > String(b.d) : Number(a.start) > Number(b.start));
function placeWorkout(xs, w, at = xs.length) {
  const n = Math.min(at, xs.length);
  const fits = !(n > 0 && later(xs[n - 1], w)) && !(n < xs.length && later(w, xs[n]));
  const i = fits ? n : xs.findIndex(x => later(x, w));
  xs.splice(i < 0 ? xs.length : i, 0, w);
}

/* The time of day of "ms" in "zone", 'HH:MM', when that is on day "d"; null otherwise or without a zone. */
function timeOn(d, ms, zone) {
  if (!zone || !(ms > 0)) return null;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}` === d ? `${p.hour}:${p.minute}` : null;
  } catch { return null; }
}
/**
 * A day's weigh-ins "v" as an undo puts them back over "x", what the day holds now (null: nothing).
 * Mutates v. Devices merge a day reading by reading (frontend lib/weigh-ins.js), so the day's own
 * stamp is not enough: a reading the undo takes out is marked removed, one it brings back or
 * corrects is stamped "at", and any other keeps its stamp. A day from before readings (no "ins") is
 * one reading, '0', timed by its old stamp, so it gets that written down before the stamp moves on.
 */
function dayBack(v, x, at, zone) {
  const stamp = r => Number(r?.t) || 0;
  const reading = day => ({ id: '0', at: timeOn(day.d, stamp(day), zone), w: day.w, t: stamp(day), ...(day.src ? { src: day.src } : {}) });
  const now = new Map((!x ? [] : Array.isArray(x.ins) ? x.ins : [reading(x)]).map(r => [String(r?.id), r]));
  if (!Array.isArray(v.ins)) {
    // The same stamp: the change left this reading alone and only wrote down its time.
    const kept = now.get('0');
    v.ins = [kept && stamp(kept) === stamp(v) && kept.w === v.w ? clone(kept) : reading(v)];
  }
  const skip = new Set(['t']);
  v.ins = v.ins.map(r => { const y = now.get(String(r?.id)); return y && equal(y, r, skip) ? clone(y) : { ...r, t: at }; });
  const back = new Set(v.ins.map(r => String(r?.id)));
  const gone = { ...(isMap(v.gone) ? v.gone : {}) };
  for (const [id, t] of Object.entries(isMap(x?.gone) ? x.gone : {})) gone[id] = Math.max(Number(gone[id]) || 0, Number(t) || 0);
  for (const id of now.keys()) gone[id] = at;
  for (const id of back) delete gone[id];
  if (Object.keys(gone).length) v.gone = gone; else delete v.gone;
  // The time its readings and marks explain, as every device takes any other for an older app's edit.
  v.t = Math.max(...v.ins.map(stamp), ...Object.values(gone).map(Number), stamp(x));
}

// What the working weights (exWeights) need of the app's own rules: which load of an exercise is the
// better one, and the best a workout holds. Hand copies of beatsWeight (exercises.js, the ids are the
// catalogue's assistance machines) and bestWeightForEntry (history.js), compared by
// frontend/src/lib/kept-weight-parity.test.js.
const ASSISTED = new Set(['0009', '0015', '0017', '0019', '0572', '1027', '1431', '1432', '2364', '2749']);
function assisted(S, id) {
  const own = list(S.customEx).find(e => String(e?.id) === id);
  if (!own) return ASSISTED.has(id);
  return typeof own.assisted === 'boolean' ? own.assisted : own.eq === 'leverage machine' && /\bassist(ed)?\b/i.test(String(own.n || ''));
}
const beats = (less, w, prev) => w > 0 && (!(prev > 0) || (less ? w < prev : w > prev));
const warmup = s => (s.phase ? /^warm[-_]?up$/i.test(String(s.phase).trim()) : s.warmup === true);
/** The best load "workout" holds for the exercise, 0 for none. */
export function bestLoad(S, workout, id) {
  const less = assisted(S, id);
  let best = 0;
  for (const e of list(workout?.entries)) {
    if (String(e?.id) !== id) continue;
    const sets = list(e.sets).filter(isMap), mode = s => s.mode || e.target?.mode || (s.sec != null || s.min != null ? 'time' : 'reps');
    const done = sets.filter(s => !warmup(s)).flatMap(s => (s.sides?.L && s.sides?.R ? [s.sides.L, s.sides.R] : [s]).filter(x => x.done === true).map(x => [mode(s), Number(x.w)]));
    const reps = done.filter(([m]) => m === 'reps');
    const loads = (reps.length ? reps : done).map(([, w]) => w).filter(w => Number.isFinite(w) && (w > 0 || !less));
    // A record from before sets carried their loads says only its top one.
    const top = loads.length || sets.some(warmup) || [e.target || {}, ...sets].some(s => mode(s) !== 'reps') ? loads : [Number(e.topW)];
    for (const w of top) if (beats(less, w, best)) best = w;
  }
  return best;
}
const bestLeft = (S, id) => {
  const less = assisted(S, id);
  let best;
  for (const w of list(S.workouts)) { const top = bestLoad(S, w, id); if (beats(less, top, best?.w)) best = { w: top, d: w.d }; }
  return best;
};
/* The working weight "kept" once the workout "was" reads as "now" (undefined: gone), as an edit in the
   app settles it (session-edit.js): it goes with the workout it came from, any other stays. */
function settled(S, id, kept, was, now) {
  if (!isMap(kept) || !(kept.w > 0)) return kept;
  const less = assisted(S, id), from = bestLoad(S, was, id), to = bestLoad(S, now, id);
  if (kept.w !== from) return kept;
  if (beats(less, from, to)) return bestLeft(S, id);
  return kept.d === was.d && beats(less, to, from) ? { w: to, d: now.d } : kept;
}
/* "before", the working weight an undo gives back, with what the workouts did since: the undone change
   may have hidden them all, as its own weight was the better one. "since" are the later entries. */
function keptSince(S, id, before, entry, since) {
  const mine = new Set(entry.items.filter(i => i.key === 'workouts').map(i => i.id)), was = new Map();
  for (const v of since) for (const i of v.items) {
    if (i.key !== 'workouts' || mine.has(i.id) || was.has(i.id)) continue;
    was.set(i.id, i.what === 'added' ? null : i.before);
  }
  let kept = before;
  for (const [k, w] of was) if (w) kept = settled(S, id, kept, w, valueOf(S, 'workouts', k));
  const less = assisted(S, id);
  for (const [k, w] of was) {
    const now = w === null ? valueOf(S, 'workouts', k) : null, top = now ? bestLoad(S, now, id) : 0;
    if (beats(less, top, isMap(kept) ? kept.w : Number(kept) || 0)) kept = { w: top, d: now.d };
  }
  return kept;
}

/**
 * "cur" with the records of "entry" as they were before it, stamped at "at" so that every device's
 * merge takes them over what the entry wrote. → { next }, { conflicts: [items] }, or { unit } when
 * the entry holds loads in another unit than the profile has now: its numbers would lie.
 * "since": the entries after it, which say what the working weights would be without it.
 */
export function undoState(cur, entry, at, since = []) {
  if (otherUnit(cur, entry)) return { unit: entry.unit };
  // An order still stands while the routines both know follow each other the way it left them.
  const ids = xs => list(xs).map(id => ({ id }));
  // A device that merges a changed workout reads its working weights from the history again (older
  // apps in every merge, sync-merge.js correctedExWeight): the same weight, with the day of the
  // very workout this entry changed. That is no change of anybody's.
  const days = new Set(entry.items.filter(i => i.key === 'workouts').map(i => valueOf(cur, 'workouts', i.id)?.d).filter(Boolean));
  const readAgain = (i, v) => i.key === 'exWeights' && !!i.hw && isMap(v) && days.has(v.d) && loadHash(v) === i.hw;
  const moved = i => {
    if (i.key === ORDER) return orderMoved(ids(i.after), ids(valueOf(cur, ORDER)));
    const v = valueOf(cur, i.key, i.id);
    return hashOf(i.key, v) !== i.h && !readAgain(i, v);
  };
  const conflicts = entry.items.filter(moved);
  if (conflicts.length) return { conflicts: conflicts.map(({ key, id, what, label: l }) => ({ key, id, what, label: l })) };
  const next = clone(cur);
  const zone = cur.tz || cur.reminder?.tz || cur.checkinReminder?.tz || null;
  let order = null;
  // Entries taken out of a list go back lowest place first, so each finds its own.
  for (const i of [...entry.items].sort((x, y) => (x.at ?? 0) - (y.at ?? 0))) {
    const { key, id, before } = i;
    const v = clone(before);
    if (key === ORDER) { order = before; continue; }
    if (key in LISTS) {
      const xs = Array.isArray(next[key]) ? next[key] : (next[key] = []);
      const x = byKey(key, xs).get(id)?.x;
      if (v === undefined) next[key] = xs.filter(y => y !== x);
      else if (x) {
        // The stamps stay the current ones: older ones would read as a copy that missed a change
        // (sync-stamps.js), and stampPut stamps what differs.
        for (const m of META) if (m in x) v[m] = x[m]; else delete v[m];
        if (key === 'bodyweight') dayBack(v, x, at, zone);
        else if (DAILY.has(key)) v.t = at;
        const n = xs.indexOf(x);
        if (key === 'workouts' && (x.d !== v.d || x.start !== v.start)) { xs.splice(n, 1); placeWorkout(xs, v, n); }
        else xs[n] = v;
      } else {
        if (key === 'bodyweight') dayBack(v, null, at, zone);
        else if (DAILY.has(key)) v.t = at;
        if (key === 'workouts') placeWorkout(xs, v, i.at);
        else xs.splice(Math.min(i.at ?? xs.length, xs.length), 0, v);
      }
    } else if (MAPS.has(key)) {
      const m = isMap(next[key]) ? next[key] : (next[key] = {});
      // A map merged by each entry's own time holds a removal as an entry with only the time.
      if (STAMPED.has(key)) m[id] = v === undefined ? { _ts: at } : isMap(v) ? { ...v, _ts: at } : v;
      else if (v === undefined) delete m[id];
      else m[id] = v;
    } else if (v !== undefined) next[key] = v;
    else {
      // A setting that is gone carries no stamp of its own but this one (stampPut stamps values).
      delete next[key];
      next.edited = { ...(isMap(next.edited) ? next.edited : {}), [key]: at };
    }
  }
  // The working weights last, from the workouts as they are now: what the rest of the training and
  // its later changes make of them without this entry.
  const weights = isMap(next.exWeights) ? next.exWeights : null;
  const weigh = (id, v) => { if (v === undefined) delete weights[id]; else weights[id] = v; };
  const own = new Set(entry.items.filter(i => i.key === 'exWeights').map(i => String(i.id)));
  if (weights) {
    for (const id of own) weigh(id, keptSince(next, id, weights[id], entry, since));
    for (const i of entry.items) {
      const was = i.key === 'workouts' ? valueOf(cur, 'workouts', i.id) : null;
      // A weight a merge took from the entry's workout (sync-merge.js) goes with it too.
      for (const id of new Set(list(was?.entries).map(e => String(e?.id)))) {
        if (own.has(id) || weights[id]?.d !== was.d) continue;
        const now = valueOf(next, 'workouts', i.id);
        if (beats(assisted(next, id), bestLoad(next, was, id), bestLoad(next, now, id))) weigh(id, settled(next, id, weights[id], was, now));
      }
    }
  }
  if (order) {
    const pos = new Map(order.map((k, n) => [k, n]));
    next.routines = list(next.routines).map((r, n) => ({ r, n, p: pos.get(String(r?.id)) ?? null }))
      .sort((x, y) => (x.p == null || y.p == null ? x.n - y.n : x.p - y.p)).map(x => x.r);
  }
  return { next };
}

/** What a writer says of its change, cleaned: { via, tool, summary, idem, result, require_journal,
 *  restores }; false when malformed. */
export function cleanChange(v, idemOf) {
  if (v == null) return null;
  if (!isMap(v)) return false;
  const idem = idemOf(v.idem);
  if (idem === false) return false;
  const r = v.restores ?? null;
  if (r !== null && !(isMap(r) && Object.hasOwn(TYPES, r.type) && typeof r.id === 'string' && r.id)) return false;
  if (v.require_journal != null && typeof v.require_journal !== 'boolean') return false;
  const str = (x, n) => (typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
  const small = v.result !== undefined && JSON.stringify(v.result).length <= MAX_RESULT;
  return { via: v.via === 'mcp' ? 'mcp' : null, tool: str(v.tool, 60), summary: str(v.summary, 300), idem, ...(small ? { result: v.result } : {}),
    ...(v.require_journal ? { require_journal: true } : {}), ...(r ? { restores: { type: r.type, id: r.id } } : {}) };
}
