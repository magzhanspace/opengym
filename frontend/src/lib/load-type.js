// How an exercise's weight is counted, for every exercise and every screen (P1.2).
//
//   total            the whole load, bar or frame included. Counted as typed.
//   per_side         the plates on one side. Volume counts both sides and the base once.
//   per_hand         what one hand holds. Volume counts both hands.
//   bodyweight_plus  on top of the body. Counted as it always was.
//   assisted         help from the machine: less is harder. Counted as it always was.
//   unknown          nobody has said. Counted as typed, never converted, never guessed at.
//
// There is one place for each fact, and the older ones stay where they were:
//   - a dumbbell or a kettlebell keeps S.dbLoad ('each' is per_hand, lib/dumbbells.js), and a
//     routine's slot its own cfg.dbLoad;
//   - an assistance machine and a bodyweight exercise are known from the catalogue, or from the
//     slot's own flag, and are not asked about;
//   - everything else is S.loadType[exId] = { mode, _ts }, stamped so a sync keeps the last choice;
//   - the empty bar, sled or frame is S.barWeights, which the plate line already counts from.
// S.loadKind is something else: how the plates are drawn, not what the number means.
//
// A choice is for what is logged from then on. A session stamps it on the entry's target
// (dumbbells.js withMeaning), and a set logged before is read the way it was logged.
import { t } from './i18n-core.js'
import { exerciseOf, isAssisted, isBodyweightEq, isCardio } from './exercises.js'
import { usesBar } from './bar.js'
import { hasCompletedWork } from './workout-model.js'
import { dbLoadFor, entryDbLoad, isBellEx, loadBaseOf, ownLoadType, storedLoadType, withDbLoad, withMeaning } from './dumbbells.js'

export const LOAD_TYPES = ['total', 'per_side', 'per_hand', 'bodyweight_plus', 'assisted']
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const BELL = { each: 'per_hand', total: 'total' }
const cfgOf = v => (typeof v === 'string' ? { id: v } : v || {})
const onBody = cfg => (cfg.bodyweight != null ? !!cfg.bodyweight : isBodyweightEq(cfg.id))

/**
 * The types that can be true of an exercise (an id, or a slot's config with its id). One the
 * catalogue settles has only that one: calling an assistance machine's help a load would turn its
 * records round, and the "Bodyweight" switch of the slot is what says the other thing.
 */
export function loadTypesFor(cfgOrId) {
  const cfg = cfgOf(cfgOrId)
  if (!exerciseOf(cfg.id) || isCardio(cfg.id)) return []
  if (isAssisted(cfg)) return ['assisted']
  if (onBody(cfg)) return ['bodyweight_plus']
  return isBellEx(cfg.id) ? ['total', 'per_hand'] : ['total', 'per_side', 'per_hand', 'bodyweight_plus']
}

/**
 * How the weight of an exercise is counted now: { mode, base, source }. `base` is the empty bar or
 * frame in the profile's unit, null when unknown or beside the point; `source` who says so: 'own',
 * 'dumbbell', 'catalogue' or 'unknown'. `cfgOrId` is an id, a slot, or a session's stamped target.
 */
export function loadTypeOf(S, cfgOrId) {
  const cfg = cfgOf(cfgOrId)
  if (!cfg.id || !exerciseOf(cfg.id)) return { mode: 'unknown', base: null, source: 'unknown' }
  if (isAssisted(cfg)) return { mode: 'assisted', base: null, source: 'catalogue' }
  if (onBody(cfg)) return { mode: 'bodyweight_plus', base: null, source: 'catalogue' }
  if (isBellEx(cfg.id)) {
    const mode = BELL[dbLoadFor(S, cfg)]
    return mode ? { mode, base: null, source: 'dumbbell' } : { mode: 'unknown', base: null, source: 'unknown' }
  }
  const stamped = LOAD_TYPES.includes(cfg.loadType) ? cfg.loadType : null
  const mode = stamped || ownLoadType(S, cfg)
  const base = mode === 'bodyweight_plus' ? null : stamped ? cfg.loadBase ?? null : loadBaseOf(S, cfg.id)
  return mode ? { mode, base, source: 'own' } : { mode: 'unknown', base, source: 'unknown' }
}
/** The same for a logged entry: what it was logged as, whatever the exercise says today. */
export function entryLoadType(entry) {
  const { loadType, loadBase, dbLoad } = entry?.target || {}
  // Its stamp says it even when the exercise is not in the library any more.
  if (!exerciseOf(entry?.id) && (LOAD_TYPES.includes(loadType) || BELL[dbLoad])) return { mode: LOAD_TYPES.includes(loadType) ? loadType : BELL[dbLoad], base: loadBase ?? null, source: 'own' }
  return { ...loadTypeOf(null, { ...(entry?.target || {}), id: entry?.id }), base: loadBase ?? null }
}
/** What an answer of the MCP server says of a weight: { load_type, base_weight? }. */
export const loadTypeFields = ({ mode, base }) => ({ load_type: mode, ...(base != null ? { base_weight: base } : {}) })

