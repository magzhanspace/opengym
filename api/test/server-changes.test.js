/* The journal, idempotency, undo and the right to delete over HTTP, on a real server with two
   profiles: criteria 4 (an old revision), 8 (undo) and 10 (a clear refusal) at the api. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, session, bearer, ALL } from './live-harness.mjs';
import { applySessionBatch } from '../../frontend/src/lib/session-ops.js';

const one = session('u_one'), two = session('u_two');
const STATE = name => ({
  _rev: 3, _ts: 1000, unit: 'kg', restSec: 90, week: { 1: ['r1'] }, dayPlan: {}, exWeights: { 1: { w: 50 } },
  workouts: [{ id: 'w1', d: '2026-12-01', name, start: 1, end: 2, gymId: 'g1', entries: [{ id: '1', sets: [{ w: 50, r: 5, done: true }] }] }],
  routines: [{ id: 'r1', name: 'Full', ex: [] }, { id: 'r2', name: 'Other', ex: [] }], bodyweight: [{ d: '2026-12-01', w: 80, t: 1 }], customEx: [], measurements: [],
  coach: { chat: [{ id: 1, text: 'private-chat' }] }, dayPhotos: { ['a'.repeat(64)]: { d: '2026-12-01', _ts: 1 } },
});
const start = (t, opts = {}) => startServer(t, { states: { u_one: STATE('mine'), u_two: STATE('theirs') }, ...opts });
const get = async (h, tok) => (await h.call('GET', '/api/token/data', tok)).body;
const put = (h, tok, d, change, over = {}) => h.call('PUT', '/api/token/data', tok, { state: d.state, baseRev: d.rev, change, ...over });
const heavier = (d, w) => { d.state.workouts[0].entries[0].sets[0].w = w; return d; };

test('criterion 4: over an old revision nothing is written, and the current state comes back', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const d = await get(h, tok);
  assert.equal((await put(h, tok, heavier(d, 55), { via: 'mcp', summary: 'x' })).status, 200);
  const stale = await put(h, tok, heavier(d, 99), { via: 'mcp', summary: 'y', idem: { key: 'late', hash: '1' } });
  assert.equal(stale.status, 409);
  assert.deepEqual([stale.body.rev, stale.body.state.workouts[0].entries[0].sets[0].w], [4, 55]);
  assert.equal(h.read('state-u_one.json')._rev, 4);
  const undo = await h.call('POST', '/api/token/changes/undo', tok, { expectedRev: 3 });
  assert.deepEqual([undo.status, undo.body.code, undo.body.rev, 'coach' in undo.body.state], [409, 'conflict', 4, false]);
});

test('criterion 8: the last change by the assistant is taken back, and the app sees who did what', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const before = h.read('state-u_one.json');
  const d = heavier(await get(h, tok), 55);
  d.state.workouts[0].note = 'fixed'; delete d.state.workouts[0].gymId; d.state.routines.pop();
  const w = await put(h, tok, d, { via: 'mcp', tool: 'update_workout', summary: 'Bench 50 → 55' });
  assert.match(w.body.change_id, /^c_/);
  assert.equal('gymId' in h.read('state-u_one.json').workouts[0], false, 'a field the assistant cleared stays cleared');
  // The app changes something else meanwhile: that stays.
  const app = h.read('state-u_one.json');
  assert.equal((await h.call('PUT', '/api/data', one, { state: { ...app, restSec: 120 }, baseRev: 4, stamped: true })).status, 200);
  const log = (await h.call('GET', '/api/changes', one)).body.changes;
  assert.deepEqual(log.map(c => [c.by.kind, c.by.name, c.summary]), [['app', 'browser', 'restSec changed'], ['mcp', 'Claude', 'Bench 50 → 55']]);
  const u = await h.call('POST', '/api/token/changes/undo', tok, { change: { via: 'mcp', idem: { key: 'u', hash: 'u' } } });
  assert.deepEqual([u.status, u.body.undone], [200, w.body.change_id]);
  const S = h.read('state-u_one.json');
  for (const k of ['entries', 'note', 'gymId', 'name', 'd']) assert.deepEqual(S.workouts[0][k], before.workouts[0][k], k);
  assert.deepEqual(S.routines.map(r => r.id), ['r1', 'r2']);
  assert.equal(S.restSec, 120);
  // The undo repeated by its key is the same one, not the next one back.
  const again = await h.call('POST', '/api/token/changes/undo', tok, { change: { via: 'mcp', idem: { key: 'u', hash: 'u' } } });
  assert.deepEqual([again.body.replayed, again.body.change_id], [true, u.body.change_id]);
  assert.equal((await h.call('POST', '/api/token/changes/undo', tok, {})).body.code, 'nothing-to-undo');
});

test('an undo never writes over a later change of the app', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  await put(h, tok, heavier(await get(h, tok), 55), { via: 'mcp', summary: 'x' });
  const app = h.read('state-u_one.json');
  app.workouts[0].entries[0].sets[0].w = 57.5; app.workouts[0]._ts = Date.now();
  await h.call('PUT', '/api/data', one, { state: app, baseRev: 4, stamped: true });
  const u = await h.call('POST', '/api/token/changes/undo', tok, {});
  assert.deepEqual([u.status, u.body.code, u.body.conflicts.map(c => c.id)], [409, 'undo-conflict', ['w1']]);
  assert.equal(h.read('state-u_one.json').workouts[0].entries[0].sets[0].w, 57.5);
});

test('the same key again answers from the journal, after the revision moved and after a restart', async t => {
  const h = await start(t);
  const value = await h.token('u_one', ALL), tok = bearer(value);
  const d = await get(h, tok);
  d.state.workouts.push({ id: 'w2', d: '2026-12-02', name: 'New', entries: [] });
  const change = { via: 'mcp', summary: 'Logged', idem: { key: 'k1', hash: 'h1' }, result: { logged: true, id: 'w2' } };
  const a = await put(h, tok, d, change);
  await h.call('PUT', '/api/data', one, { state: { ...h.read('state-u_one.json'), restSec: 1 }, baseRev: 4, stamped: true });
  const b = await put(h, tok, d, change);
  assert.deepEqual([b.status, b.body.replayed, b.body.result, b.body.change_id, b.body.rev], [200, true, { logged: true, id: 'w2' }, a.body.change_id, 5]);
  const c = await put(h, tok, d, { ...change, idem: { key: 'k1', hash: 'other' } });
  assert.deepEqual([c.status, c.body.code], [422, 'idempotency-mismatch']);
  assert.equal((await h.call('GET', '/api/token/changes?idem=k1', tok)).body.changes[0].result.id, 'w2');
  h.child.kill('SIGKILL');
  await h.exited;
  const h2 = await startServer(t, { dataDir: h.dir });
  assert.equal((await put(h2, tok, d, change)).body.replayed, true);
  assert.equal(h2.read('state-u_one.json').workouts.length, 2);
  // Two at once: one write.
  const d2 = await get(h2, tok);
  d2.state.workouts.push({ id: 'w3', d: '2026-12-03', name: 'Twice', entries: [] });
  const both = await Promise.all([1, 2].map(() => put(h2, tok, d2, { ...change, idem: { key: 'k2', hash: 'h' } })));
  assert.deepEqual(both.map(r => [r.status, !!r.body.replayed]).sort(), [[200, false], [200, true]]);
  assert.equal((await put(h2, tok, d2, { idem: 'x' })).body.code, 'change');
});

test('criterion 10: without the right, a refusal that names it; deleting is a right of its own', async t => {
  const h = await start(t);
  const view = bearer(await h.token('u_one', { workouts: 'view' }));
  const r = await put(h, view, heavier(await get(h, view), 60), { via: 'mcp', summary: 'x' });
  assert.deepEqual([r.status, r.body.code, r.body.category, r.body.level], [403, 'scope', 'workouts', 'apply']);
  assert.ok(r.body.error);
  const edit = bearer(await h.token('u_one', { workouts: 'apply', plans: 'apply', bodyweight: 'apply' }));
  for (const mut of [s => s.workouts.pop(), s => s.routines.shift(), s => { s.bodyweight = []; }, s => { s.workouts = null; }]) {
    const d = await get(h, edit);
    mut(d.state);
    const x = await put(h, edit, d, { via: 'mcp', summary: 'x' });
    assert.deepEqual([x.status, x.body.code, x.body.category, x.body.level], [403, 'scope', 'delete', 'apply']);
  }
  assert.equal(h.read('state-u_one.json')._rev, 3);
  // An undo that would take an entry out asks for it too.
  const d = await get(h, edit);
  d.state.workouts.push({ id: 'w9', d: '2026-12-09', entries: [] });
  await put(h, edit, d, { via: 'mcp', summary: 'x' });
  const u = await h.call('POST', '/api/token/changes/undo', edit, {});
  assert.deepEqual([u.status, u.body.category], [403, 'delete']);
  assert.equal((await h.call('POST', '/api/token/changes/undo', view, {})).body.category, 'workouts');
});

test('an API token: new rights from its next request on; its own and a stranger never set them', async t => {
  const h = await start(t);
  const tok = await h.token('u_one', { workouts: 'view' });
  const { body: { tokens: [{ id }] } } = await h.call('GET', '/api/tokens', one);
  const set = (who, scopes, i = id) => h.call('POST', '/api/tokens/scopes', who, { id: i, scopes });
  assert.equal((await put(h, bearer(tok), heavier(await get(h, bearer(tok)), 60))).status, 403);
  assert.equal((await set(bearer(tok), ALL)).status, 401);
  assert.equal((await set(two, ALL)).status, 404);
  assert.equal((await set({ ...one, 'Sec-Fetch-Site': 'cross-site' }, ALL)).status, 403);
  assert.equal((await set(one, {})).body.code, 'nothing-granted');
  assert.equal((await set(one, { delete: 'apply' })).body.code, 'nothing-granted', 'nothing to see is nothing granted');
  assert.equal((await set(one, { workouts: 'apply', session: 'view' })).body.tokens[0].scopes.workouts, 'apply');
  assert.equal((await put(h, bearer(tok), heavier(await get(h, bearer(tok)), 60))).status, 200);
  assert.equal((await h.call('GET', '/api/token/live-session', bearer(tok))).status, 200);
  await set(one, { workouts: 'view' });
  assert.equal((await put(h, bearer(tok), heavier(await get(h, bearer(tok)), 61))).status, 403);
  assert.match(fs.readFileSync(path.join(h.dir, 'audit.log'), 'utf8'), /auth\.token\.scopes/);
});

test('a token from before the new rights keeps what it could do, and gets no session', async t => {
  const h = await start(t);
  const value = await h.token('u_one', { workouts: 'apply', plans: 'apply' }), tok = bearer(value);
  // What db.json held before: a row whose scopes know neither key.
  h.child.kill('SIGKILL'); await h.exited;
  const db = h.read('db.json');
  delete db.apiTokens[0].scopes.delete; delete db.apiTokens[0].scopes.session;
  fs.writeFileSync(path.join(h.dir, 'db.json'), JSON.stringify(db));
  const h2 = await startServer(t, { dataDir: h.dir });
  assert.equal('delete' in (await h2.call('GET', '/api/token/me', tok)).body.token.scopes, false);
  const d = await get(h2, tok);
  d.state.workouts = [];
  assert.equal((await put(h2, tok, d)).status, 200, 'it deletes as before');
  assert.equal((await h2.call('GET', '/api/token/live-session', tok)).status, 403);
  const id = db.apiTokens[0].id;
  // A Settings page from before the right says nothing of it, and takes nothing away.
  let s = (await h2.call('POST', '/api/tokens/scopes', one, { id, scopes: { workouts: 'apply', plans: 'view' } })).body.tokens[0].scopes;
  assert.equal('delete' in s, false);
  s = (await h2.call('POST', '/api/tokens/scopes', one, { id, scopes: { workouts: 'apply', delete: 'off' } })).body.tokens[0].scopes;
  assert.equal(s.delete, 'off');
});

test('an OAuth connection: rights changed in Settings hold at once and survive the refresh', async t => {
  const h = await start(t, { env: { MCP: 'on' } });
  const crypto = await import('node:crypto');
  const verifier = 'v'.repeat(50), challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const back = 'https://claude.ai/api/mcp/auth_callback';
  const client = (await h.call('POST', '/api/oauth/register', {}, { client_name: 'Claude', redirect_uris: [back], grant_types: ['authorization_code', 'refresh_token'] })).body;
  const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: back, code_challenge: challenge, code_challenge_method: 'S256', scope: 'workouts:view plans:apply bodyweight:view offline_access' });
  const go = await fetch(h.url + '/api/oauth/authorize?' + q, { redirect: 'manual' });
  const rid = go.headers.get('location').split('/').pop();
  const shown = (await h.call('GET', '/api/oauth/request?id=' + rid, one)).body;
  assert.deepEqual([shown.scopes.session, shown.scopes.delete], ['off', 'off'], 'not asked for, so off on the consent screen');
  assert.ok(shown.categories.some(c => c.id === 'delete'));
  const ok = (await h.call('POST', '/api/oauth/approve', one, { id: rid, scopes: shown.scopes, days: 90 })).body;
  const form = f => h.call('POST', '/api/oauth/token', {}, f);
  const first = (await form({ grant_type: 'authorization_code', code: new URL(ok.redirect).searchParams.get('code'), code_verifier: verifier, client_id: client.client_id, redirect_uri: back })).body;
  assert.equal(first.scope, 'workouts:view plans:apply bodyweight:view');
  const id = (await h.call('GET', '/api/tokens', one)).body.tokens[0].id;
  await h.call('POST', '/api/tokens/scopes', one, { id, scopes: { ...shown.scopes, workouts: 'apply', session: 'apply' } });
  // The access token it holds, unchanged, has them now.
  assert.equal((await h.call('GET', '/api/token/me', bearer(first.access_token))).body.token.scopes.session, 'apply');
  assert.equal((await put(h, bearer(first.access_token), heavier(await get(h, bearer(first.access_token)), 60))).status, 200);
  // The refresh names the rights of today, and the new token holds them.
  const next = (await form({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: client.client_id })).body;
  assert.equal(next.scope, 'workouts:apply plans:apply bodyweight:view session:apply');
  assert.equal((await h.call('GET', '/api/token/live-session', bearer(next.access_token))).status, 200);
  assert.equal((await h.call('GET', '/api/token/me', bearer(first.access_token))).status, 401);
  // A refresh cannot ask for more than the person set.
  const more = (await form({ grant_type: 'refresh_token', refresh_token: next.refresh_token, scope: 'delete:apply', client_id: client.client_id })).body;
  assert.ok(!more.scope.includes('delete'));
});

test('two profiles: neither the journal nor an undo crosses, and a token sees only its categories', async t => {
  const h = await start(t);
  const all = bearer(await h.token('u_one', ALL)), other = bearer(await h.token('u_two', ALL)), body = bearer(await h.token('u_one', { bodyweight: 'view' }));
  const d = heavier(await get(h, all), 55);
  d.state.bodyweight.push({ d: '2026-12-02', w: 79.5 });
  const w = await put(h, all, d, { via: 'mcp', summary: 'Bench and weight', idem: { key: 'k', hash: 'h' }, result: { bench: 55 } });
  assert.deepEqual((await h.call('GET', '/api/token/changes', other)).body.changes, []);
  assert.equal((await h.call('POST', '/api/token/changes/undo', other, { id: w.body.change_id })).body.code, 'unknown-change');
  assert.equal((await h.call('POST', '/api/changes/undo', two, { id: w.body.change_id })).status, 404);
  assert.equal((await h.call('GET', '/api/token/changes')).status, 401);
  const seen = (await h.call('GET', '/api/token/changes?deleted=1', body)).body;
  assert.deepEqual(seen.changes[0].items.map(i => i.key), ['bodyweight']);
  assert.ok(!JSON.stringify(seen).includes('Bench'));
  // Nothing private ever gets into the file.
  const app = h.read('state-u_one.json');
  await h.call('PUT', '/api/data', one, { state: { ...app, coach: { chat: [{ id: 2, text: 'private-chat-2' }] }, dayPhotos: {}, workouts: [] }, baseRev: 4, stamped: true });
  assert.ok(!/private-chat|dayPhotos/.test(fs.readFileSync(path.join(h.dir, 'changes-u_one.json'), 'utf8')));
  const gone = (await h.call('GET', '/api/token/changes?deleted=1', all)).body.deleted;
  assert.deepEqual([gone.length, gone[0].value.name, gone[0].by.kind], [1, 'mine', 'app']);
  assert.deepEqual((await h.call('GET', '/api/token/changes?deleted=1', body)).body.deleted, []);
});

test("an older app's push writes as before and leaves the journal's lines as they are", async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  await put(h, tok, heavier(await get(h, tok), 55), { via: 'mcp', summary: 'x', idem: { key: 'k', hash: 'h' } });
  const line = h.read('changes-u_one.json').changes[0];
  const S = (await h.call('GET', '/api/data', one)).body;
  assert.equal('change' in S.state || 'changes' in S.state, false);
  const p = await h.call('PUT', '/api/data', one, { state: { ...S.state, unit: 'kg', restSec: 61 }, baseRev: S.rev, stamped: true });
  assert.deepEqual([p.status, p.body.ok, p.body.rev], [200, true, 5]);
  assert.deepEqual(h.read('changes-u_one.json').changes[0], line);
  // No revision at all, as the oldest clients push.
  assert.equal((await h.call('PUT', '/api/data', one, { state: S.state })).status, 200);
});

test('a journal that cannot be written does not cost the save', async t => {
  const h = await start(t);
  fs.mkdirSync(path.join(h.dir, 'changes-u_one.json.tmp'));
  const p = await h.call('PUT', '/api/data', one, { state: { ...h.read('state-u_one.json'), restSec: 5 }, baseRev: 3, stamped: true });
  assert.equal(p.status, 200);
  assert.equal(h.read('state-u_one.json').restSec, 5);
  assert.match(h.log, /journal: could not be written/);
});

test('the journal goes with the account', async t => {
  const h = await start(t);
  await h.call('PUT', '/api/data', two, { state: { ...h.read('state-u_two.json'), restSec: 5 }, baseRev: 3, stamped: true });
  assert.ok(h.read('changes-u_two.json'));
  assert.equal((await h.call('POST', '/api/admin/user/delete', one, { id: 'u_two' })).status, 200);
  assert.deepEqual(fs.readdirSync(h.dir).filter(f => f.includes('u_two')), []);
});

test('the workout in progress: what the phone applied is in the journal and undone through the phone', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const snap = (s, acks) => h.call('PUT', '/api/live-session', one, { device: 'phone-0001', sessionId: s ? 's1' : null, session: s, acks });
  await snap({ entries: [1] });
  const op = o => h.call('POST', '/api/token/live-session/ops', tok, { ops: [o], summary: o.op });
  const a = (await op({ op: 'set_update', eid: 'e', sid: 's', weight: 60 })).body.id;
  assert.deepEqual((await h.call('GET', '/api/token/changes', tok)).body.changes, [], 'not before the phone says so');
  await snap({ entries: [2] }, [{ id: a, status: 'applied', inverse: [{ op: 'set_update', eid: 'e', sid: 's', weight: 55 }], sessionId: 's1' }]);
  const u = await h.call('POST', '/api/token/changes/undo', tok, {});
  assert.deepEqual([u.status, u.body.status, u.body.queued], [202, 'queued', true]);
  assert.equal((await h.call('POST', '/api/token/changes/undo', tok, {})).body.code, 'undo-pending');
  const got = (await snap({ entries: [2] })).body.batches[0];
  assert.deepEqual([got.id, got.ops[0].weight], [u.body.id, 55]);
  await snap({ entries: [1] }, [{ id: got.id, status: 'applied', sessionId: 's1' }]);
  const [last, orig] = (await h.call('GET', '/api/token/changes', tok)).body.changes;
  assert.deepEqual([last.undoes, orig.undone], [orig.id, last.id]);
  // Discarded, and brought back.
  const mine = { id: 's1', entries: [{ id: '0025', sets: [{ w: 50, r: 5, done: true }] }] };
  await snap(mine);
  const d = (await op({ op: 'discard' })).body.id;
  await snap(null, [{ id: d, status: 'applied', sessionId: 's1' }]);
  const r = await h.call('POST', '/api/token/changes/undo', tok, {});
  assert.equal(r.status, 202, JSON.stringify(r.body));
  // The phone's own code takes it: the ack had no way back, so the server built it from the snapshot.
  const back = applySessionBatch({ unit: 'kg', active: null, workouts: [], routines: [] }, (await snap(null)).body.batches[0]);
  assert.deepEqual([back.status, back.effects.restore, back.sessionId], ['applied', mine, 's1']);
  // Without the right to it, neither seen nor undone.
  const plain = bearer(await h.token('u_one', { workouts: 'apply' }));
  assert.deepEqual((await h.call('GET', '/api/token/changes', plain)).body.changes, []);
});

test('notes: what was typed about a workout goes with it, the standing ones need their own right', async t => {
  const typed = { note: 'said today', entries: [{ id: '1', note: 'go a notch narrower', notePin: true, sets: [{ w: 50, r: 5, note: 'felt heavy' }] }] };
  const h = await startServer(t, { states: { u_one: {
    ...STATE('mine'), workouts: [{ id: 'w1', d: '2026-12-01', name: 'A', ...typed }], exNotes: { 1: 'standing seat 4' }, gymNotes: { 'g|1': { text: 'standing rack 2', _ts: 1 } },
  } } });
  await h.call('PUT', '/api/live-session', one, { device: 'phone-0001', sessionId: 's1', session: { ...typed, exNotes: { 1: 'standing seat 4' } } });
  const tok = {};
  for (const [name, scopes] of Object.entries({ workouts: { workouts: 'view' }, session: { session: 'view' }, both: { session: 'view', notes: 'view' }, change: { workouts: 'apply', session: 'apply' } })) tok[name] = bearer(await h.token('u_one', scopes));
  // A finished workout is the measure: its own notes, the pinned one too, and none of the standing.
  const done = (await get(h, tok.workouts)).state;
  assert.deepEqual([done.workouts[0].note, done.workouts[0].entries, done.exNotes, done.gymNotes], [typed.note, typed.entries, undefined, undefined]);
  for (const name of ['session', 'both', 'change']) {
    assert.deepEqual((await h.call('GET', '/api/token/live-session', tok[name])).body.session, typed, name);
  }
  const no = await h.call('POST', '/api/token/live-session/ops', tok.change, { ops: [{ op: 'finish' }], expectedRevision: 1 });
  assert.deepEqual([no.status, no.body.session], [409, typed]);
  assert.equal((await get(h, tok.session)).state.exNotes, undefined);
  assert.equal((await get(h, tok.both)).state.exNotes[1], 'standing seat 4');

  // The journal and an undo: the same line.
  const S = h.read('state-u_one.json');
  S.exNotes = { 1: 'standing seat 5' }; S.workouts = [];
  await h.call('PUT', '/api/data', one, { state: S, baseRev: 3, stamped: true });
  const log = async (name, who = tok[name]) => (await h.call('GET', '/api/token/changes?deleted=1', who)).body;
  const plain = await log('workouts'), both = await log('both');
  assert.deepEqual([plain.changes[0].items.map(i => i.key), plain.deleted[0].value.entries], [['workouts'], typed.entries]);
  assert.deepEqual([both.changes[0].items.map(i => i.key), both.deleted], [['exNotes'], []]);
  assert.deepEqual((await log('session')).changes, []);
  const u = await h.call('POST', '/api/token/changes/undo', tok.change, { id: plain.changes[0].id });
  assert.deepEqual([u.status, u.body.category], [403, 'notes']);
  for (const x of [plain, both, u.body, await log('session')]) assert.ok(!JSON.stringify(x).includes('standing seat'));
});

test('a day of several routines is read, written and undone with a token; skips ride along', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', { plans: 'apply' }));
  const d = await get(h, tok);
  d.state.dayPlan = { '2026-12-30': ['r1', 'r2'], '2026-12-31': 'rest' };
  d.state.queue = { ids: ['r1'], since: 1, startsOn: '2026-12-28', skipped: [{ id: 'r1', at: 5 }] };
  const w = await put(h, tok, d, { via: 'mcp', summary: 'Two on Wednesday' });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  const back = (await get(h, tok)).state;
  assert.deepEqual([back.dayPlan['2026-12-30'], back.dayPlan['2026-12-31'], back.queue.skipped], [['r1', 'r2'], 'rest', [{ id: 'r1', at: 5 }]]);
  assert.equal((await h.call('POST', '/api/token/changes/undo', tok, {})).status, 200);
  const S = h.read('state-u_one.json');
  assert.deepEqual([S.dayPlan, S.queue ?? null], [{}, null]);
});

test('the time zone goes to a token that reads anything dated, and none writes it', async t => {
  const h = await startServer(t, { states: { u_one: { ...STATE('mine'), tz: 'Asia/Almaty' } } });
  const tokens = {};
  for (const [name, scopes] of Object.entries({ plans: { plans: 'view' }, session: { session: 'view' }, workouts: { workouts: 'apply' }, bodyweight: { bodyweight: 'view' }, measurements: { measurements: 'view' }, notes: { notes: 'view' }, all: ALL })) tokens[name] = bearer(await h.token('u_one', scopes));
  const tz = async name => (await get(h, tokens[name])).state.tz;
  for (const name of Object.keys(tokens)) assert.equal(await tz(name), name === 'notes' ? undefined : 'Asia/Almaty', name);
  for (const name of ['notes', 'workouts', 'all']) {
    const d = await get(h, tokens[name]);
    d.state.tz = 'Europe/Berlin';
    assert.equal((await put(h, tokens[name], d)).status, 403);
  }
  // Left out or sent back as it was, it stays.
  assert.equal((await put(h, tokens.workouts, heavier(await get(h, tokens.workouts), 51))).status, 200);
  assert.equal((await put(h, tokens.all, heavier(await get(h, tokens.all), 52))).status, 200);
  assert.equal(h.read('state-u_one.json').tz, 'Asia/Almaty');
});

/* ---------- review P0 ---------- */

