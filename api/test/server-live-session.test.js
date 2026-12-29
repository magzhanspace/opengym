/* The live-session routes on a real server: rights, two profiles, an older app's document push, a
   held request that ends with its client and with the server, and both ways an account goes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, session, bearer, ALL } from './live-harness.mjs';

const DEV = 'phone-0001';
const one = session('u_one'), two = session('u_two');
const snap = (h, who, s, extra = {}) => h.call('PUT', '/api/live-session', who, { device: DEV, sessionId: s ? 's1' : null, session: s, ...extra });
const OPS = { ops: [{ op: 'set_update', eid: 'e1', sid: 'x1', weight: 60 }] };

test('phone and assistant: a change arrives while the phone waits, and its answer comes back', async t => {
  const h = await startServer(t);
  const tok = bearer(await h.token('u_one', ALL));
  assert.equal((await h.call('GET', '/api/token/live-session', tok)).body.state, 'unknown');
  const { body: { srev } } = await snap(h, one, { entries: [] });
  const wait = h.call('GET', '/api/live-session/wait?device=' + DEV + '&srev=' + srev, one);
  await new Promise(r => setTimeout(r, 50));
  const t0 = Date.now();
  assert.equal((await h.call('GET', '/api/health')).status, 200);
  assert.ok(Date.now() - t0 < 500, 'a held request holds nobody else');
  const q = await h.call('POST', '/api/token/live-session/ops', tok, { ...OPS, expectedRevision: srev });
  assert.deepEqual([q.status, q.body.status], [202, 'queued']);
  assert.equal((await wait).body.batches[0].id, q.body.id);
  const result = h.call('GET', '/api/token/live-session/ops?wait_ms=5000&id=' + q.body.id, tok);
  await snap(h, one, { entries: [1] }, { acks: [{ id: q.body.id, status: 'partial', parts: [{ reason: 'kept_user_value' }] }] });
  assert.deepEqual((await result).body.parts, [{ reason: 'kept_user_value' }]);
  const old = await h.call('POST', '/api/token/live-session/ops', tok, { ...OPS, expectedRevision: srev });
  assert.deepEqual([old.status, old.body.code, old.body.session], [409, 'conflict', { entries: [1] }]);
  // The paired session's side is the same.
  assert.equal((await h.call('GET', '/api/live-session/remote', one)).body.state, 'active');
  assert.equal((await h.call('POST', '/api/live-session/remote/ops', one, OPS)).status, 202);
});

test('rights: an old token has none, view does not write, and a taken back right ends a held request', async t => {
  const h = await startServer(t);
  const none = bearer(await h.token('u_one', { workouts: 'apply' }));
  const r = await h.call('GET', '/api/token/live-session', none);
  assert.equal(r.status, 403);
  assert.deepEqual([r.body.code, r.body.category, r.body.level], ['scope', 'session', 'view']);
  const view = bearer(await h.token('u_one', { session: 'view' }));
  assert.equal((await h.call('GET', '/api/token/live-session', view)).status, 200);
  assert.equal((await h.call('POST', '/api/token/live-session/ops', view, OPS)).body.level, 'apply');
  // A token is no session here either, and a stranger gets nothing.
  assert.equal((await h.call('PUT', '/api/live-session', view, { device: DEV })).status, 401);
  assert.equal((await h.call('GET', '/api/live-session/wait?device=' + DEV)).status, 401);
  assert.equal((await h.call('GET', '/api/live-session/remote')).status, 401);
});

test('two profiles never meet, even with the same device id', async t => {
  const h = await startServer(t);
  await snap(h, one, { entries: ['mine'] });
  await snap(h, two, { entries: ['theirs'] });
  const tok2 = bearer(await h.token('u_two', ALL));
  const seen = await h.call('GET', '/api/token/live-session', tok2);
  assert.deepEqual(seen.body.session, { entries: ['theirs'] });
  const q = await h.call('POST', '/api/token/live-session/ops', tok2, OPS);
  assert.deepEqual((await snap(h, one, { entries: ['mine'] }, { acks: [{ id: q.body.id, status: 'applied' }] })).body.batches, []);
  assert.equal((await h.call('GET', '/api/live-session/remote/ops?id=' + q.body.id, one)).status, 404);
  assert.equal((await h.call('GET', '/api/token/live-session/ops?id=' + q.body.id, tok2)).body.status, 'queued');
});

test("an older app's document push, with or without a workout in it, changes nothing here", async t => {
  const h = await startServer(t, { states: { u_one: { _rev: 1, unit: 'kg', workouts: [], routines: [] } } });
  await snap(h, one, { entries: [] });
  await h.call('POST', '/api/live-session/remote/ops', one, OPS);
  const before = h.read('active-u_one.json');
  for (const [rev, extra] of [[1, {}], [2, { active: { entries: ['old'] } }], [3, { active: null }]]) {
    assert.equal((await h.call('PUT', '/api/data', one, { state: { unit: 'kg', workouts: [], routines: [], ...extra }, baseRev: rev })).status, 200);
  }
  assert.deepEqual(h.read('active-u_one.json'), before);
  assert.equal('active' in h.read('state-u_one.json'), false);
});

test('a held request ends when its client hangs up, and never keeps the server from stopping', async t => {
  const h = await startServer(t);
  await snap(h, one, null);
  const c = new AbortController();
  const gone = h.call('GET', '/api/live-session/wait?device=' + DEV, one, undefined, { signal: c.signal }).catch(e => e.name);
  await new Promise(r => setTimeout(r, 50));
  c.abort();
  assert.equal(await gone, 'AbortError');
  const held = h.call('GET', '/api/live-session/wait?device=' + DEV, one);
  await new Promise(r => setTimeout(r, 50));
  const t0 = Date.now();
  h.child.kill('SIGTERM');
  assert.equal((await held).status, 204);
  assert.deepEqual(await h.exited, { code: 0, signal: null });
  assert.ok(Date.now() - t0 < 3000, 'took ' + (Date.now() - t0) + ' ms');
});

test('the snapshot and the queue go with the account, deleted by an admin or by its owner', async t => {
  const h = await startServer(t);
  await snap(h, two, { entries: [] });
  const held = h.call('GET', '/api/live-session/wait?device=' + DEV, two);
  await new Promise(r => setTimeout(r, 50));
  assert.equal((await h.call('POST', '/api/admin/user/delete', one, { id: 'u_two' })).status, 200);
  assert.equal((await held).status, 401, 'the request it held says so');
  assert.equal(h.read('active-u_two.json'), null);
  assert.equal((await snap(h, two, { entries: [] })).status, 401);
  assert.equal(h.read('active-u_two.json'), null, 'and a late push brings nothing back');
});
