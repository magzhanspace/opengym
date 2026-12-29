// The kinds of exercise that do not grow on their own. A yoga pose, a stretch or a mobility drill
// is done for its own sake: one rep more or five seconds more every time is not what it is for.
// So with no rule of its own such an exercise stays at the plan's numbers, whatever its routine or
// the profile progresses by (progression.js policyFor, history.js seedBands).
import { exerciseOf } from './exercises.js'

export const STILL_CATEGORIES = ['yoga', 'stretching', 'mobility']

export const staysPut = idOrEx => STILL_CATEGORIES.includes(exerciseOf(idOrEx)?.cat)