test('undo with a key: the repeat after the phone answered is the same undo, not the one before it', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  await put(h, tok, heavier(await get(h, tok), 55), { via: 'mcp', summary: 'past workout' });
  const snap = (hh, s, acks) => hh.call('PUT', '/api/live-session', one, { device: 'phone-0001', sessionId: 's1', session: s, acks });
  await snap(h, { entries: [1] });
  const a = (await h.call('POST', '/api/token/live-session/ops', tok, { ops: [{ op: 'finish' }], summary: 'x' })).body.id;
  await snap(h, { entries: [2] }, [{ id: a, status: 'applied', inverse: [{ op: 'set_update', eid: 'e', sid: 's', weight: 55 }], sessionId: 's1' }]);
  const undo = (hh, key = 'K', hash = 'h') => hh.call('POST', '/api/token/changes/undo', tok, { change: { via: 'mcp', idem: { key, hash } } });
  const first = await undo(h);
  assert.equal(first.status, 202);
  // Before the phone answered, after it did, and after a restart.
  const wait = await undo(h);
  assert.deepEqual([wait.status, wait.body.replayed, wait.body.id], [202, true, first.body.id]);
  await snap(h, { entries: [1] }, [{ id: first.body.id, status: 'applied', sessionId: 's1' }]);
  const again = await undo(h);
  assert.deepEqual([again.body.replayed, again.body.undoes], [true, first.body.undoes]);
  assert.equal((await undo(h, 'K', 'other')).status, 422);
  h.child.kill('SIGKILL'); await h.exited;
  // The channel's own memory of it is short; the journal's is not.
  fs.rmSync(path.join(h.dir, 'active-u_one.json'));
  const h2 = await startServer(t, { dataDir: h.dir });
  const late = await undo(h2);
  assert.deepEqual([late.status, late.body.replayed, late.body.undoes], [200, true, first.body.undoes]);
  assert.equal(h2.read('state-u_one.json').workouts[0].entries[0].sets[0].w, 55, 'the change before it stands');
  assert.equal((await undo(h2, 'K2')).status, 200);
  assert.equal(h2.read('state-u_one.json').workouts[0].entries[0].sets[0].w, 50);
});

