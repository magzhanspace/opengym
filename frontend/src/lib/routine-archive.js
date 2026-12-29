// Archived routines: `archivedAt` (a time) on the routine, written only while it is in the archive.
// Such a routine keeps everything it has, and its workouts still find it, but no list, picker or
// suggestion offers it. Putting one there and taking it back out: archiveRoutine and
// unarchiveRoutine (lib/routines.js). An older app keeps the key as it keeps any it does not know.

export const isArchived = r => Number(r?.archivedAt) > 0

/** The routines a list or picker offers, in Plan's order. */
export const activeRoutines = S => (Array.isArray(S?.routines) ? S.routines : []).filter(r => r && !isArchived(r))
