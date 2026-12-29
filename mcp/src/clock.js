/* Whose clock: the user's, by the time zone in their profile, and not this server's. The container
   runs in UTC, where an evening in Almaty is another day than the user's and "at seven" another hour. */
import { profileToday } from '../../frontend/src/lib/day-plan.js'
import { wallOf, zoneOf } from '../../frontend/src/lib/wall-clock.js'

/** The user's own date, { today, tz, zone, note }. `zone` is null and `note` holds a warning for the
    answer when the profile has no time zone: then `tz` and the date are only this server's. */
export function userToday(S, now = Date.now()) {
  const { today, tz, from } = profileToday(S, { now })
  if (from !== 'machine') return { today, tz, zone: tz, note: {} }
  return { today, tz, zone: null, note: { date_warning: `The profile holds no time zone, so dates and clock times are taken by the server's clock (${tz}), where today is ${today}. For the user it may be another day and hour: say what was taken and check it with them.` } }
}

/** A moment as the wall clock in `tz`: 'HH:MM'. */
export const hhmm = (ms, tz) => wallOf(ms, zoneOf(tz)).t
