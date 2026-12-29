/* The journal of a profile: who changed what, when, and what it was before (docs/API_TOKENS.md).
 *
 *   diffState(cur, next)      what one write changed, record by record
 *   createJournal(...)        the stored list: record, replay (idempotency), list, undo
 *
 * Kept beside the document in DATA_DIR/changes-<uid>.json, by the server alone. commitState notes
 * every write here before it writes the document, so an entry is on disk whenever its write is;
 * one whose write never came (a crash in between) names a revision the document does not have and
 * is dropped when the file is read. A journal that cannot be written costs its entry, never the
 * write itself.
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

/** "fileOf(uid)" names the file, "write(file, text)" writes it durably. */
export function createJournal({ fileOf, write, now = Date.now }) {
  const books = new Map();                     // uid -> { changes, trash }, each row with its own text
  const row = v => ({ v, s: JSON.stringify(v) });
  const again = r => { r.s = JSON.stringify(r.v); };

  /* "rev" is the document's: what the file says about later ones never happened (see the top). */
  function load(uid, rev) {
    let b = books.get(uid);
    if (b) { books.delete(uid); books.set(uid, b); return b; }
    let d = null;
    try { d = JSON.parse(fs.readFileSync(fileOf(uid), 'utf8')); } catch { /* none yet, or unreadable: starts over */ }
    const ok = x => isMap(x) && (x.rev == null || x.rev <= rev);
    b = { changes: list(d?.changes).filter(x => ok(x) && Array.isArray(x.items)).map(row), trash: list(d?.trash).filter(ok).map(row) };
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
      for (const r of b.changes) {
        if (size <= MAX_BEFORE) break;
        if (r.v.lost || (kind && r.v.by.kind !== kind)) continue;
        size -= r.s.length;
        lose(r.v);
        again(r);
        size += r.s.length;
      }
    }
    while (size > 2 * MAX_BEFORE && b.changes.length > 1) size -= b.changes.shift().s.length;
    const t = now();
    b.trash = b.trash.filter(r => t - r.v.at < TRASH_MS).slice(-TRASH_MAX);
    let held = b.trash.reduce((n, r) => n + r.s.length, 0);
    while (held > TRASH_BYTES) held -= b.trash.shift().s.length;
  }
  function lose(v) {
    v.lost = true;
    delete v.inverse; delete v.discarded; delete v.result;
    v.items = v.items.map(({ before, after, at, h, ...i }) => i);
  }
  const text = b => '{"v":1,"changes":[' + b.changes.map(r => r.s).join(',') + '],"trash":[' + b.trash.map(r => r.s).join(',') + ']}';

  /* Puts "v" in and saves. The answer takes it out again, for a document that could not be written. */
  function add(uid, b, v, trash = []) {
    const kept = { changes: b.changes, trash: b.trash };
    const undone = v.undoes ? b.changes.find(r => r.v.id === v.undoes) : null;
    const was = undone && { undone: undone.v.undone };
    b.changes = [...b.changes, row(v)];
    b.trash = [...b.trash, ...trash.map(row)];
    if (undone) {
      undone.v.undone = v.id;
      again(undone);
      // The undo of an undo: what that one took back stands again.
      const first = undone.v.undoes && b.changes.find(r => r.v.id === undone.v.undoes);
      if (first) { delete first.v.undone; again(first); }
    }
    trim(b);
    try { write(fileOf(uid), text(b)); }
    catch (e) { console.error('journal: could not be written', e.message); }
    return () => {
      Object.assign(b, kept);
      if (undone) { undone.v.undone = was.undone; again(undone); }
      try { write(fileOf(uid), text(b)); } catch { /* read back by revision, see the top */ }
    };
  }
  const newId = () => 'c_' + crypto.randomBytes(9).toString('base64url');

  /**
   * Notes the write of "next" over "cur" (both as stored). → { id, rollback }, or null when it
   * changed nothing worth a line. "by" { kind, name, id }, "change" what the writer says of it.
   */
  function record(uid, cur, next, { by, change = null, undoes = null } = {}) {
    const b = load(uid, cur?._rev || 0);
    const reset = (Number(next.resetAt) || 0) > (Number(cur?.resetAt) || 0);
    let items = reset ? [] : diffState(cur, next);
    if (!items.length && !reset && !change?.idem) return null;
    const id = newId(), t = now();
    const v = { id, at: t, rev: next._rev, by: { kind: by.kind, name: by.name || '', id: by.id || null } };
    let trash = [];
    if (reset) {
      // "Reset everything" is meant: nothing from before it may come back out of here.
      b.changes = []; b.trash = [];
    } else {
      const out = items.filter(i => i.what === 'removed' && TRASHED.has(i.key));
      const several = out.filter(i => i.key === 'workouts').length > 1;
      trash = out.map(i => {
        const weights = i.key === 'workouts' ? weightsWith(items, i.before, several) : null;
        return { key: i.key, id: i.id, at: t, rev: next._rev, by: v.by, change: id, label: i.label, value: i.before, ...(weights ? { exWeights: weights } : {}) };
      });
      if (items.some(i => i.what === 'added' && TRASHED.has(i.key))) {
        const back = new Set(items.filter(i => i.what === 'added').map(i => i.key + '|' + i.id));
        b.trash = b.trash.filter(r => !back.has(r.v.key + '|' + r.v.id));
      }
    }
    if (items.length > MAX_ITEMS || !cur) {
      v.counts = {};
      for (const i of items) v.counts[i.key] = (v.counts[i.key] || 0) + 1;
      items = [];
      v.lost = true;
    }
    v.items = items.map(({ value, ...i }) => ({ ...i, h: hashOf(i.key, value) }));
    v.summary = change?.summary || (reset ? 'profile reset' : !cur ? 'first sync' : summaryOf(v.items, v.counts));
    if (reset) v.lost = true;
    if (change?.tool) v.tool = change.tool;
    if (undoes) v.undoes = undoes;
    if (JSON.stringify(v).length > MAX_ENTRY) lose(v);
    if (change?.idem) { v.idem = change.idem; if (change.result !== undefined) v.result = change.result; }
    return { id, rollback: add(uid, b, v, trash) };
  }

  /** What a phone made of a batch (active-session.js), as a line of its own; undone through it too. */
  function recordSession(uid, rev, r) {
    const b = load(uid, rev);
    const v = {
      id: newId(), at: now(), rev: null, by: { kind: r.by?.kind || 'mcp', name: r.by?.name || '', id: null },
      summary: r.summary || r.ops.map(o => o.op).slice(0, 5).join(', '),
      items: [{ key: 'session', id: r.sessionId || null, what: r.discarded ? 'removed' : 'changed', label: '' }],
      batch: r.id, ...(r.status === 'partial' ? { partial: true } : {}),
      ...(list(r.inverse).length ? { inverse: r.inverse } : {}), ...(r.discarded ? { discarded: r.discarded } : {}),
      ...(r.undoes ? { undoes: r.undoes } : {}),
    };
    if (!v.inverse && !v.discarded) v.lost = true;
    if (JSON.stringify(v).length > 4 * MAX_ENTRY) lose(v);
    add(uid, b, v);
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
  function read(uid, rev, { limit = 20, idem = null, deleted = false, scopes = null, who = null } = {}) {
    const b = load(uid, rev);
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
        .map(v => ({ key: v.key, id: v.id, at: v.at, until: v.at + TRASH_MS, by: { kind: v.by.kind, name: v.by.name }, change_id: v.change, label: v.label, value: v.value, ...(v.exWeights ? { exWeights: v.exWeights } : {}) })),
    };
  }

  /** A request already answered: null, { mismatch } or { entry }. "who" is the credential it came with. */
  function replay(uid, rev, idem, who) {
    if (!idem) return null;
    const v = find(load(uid, rev), x => x.idem?.key === idem.key && x.by.id === who);
    if (!v) return null;
    return v.idem.hash === idem.hash ? { entry: v } : { mismatch: true };
  }

  /**
   * The entry an undo is about, checked: { entry } or { refuse: { status, body } }. Without an id,
   * the last change by MCP that still stands.
   */
  function target(uid, rev, { id = null, scopes = null } = {}) {
    const no = (status, code, error, extra) => ({ refuse: { status, body: { error, code, ...extra } } });
    const v = find(load(uid, rev), x => (id != null ? x.id === id : x.by.kind === 'mcp' && !x.undone && !x.undoes));
    if (!v || (id != null && scopes && !visible(v, scopes).items.length && v.items.length)) return id != null ? no(404, 'unknown-change', 'no such change') : no(404, 'nothing-to-undo', 'there is no change by an assistant to undo');
    const miss = lacking(v, scopes);
    if (miss) return { miss, entry: v };
    if (v.undone) return no(409, 'already-undone', 'this change was undone already', { undone: v.undone });
    if (v.lost || (!v.items.length && !v.inverse)) return no(409, 'not-undoable', 'what this change replaced is no longer kept', { change_id: v.id });
    return { entry: v };
  }

  function drop(uid) {
    books.delete(uid);
    try { fs.unlinkSync(fileOf(uid)); } catch { /* never had one */ }
  }
  /** Whether "scopes" see all of an entry, so its stored answer may go to them. */
  const sees = (v, scopes) => !scopes || visible(v, scopes).all;
  return { record, recordSession, read, replay, target, drop, sees };
}