test('an undo over another unit is a conflict that says so, and writes nothing', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const d = await get(h, tok); d.state.workouts = [];
  await put(h, tok, d, { via: 'mcp', summary: 'x' });
  await h.call('PUT', '/api/data', one, { state: { ...h.read('state-u_one.json'), unit: 'lb', unitSet: { at: Date.now(), convert: true } }, baseRev: 4, stamped: true });
  const u = await h.call('POST', '/api/token/changes/undo', tok, {});
  assert.deepEqual([u.status, u.body.code, u.body.unit, u.body.was], [409, 'EUNIT', 'lb', 'kg']);
  assert.equal(h.read('state-u_one.json')._rev, 5);
  assert.equal((await h.call('GET', '/api/token/changes?deleted=1', tok)).body.deleted[0].unit, 'kg');
});

test('require_journal: a deletion whose copy cannot be kept is refused before anything is written', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const gone = async () => { const d = await get(h, tok); d.state.workouts = []; return d; };
  fs.mkdirSync(path.join(h.dir, 'changes-u_one.json.tmp'));
  const before = fs.readFileSync(path.join(h.dir, 'state-u_one.json'), 'utf8');
  const no = await put(h, tok, await gone(), { via: 'mcp', summary: 'x', require_journal: true });
  assert.deepEqual([no.status, no.body.code], [503, 'ENOJOURNAL']);
  assert.equal(fs.readFileSync(path.join(h.dir, 'state-u_one.json'), 'utf8'), before);
  assert.deepEqual((await h.call('GET', '/api/token/changes?deleted=1', tok)).body, { changes: [], deleted: [] });
  assert.equal((await h.call('PUT', '/api/data', one, { state: { ...JSON.parse(before), workouts: [] }, baseRev: 3, stamped: true, change: { via: 'mcp', require_journal: true } })).status, 503);
  fs.rmdirSync(path.join(h.dir, 'changes-u_one.json.tmp'));
  assert.equal((await put(h, tok, await gone(), { via: 'mcp', summary: 'x', require_journal: true })).status, 200);
  assert.equal(h.read('changes-u_one.json').trash[0].id, 'w1');
  // A copy too large for the bin is no copy either.
  const S = h.read('state-u_one.json');
  S.workouts = [{ id: 'big', d: '2026-12-02', entries: [], note: 'x'.repeat(2.2e6) }];
  await h.call('PUT', '/api/data', one, { state: S, baseRev: 4, stamped: true });
  assert.equal((await put(h, tok, await gone(), { via: 'mcp', require_journal: true })).body.code, 'ENOJOURNAL');
  assert.equal(h.read('state-u_one.json')._rev, 5);
});

