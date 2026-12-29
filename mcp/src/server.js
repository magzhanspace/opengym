/* The tools as one MCP server, for either transport: stdio (index.js) and Streamable HTTP
   (http.js). Every tool is listed whatever the token's `scopes` are; a call the token does not
   cover answers ESCOPE with what is missing and where the person allows it (access.js). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TOOLS } from './tools.js'
import { EXERCISE_READ_TOOLS } from './exercise-read.js'
import { WRITE_TOOLS } from './write-tools.js'
import { ROUTINE_TOOLS } from './routine-tools.js'
import { WORKOUT_TOOLS } from './workout-tools.js'
import { SESSION_TOOLS } from './session-tools.js'
import { PLAN_TOOLS } from './plan-tools.js'
import { TEMPLATE_TOOLS } from './template-tools.js'
import { CHANGE_TOOLS } from './change-tools.js'
import { EXERCISE_TOOLS } from './exercise-tools.js'
import { BODY_TOOLS } from './body-tools.js'
import { CUSTOM_EXERCISE_TOOLS } from './custom-exercise-tools.js'
import { GYM_TOOLS } from './gym-tools.js'
import { WELLBEING_TOOLS } from './wellbeing-tools.js'
import { BATCH_TOOLS } from './batch-tools.js'
import { TOOL_NEEDS, toolAllowed, missingOf, scopeError, scopeAnswer, instructionsFor } from './access.js'

export { TOOL_NEEDS, toolAllowed }
export const VERSION = '0.3.0'
export const ALL_TOOLS = [...TOOLS, ...EXERCISE_READ_TOOLS, ...WRITE_TOOLS, ...WORKOUT_TOOLS, ...SESSION_TOOLS, ...PLAN_TOOLS, ...ROUTINE_TOOLS, ...TEMPLATE_TOOLS, ...CHANGE_TOOLS, ...EXERCISE_TOOLS, ...BODY_TOOLS, ...CUSTOM_EXERCISE_TOOLS, ...GYM_TOOLS, ...WELLBEING_TOOLS, ...BATCH_TOOLS]

const READ_ONLY = new Set([...TOOLS.map(t => t.name), ...EXERCISE_READ_TOOLS.map(t => t.name), 'list_changes', 'get_active_session', 'get_measurements', 'list_gyms', 'find_substitutes', 'list_wellbeing_notes'])
const DESTRUCTIVE = new Set(['delete_routine', 'delete_workout', 'finish_session', 'discard_session', 'undo_last_change', 'delete_bodyweight', 'delete_measurements', 'batch'])
const IDEMPOTENT = new Set(['log_workout', 'set_day_plan', 'pin_session', 'skip_session', 'update_week_plan', 'archive_routine', 'reorder_routines', 'set_exercise_settings', 'log_bodyweight', 'log_measurements', 'update_exercise', 'update_gym', 'set_active_gym', 'update_wellbeing_note'])
const annotationsOf = name => READ_ONLY.has(name)
  ? { readOnlyHint: true, openWorldHint: false }
  : { readOnlyHint: false, destructiveHint: DESTRUCTIVE.has(name), idempotentHint: IDEMPOTENT.has(name), openWorldHint: false }

/** A McpServer with every tool. `scopes`: what the token holds, null for a full sign-in or the data
 *  folder. `rights()` answers what it holds at this call, where one server outlives a change of them
 *  (stdio); without it `scopes` hold. `around(fn)` runs each call (the HTTP server puts the request's profile around it). */
export function buildServer({ scopes = null, rights = () => scopes, around = fn => fn() } = {}) {
  // `name` is the id clients key tools by (mcp__opengym__…); `title` is what a client shows.
  const server = new McpServer({ name: 'opengym', title: 'openGym', version: VERSION, websiteUrl: 'https://opengym.ch' }, { instructions: instructionsFor(scopes) })
  for (const t of ALL_TOOLS) {
    server.tool(t.name, t.description, t.schema, annotationsOf(t.name), async params => {
      try {
        const held = await rights()
        if (held && !toolAllowed(t.name, held)) throw scopeError(missingOf(TOOL_NEEDS[t.name], held))
        const result = await around(() => t.handler(params || {}))
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
      } catch (err) {
        if (err.code === 'ESCOPE') return { isError: true, content: [{ type: 'text', text: JSON.stringify(scopeAnswer(err), null, 2) }] }
        return { isError: true, content: [{ type: 'text', text: `${err.code || 'ERROR'}: ${err.message}` }] }
      }
    })
  }
  return server
}
