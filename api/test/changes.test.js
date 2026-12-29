/* The journal's own rules (changes.js), without a server: what counts as a change, what an undo may
   put back, and how much is kept. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJournal, diffState, undoState, summaryOf, cleanChange, KEEP, MAX_ITEMS, TRASH_MS } from '../changes.js';
import { idemOf } from '../active-session.js';
import { stampPut } from '../sync-stamps.js';

const clone = v => JSON.parse(JSON.stringify(v));
const NOW = 1_800_000_000_000;
const DOC = () => ({
  _rev: 5, _ts: NOW - 1000, unit: 'kg', restSec: 90, edited: { restSec: NOW - 5000 },
  workouts: [
    { id: 'w1', d: '2026-12-01', name: 'Push', start: 1, end: 2, _ts: NOW - 9000, _f: { entries: NOW - 9000 }, entries: [{ id: '1', sets: [{ w: 50, r: 5, done: true }] }] },
    { id: 'w2', d: '2026-12-03', name: 'Pull', start: 3, end: 4, entries: [] },
  ],
  routines: [{ id: 'r1', name: 'A', ex: [] }, { id: 'r2', name: 'B', ex: [] }, { id: 'r3', name: 'C', ex: [] }],
  week: { 1: ['r1'] }, dayPlan: { '2026-12-30': 'r1' }, exWeights: { 1: { w: 50, d: '2026-12-01' } },
  bodyweight: [{ d: '2026-12-01', w: 80, t: NOW - 9000 }], gymNotes: { 'g|1': { text: 'Rack 2', _ts: NOW - 9000 } },
  dayPhotos: { h: { d: '2026-12-01' } }, coach: { chat: [{ id: 1 }] },
});
const MCP = { kind: 'mcp', name: 'Claude', id: 't_1' }, APP = { kind: 'app', name: 'phone', id: 'session' };

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { t: NOW };
  const make = () => createJournal({ fileOf: uid => path.join(dir, uid + '.json'), write: (f, s) => fs.writeFileSync(f, s), now: () => clock.t });
  // A write the way commitState does one: stamped, numbered, noted.
  const h = {
    dir, clock, make, j: make(), S: DOC(),
    write(by, mut, extra = {}) {
      const next = clone(h.S);
      const S = mut(next) || next;
      clock.t += 1000;
      stampPut(h.S, S, { overRead: true, knows: true, now: clock.t });
      S._rev = h.S._rev + 1;
      const noted = h.j.record('u', h.S, S, { by, ...extra });
      noted?.commit?.();
      h.S = S;
      return noted?.id ?? null;
    },
    undo(id) {
      const { entry, loads, refuse } = h.j.target('u', h.S, { id });
      if (refuse) return refuse.body;
      const r = undoState(h.S, entry, clock.t + 1, loads);
      if (r.conflicts) return r;
      return { id: h.write(MCP, () => r.next, { undoes: entry.id }) };
    },
  };
  return h;
}
// ("ins", "gone": how a day's weigh-ins came back has its own test.)
const says = S => { const { _rev, _ts, edited, deleted, _prior, _unstamped, ...rest } = clone(S); return JSON.parse(JSON.stringify(rest, (k, v) => (['_ts', '_f', '_u', 't', 'ins', 'gone'].includes(k) ? undefined : v))); };

test('a diff names records, and neither stamps nor what no token may see', () => {
  const a = DOC(), b = DOC();
  b._ts = b._rev = 9; b.edited = {}; b.workouts[0]._ts = 1; b.bodyweight[0].t = 5; b.gymNotes['g|1']._ts = 7;
  b.dayPhotos = {}; b.coach = null; b.active = { entries: [] };
  b.workouts[0] = Object.fromEntries(Object.entries(b.workouts[0]).reverse());
  assert.deepEqual(diffState(a, b), []);
  b.workouts[0].name = 'Push 2'; b.workouts.pop(); b.dayPlan['2026-12-31'] = ['r1', 'r2']; b.restSec = 60;
  b.routines.reverse();
  assert.deepEqual(diffState(a, b).map(i => [i.key, i.id, i.what]), [
    ['restSec', null, 'changed'], ['workouts', 'w1', 'changed'], ['workouts', 'w2', 'removed'],
    ['routineOrder', null, 'changed'], ['dayPlan', '2026-12-31', 'added'],
  ]);
  assert.equal(summaryOf(diffState(a, b)), 'workout changed: Push 2, 2026-12-01 (+4)');
});

test('an undo gives back exactly what was there: edited, added, removed, reordered, unset', t => {
  const h = setup(t);
  const before = says(h.S);
  const id = h.write(MCP, S => {
    S.workouts[0].entries[0].sets[0].w = 55; S.workouts[0].gymId = 'g'; delete S.workouts[0].end;
    S.workouts.splice(1, 1);
    S.workouts.push({ id: 'w3', d: '2026-12-05', entries: [] });
    S.routines = [S.routines[2], S.routines[0]];
    S.exWeights[1] = { w: 55, d: '2026-12-01' }; S.exWeights[2] = { w: 5 };
    S.bodyweight[0].w = 81; S.bodyweight.push({ d: '2026-12-02', w: 82, t: 1 });
    S.gymNotes['g|1'] = { text: 'Rack 3', _ts: h.clock.t };
    S.dayPlan = { '2026-12-31': 'r2' }; S.restSec = 60; S.queue = { label: 'x' };
  });
  assert.notDeepEqual(says(h.S), before);
  assert.ok(h.undo().id);
  assert.deepEqual(says(h.S), before);
  assert.ok(h.S.workouts[0]._ts > NOW, 'and stamped as the newest change');
  assert.ok(h.S.deleted.workouts.w2 < 0, 'an entry that came back is marked so');
  assert.equal(h.undo().code, 'nothing-to-undo', 'the undo is not undone by the next one');
  const list = h.j.read('u', h.S).changes;
  assert.equal(list[1].id, id);
  assert.equal(list[1].undone, list[0].id);
  assert.equal(h.undo(id).code, 'already-undone');
  // Named, an undo can be undone too, and the first change stands again.
  assert.ok(h.undo(list[0].id).id);
  assert.equal(h.S.workouts[0].entries[0].sets[0].w, 55);
  assert.equal(h.j.read('u', h.S).changes.find(c => c.id === id).undone, undefined);
});

test('a later change of the same record, by anyone, is a conflict; of another one it is not', t => {
  const h = setup(t);
  const id = h.write(MCP, S => { S.workouts[0].entries[0].sets[0].w = 55; S.dayPlan['2026-12-30'] = 'r2'; });
  h.write(APP, S => { S.workouts[1].name = 'Row day'; S.routines.push({ id: 'r4', name: 'D' }); });
  assert.equal(h.undo().conflicts, undefined);
  assert.equal(h.S.workouts[1].name, 'Row day');
  h.write(MCP, S => { S.workouts[0].entries[0].sets[0].w = 60; S.dayPlan['2026-12-30'] = 'r3'; });
  h.write(APP, S => { S.workouts[0].note = 'felt heavy'; });
  const r = h.undo();
  assert.deepEqual(r.conflicts.map(c => c.id), ['w1']);
  assert.equal(h.S.workouts[0].entries[0].sets[0].w, 60);
  assert.equal(h.S.dayPlan['2026-12-30'], 'r3', 'nothing of it went back');
  assert.ok(id);
  // An order set by MCP, then a new routine: still undoable. Reordered by the app: not.
  h.write(MCP, S => { S.routines.reverse(); });
  h.write(APP, S => { S.routines.push({ id: 'r5', name: 'E' }); });
  assert.ok(h.undo().id);
  assert.deepEqual(h.S.routines.map(x => x.id), ['r1', 'r2', 'r3', 'r4', 'r5']);
  h.write(MCP, S => { S.routines.reverse(); });
  h.write(APP, S => { S.routines.unshift(S.routines.pop()); });
  assert.deepEqual(h.undo().conflicts.map(c => c.key), ['routineOrder']);
});

test('it does not grow without end, and the app does not push the assistant out', t => {
  const h = setup(t);
  const first = h.write(MCP, S => { S.restSec = 1; }, { change: { idem: { key: 'k', hash: 'h' } } });
  for (let i = 0; i < 2 * KEEP; i++) h.write(APP, S => { S.restSec = 100 + i; });
  const list = h.j.read('u', h.S, { limit: 999 }).changes;
  assert.ok(list.length <= KEEP);
  assert.equal(list.at(-1).id, first);
  assert.ok(h.j.replay('u', h.S, { key: 'k', hash: 'h' }, 't_1').entry);
  // Big records: the oldest lose what they held, not their line.
  for (let i = 0; i < 40; i++) h.write(APP, S => { S.workouts[0].note = String(i).repeat(50000); });
  assert.ok(fs.statSync(path.join(h.dir, 'u.json')).size < 4 * 1024 * 1024);
  const after = h.j.read('u', h.S, { limit: 999 }).changes;
  assert.ok(after[0].undoable);
  assert.ok(!after.at(-1).undoable || after.at(-1).id === first);
});

test('an import, a first sync and a reset keep no records; a reset empties the journal', t => {
  const h = setup(t);
  h.write(MCP, S => { S.workouts.splice(0, 1); });
  const id = h.write(APP, S => { for (let i = 0; i < MAX_ITEMS + 1; i++) S.workouts.push({ id: 'i' + i, d: '2025-01-01' }); });
  const line = h.j.read('u', h.S).changes[0];
  assert.deepEqual([line.id, line.undoable, line.items, line.counts], [id, false, [], { workouts: MAX_ITEMS + 1 }]);
  assert.equal(h.undo(id).code, 'not-undoable');
  assert.equal(h.j.read('u', h.S, { deleted: true }).deleted.length, 1);
  h.write(APP, () => ({ workouts: [], routines: [], resetAt: h.clock.t + 1, resetIds: {} }));
  const r = h.j.read('u', h.S, { deleted: true });
  assert.deepEqual([r.changes.length, r.changes[0].summary, r.deleted], [1, 'profile reset', []]);
  assert.ok(!fs.readFileSync(path.join(h.dir, 'u.json'), 'utf8').includes('Push'));
});

test('a deleted workout is kept 90 days, and not once it is back', t => {
  const h = setup(t);
  h.write(APP, S => { S.workouts.splice(0, 1); S.routines.pop(); });
  const kept = () => h.j.read('u', h.S, { deleted: true }).deleted.map(x => x.id).sort();
  assert.deepEqual(kept(), ['r3', 'w1']);
  h.write(MCP, S => { S.workouts.unshift(clone(DOC().workouts[0])); });
  assert.deepEqual(kept(), ['r3']);
  h.clock.t += TRASH_MS;
  assert.deepEqual(kept(), []);
});

// An app that merges a changed workout reads its working weights from the history again and may
// give the same weight that workout's day (sync-merge.js correctedExWeight, before it kept the day).
test('a working weight read again from the changed workout is no later change; any other one is', t => {
  const change = S => { S.workouts[0].d = '2026-12-02'; S.workouts[0].entries[0].sets[0].w = 55; S.exWeights[1] = { w: 55, d: '2026-12-01' }; };
  const after = kept => { const h = setup(t); const was = says(h.S); h.write(MCP, change); h.write(APP, S => { S.exWeights[1] = kept; }); return [h, was]; };
  const [h, was] = after({ w: 55, d: '2026-12-02' });
  assert.equal(h.undo().conflicts, undefined);
  assert.deepEqual(says(h.S), was);
  for (const kept of [{ w: 57.5, d: '2026-12-02' }, { w: 55, d: '2026-12-03' }, null]) {
    const [x] = after(kept);
    assert.deepEqual(x.undo().conflicts?.map(c => [c.key, c.id]), [['exWeights', '1']], JSON.stringify(kept));
  }
});

// Review P0: the undone change's weight was the better one and hid what the rest of the training made
// of the working weight meanwhile.
test('an undo gives back the working weight the rest of the training makes', t => {
  const log = (id, d, w, ex = '1') => S => { S.workouts.push({ id, d, start: 9, end: 10, entries: [{ id: ex, sets: [{ w, r: 5, done: true }] }] }); };
  const both = (...fs) => S => { for (const f of fs) f(S); };
  const fix = w => S => { S.workouts[0].entries[0].sets[0].w = w; };
  const keep = (w, d, ex = '1') => S => { S.exWeights[ex] = { w, d }; };
  const to70 = both(fix(70), keep(70, '2026-12-01'));
  const after = (first, ...then) => { const h = setup(t); const id = h.write(MCP, first); for (const f of then) h.write(APP, f); assert.ok(h.undo(id).id); return h; };
  const kept = (...writes) => after(...writes).S.exWeights[1];
  assert.deepEqual(kept(to70, log('n', '2026-12-10', 65)), { w: 65, d: '2026-12-10' });
  assert.deepEqual(kept(to70, log('n', '2026-12-10', 65), log('m', '2026-12-11', 60)), { w: 65, d: '2026-12-10' }, 'the best of them');
  assert.deepEqual(kept(to70, log('n', '2026-12-10', 65), S => { S.workouts.at(-1).entries[0].sets[0].w = 57.5; }), { w: 57.5, d: '2026-12-10' }, 'as it is now');
  assert.deepEqual(kept(to70, log('n', '2026-12-10', 65), S => { S.workouts.pop(); }), { w: 50, d: '2026-12-01' }, 'and only while it is there');
  assert.deepEqual(kept(to70, log('n', '2026-12-10', 45)), { w: 50, d: '2026-12-01' });
  // An assistance machine: less help is the better set.
  const machine = both(log('x', '2026-12-05', 20, '0017'), keep(20, '2026-12-05', '0017'));
  assert.deepEqual(after(machine, log('n', '2026-12-10', 30, '0017')).S.exWeights['0017'], { w: 30, d: '2026-12-10' });
  // The workout the weight came from, edited or deleted meanwhile.
  const heavy = both(log('x', '2026-12-05', 70), keep(70, '2026-12-05'));
  assert.deepEqual(kept(heavy, fix(60)), { w: 60, d: '2026-12-01' });
  assert.deepEqual(kept(heavy, fix(40)), { w: 40, d: '2026-12-01' });
  assert.equal(kept(heavy, S => { S.workouts.shift(); }), undefined);
  // A weight that came from no workout stays what it was.
  assert.deepEqual(kept(S => { fix(70)(S); keep(70, '2026-12-01')(S); }, S => { S.workouts[1].name = 'Row day'; }), { w: 50, d: '2026-12-01' });
  // A later change that was undone itself counts for nothing.
  const h = setup(t), first = h.write(MCP, to70), second = h.write(MCP, log('n', '2026-12-10', 65));
  h.undo(second); h.undo(first);
  assert.deepEqual(says(h.S), says(DOC()));
});

// Review P0 (third round): an undo moves a working weight only as the app itself would have.
const lifted = (id, d, sets, more) => ({ id, d, start: Date.parse(d + 'T18:00'), end: Date.parse(d + 'T19:00'), entries: [{ id: '1', sets: sets.map(s => ({ r: 5, done: true, ...s })) }], ...more });
const heavier = S => { S.workouts[0].entries[0].sets[0].w = 70; S.exWeights[1] = { w: 70, d: '2026-12-01' }; };

test('a workout logged into the past does not raise the working weight an undo gives back', t => {
  for (const by of [APP, MCP]) {
    const h = setup(t), id = h.write(MCP, heavier);
    // log-workout.js appendLoggedWorkout: into the past it stamps the workout and leaves the weights.
    h.write(by, S => { S.workouts.push(lifted('past', '2026-12-20', [{ w: 85 }], { _ts: h.clock.t })); });
    assert.ok(h.undo(id).id);
    assert.deepEqual(h.S.exWeights[1], { w: 50, d: '2026-12-01' }, by.kind);
  }
});

test('an undo reads a mixed entry as the app does: its reps rows say the load', t => {
  const h = setup(t), id = h.write(MCP, heavier);
  h.write(APP, S => { S.workouts.push(lifted('mix', '2026-12-20', [{ w: 52.5 }, { w: 90, r: undefined, m: 25 }])); });
  assert.ok(h.undo(id).id);
  assert.deepEqual(h.S.exWeights[1], { w: 52.5, d: '2026-12-20' });
});

test('what the training made of a working weight outlives the lines of a full journal', t => {
  const full = (...then) => {
    const h = setup(t), id = h.write(MCP, heavier);
    for (const f of then) h.write(APP, f);
    for (let i = 0; i < KEEP + 5; i++) h.write(APP, S => { S.restSec = 60 + i; });
    h.j = h.make();
    const lines = h.j.read('u', h.S, { limit: KEEP }).changes;
    assert.ok(!lines.some(c => /workout/.test(c.summary) && c.by.kind === 'app'), 'the line itself is gone');
    return [h, id];
  };
  const [h, id] = full(S => { S.workouts.push(lifted('n', '2026-12-20', [{ w: 65 }])); });
  assert.ok(h.undo(id).id);
  assert.deepEqual(h.S.exWeights[1], { w: 65, d: '2026-12-20' });
  // Logged and deleted again.
  const [g, gid] = full(S => { S.workouts.push(lifted('n', '2026-12-20', [{ w: 65 }])); }, S => { S.workouts.pop(); });
  assert.ok(g.undo(gid).id);
  assert.deepEqual(g.S.exWeights[1], { w: 50, d: '2026-12-01' });
});

// Review P0 (fourth round): a file of years of training from another app, in one push.
const imported = (n, ex, from, w = 100) => S => {
  for (let i = 0; i < n; i++) S.workouts.push(lifted('iw' + from + 'x' + i, new Date(Date.parse('2015-01-01') + (from + i) * 86400000).toISOString().slice(0, 10), [], { entries: ex.map(id => ({ id, sets: [{ w, r: 5, done: true }] })) }));
  for (const id of ex) if (!S.exWeights[id]) S.exWeights[id] = { w, d: S.workouts.at(-1).d };
};
const loadsIn = h => Buffer.byteLength(JSON.stringify(JSON.parse(fs.readFileSync(path.join(h.dir, 'u.json'), 'utf8')).loads));

test('a big import, of another exercise or the same, does not cost the working weight of a workout of one\'s own', t => {
  for (const ex of [['9'], ['1'], ['1', '9']]) for (const times of [1, 6]) {
    const h = setup(t), id = h.write(MCP, heavier);
    h.write(APP, S => { S.workouts.push(lifted('n', '2026-12-20', [{ w: 65 }])); });
    for (let i = 0; i < times; i++) h.write(APP, imported(times > 1 ? 600 : 2000, ex, i * 600));
    h.j = h.make();
    assert.ok(h.undo(id).id);
    assert.deepEqual(h.S.exWeights[1], { w: 65, d: '2026-12-20' }, ex + ' x ' + times);
    assert.ok(loadsIn(h) < (ex.includes('1') ? 200000 : 2000), loadsIn(h) + ' bytes');
  }
});

test('the loads kept of the writes are bounded in bytes', t => {
  const h = setup(t);
  h.write(MCP, heavier);
  const long = 'ё'.repeat(8000);
  for (let i = 0; i < 90; i++) h.write(APP, S => { S.workouts.push(lifted('n' + i, '2026-12-20', [], { entries: [{ id: long + i, sets: [{ w: 5, r: 5, done: true }] }] })); });
  assert.ok(loadsIn(h) <= 1024 * 1024, loadsIn(h) + ' bytes');
  assert.ok(loadsIn(h) > 900 * 1024);
});

test('a damaged row of the loads is as good as none: an undo writes only weights, and never fails', t => {
  const damaged = change => {
    const h = setup(t), id = h.write(MCP, heavier), f = path.join(h.dir, 'u.json');
    h.write(APP, S => { S.workouts.push(lifted('n', '2027-01-15', [{ w: 65 }], { end: h.clock.t + 5000 })); });
    h.write(APP, S => { S.workouts.push(lifted('m', '2027-01-16', [{ w: 40 }])); });
    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
    delete d.prev;
    change(d.loads);
    fs.writeFileSync(f, JSON.stringify(d));
    h.j = h.make();
    return [h, id];
  };
  // Whatever is put in place of any value in any row.
  const paths = (v, at = []) => [...(at.length ? [at] : []), ...(v && typeof v === 'object' ? Object.keys(v).flatMap(k => paths(v[k], [...at, k])) : [])];
  let all;
  damaged(loads => { all = paths(loads); });
  assert.ok(all.length > 30);
  for (const at of all) for (const bad of ['66', null, [null], {}, -1, true]) {
    const [h, id] = damaged(loads => { const last = at.at(-1); at.slice(0, -1).reduce((x, k) => x[k], loads)[last] = bad; });
    assert.ok(h.undo(id).id, at.join('.') + ' ' + JSON.stringify(bad));
    const w = h.S.exWeights[1];
    assert.ok(w === undefined || (typeof w.w === 'number' && typeof w.d === 'string'), at.join('.') + ' ' + JSON.stringify([bad, w]));
  }
  // The two of the review: what was trained since is still there, so it counts.
  for (const bad of [loads => { loads[1].w[0].is.l[1] = '66'; }, loads => { loads[1].w = [null]; }]) {
    const [h, id] = damaged(bad);
    assert.ok(h.undo(id).id);
    assert.deepEqual(h.S.exWeights[1], { w: 65, d: '2027-01-15' });
  }
});

test('without the rows of what came between, an undo gives back the weight from before, or a lighter one still there', t => {
  const bare = (first, ...then) => {
    const h = setup(t), id = h.write(MCP, first), f = path.join(h.dir, 'u.json');
    for (const x of then) h.write(APP, x);
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), loads: [], prev: undefined }));
    h.j = h.make();
    assert.ok(h.undo(id).id);
    return h.S.exWeights[1];
  };
  const log = (id, d, w) => S => { S.workouts.push(lifted(id, d, [{ w }])); };
  assert.deepEqual(bare(heavier, log('n', '2026-12-20', 65)), { w: 50, d: '2026-12-01' });
  // Done after the change and still there: it counts. Filed into the past, it does not.
  assert.deepEqual(bare(heavier, log('n', '2027-01-16', 65), log('m', '2027-01-17', 60)), { w: 65, d: '2027-01-16' });
  assert.deepEqual(bare(heavier, S => { S.workouts.push(lifted('n', '2027-01-16', [{ w: 85 }], { _ts: NOW + 9 })); }), { w: 50, d: '2026-12-01' });
  // The workout the weight came from is gone: what is left was lifted, the weight from before was not.
  const own = S => { log('x', '2026-12-19', 70)(S); S.exWeights[1] = { w: 70, d: '2026-12-19' }; };
  assert.deepEqual(bare(own, log('n', '2026-12-20', 45), S => { S.workouts.shift(); }), { w: 45, d: '2026-12-20' });
});

test('a deleted workout keeps the working weights its deletion changed', t => {
  const h = setup(t);
  const day = (id, d, ...ex) => ({ id, d, name: id, entries: ex.map(x => ({ id: x, sets: [] })) });
  h.write(APP, S => {
    S.workouts = [day('a', '2026-12-10', 'x', 'y'), day('b', '2026-12-11', 'x', 'z'), day('c', '2026-12-12', 'q')];
    S.exWeights = { x: { w: 50, d: '2026-12-11' }, y: { w: 30, d: '2026-12-10' }, z: { w: 20, d: '2026-12-11' }, q: { w: 9, d: '2026-12-12' }, n: { w: 1, d: '2026-12-10' } };
  });
  const kept = id => h.j.read('u', h.S, { deleted: true, scopes: { workouts: 'view' } }).deleted.find(x => x.id === id).exWeights;
  // One alone: whatever of its exercises moved, on whichever day it was set; not another's.
  h.write(APP, S => { S.workouts.pop(); S.exWeights.n.w = 2; delete S.exWeights.q; });
  assert.deepEqual(kept('c'), { q: { w: 9, d: '2026-12-12' } });
  // Two at once: each its own day's.
  h.write(MCP, S => { S.workouts = []; S.exWeights.x = { w: 40, d: '2026-12-01' }; delete S.exWeights.y; delete S.exWeights.z; });
  assert.deepEqual([kept('a'), kept('b')], [{ y: { w: 30, d: '2026-12-10' } }, { x: { w: 50, d: '2026-12-11' }, z: { w: 20, d: '2026-12-11' } }]);
  h.write(APP, S => { S.workouts = [day('e', '2026-12-13', 'x')]; });
  h.write(APP, S => { S.workouts = []; });
  assert.equal(kept('e'), undefined, 'nothing changed, nothing said');
});

/* Review P0: what a failed or interrupted write leaves behind. A crash is a second store on the
   files as they are, with the document still at the revision before. */