test('restores: only while it still lies in the bin of that revision', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const d = await get(h, tok), w = d.state.workouts[0];
  d.state.workouts = [];
  await put(h, tok, d, { via: 'mcp', summary: 'x' });
  const back = async (id = 'w1', type = 'workout') => { const now = await get(h, tok); now.state.workouts.push(w); return put(h, tok, now, { via: 'mcp', summary: 'back', restores: { type, id } }); };
  assert.deepEqual([(await back('w9')).status, (await back('w9')).body.code], [410, 'EGONE']);
  assert.equal((await back('w1', 'routine')).status, 410);
  assert.equal((await back('w1', 'photo')).status, 400);
  assert.equal(h.read('state-u_one.json')._rev, 4);
  assert.equal((await back()).status, 200);
  assert.equal((await back()).status, 410, 'it is back already');
  // Deleted again, then the whole profile reset.
  const e = await get(h, tok); e.state.workouts = [];
  await put(h, tok, e, { via: 'mcp', summary: 'x' });
  await h.call('PUT', '/api/data', one, { state: { unit: 'kg', workouts: [], routines: [], resetAt: Date.now(), resetIds: {} }, stamped: true });
  const late = await back();
  assert.deepEqual([late.status, late.body.code], [410, 'EGONE']);
  assert.deepEqual(h.read('state-u_one.json').workouts, []);
});

