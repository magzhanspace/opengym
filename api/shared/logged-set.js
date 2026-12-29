/* How a logged set reads, and the best load of an exercise in a workout: the one reading of the app
 * (frontend/src/lib/workout-model.js and history.js bestWeightForEntry) and of the server, which works
 * the working weights out again when it undoes a change (kept-weights.js). It lives in api/shared
 * because that is the folder every build shares with the frontend. Pure, no node or DOM imports. */

// 'distance' (Reddit, #1011/#1012): carries and sleds, a load over `m` metres per set.
const MODES = ['reps', 'time', 'cardio', 'distance'];
export const objectOf = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

function normalizedPhase(value, fallback = 'work') {
  const token = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (token === 'warmup' || token === 'warm-up' || token === 'warm_up') return 'warmup';
  if (token === 'work') return 'work';
  return fallback === 'warmup' ? 'warmup' : 'work';
}

/** Resolve a row's phase. An explicit phase wins over the legacy warmup boolean. */
export function phaseForSet(set, fallback = 'work') {
  const source = objectOf(set);
  if (source.phase != null && source.phase !== '') return normalizedPhase(source.phase, fallback);
  return source.warmup === true ? 'warmup' : normalizedPhase(undefined, fallback);
}

export function isWarmupRow(set) {
  return phaseForSet(set) === 'warmup';
}

export function isSideSet(set) {
  const s = objectOf(set);
  return !!(s.sides && typeof s.sides === 'object' && s.sides.L && s.sides.R);
}

/** Includes a completed limb even when its partner is still unchecked. */
export const hasCompletedWork = set => isSideSet(set)
  ? set.sides.L.done === true || set.sides.R.done === true
  : set?.done === true;

export function normalizeMode(value, fallback = 'reps') {
  const token = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (MODES.includes(token)) return token;
  return MODES.includes(fallback) ? fallback : 'reps';
}

function modeFromUnit(value) {
  const token = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['rep', 'reps', 'repetition', 'repetitions'].includes(token)) return 'reps';
  if (['sec', 'secs', 'second', 'seconds'].includes(token)) return 'time';
  if (['min', 'mins', 'minute', 'minutes'].includes(token)) return 'cardio';
  return null;
}

function explicitMode(source) {
  const value = objectOf(source).mode;
  const token = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return MODES.includes(token) ? token : modeFromUnit(objectOf(source).unit);
}

export function inferredMode(source) {
  const value = objectOf(source);
  const explicit = explicitMode(value);
  if (explicit) return explicit;
  if (String(value.mode || '').trim().toLowerCase() === 'amrap') return 'reps';
  if (value.min != null || value.speed != null) return 'cardio';
  if (value.sec != null || value.seconds != null || value.durationSec != null) return 'time';
  if (value.m != null && value.r == null) return 'distance';
  if (value.r != null || value.reps != null || value.actualReps != null) return 'reps';
  return null;
}

/** Resolve one row's mode: explicit row, parent target, then legacy result fields. */
export function modeForSet(set, target = {}) {
  return explicitMode(set) || inferredMode(target) || inferredMode(set) || 'reps';
}

/**
 * The best load of the completed work rows of one entry, 0 for none. "less": an assistance machine,
 * where the smallest load is the best set (issue #232). Always a plain number.
 */
export function bestLoadOf(entry, less = false) {
  const source = objectOf(entry);
  const target = objectOf(source.target || source);
  const rows = Array.isArray(source.sets) ? source.sets : [];
  const workRows = rows.filter(set => phaseForSet(set) === 'work');
  const done = workRows.filter(hasCompletedWork);
  // Reps rows are the authoritative load metric for a mixed entry. Otherwise use every
  // completed work row (timed holds can carry an added load too).
  const repsRows = done.filter(set => modeForSet(set, target) === 'reps');
  let best = null;
  for (const set of repsRows.length ? repsRows : done) {
    for (const x of isSideSet(set) ? [set.sides.L, set.sides.R].filter(side => side?.done === true) : [set]) {
      const weight = Number(x?.w);
      if (!Number.isFinite(weight)) continue;
      // A 0 on an assistance machine is a row with no load entered, not a set done with no help
      // at all: folding it in as "the least assistance ever" would invent a record nobody did
      // and then ask for negative help next time. Anyone truly needing none has left the machine
      // behind and should log the unassisted exercise instead.
      if (less && !(weight > 0)) continue;
      best = best === null ? weight : less ? Math.min(best, weight) : Math.max(best, weight);
    }
  }
  // A real completed row, including an explicit zero for an unloaded bodyweight set, always
  // wins. A manual topW is only useful for old records whose rows did not carry a usable load.
  if (best !== null) return best;
  // topW predates phase-tagged warm-ups. It remains a fallback for legacy all-work records,
  // but cannot override resolved work rows once any warm-up marker exists.
  const top = Number(source.topW);
  const legacy = modeForSet({}, target) === 'reps' && !workRows.some(set => modeForSet(set, target) !== 'reps') && !rows.some(isWarmupRow);
  return legacy && top > 0 ? top : 0;
}
