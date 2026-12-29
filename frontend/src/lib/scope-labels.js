// The words for each token category and level (Settings → API tokens, the MCP consent screen).
// Keys are English source strings, like every t().
import { t } from './i18n.js'

export const categoryLabel = id => ({
  metrics: t('Key numbers'), workouts: t('Workouts'), plans: t('Plans & routines'), bodyweight: t('Body weight'),
  measurements: t('Body measurements'), photos: t('Progress photos'), notes: t('Notes'), nutrition: t('Nutrition'),
  session: t('Workout in progress'), setup: t('Exercise settings & gyms'), delete: t('Delete entries'),
}[id] || id)
// Deleting, and exercise settings and gyms, are on or off: there is nothing to see or suggest.
export const levelLabel = (lv, id) => ((id === 'delete' || id === 'setup') && lv === 'apply' ? t('Allowed') : { off: t('Off'), view: t('See'), suggest: t('Suggest'), apply: t('Change directly') }[lv] || lv)