const twoSteps = {
  'putting a deleted workout back': [S => { S.workouts.splice(0, 1); }, S => { S.workouts.unshift(clone(DOC().workouts[0])); }],
  'a profile reset': [S => { S.workouts.splice(0, 1); }, S => ({ workouts: [], routines: [], resetAt: NOW + 9e6, resetIds: {} })],
};
for (const [what, [first, second]] of Object.entries(twoSteps)) {
  test('what the journal held survives ' + what + ' that was never written', t => {
    const h = setup(t);
    h.write(APP, first);
    const held = j => JSON.stringify(j.read('u', h.S, { deleted: true, limit: 200 }));
    const before = held(h.j), cur = h.S;
    const next = clone(cur), S = second(next) || next;
    S._rev = cur._rev + 1;
    const noted = h.j.record('u', cur, S, { by: MCP });
    assert.equal(held(h.make()), before, 'after a crash between the two files');
    noted.rollback();
    assert.equal(held(h.j), before, 'after the document could not be written');
    assert.equal(held(h.make()), before, 'and read back');
  });
}
test('an undo that was never written leaves its change as it stood', t => {
  const h = setup(t);
  const id = h.write(MCP, S => { S.workouts.splice(0, 1); });
  const cur = h.S, { next } = undoState(cur, h.j.target('u', cur, {}).entry, NOW + 9e6);
  next._rev = cur._rev + 1;
  const noted = h.j.record('u', cur, next, { by: MCP, undoes: id });
  for (const j of [h.make(), (noted.rollback(), h.j), h.make()]) {
    assert.equal(j.target('u', cur, {}).entry?.id, id);
    assert.equal(j.read('u', cur, { deleted: true }).deleted.length, 1);
  }
});
test('a reset that was written leaves nothing from before it in the file', t => {
  const h = setup(t);
  h.write(APP, S => { S.workouts.splice(0, 1); });
  const next = { workouts: [], routines: [], resetAt: NOW + 9e6, resetIds: {}, _rev: h.S._rev + 1 };
  h.j.record('u', h.S, next, { by: APP }).commit();
  assert.ok(!fs.readFileSync(path.join(h.dir, 'u.json'), 'utf8').includes('Push'));
});

