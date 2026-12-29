/* The rules of the live channel (active-session.js) on a clock of their own: which device speaks
   for the profile, how far a snapshot is trusted, and what happens to a batch. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActiveStore, ONLINE_MS, BATCH_TTL_MS, START_TTL_MS, SESSION_MAX_AGE_MS } from '../active-session.js';

// A wait's timer never keeps a process alive (in the server the listening socket does).
const alive = setInterval(() => {}, 1000);
after(() => clearInterval(alive));

const PHONE = 'phone-0001', TAB = 'tab-000001';
const BY = { kind: 'mcp', name: 'Claude', id: 't_1' };
function setup(t, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { t: 1_800_000_000_000 };
  const results = [];
  const make = () => createActiveStore({
    fileOf: uid => path.join(dir, uid + '.json'), write: (f, s) => fs.writeFileSync(f, s),
    now: () => clock.t, onResult: (uid, r) => results.push({ uid, ...r }), waitMs: 40, ...over
  });
  const store = make();
  const put = (session, extra = {}, s = store) => s.putSnapshot('u', { device: PHONE, sessionId: session ? 's1' : null, session, ...extra }).body;
  const ops = (list, extra = {}) => store.enqueue('u', { ops: list, ...extra }, { by: BY });
  return { store, put, ops, clock, results, make, dir };
}
const SET = [{ op: 'set_update', eid: 'e1', sid: 'x1', weight: 60 }];

test('the four states: unknown, active, none, stale', t => {
  const { store, put, clock } = setup(t);
  assert.equal(store.view('u').state, 'unknown');
  assert.match(store.view('u').note, /may be under way/);
  const { srev } = put({ entries: [] });
  assert.deepEqual([store.view('u').state, store.view('u').srev, store.view('u').device.online], ['active', srev, true]);
  clock.t += ONLINE_MS + 1;
  const stale = store.view('u');
  assert.equal(stale.state, 'stale');
  assert.deepEqual(stale.session, { entries: [] }, 'the last snapshot is still told');
  assert.equal(stale.at, clock.t - ONLINE_MS - 1);
  put(null);
  assert.equal(store.view('u').state, 'none');
  assert.equal(store.view('u', { onScreen: true }).state, 'unknown', 'an older app shows a workout elsewhere');
  clock.t += ONLINE_MS + 1;
  assert.equal(store.view('u').state, 'stale', 'a word of an hour ago is no confirmation');
});

test('an open tab without a workout does not speak for the phone in the gym', t => {
  const { store, put, clock } = setup(t);
  put({ entries: [1] });
  clock.t += ONLINE_MS + 1;
  store.putSnapshot('u', { device: TAB, sessionId: null, session: null });
  const v = store.view('u');
  assert.equal(v.state, 'stale');
  assert.equal(v.sessionId, 's1');
  clock.t += SESSION_MAX_AGE_MS;
  store.putSnapshot('u', { device: TAB, sessionId: null, session: null });
  assert.equal(store.view('u').state, 'none', 'a day later it is over');
});

test('a device that only listened has not said there is no workout', async t => {
  const { store } = setup(t);
  await store.wait('u', { device: PHONE });
  assert.equal(store.view('u').state, 'unknown');
});

test('srev moves with the snapshot only, and never goes back over a lost file', t => {
  const { put, dir, make, clock } = setup(t);
  const a = put({ entries: [1] }).srev;
  assert.equal(put({ entries: [1] }).srev, a);
  const b = put({ entries: [2] }).srev;
  assert.ok(b > a);
  fs.rmSync(path.join(dir, 'u.json'));
  clock.t += 60000;
  assert.ok(put({ entries: [2] }, {}, make()).srev > b);
});

test('the rest timer alone is stored and told, and is no new revision', async t => {
  const { store, put, ops, make } = setup(t);
  const session = (timer, w = 60) => ({ entries: [{ eid: 'e1', sets: [{ sid: 'x1', w }] }], ...(timer !== undefined ? { timer } : {}) });
  const running = { eid: 'e1', running: true, ends_at: 1_800_000_090_000, total_sec: 90 };
  const { srev } = put(session());
  const held = store.wait('u', { device: PHONE, srev });
  for (const timer of [null, running, { eid: 'e1', running: false, remaining_sec: 40, total_sec: 90 }, null, running]) {
    assert.equal(put(session(timer)).srev, srev);
    assert.deepEqual([store.view('u').session.timer, store.view('u').srev], [timer, srev]);
  }
  assert.deepEqual(make().view('u').session.timer, running, 'and it is on disk');
  assert.equal((await held).status, 204, 'the phone is not told of its own timer');
  assert.equal(ops(SET, { expectedRevision: srev }).status, 202, 'whoever read before the rest began may still change a set');
  // A set along with the timer is a new revision, and so is a set alone.
  const both = put(session(null, 65)).srev;
  assert.ok(both > srev);
  assert.ok(put(session(null, 70)).srev > both);
  assert.equal(ops(SET, { expectedRevision: both }).status, 409);
});

test('pictures, recordings and keys never reach the file', t => {
  const { put, store, dir } = setup(t);
  put({ entries: [{ id: '1', media: ['h'], note: 'ok', voiceClips: ['x'] }], photo: 'p', accessToken: 'k' });
  assert.deepEqual(store.view('u').session, { entries: [{ id: '1', note: 'ok' }] });
  assert.ok(!fs.readFileSync(path.join(dir, 'u.json'), 'utf8').includes('voiceClips'));
});

test('that a set has a picture is kept, as a yes and nothing else', t => {
  const { put, store } = setup(t);
  put({ entries: [{ id: '1', media: true, sets: [{ sid: 'a', media: true }, { sid: 'b', media: 'f.mp4' }, { sid: 'c', media: { hash: 'h' } }] }], video: true });
  assert.deepEqual(store.view('u').session, { entries: [{ id: '1', media: true, sets: [{ sid: 'a', media: true }, { sid: 'b' }, { sid: 'c' }] }] });
});

test('a batch is queued until the phone answers, however often it was sent, and is answered once', async t => {
  const { store, put, ops, results, clock } = setup(t);
  put({ entries: [] });
  const q = ops(SET, { summary: 'Bench 60' });
  assert.equal(q.status, 202);
  const got = await store.wait('u', { device: PHONE });
  assert.equal(got.body.batches[0].id, q.body.id);
  assert.equal(got.body.batches[0].by.name, 'Claude');
  assert.equal((await store.waitResult('u', q.body.id)).body.status, 'queued', 'sent is not delivered');
  assert.equal((await store.wait('u', { device: PHONE })).status, 204, 'not at once again: no loop');
  clock.t += 10001;
  assert.equal((await store.wait('u', { device: PHONE })).body.batches.length, 1, 'but again, until acked');
  put({ entries: [] }, { acks: [{ id: q.body.id, status: 'delivered' }] });
  assert.equal((await store.waitResult('u', q.body.id)).body.status, 'delivered');
  const ack = { id: q.body.id, status: 'applied', parts: [{ i: 0, status: 'applied' }], inverse: [{ op: 'set_update', eid: 'e1', sid: 'x1', weight: 55 }], sessionId: 's1' };
  assert.deepEqual(put({ entries: [1] }, { acks: [ack] }).batches, []);
  put({ entries: [1] }, { acks: [{ ...ack, status: 'rejected' }] });
  assert.equal((await store.waitResult('u', q.body.id)).body.status, 'applied', 'the second ack changes nothing');
  assert.equal(results.length, 1);
  assert.equal(results[0].inverse[0].weight, 55);
});

test('two devices: only the one with the workout gets its batch or may answer it; a start goes to one', async t => {
  const { store, put, ops } = setup(t);
  put({ entries: [] });
  const q = ops(SET);
  const tab = store.putSnapshot('u', { device: TAB, sessionId: null, session: null, acks: [{ id: q.body.id, status: 'applied' }] });
  assert.deepEqual(tab.body.batches, []);
  assert.equal((await store.waitResult('u', q.body.id)).body.status, 'queued');
  assert.equal(put({ entries: [] }).batches.length, 1);
  // Start, with nobody on line: the first that comes takes it, the other never sees it.
  const s2 = setup(t);
  const st = s2.ops([{ op: 'start', routineIds: ['r1'] }]);
  assert.match(st.body.warning, /may be under way/);
  assert.equal(s2.put(null).batches.length, 1);
  assert.equal(s2.store.putSnapshot('u', { device: TAB, sessionId: null, session: null }).body.batches.length, 0);
});

test('an old revision, another session, no session: nothing is queued', t => {
  const { store, put, ops } = setup(t);
  assert.equal(ops(SET).body.code, 'no-session');
  const { srev } = put({ entries: [] });
  const c = ops(SET, { expectedRevision: srev - 1 });
  assert.deepEqual([c.status, c.body.code, c.body.srev, c.body.session], [409, 'conflict', srev, { entries: [] }]);
  assert.equal(ops(SET, { sessionId: 'other' }).body.code, 'conflict');
  assert.equal(ops([{ op: 'start', routineIds: ['r'] }]).body.code, 'session-active');
  assert.equal(ops([{ op: 'finish' }, ...SET]).body.code, 'op-alone');
  assert.equal(ops([{ op: 'rm' }]).status, 400);
  assert.deepEqual(store.view('u').pending, []);
  assert.equal(ops(SET, { expectedRevision: srev }).status, 202);
});

test('the same key again is the first batch, even after the workout moved on', t => {
  const { put, ops, store } = setup(t);
  const { srev } = put({ entries: [] });
  const idem = { key: 'k1', hash: 'h1' };
  const a = ops(SET, { idem, expectedRevision: srev });
  put({ entries: [2] });
  const b = ops(SET, { idem, expectedRevision: srev });
  assert.deepEqual([b.status, b.body.id, b.body.replayed], [202, a.body.id, true]);
  assert.equal(ops(SET, { idem: { key: 'k1', hash: 'h2' } }).body.code, 'idempotency-mismatch');
  assert.equal(store.view('u').pending.length, 1);
});

test('a repeat tells what became of the first one by now, and is a new one once that is forgotten', t => {
  const { store, clock, put } = setup(t);
  put(null);
  const idem = { key: 'k', hash: 'h' };
  const { id } = store.enqueue('u', { ops: [{ op: 'start', routineIds: ['r1'] }], idem }, { by: BY }).body;
  assert.equal(store.replay('u', idem, 't_1').body.status, 'queued');
  clock.t += START_TTL_MS + 1;
  assert.deepEqual(store.replay('u', idem, 't_1').body, { id, status: 'expired', replayed: true });
  clock.t += 25 * 3600000;
  assert.equal(store.replay('u', idem, 't_1'), null);
});
test('a batch waits 12 hours, a start half an hour, and a late ack still tells the truth', async t => {
  const { store, put, ops, clock } = setup(t);
  put(null);
  const s = ops([{ op: 'start', routineIds: ['r'] }]).body.id;
  clock.t += START_TTL_MS + 1;
  assert.equal((await store.waitResult('u', s)).body.status, 'expired');
  put({ entries: [] });
  const q = ops(SET).body.id;
  clock.t += BATCH_TTL_MS + 1;
  assert.deepEqual(put({ entries: [] }).batches, []);
  assert.equal((await store.waitResult('u', q)).body.status, 'expired');
  put({ entries: [] }, { acks: [{ id: q, status: 'applied' }] });
  assert.equal((await store.waitResult('u', q)).body.status, 'applied');
});

test('a workout that ended ends what was never handed over; a discarded one is kept for undo', async t => {
  const { store, put, ops, results } = setup(t);
  put({ entries: [] });
  const q = ops(SET).body.id;
  put(null);
  const r = (await store.waitResult('u', q)).body;
  assert.deepEqual([r.status, r.parts[0].reason], ['rejected', 'session_ended']);
  put({ entries: [7] });
  const d = ops([{ op: 'discard' }]).body.id;
  put({ entries: [7] });
  put(null);                                       // the snapshot first, the ack in a later push
  put(null, { acks: [{ id: d, status: 'applied' }] });
  assert.deepEqual(results.at(-1).discarded, { entries: [7] });
});

test('a restart keeps the queue; a wait ends when its client leaves, on drop and on close', async t => {
  const { store, put, ops, make, dir } = setup(t, { waitMs: 60000 });
  put({ entries: [] });
  ops(SET);
  assert.equal(put({ entries: [] }, {}, make()).batches.length, 1, 'read back from disk');
  const c = new AbortController();
  const w = store.wait('u', { device: TAB, signal: c.signal });
  assert.equal(store.waiting, 1);
  c.abort();
  assert.equal((await w).status, 204);
  assert.equal(store.waiting, 0);
  const w2 = store.wait('u', { device: TAB });
  store.drop('u');
  assert.equal((await w2).status, 204);
  assert.equal(fs.existsSync(path.join(dir, 'u.json')), false);
  const w3 = store.wait('v', { device: TAB });
  store.close();
  assert.equal((await w3).status, 204);
  assert.equal((await store.wait('v', { device: TAB })).status, 204, 'and none is held after it');
});

/* Review P0: a write that fails once. */
const flaky = t => {
  const ctl = { fail: false, after: 0 }, h = setup(t, { write: (f, s) => { if (ctl.after > 0 && !--ctl.after) ctl.fail = true; if (ctl.fail) { ctl.fail = false; throw new Error('disk full'); } fs.writeFileSync(f, s); } });
  return { ...h, ctl };
};
test('operations that could not be stored are never handed to the phone', t => {
  const { store, put, ops, ctl } = flaky(t);
  put({ entries: [1] });
  ctl.fail = true;
  assert.throws(() => ops([{ op: 'discard' }]), /disk full/);
  assert.deepEqual(put({ entries: [1] }).batches, []);
  assert.deepEqual(store.view('u').pending, []);
});
test('an ack that could not be stored counts when it comes again', t => {
  const { put, ops, ctl, results } = flaky(t);
  put({ entries: [1] });
  const { id } = ops([{ op: 'discard' }]).body;
  put({ entries: [1] });
  const acks = [{ id, status: 'applied', sessionId: 's1' }];
  ctl.fail = true;
  assert.throws(() => put(null, { acks }), /disk full/);
  assert.equal(results.length, 0);
  put(null, { acks });
  assert.deepEqual(results.map(r => [r.id, r.discarded]), [[id, { entries: [1] }]]);
  put(null, { acks });
  assert.equal(results.length, 1);
});
test('what the phone made of a batch reaches the journal later when it could not at once, a restart included', t => {
  const heard = [], ctl = { down: true };
  const { put, ops, make, store } = setup(t, { onResult: (uid, r) => { if (ctl.down) throw new Error('journal down'); heard.push(r); } });
  put({ entries: [1] });
  const { id } = ops([{ op: 'discard' }]).body;
  put({ entries: [1] });
  put(null, { acks: [{ id, status: 'applied', sessionId: 's1' }] });
  assert.deepEqual(heard, []);
  ctl.down = false;
  const later = make();
  later.settle('u');
  assert.deepEqual(heard.map(r => [r.id, r.discarded]), [[id, { entries: [1] }]]);
  later.settle('u'); make().settle('u');
  assert.equal(heard.length, 1);
  assert.ok(store);
});
test('a wait that cannot store does not break the request that woke it', async t => {
  const { store, put, ops, ctl } = flaky(t);
  const { srev } = put({ entries: [1] });
  const held = store.wait('u', { device: PHONE, srev });
  // The operations are stored; handing them over is not.
  ctl.after = 2;
  assert.equal(ops([{ op: 'finish' }]).status, 202);
  assert.equal((await held).status, 204);
  assert.equal(store.view('u').pending.length, 1);
  assert.equal((await store.wait('u', { device: PHONE, srev })).body.batches.length, 1);
});
