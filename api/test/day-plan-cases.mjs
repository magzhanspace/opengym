// One set of cases for the two copies of the plan-by-date rules: api/queue.js + api/nudge.js (run by
// day-plan.test.js here) and frontend/src/lib/queue.js + history.js + nudge.js (run by
// frontend/src/lib/day-plan-parity.test.js). A date is asked as if it were today, as a reminder
// does. `plan` is what the date holds, `nudge` what a missed evening names (left out: the same).
// 2026-09-09 is a Wednesday.
export const routines = [
  { id: 'a', name: 'Push', emoji: 'x' }, { id: 'b', name: 'Pull' }, { id: 'c', name: 'Legs' }, { id: 'own', name: 'Core' },
];
export const WED = '2026-09-09', THU = '2026-09-10', FRI = '2026-09-11';
const SINCE = Date.parse('2026-09-07T06:00:00Z');
const queue = (over = {}) => ({ ids: ['a', 'b', 'c'], since: SINCE, startsOn: '2026-09-07', label: 'W1', ...over });
const done = (id, d = '2026-09-07') => ({ id: 'w-' + id + d, d, start: Date.parse(d + 'T10:00:00Z'), end: Date.parse(d + 'T11:00:00Z'), routineIds: [id], name: id });
// Trained on Sunday: the nudge goes quiet after three missed days (nudge.js), and counts from there.
const S = (over = {}) => ({ routines, week: {}, dayPlan: {}, workouts: [done('other', '2026-09-06')], ...over });

export const CASES = [
  ['one routine for the day', S({ week: { 3: ['a'] }, dayPlan: { [WED]: 'b' } }), WED, ['b']],
  ['two routines for the day, in their order', S({ week: { 3: ['a'] }, dayPlan: { [WED]: ['c', 'b'] } }), WED, ['c', 'b']],
  ['the next day keeps the weekday plan', S({ week: { 3: ['a'], 4: ['a', 'own'] }, dayPlan: { [WED]: ['c', 'b'] } }), THU, ['a', 'own']],
  ['a rest day', S({ week: { 3: ['a'] }, dayPlan: { [WED]: 'rest' } }), WED, []],
  ['a routine of the list that is gone', S({ week: { 3: ['a'] }, dayPlan: { [WED]: ['gone', 'b'] } }), WED, ['b']],
  ['a list with nothing left in it', S({ week: { 3: ['a'] }, dayPlan: { [WED]: ['gone', 'gone2'] } }), WED, ['a']],
  ['a routine in the archive, planned on another device', S({ routines: routines.map(r => (r.id === 'a' ? { ...r, archivedAt: 5 } : r)), week: { 3: ['a', 'own'] }, dayPlan: { [WED]: 'a' } }), WED, ['own']],
  ['a list with a routine in the archive', S({ routines: routines.map(r => (r.id === 'a' ? { ...r, archivedAt: 5 } : r)), dayPlan: { [WED]: ['a', 'b'] } }), WED, ['b']],
  ['coach week: a session in the archive is passed over', S({ routines: routines.map(r => (r.id === 'a' ? { ...r, archivedAt: 5 } : r)), queue: queue(), dayPlan: { [WED]: 'a' } }), WED, ['b']],
  ['an empty list', S({ week: { 3: ['a'] }, dayPlan: { [WED]: [] } }), WED, ['a']],
  ['a repeated id', S({ dayPlan: { [WED]: ['b', 'b', 'c'] } }), WED, ['b', 'c']],
  ['coach week: the next session, the weekday beside it', S({ queue: queue(), week: { 3: ['own', 'a'] } }), WED, ['a', 'own']],
  ['coach week: one pinned session keeps the weekday beside it', S({ queue: queue(), week: { 3: ['own'] }, dayPlan: { [WED]: 'b' } }), WED, ['b', 'own']],
  ['coach week: a list is the whole day', S({ queue: queue(), week: { 3: ['own'] }, dayPlan: { [WED]: ['b', 'c'] } }), WED, ['b', 'c']],
  ['coach week: a list of one is the whole day', S({ queue: queue(), week: { 3: ['own'] }, dayPlan: { [WED]: ['b'] } }), WED, ['b']],
  ['coach week: a session and an own routine', S({ queue: queue(), dayPlan: { [WED]: ['own', 'b'] } }), WED, ['own', 'b']],
  ['coach week: a session of the list already done', S({ queue: queue(), workouts: [done('b')], dayPlan: { [WED]: ['b', 'c'] } }), WED, ['c']],
  ['coach week: every session of the list done', S({ queue: queue(), workouts: [done('b'), done('c')], dayPlan: { [WED]: ['b', 'c'] } }), WED, ['a']],
  ['coach week: sessions pinned to another day are passed over', S({ queue: queue(), dayPlan: { [FRI]: ['a', 'b'] } }), WED, ['c']],
  ['coach week: everything pinned elsewhere leaves the own routines', S({ queue: queue(), week: { 3: ['a', 'own'] }, dayPlan: { [FRI]: ['a', 'b', 'c'] } }), WED, ['own']],
  ['skipped: the queue moves on', S({ queue: queue({ skipped: [{ id: 'a', at: SINCE + 1 }] }) }), WED, ['b']],
  ['skipped: a skip from the week before says nothing', S({ queue: queue({ skipped: [{ id: 'a', at: SINCE - 1 }] }) }), WED, ['a']],
  ['skipped: a pin on it reads as none', S({ queue: queue({ skipped: [{ id: 'a', at: SINCE + 1 }] }), dayPlan: { [WED]: 'a' } }), WED, ['b']],
  ['skipped: out of a list', S({ queue: queue({ skipped: [{ id: 'a', at: SINCE + 1 }] }), dayPlan: { [WED]: ['a', 'own'] } }), WED, ['own']],
  ['skipped: the last one leaves the weekday plan', S({ queue: queue({ skipped: [{ id: 'c', at: SINCE + 1 }] }), workouts: [done('a'), done('b')], week: { 3: ['a'] } }), WED, ['a']],
  ['skipped: a malformed list of skips', S({ queue: queue({ skipped: [null, 'a', { id: 'a' }, {}] }) }), WED, ['a']],
  ['a week that has not started', S({ queue: queue({ startsOn: '2026-09-14' }), dayPlan: { [WED]: ['a', 'own'] } }), WED, ['a', 'own']],
  ['nudge: a coach day after a trained one is no miss', S({ queue: queue(), workouts: [done('c', '2026-09-08')] }), WED, ['a'], null],
  ['nudge: a trained day is no miss', S({ dayPlan: { [WED]: ['a', 'b'] }, workouts: [done('a', WED)] }), WED, ['a', 'b'], null],
];
