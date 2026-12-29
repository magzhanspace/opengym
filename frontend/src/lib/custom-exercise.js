// Your own exercise, saved: what the form asks for, what it refuses and what it stores. The form
// (sheets.jsx CustomExForm) and the MCP server's create_exercise and update_exercise both save here.
import { allExercises, BODYPARTS, CATEGORIES, EXIDX } from './exercises.js'
import { exerciseCandidates } from './import-csv.js'
import { exerciseAliases, normalizeAliases } from './exercise-aliases.js'
import { ALL_EQUIPMENT, cleanKit, kitOf } from './equipment.js'
import { cleanUrl, normalizeMediaRef } from './media-refs.js'
import { MUSCLES, MUSCLE_MODEL, MUSCLE_NAME, canonicalMuscle, hasExplicitMuscleMetadata, inMuscleOrder, muscleGroupsOf } from './muscles.js'
import { uid } from './format.js'

export const CUSTOM_DESC_MAX = 1000
/** How sets of an own exercise are logged when nothing says otherwise. Cardio is its body part. */
export const CUSTOM_MODES = ['reps', 'time', 'distance']
const CARDIO = 'cardiovascular system'
const list = v => (Array.isArray(v) ? v : [])
const nameKey = v => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim()

/** The mode an own exercise starts with: the catalogue's own marks (`hd` held, `ds` in metres). */
export const customMode = c => (c?.bp === 'cardio' ? 'cardio' : c?.hd ? 'time' : c?.ds ? 'distance' : 'reps')

/** What the form shows for `existing` (or for a new one), and so what a patch starts from. */
export function customExerciseForm(existing) {
  // Saved before the 1.4.5 split (#638, no `mv: 2`): "Lats & upper back" was one muscle, so it
  // opens as both. A plain "Shoulders" stays as it is, a chip of its own until it is swapped for a head.
  const legacy = !!existing && existing.mv !== MUSCLE_MODEL
  const split = xs => (legacy ? [...new Set(xs.flatMap(m => (m === 'upper-back' ? ['lats', 'upper-back'] : [m])))] : xs)
  const stored = list(existing?.primaries).length > 0
  const norm = !stored && hasExplicitMuscleMetadata(existing || {}) ? muscleGroupsOf(existing || {}) : []
  return {
    name: existing?.n || '',
    aliases: normalizeAliases(existing?.aliases),
    bp: existing?.bp || '',
    eq: existing?.eq || '',
    kit: kitOf(existing),
    desc: existing?.desc || '',
    url: typeof existing?.url === 'string' ? existing.url : '',
    primaries: stored ? split([...existing.primaries]) : existing?.bp === 'cardio' ? [CARDIO] : norm.slice(0, 1),
    secondaries: stored ? split([...list(existing.secondaries)]) : norm.slice(1),
  }
}

/** The exercises a name is already taken by. `wide`: also those it means by another spelling or name. */
export function sameNamed(S, name, { id = null, wide = false } = {}) {
  const key = nameKey(name)
  if (!key) return []
  const all = allExercises(S).filter(e => e?.id !== id)
  const hits = all.filter(e => nameKey(e.n) === key)
  if (wide) {
    hits.push(...list(S?.customEx).filter(c => c && c.id !== id && exerciseAliases(c, S?.exAliases).some(a => nameKey(a) === key)))
    const c = exerciseCandidates(name)
    if (c.kind === 'alias' || c.kind === 'exact') hits.push(...[c.id, ...c.candidates].filter(x => x && x !== id).map(x => EXIDX[x]).filter(Boolean))
  }
  return [...new Map(hits.map(e => [e.id, e])).values()]
}

/**
 * What keeps `input` from being saved, in the order the form says it: [{ code, field, problem,
 * candidates? }]. `fields`: the ones the caller set, when it changes only some of them; what was
 * stored before is then not questioned.
 */