test('a line knows its unit: after a switch an undo is a conflict, and what was deleted says its own', t => {
  const h = setup(t);
  const id = h.write(MCP, S => { S.workouts.splice(0, 1); });
  h.write(APP, S => { S.unit = 'lb'; S.unitSet = { at: h.clock.t, convert: true }; });
  const { entry } = h.j.target('u', h.S, { id });
  assert.equal(undoState(h.S, entry, h.clock.t).unit, 'kg');
  assert.equal(undoState(h.S, entry, h.clock.t).next, undefined);
  assert.equal(h.j.read('u', h.S, { deleted: true }).deleted[0].unit, 'kg');
  assert.equal(h.j.read('u', h.S).changes[0].undoable, false, 'the switch itself is taken back in the app');
  h.write(APP, S => { S.unit = 'kg'; });
  assert.ok(undoState(h.S, entry, h.clock.t).next);
});

test('an undo of a weigh-in stamps the readings it touches, and an old day keeps its time', t => {
  const d = '2026-12-01', t0 = Date.UTC(2026, 11, 1, 2, 5);
  const h = setup(t), day = () => h.S.bodyweight.find(b => b.d === d);
  h.S.tz = 'Asia/Almaty';
  h.S.bodyweight = [{ d, w: 80, t: t0 }];
  // A second reading on a day from before: gone again, the first one as it was.
  h.write(MCP, S => { S.bodyweight = [{ d, w: 80, t: h.clock.t, ins: [{ id: '0', at: '07:05', w: 80, t: t0 }, { id: 'b', at: '21:40', w: 81, t: h.clock.t }] }]; });
  const { id } = h.undo();
  assert.deepEqual(day().ins, [{ id: '0', at: '07:05', w: 80, t: t0 }]);
  assert.deepEqual(day().gone, { b: day().t });
  // The undo undone: the second reading is newer than its removal.
  assert.ok(h.undo(id).id);
  assert.deepEqual(day().ins.map(r => [r.id, r.w]), [['0', 80], ['b', 81]]);
  assert.equal(day().ins[0].t, t0);
  assert.equal(day().gone, undefined);
  assert.equal(day().ins[1].t, day().t);
  // A correction in place, on a day that never had readings.
  h.S.bodyweight = [{ d, w: 80, t: t0, src: 'import' }];
  h.write(MCP, S => { S.bodyweight[0] = { d, w: 85, t: h.clock.t }; });
  h.undo();
  assert.deepEqual(day().ins, [{ id: '0', at: '07:05', w: 80, t: day().t, src: 'import' }]);
  // The day deleted; and one whose stamp is of another day has no time to keep.
  h.S.bodyweight = [{ d, w: 80, t: t0 }, { d: '2026-11-30', w: 79, t: t0 }];
  h.write(MCP, S => { S.bodyweight = []; });
  h.undo();
  assert.deepEqual(h.S.bodyweight.map(b => [b.d, b.w, b.ins[0].at, b.ins[0].t === b.t]), [[d, 80, '07:05', true], ['2026-11-30', 79, null, true]]);
});

