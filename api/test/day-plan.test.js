// The plan by date on the server's side: several routines on one date, skipped sessions. The same
// cases run against the frontend's copy in frontend/src/lib/day-plan-parity.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveRoutineId, effectiveRoutineIds, dayRoutine, pinState } from '../queue.js';
import { nudgeFor, nudgeIdsFor } from '../nudge.js';
import { dayReminderPush, nudgePush } from '../push-messages.js';
import { CASES, WED, routines } from './day-plan-cases.mjs';

for (const [name, S, iso, plan, nudge = plan.length ? plan : null] of CASES) {
  test('day plan: ' + name, () => {
    const before = JSON.stringify(S);
    assert.deepEqual(effectiveRoutineIds(S, iso), plan);
    assert.equal(effectiveRoutineId(S, iso), plan[0] ?? null);
    assert.deepEqual(nudgeIdsFor(S, iso), nudge);
    assert.equal(nudgeFor(S, iso), nudge?.[0] ?? null);
    assert.equal(JSON.stringify(S), before);
  });
}

test('a skipped session is neither open nor done, until it is trained after all', () => {
  const since = Date.parse('2026-09-07T06:00:00Z');
  const S = { routines, workouts: [], queue: { ids: ['a', 'b'], since, startsOn: '2026-09-07', skipped: [{ id: 'a', at: since }] } };
  assert.equal(pinState(S, 'a', WED), 'skipped');
  assert.equal(pinState(S, 'b', WED), 'open');
  S.workouts = [{ d: WED, start: since + 1, routineIds: ['a'] }];
  assert.equal(pinState(S, 'a', WED), 'done');
});

test('a push names every routine of the day', () => {
  const S = { routines: [null, ...routines] };
  assert.deepEqual(dayRoutine(S, ['a', 'own']), { emoji: 'x', name: 'Push + Core' });
  assert.equal(dayRoutine(S, ['b']).name, 'Pull');
  assert.equal(dayRoutine(S, []), null);
  assert.equal(dayRoutine(S, null), null);
  assert.match(dayReminderPush('en', dayRoutine(S, ['a', 'own'])).title, /Push \+ Core/);
  assert.match(nudgePush('en', 'friendly', dayRoutine(S, ['a', 'own']), WED).body, /Push \+ Core/);
});

test('a crafted day plan is read in time linear in its size', () => {
  const ids = Array.from({ length: 40000 }, (_, i) => 'r' + i);
  const S = { routines: ids.map(id => ({ id })), workouts: [], week: {},
    dayPlan: { [WED]: ids, '2026-10-01': ids }, queue: { ids, since: 1, startsOn: '2026-01-01', skipped: ids.map(id => ({ id, at: 2 })) } };
  const t = Date.now();
  effectiveRoutineIds(S, WED);
  nudgeIdsFor(S, WED);
  assert.ok(Date.now() - t < 2000);
});