export function checkCustomExercise(S, input, { id = null, fields = null, allowDuplicate = false, wide = false } = {}) {
  const existing = id ? list(S?.customEx).find(c => c?.id === id) : null
  const set = k => !fields || fields.includes(k)
  const problems = []
  const bad = (code, field, problem, extra) => problems.push({ code, field, problem, ...extra })
  const name = String(input.name || '').trim()
  if (!name) bad('name', 'name', 'an exercise needs a name')
  if (set('bp') && !input.bp) bad('body_part', 'body_part', 'needed: where it belongs', { allowed: BODYPARTS })
  else if (set('bp') && !BODYPARTS.includes(input.bp) && input.bp !== existing?.bp) bad('body_part', 'body_part', `no body part ${JSON.stringify(input.bp)}`, { allowed: BODYPARTS })
  if (set('eq') && !input.eq) bad('equipment', 'equipment', 'needed: "body weight" when it takes none', { allowed: ALL_EQUIPMENT })
  // An imported exercise can carry equipment the list does not have; it keeps it.
  else if (set('eq') && !ALL_EQUIPMENT.includes(input.eq) && input.eq !== existing?.eq) bad('equipment', 'equipment', `no equipment ${JSON.stringify(input.eq)}`, { allowed: ALL_EQUIPMENT })
  // An exercise kept under its own name is not a duplicate, even when the catalogue has one
  // spelled the same (an imported "trap bar deadlift"): only a new or changed name is checked.
  const renamed = !existing || nameKey(name) !== nameKey(existing.n)
  const dups = name && renamed && !allowDuplicate ? sameNamed(S, name, { id, wide }) : []
  if (dups.length) bad('duplicate', 'name', `${JSON.stringify(dups[0].n)} already exists`, { candidates: dups.slice(0, 5).map(e => ({ id: e.id, name: e.n, equipment: e.eq || null, body_part: e.bp || null, ...(list(S?.customEx).some(c => c?.id === e.id) ? { own: true } : {}) })) })
  if (set('url') && String(input.url || '').trim() && !cleanUrl(input.url)) bad('link', 'link', 'that is not a web address')
  for (const [k, field] of [['primaries', 'primary_muscles'], ['secondaries', 'secondary_muscles']]) {
    if (!set(k)) continue
    const unknown = list(input[k]).filter(m => !canonicalMuscle(m) && !list(existing?.[k]).includes(m))
    if (unknown.length) bad('muscle', field, `no muscle ${unknown.map(m => JSON.stringify(m)).join(', ')}`, { allowed: MUSCLES.map(m => MUSCLE_NAME[m]) })
  }
  if (input.mode != null && (input.bp === 'cardio' ? input.mode !== 'cardio' : !CUSTOM_MODES.includes(input.mode))) {
    bad('mode', 'mode', input.bp === 'cardio' ? 'a cardio exercise is logged by time and speed: leave mode out' : `one of ${CUSTOM_MODES.join(', ')}; for time and speed set body_part to "cardio"`)
  }
  if (input.category && !CATEGORIES.includes(input.category)) bad('category', 'category', `no kind ${JSON.stringify(input.category)}`, { allowed: CATEGORIES })
  return problems
}

/**
 * Saves the form into S.customEx (S mutated): a new exercise, or `id` changed.
 * `input`: the form (customExerciseForm), plus `taps` (primaries in the order they were picked),
 * `media` (a MediaRef; null takes it off, undefined leaves it), `mode` and `category` (undefined
 * leaves them, null clears). Options as checkCustomExercise. Returns { exercise, created } or { problems }.
 */
export function saveCustomExercise(S, input, opts = {}) {
  const { id = null, fields = null } = opts
  const existing = id ? list(S?.customEx).find(c => c?.id === id) : null
  if (id && !existing) return { problems: [{ code: 'not_found', field: 'exercise', problem: 'this exercise is gone' }] }
  const problems = checkCustomExercise(S, input, opts)
  if (problems.length) return { problems }
  const set = k => !fields || fields.includes(k)
  const c = existing || { id: 'c' + uid() }
  c.n = String(input.name).trim()
  const wasCardio = c.bp === 'cardio'
  if (set('bp')) c.bp = input.bp
  if (set('desc')) c.desc = String(input.desc || '').trim().slice(0, CUSTOM_DESC_MAX)
  if (['bp', 'primaries', 'secondaries'].some(set)) setMuscles(c, input, wasCardio)
  if (set('eq')) c.eq = input.eq
  if (!existing) c.custom = true
  if (set('aliases')) c.aliases = normalizeAliases(input.aliases)
  const kit = cleanKit(input.kit)
  if (kit.length) c.kit = kit; else delete c.kit
  if (input.media !== undefined) { const ref = normalizeMediaRef(input.media); if (ref) c.media = ref; else delete c.media }
  // An empty field removes the link.
  if (set('url')) { const link = cleanUrl(input.url || ''); if (link) c.url = link; else delete c.url }
  if (input.mode !== undefined || c.bp === 'cardio') {
    if (c.bp !== 'cardio' && input.mode === 'time') c.hd = 1; else delete c.hd
    if (c.bp !== 'cardio' && input.mode === 'distance') c.ds = 1; else delete c.ds
  }
  if (input.category !== undefined) { if (input.category) c.cat = input.category; else delete c.cat }
  if (!existing) (S.customEx = list(S.customEx)).push(c)
  return { exercise: c, created: !existing }
}

function setMuscles(c, input, wasCardio) {
  const cardio = c.bp === 'cardio'
  // What stood for a cardio exercise is no muscle of the lift it has just become.
  const clean = xs => [...new Set(list(xs).map(m => canonicalMuscle(m) || m))].filter(m => m !== CARDIO || !wasCardio)
  const picked = clean(input.primaries), taps = clean(input.taps)
  // Stored in the map's order, not the order the chips were tapped in — the tags on the exercise
  // used to shuffle with every edit.
  const prim = cardio ? [CARDIO] : inMuscleOrder(picked)
  const sm = inMuscleOrder(clean(input.secondaries).filter(m => !prim.includes(m)))
  // The one-word target (the library row, the picker, the Muscles view) is not the sorted list's
  // head — a hip thrust with Traps as an extra primary is not a Traps exercise. It is the primary
  // tapped first, and an edit keeps the exercise's target as long as that muscle is still a primary.
  // Once that muscle is gone the next answer is the first one tapped here that survived — a tap that
  // only turned a chip off says nothing and is skipped with it. The sorted list is the last resort,
  // for the user who drops the target and adds nothing in its place.
  const had = canonicalMuscle(c.tg) || c.tg
  c.tg = prim.includes(had) ? had : (taps.find(m => prim.includes(m)) || prim[0] || '')
  c.sm = sm
  c.muscleGroups = [...prim, ...sm]
  c.primaries = prim
  c.secondaries = sm
  c.mv = MUSCLE_MODEL
}