test('an undo of a moved workout puts the history back in order', t => {
  const h = setup(t);
  const order = () => h.S.workouts.map(w => w.id);
  h.write(MCP, S => { const [w] = S.workouts.splice(0, 1); S.workouts.push({ ...w, d: '2026-12-05' }); });
  assert.deepEqual(order(), ['w2', 'w1']);
  assert.ok(h.undo().id);
  assert.deepEqual(order(), ['w1', 'w2']);
  // The same day, by the hour; and one deleted before others came in between.
  h.write(MCP, S => { const [a, b] = S.workouts; a.d = b.d; S.workouts = [b, { ...a, start: 9 }]; });
  assert.ok(h.undo().id);
  assert.deepEqual(order(), ['w1', 'w2']);
  h.write(MCP, S => { S.workouts.pop(); });
  h.write(APP, S => { S.workouts.unshift({ id: 'w0', d: '2026-11-01', start: 1, entries: [] }); S.workouts.push({ id: 'w3', d: '2026-12-04', start: 5, entries: [] }); });
  assert.ok(h.undo().id);
  assert.deepEqual(order(), ['w0', 'w1', 'w2', 'w3']);
});

test('a line whose write never reached the disk is dropped when read back', t => {
  const h = setup(t);
  h.write(MCP, S => { S.restSec = 1; }, { change: { idem: { key: 'a', hash: 'h' } } });
  const at = h.S;
  h.write(MCP, S => { S.restSec = 2; }, { change: { idem: { key: 'b', hash: 'h' } } });
  const back = h.make();                          // the document is still at the revision before
  assert.equal(back.replay('u', at, { key: 'b', hash: 'h' }, 't_1'), null);
  assert.ok(back.replay('u', at, { key: 'a', hash: 'h' }, 't_1').entry);
  assert.equal(back.replay('u', at, { key: 'a', hash: 'h' }, 't_2'), null, "another credential's key is its own");
  assert.equal(back.replay('u', at, { key: 'a', hash: 'x' }, 't_1').mismatch, true);
});