/* Second review of P0. A crash between the journal and the document is the document put back as it
   was before the write, on a server that was killed. */
async function crashedRestore(t) {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const doc = path.join(h.dir, 'state-u_one.json');
  const d = await get(h, tok), w = d.state.workouts[0];
  d.state.workouts = [];
  await put(h, tok, d, { via: 'mcp', summary: 'gone' });
  const before = fs.readFileSync(doc);
  const back = hh => (async () => { const now = await get(hh, tok); now.state.workouts = [w]; return put(hh, tok, now, { via: 'mcp', summary: 'back', idem: { key: 'K', hash: 'h' }, result: { saved: true }, restores: { type: 'workout', id: 'w1' } }); })();
  assert.equal((await back(h)).status, 200);
  h.child.kill('SIGKILL'); await h.exited;
  fs.writeFileSync(doc, before);
  const again = async last => { if (last) { last.child.kill('SIGKILL'); await last.exited; } return startServer(t, { dataDir: h.dir }); };
  // What an app sends that opened and changed nothing: a new revision, and no line for it.
  const empty = async hh => { const S = hh.read('state-u_one.json'); assert.equal((await hh.call('PUT', '/api/data', one, { state: S, baseRev: S._rev, baseWid: S._wid, stamped: true })).status, 200); };
  const intact = async hh => {
    assert.deepEqual((await hh.call('GET', '/api/token/changes?deleted=1', tok)).body.deleted.map(x => x.id), ['w1']);
    const r = await back(hh);
    assert.deepEqual([r.status, r.body.replayed], [200, undefined], JSON.stringify(r.body));
    assert.deepEqual(hh.read('state-u_one.json').workouts.map(x => x.id), ['w1']);
  };
  return { h, again, empty, intact };
}
test('a write that never came stays undone after two restarts with an empty save between them', async t => {
  const { again, empty, intact } = await crashedRestore(t);
  const h2 = await again();
  await empty(h2);
  await intact(await again(h2));
});
test('and where the journal could not be put right on disk before its revision was used again', async t => {
  const { h, again, empty, intact } = await crashedRestore(t);
  const h2 = await again();
  fs.mkdirSync(path.join(h.dir, 'changes-u_one.json.tmp'));
  await empty(h2);
  fs.rmdirSync(path.join(h.dir, 'changes-u_one.json.tmp'));
  await intact(await again(h2));
});
test('a profile reset on the older server, which knows no journal, empties it all the same', async t => {
  const { h, again } = await crashedRestore(t);
  const doc = path.join(h.dir, 'state-u_one.json');
  const S = h.read('state-u_one.json'), wid = 'w-old-server';
  // Its device's clock is behind: only that it is another reset counts, not when it says it was.
  fs.writeFileSync(doc, JSON.stringify({ unit: 'kg', workouts: [], routines: [], resetAt: 5000, resetIds: {}, _ts: 5000, _rev: S._rev + 1, _wid: wid, _wids: [...(S._wids || []), wid] }));
  const h2 = await again();
  const tok = bearer(await h2.token('u_one', ALL));
  assert.deepEqual((await h2.call('GET', '/api/token/changes?deleted=1', tok)).body, { changes: [], deleted: [] });
  const now = await get(h2, tok);
  now.state.workouts = [STATE('mine').workouts[0]];
  const r = await put(h2, tok, now, { via: 'mcp', summary: 'back', restores: { type: 'workout', id: 'w1' } });
  assert.deepEqual([r.status, r.body.code], [410, 'EGONE']);
  assert.deepEqual(h2.read('state-u_one.json').workouts, []);
  const S2 = h2.read('state-u_one.json');
  assert.equal((await h2.call('PUT', '/api/data', one, { state: S2, baseRev: S2._rev, baseWid: S2._wid, stamped: true })).status, 200);
  assert.ok(!fs.readFileSync(path.join(h.dir, 'changes-u_one.json'), 'utf8').includes('mine'), 'nor on the disk');
});
test('a document that cannot be read for a while costs the journal nothing', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const doc = path.join(h.dir, 'state-u_one.json');
  const d = await get(h, tok); d.state.workouts = [];
  await put(h, tok, d, { via: 'mcp', summary: 'gone' });
  h.child.kill('SIGKILL'); await h.exited;
  const good = fs.readFileSync(doc);
  fs.writeFileSync(doc, '{"_rev":');
  const h2 = await startServer(t, { dataDir: h.dir });
  await h2.call('GET', '/api/token/changes', tok);
  const snap = (s, acks) => h2.call('PUT', '/api/live-session', one, { device: 'phone-0001', sessionId: s ? 's1' : null, session: s, acks });
  await snap({ entries: [1] });
  const { id } = (await h2.call('POST', '/api/token/live-session/ops', tok, { ops: [{ op: 'discard' }], summary: 'x' })).body;
  await snap(null, [{ id, status: 'applied', sessionId: 's1' }]);
  fs.writeFileSync(doc, good);
  const { changes, deleted } = (await h2.call('GET', '/api/token/changes?deleted=1', tok)).body;
  assert.deepEqual([changes.map(c => c.summary), deleted.map(x => x.id)], [['x', 'gone'], ['w1']]);
});

