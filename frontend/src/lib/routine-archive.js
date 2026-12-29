// Archived routines: `archivedAt` (a time) on the routine, written only while it is in the archive.
// Such a routine keeps everything it has, and its workouts still find it, but no list, picker or
// suggestion offers it. Putting one there and taking it back out: archiveRoutine and
// unarchiveRoutine (lib/routines.js). An older app keeps the key as it keeps any it does not know.

export const isArchived = r => Number(r?.archivedAt) > 0

/** The routines a list or picker offers, in Plan's order. */
export const activeRoutines = S => (Array.isArray(S?.routines) ? S.routines : []).filter(r => r && !isArchived(r))

/** Everything that says when a routine is trained, by the keys the sync stamps (sync-merge.js `edited`): { key: json }. */
export function planByKey(S) {
  const out = {}
  for (const f of ['week', 'dayPlan']) for (const [k, v] of Object.entries(S?.[f] || {})) out[`${f}.${k}`] = JSON.stringify(v)
  for (const f of ['queue', 'rotation', 'scheduleMode', 'programme']) if (S?.[f] != null) out[f] = JSON.stringify(S[f])
  return out
}
/** The keys that differ between two of those. */
export const movedKeys = (was, is) => [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(k => was[k] !== is[k])