test('a document put back from a backup: the lines after it stay gone once its revisions are used again', t => {
  const h = setup(t);
  h.write(MCP, S => { S.restSec = 1; });
  const old = h.S;
  h.write(MCP, S => { S.restSec = 2; }, { change: { idem: { key: 'b', hash: 'h' } } });
  h.write(MCP, S => { S.restSec = 3; });
  h.S = old; h.j = h.make();
  for (let i = 0; i < 3; i++) h.write(APP, () => {});
  assert.equal(h.make().replay('u', h.S, { key: 'b', hash: 'h' }, 't_1'), null);
  assert.equal(h.make().read('u', h.S).changes.length, 1);
});

test('a file that cannot be written or read costs the line, never the caller', t => {
  const h = setup(t);
  const j = createJournal({ fileOf: () => path.join(h.dir, 'u.json'), write: () => { throw new Error('disk full'); }, now: () => NOW });
  const quiet = console.error; console.error = () => {};
  try { assert.ok(j.record('u', DOC(), { ...DOC(), restSec: 1, _rev: 6 }, { by: APP }).id); } finally { console.error = quiet; }
  fs.writeFileSync(path.join(h.dir, 'u.json'), '{"changes":[');
  assert.deepEqual(h.make().read('u', { _rev: 9 }).changes, []);
});