/**
 * The exercise's type set in a state draft; null forgets the choice. No saved workout changes. In
 * the workout in progress it holds for what was not said yet: an entry nothing was ticked in, or
 * one whose weights had no meaning so far. Returns false for a type the exercise cannot have.
 */
export function setLoadType(s, cfgOrId, mode, now = Date.now()) {
  const exId = cfgOf(cfgOrId).id
  const types = [...new Set([...loadTypesFor(cfgOrId), ...slotTypes(s, exId)])]
  if (mode != null && !types.includes(mode)) return false
  if (types.length === 1) return true   // the catalogue's own answer, nothing to keep
  if (isBellEx(exId)) { s.dbLoad = withDbLoad(s.dbLoad, exId, mode === 'per_hand' ? 'each' : mode, now); return true }
  if (mode == null && !storedLoadType(s, exId)) return true
  // Always later than the choice it replaces, whatever this device's clock says (sync-stamps.js).
  const _ts = Math.max(now, (Number(s.loadType?.[exId]?._ts) || 0) + 1)
  s.loadType = { ...(isMap(s.loadType) ? s.loadType : {}), [exId]: { mode: mode ?? null, _ts } }
  if (s.active && s.active.editingWorkoutId == null) {
    for (const e of s.active.entries || []) {
      if (e?.id !== exId || ((e.target?.loadType || entryDbLoad(e) !== 'as') && (e.sets || []).some(hasCompletedWork))) continue
      e.target = withMeaning(s, e.target, exId)
    }
  }
  return true
}
// A bodyweight exercise a routine loads as an ordinary one ("Bodyweight" off) can be asked about.
const slotTypes = (S, exId) => [...(S?.routines || []).flatMap(r => r?.ex || []), ...(S?.active?.entries || []).map(e => ({ ...(e?.target || {}), id: e?.id }))]
  .filter(c => c?.id === exId && c.bodyweight === false).slice(0, 1).flatMap(loadTypesFor)

/** The empty bar or frame was set: a workout in progress that logs per side counts with it from now on. */
export function restampBase(s, exId) {
  if (!s.active || s.active.editingWorkoutId != null) return
  const base = loadBaseOf(s, exId)
  for (const e of s.active.entries || []) {
    if (e?.id !== exId || e.target?.loadType !== 'per_side') continue
    const { loadBase: _b, ...target } = e.target
    e.target = { ...target, ...(base != null ? { loadBase: base } : {}), loadUnit: s.unit === 'lb' ? 'lb' : 'kg' }
  }
}

/** Whether the exercise can have an empty weight of its own: a bar, or anything plates go on. */
export const canHaveBase = exId => usesBar(exId) || loadTypesFor(exId).includes('per_side')

/** The few words beside a weight: what it means, or '' for a total and for one nobody has said. */
export function loadTypeWord(mode) {
  return mode === 'per_side' ? t('per side') : mode === 'per_hand' ? t('in each hand')
    : mode === 'bodyweight_plus' ? t('+ body weight') : mode === 'assisted' ? t('assistance') : ''
}
/** The heading of a narrow weight column ("Per side (kg)"), or null where the plain one says it all. */
export function loadColumn(mode, unit, bells = false) {
  return mode === 'per_side' ? t('Per side ({0})', unit) : mode === 'per_hand' ? t('Each ({0})', unit)
    : mode === 'bodyweight_plus' ? t('Added ({0})', unit) : mode === 'assisted' ? t('Assistance ({0})', unit)
      : mode === 'total' && bells ? t('Both ({0})', unit) : null
}
/** The heading of a weight field: "Weight (kg)", with what it means behind it when that is known. */
export const weightHeading = (label, mode) => (loadTypeWord(mode) ? label + ' · ' + loadTypeWord(mode) : label)
