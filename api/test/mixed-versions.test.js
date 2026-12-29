/* Two versions around one data directory: the app and the server of 933fb38f9, the real code from
   git archive, against this one. An older app's save touches neither the workout in progress nor
   the journal; a server rolled back to the older version starts on what this one wrote, and what it
   writes is read here again.
   Skipped where the commit is not in the clone (CI fetches one commit). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, session, bearer, ALL } from './live-harness.mjs';

const OLD = '933fb38f9b8a1b20cef65d7aa3107ac5d772e3b9';
const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.dirname(API);
const has = (() => { try { execFileSync('git', ['cat-file', '-e', OLD + '^{commit}'], { cwd: REPO, stdio: 'ignore' }); return true; } catch { return false; } })();
const one = session('u_one');

function oldApi(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-old-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tar = path.join(dir, 'old.tar');
  execFileSync('git', ['archive', '--format=tar', '-o', tar, OLD, 'api'], { cwd: REPO });
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  fs.symlinkSync(path.join(API, 'node_modules'), path.join(dir, 'api/node_modules'), 'dir');
  return path.join(dir, 'api');
}
const STATE = {
  _rev: 3, _ts: 1000, unit: 'kg', restSec: 90, week: {}, dayPlan: {}, exWeights: {},
  workouts: [{ id: 'w1', d: '2026-12-01', name: 'A', entries: [{ id: '1', sets: [{ w: 50, r: 5 }] }] }, { id: 'w2', d: '2026-12-02', name: 'B', entries: [] }],
  routines: [{ id: 'r1', name: 'Full', ex: [] }], bodyweight: [], customEx: [], measurements: [],
};
const stop = async h => { h.child.kill('SIGTERM'); await h.exited; };
const data = async (h, tok) => (await h.call('GET', '/api/token/data', tok)).body;

test('an older app saving something else leaves the workout in progress, its queue and the journal alone', { skip: !has }, async t => {
  const h = await startServer(t, { states: { u_one: STATE } });
  const tok = bearer(await h.token('u_one', ALL));
  await h.call('PUT', '/api/live-session', one, { device: 'phone-0001', sessionId: 's1', session: { entries: [1] } });
  assert.equal((await h.call('POST', '/api/token/live-session/ops', tok, { ops: [{ op: 'set_update', eid: 'e', sid: 's', weight: 60 }], summary: 'x' })).status, 202);
  const d = await data(h, tok);
  d.state.workouts[0].entries[0].sets[0].w = 55;
  await h.call('PUT', '/api/token/data', tok, { state: d.state, baseRev: d.rev, change: { via: 'mcp', summary: 'x', idem: { key: 'k', hash: 'h' } } });
  const live = fs.readFileSync(path.join(h.dir, 'active-u_one.json'), 'utf8'), line = h.read('changes-u_one.json').changes[0];
  // The body an app of that version sends: its document, no "active", nothing of the new routes.
  const S = (await h.call('GET', '/api/data', one)).body;
  const p = await h.call('PUT', '/api/data', one, { state: { ...S.state, restSec: 60, _ts: Date.now() }, baseRev: S.rev, baseWid: S.state._wid, stamped: true });
  assert.equal(p.status, 200);
  assert.equal(fs.readFileSync(path.join(h.dir, 'active-u_one.json'), 'utf8'), live);
  assert.deepEqual(h.read('changes-u_one.json').changes[0], line);
  const seen = (await h.call('GET', '/api/token/live-session', tok)).body;
  assert.deepEqual([seen.state, seen.session.entries.length, seen.pending.length ?? seen.pending], ['active', 1, 1]);
});

test('a server rolled back to 933fb38f9 reads what this one wrote, and this one goes on after it', { skip: !has }, async t => {
  const now = await startServer(t, { states: { u_one: STATE } });
  const all = bearer(await now.token('u_one', ALL)), noDelete = bearer(await now.token('u_one', { workouts: 'apply' }));
  await now.call('PUT', '/api/live-session', one, { device: 'phone-0001', sessionId: 's1', session: { entries: [1] } });
  let d = await data(now, all);
  d.state.workouts[0].entries[0].sets[0].w = 55;
  const first = (await now.call('PUT', '/api/token/data', all, { state: d.state, baseRev: d.rev, change: { via: 'mcp', summary: 'first' } })).body.change_id;
  d = await data(now, all);
  d.state.workouts[1].name = 'B2';
  const second = (await now.call('PUT', '/api/token/data', all, { state: d.state, baseRev: d.rev, change: { via: 'mcp', summary: 'second' } })).body.change_id;
  const files = ['changes-u_one.json', 'active-u_one.json'], bytes = files.map(f => fs.readFileSync(path.join(now.dir, f), 'utf8'));
  await stop(now);

  const old = await startServer(t, { dataDir: now.dir, api: oldApi(t) });
  assert.equal((await old.call('GET', '/api/token/changes', all)).status, 404, 'this is the older server');
  const S = (await old.call('GET', '/api/data', one)).body;
  assert.deepEqual([S.rev, S.state.workouts[0].entries[0].sets[0].w], [5, 55]);
  assert.equal((await old.call('GET', '/api/tokens', one)).body.tokens.length, 2);
  // What a new token may not do here it can on the older one: the right to delete is unknown to it.
  d = await data(old, noDelete);
  assert.equal(d.rev, 5);
  S.state.workouts[1].name = 'B3'; S.state.workouts[1]._ts = Date.now();
  assert.equal((await old.call('PUT', '/api/data', one, { state: S.state, baseRev: 5, stamped: true })).status, 200);
  await stop(old);
  assert.deepEqual(files.map(f => fs.readFileSync(path.join(now.dir, f), 'utf8')), bytes, 'it leaves the files it does not know');

  const back = await startServer(t, { dataDir: now.dir });
  assert.equal((await back.call('GET', '/api/token/live-session', all)).body.sessionId, 's1');
  const no = await back.call('POST', '/api/token/changes/undo', all, { id: second });
  assert.deepEqual([no.status, no.body.code], [409, 'undo-conflict'], 'changed meanwhile, though no line says so');
  assert.equal((await back.call('POST', '/api/token/changes/undo', all, { id: first })).status, 200);
  const end = back.read('state-u_one.json');
  assert.deepEqual([end.workouts[0].entries[0].sets[0].w, end.workouts[1].name], [50, 'B3']);
});

test('rows of an older server: its tokens and connections work here as they did', { skip: !has }, async t => {
  const old = await startServer(t, { states: { u_one: STATE }, api: oldApi(t) });
  const tok = bearer(await old.token('u_one', { workouts: 'apply', plans: 'view' }));
  await stop(old);
  const h = await startServer(t, { dataDir: old.dir });
  assert.equal('delete' in (await h.call('GET', '/api/token/me', tok)).body.token.scopes, false);
  assert.equal((await h.call('GET', '/api/token/live-session', tok)).body.category, 'session');
  const d = await data(h, tok);
  d.state.workouts.pop();
  assert.equal((await h.call('PUT', '/api/token/data', tok, { state: d.state, baseRev: d.rev })).status, 200);
});