test('a line that could not be written is nowhere: not in memory either, where a restart would lose it', t => {
  const h = setup(t);
  h.write(MCP, S => { S.restSec = 1; });
  let full = true;
  const j = createJournal({ fileOf: uid => path.join(h.dir, uid + '.json'), write: (f, s) => { if (full) throw new Error('disk full'); fs.writeFileSync(f, s); }, now: () => h.clock.t });
  const said = x => JSON.stringify(x.read('u', h.S, { deleted: true }));
  const before = said(j), quiet = console.error; console.error = () => {};
  const idem = { key: 'k', hash: 'h' };
  try {
    h.j = j;
    h.write(MCP, S => { S.workouts.splice(0, 1); }, { change: { idem } });
    assert.equal(said(j), before);
    assert.equal(said(h.make()), before);
    assert.equal(j.replay('u', h.S, idem, 't_1'), null);
    full = false;
    h.write(MCP, S => { S.workouts.splice(0, 1); });
    assert.equal(j.read('u', h.S, { deleted: true }).deleted.length, 1);
    assert.equal(said(h.make()), said(j));
    // But a reset: what was in it is gone, written or not, and from the disk with the next save.
    full = true;
    h.write(APP, () => ({ workouts: [], routines: [], resetAt: NOW + 9e6, resetIds: {} }));
    assert.deepEqual(j.read('u', h.S, { deleted: true }).deleted, []);
    full = false;
    h.write(APP, () => {});
    assert.ok(!fs.readFileSync(path.join(h.dir, 'u.json'), 'utf8').includes('w2'));
  } finally { console.error = quiet; }
});

