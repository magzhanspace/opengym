// Settings → API tokens (docs/API_TOKENS.md): the profile's side of /api/tokens, plus the pure
// helpers the page renders with. The categories mirror api/tokens.js TOKEN_CATEGORIES.
import { api, appBase, remoteAuth } from './api.js'
import { t } from './i18n.js'
import { fmtDate } from './format.js'
import { categoryLabel } from './scope-labels.js'

export const TOKEN_CATEGORIES = [
  { id: 'workouts', max: 'apply' }, { id: 'plans', max: 'apply' }, { id: 'bodyweight', max: 'apply' },
  { id: 'measurements', max: 'apply' }, { id: 'notes', max: 'apply' }, { id: 'session', max: 'apply' },
  { id: 'setup', max: 'apply', levels: ['off', 'apply'] }, { id: 'delete', max: 'apply', levels: ['off', 'apply'] },
]
const SEEING = TOKEN_CATEGORIES.filter(c => c.id !== 'delete' && c.id !== 'setup')
/** The levels a category offers. */
export const levelsOf = c => c.levels || (c.max === 'apply' ? ['off', 'view', 'apply'] : ['off', 'view'])
/** The rows to offer: what this server knows (`known`, its own list) and no higher than it goes, so
 *  an older one is never asked for a right it would drop without a word. */
export const categoriesFor = known => (Array.isArray(known)
  ? TOKEN_CATEGORIES.flatMap(c => { const k = known.find(x => x?.id === c.id); return !k ? [] : k.max === 'view' ? [{ ...c, max: 'view' }] : [c] })
  : TOKEN_CATEGORIES)
/** Whether this server can change the rights of a token that exists. */
export const canEditScopes = known => Array.isArray(known) && known.some(k => k?.id === 'delete')
/** Deleting, or exercise settings and gyms, alone show nothing, so they do not count as something to see. */
export const grantsNothing = scopes => SEEING.every(c => (scopes?.[c.id] || 'off') === 'off')
export const TOKEN_DAYS = [7, 30, 90, 365, 0]

export const tokensOn = (config, user, demo) => !!config?.api_tokens && !!user && !demo
export const listTokens = () => api('/api/tokens')
export const createToken = ({ name, scopes, days }) => api('/api/tokens', { method: 'POST', body: JSON.stringify({ name, scopes, days }) })
/** New rights for a token or a connection that exists; it keeps its value. */
export const setTokenScopes = (id, scopes) => api('/api/tokens/scopes', { method: 'POST', body: JSON.stringify({ id, scopes }) })
export const revokeToken = id => api('/api/tokens/revoke', { method: 'POST', body: JSON.stringify(id ? { id } : {}) })

/** Where the MCP endpoint is: the server's address plus /mcp (a paired phone's server, else the
 *  address this page is served at). */
export function mcpAddress(remote = remoteAuth(), loc = typeof location !== 'undefined' ? location : null) {
  const base = remote?.base || ((loc?.origin || '') + appBase(loc))
  return String(base).replace(/\/+$/, '') + '/mcp'
}

const DELETABLE = ['workouts', 'plans', 'bodyweight', 'measurements']
/** "Sees: Workouts, Plans & routines. May change: Plans & routines" for a token's scopes. */
export function tokenLine(scopes) {
  const at = lv => SEEING.filter(c => (lv === 'view' ? ['view', 'apply'].includes(scopes?.[c.id]) : scopes?.[c.id] === lv)).map(c => categoryLabel(c.id)).join(', ')
  const parts = []
  const sees = at('view'), changes = [at('apply'), sees && scopes?.setup === 'apply' ? categoryLabel('setup') : ''].filter(Boolean).join(', ')
  if (sees) parts.push(t('Sees: {0}', sees))
  if (changes) parts.push(t('May change: {0}', changes))
  // A token from before this right says nothing of it and deletes as it always could.
  if (DELETABLE.some(id => scopes?.[id] === 'apply') && (scopes.delete === 'apply' || !('delete' in scopes))) parts.push(t('May delete entries'))
  return parts.join('. ') || t('Sees nothing right now')
}

/** When a token stops working, in words. */
export const endsLabel = (exp, now = Date.now()) => {
  if (!exp) return t('When you revoke it')
  const d = new Date(exp)
  const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  return fmtDate(iso, false, d.getFullYear() !== new Date(now).getFullYear())
}

/** The address a calendar app opens straight away: the same feed as webcal://. */
export const webcalUrl = url => String(url || '').replace(/^https?:\/\//, 'webcal://')