/** The records of a document as undo looks them up: value by key and id. */
function valueOf(S, key, id) {
  if (key === ORDER) return list(S.routines).map(r => String(r?.id));
  if (key in LISTS) return byKey(key, S[key]).get(id)?.x;
  if (MAPS.has(key)) return isMap(S[key]) && Object.hasOwn(S[key], id) ? S[key][id] : undefined;
  return S[key];
}

/**
 * "cur" with the records of "entry" as they were before it, stamped at "at" so that every device's
 * merge takes them over what the entry wrote. → { next } or { conflicts: [items] }.
 */
export function undoState(cur, entry, at) {
  // An order still stands while the routines both know follow each other the way it left them.
  const ids = xs => list(xs).map(id => ({ id }));
  const conflicts = entry.items.filter(i => (i.key === ORDER ? orderMoved(ids(i.after), ids(valueOf(cur, ORDER))) : hashOf(i.key, valueOf(cur, i.key, i.id)) !== i.h));
  if (conflicts.length) return { conflicts: conflicts.map(({ key, id, what, label: l }) => ({ key, id, what, label: l })) };
  const next = clone(cur);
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
        if (DAILY.has(key)) v.t = at;
        xs[xs.indexOf(x)] = v;
      } else {
        if (DAILY.has(key)) v.t = at;
        xs.splice(Math.min(i.at ?? xs.length, xs.length), 0, v);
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
  if (order) {
    const pos = new Map(order.map((k, n) => [k, n]));
    next.routines = list(next.routines).map((r, n) => ({ r, n, p: pos.get(String(r?.id)) ?? null }))
      .sort((x, y) => (x.p == null || y.p == null ? x.n - y.n : x.p - y.p)).map(x => x.r);
  }
  return { next };
}

/** What a writer says of its change, cleaned: { via, tool, summary, idem, result }; false when malformed. */
export function cleanChange(v, idemOf) {
  if (v == null) return null;
  if (!isMap(v)) return false;
  const idem = idemOf(v.idem);
  if (idem === false) return false;
  const str = (x, n) => (typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
  const small = v.result !== undefined && JSON.stringify(v.result).length <= MAX_RESULT;
  return { via: v.via === 'mcp' ? 'mcp' : null, tool: str(v.tool, 60), summary: str(v.summary, 300), idem, ...(small ? { result: v.result } : {}) };
}