test('what was asked of the phone before a profile reset says nothing after it', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const snap = (s, acks, id = 's1') => h.call('PUT', '/api/live-session', one, { device: 'phone-0001', sessionId: s ? id : null, session: s, acks });
  const discard = async () => (await h.call('POST', '/api/token/live-session/ops', tok, { ops: [{ op: 'discard' }], summary: 'x' })).body.id;
  // The clock of the device that reset may be behind the server's: only the order counts.
  const reset = at => h.call('PUT', '/api/data', one, { state: { unit: 'kg', workouts: [], routines: [], resetAt: at, resetIds: {} }, stamped: true });
  const changes = async () => (await h.call('GET', '/api/token/changes', tok)).body.changes.map(c => c.summary);
  const mine = { entries: [{ id: '0025', note: 'before-the-reset' }] };
  await snap(mine);
  const a = await discard();
  await snap(mine);
  assert.equal((await reset(Date.now() - 60000)).status, 200);
  await snap(null, [{ id: a, status: 'applied', sessionId: 's1' }]);
  // A token does not see the line of the reset itself.
  assert.deepEqual(await changes(), []);
  assert.equal((await h.call('POST', '/api/token/changes/undo', tok, {})).body.code, 'nothing-to-undo');
  for (const f of ['changes', 'active']) assert.ok(!fs.readFileSync(path.join(h.dir, f + '-u_one.json'), 'utf8').includes('before-the-reset'), f);

  // Asked after it, it counts, also with a reset stamped ahead of this clock.
  await reset(Date.now() + 3600000);
  await snap(mine);
  const b = await discard();
  await snap(null, [{ id: b, status: 'applied', sessionId: 's1' }]);
  assert.deepEqual(await changes(), ['x']);
  // And an undo still waiting for the phone does not bring the workout back after the next one.
  const u = (await h.call('POST', '/api/token/changes/undo', tok, {})).body.id;
  assert.ok(u);
  await reset(Date.now() + 7200000);
  assert.deepEqual((await snap(null)).body.batches, []);
  assert.equal((await h.call('GET', '/api/token/live-session/ops?id=' + u, tok)).body.status, 'expired');
});