test('a reset the journal did not see empties it when it is next read, and only once', t => {
  const h = setup(t);
  h.write(MCP, S => { S.workouts.pop(); });
  h.j.recordSession('u', h.S, { id: 'b1', at: NOW, status: 'applied', sessionId: 's1', ops: [{ op: 'discard' }], discarded: { entries: [] }, summary: 'x' });
  const all = (j, S = h.S) => { const r = j.read('u', S, { deleted: true }); return [r.changes.length, r.deleted.length]; };
  assert.deepEqual(all(h.make()), [2, 1]);
  // The older server wrote it: another revision of the document, and not a word here.
  const kept = h.S;
  h.S = { workouts: [], routines: [], resetAt: NOW + 9e6, resetIds: {}, _rev: kept._rev + 1 };
  h.j = h.make();
  assert.deepEqual(all(h.j), [0, 0]);
  // Its stamp is ahead of this clock: what is noted from here on stays.
  h.write(MCP, S => { S.workouts.push({ id: 'n1', d: '2026-12-02', entries: [] }); });
  h.write(MCP, S => { S.workouts.pop(); });
  assert.deepEqual([all(h.j), all(h.make())], [[2, 1], [2, 1]]);
});

test('a reset whose journal could not be written empties it after a restart too', t => {
  const h = setup(t);
  h.write(MCP, S => { S.workouts.pop(); });
  const quiet = console.error; console.error = () => {};
  try {
    h.j = createJournal({ fileOf: uid => path.join(h.dir, uid + '.json'), write: () => { throw new Error('disk full'); }, now: () => h.clock.t });
    h.write(APP, () => ({ workouts: [], routines: [], resetAt: NOW + 9e6, resetIds: {} }));
  } finally { console.error = quiet; }
  assert.deepEqual(h.make().read('u', h.S, { deleted: true }), { changes: [], deleted: [] });
});

test('a reset that never came leaves the journal as it was', t => {
  const h = setup(t);
  h.write(MCP, S => { S.workouts.pop(); });
  const before = JSON.stringify(h.j.read('u', h.S, { deleted: true }));
  h.j.record('u', h.S, { workouts: [], routines: [], resetAt: NOW + 9e6, _rev: h.S._rev + 1, _wid: 'never' }, { by: APP });
  assert.equal(JSON.stringify(h.make().read('u', { ...h.S, _wid: 'other', _wids: ['other'] }, { deleted: true })), before);
});

test('what a writer says of its change is cleaned', () => {
  assert.equal(cleanChange(undefined, idemOf), null);
  assert.equal(cleanChange('x', idemOf), false);
  assert.equal(cleanChange({ idem: { key: 5 } }, idemOf), false);
  const c = cleanChange({ via: 'root', summary: 'a\nb', idem: { key: 'k' }, result: 'x'.repeat(40000) }, idemOf);
  assert.deepEqual(c, { via: null, tool: '', summary: 'a b', idem: { key: 'k', hash: null } });
});