test('an undo the phone did not take is not said to be waiting when it is asked again', async t => {
  const h = await start(t);
  const tok = bearer(await h.token('u_one', ALL));
  const snap = (s, acks) => h.call('PUT', '/api/live-session', one, { device: 'phone-0001', sessionId: 's1', session: s, acks });
  await snap({ entries: [1] });
  const { id } = (await h.call('POST', '/api/token/live-session/ops', tok, { ops: [{ op: 'finish' }], summary: 'x' })).body;
  await snap({ entries: [2] }, [{ id, status: 'applied', inverse: [{ op: 'set_update', eid: 'e', sid: 's', weight: 55 }], sessionId: 's1' }]);
  const undo = async () => { const r = await h.call('POST', '/api/token/changes/undo', tok, { change: { via: 'mcp', idem: { key: 'K', hash: 'h' } } }); return [r.status, r.body.status, r.body.queued]; };
  assert.deepEqual(await undo(), [202, 'queued', true]);
  assert.deepEqual(await undo(), [202, 'queued', true]);
  const [b] = (await snap({ entries: [2] })).body.batches;
  await snap({ entries: [2] }, [{ id: b.id, status: 'rejected', parts: [{ status: 'rejected', reason: 'kept_user_value' }] }]);
  assert.deepEqual(await undo(), [202, 'rejected', false]);
});
