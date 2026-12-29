import { EXDB, EXALIAS, REDRAWN } from './exercises-data.js'
import MUSCLE_MAP from './exercise-muscle-map.json' with { type: 'json' }
import V13_IDS from './catalogue-v13-ids.json' with { type: 'json' }
import { t, getVersion, exerciseNameSearchText, bindOwnExercise } from './i18n-core.js'
import { exerciseAliases, aliasSourceOf } from './exercise-aliases.js'
import { stemRu, russianWords, FILLER, PHRASES, APART } from './search-words-ru.js'

export { EXDB }

// EXDB carries each exercise as the catalogue describes it in words (target, secondary muscles).
// Where someone has drawn the muscles more precisely (catalogue "muscleMap": the compound lifts,
// machines and Olympic lifts, ExRx-informed and owner-approved), that layer is applied here, so
// the pickers and every muscle map see the corrected model while EXDB stays the plain list.
const catalogueExercise = ex => {
  const metadata = MUSCLE_MAP[ex?.id]
  if (!metadata) return ex
  const out = { ...ex, ...metadata }
  if (Array.isArray(out.primaries)) out.primaries = [...out.primaries]
  if (Array.isArray(out.secondaries)) out.secondaries = [...out.secondaries]
  return out
}

export const CATALOGUE = EXDB.map(catalogueExercise)

// The generated dataset already supplies secondary muscles for most exercises. Keep the
// handful of conservative catalogue additions that are useful to the muscle map here so a
// dataset refresh does not erase them. Values follow the dataset's existing alias vocabulary.
const SECONDARY_ADDITIONS = {
  '0027': ['rear deltoids'], // barbell bent over row
  '0293': ['rear deltoids'], // dumbbell bent over row
  '0499': ['rear deltoids'], // inverted row
  '0861': ['rear deltoids'], // cable seated row
  '4133': ['lower back'], // kettlebell suitcase deadlift (#693)
  '10189': ['lower back'], // weighted plate deadlift rear lunge with overhead press (#693)
}

// Secondary muscles for an exercise, with the small conservative additions applied as an
// overlay. The raw dataset is never mutated - consumers that want the pristine catalogue
// (export, print, import) keep reading EXDB untouched, while the muscle map sees the
// enriched list. Values follow the dataset's existing alias vocabulary.
export const smOf = ex => {
  const base = Array.isArray(ex?.sm) ? ex.sm : (ex?.sm ? [ex.sm] : [])
  return [...new Set([...base, ...(SECONDARY_ADDITIONS[ex?.id] || [])])]
}

export const EXIDX = {}
CATALOGUE.forEach(e => { EXIDX[e.id] = e })
// The id of a drawing that is no exercise of its own (the female figure of a male exercise) looks
// up the exercise it draws. Never stored by the app, but a plan file or an import may carry one.
// Not enumerable, so anything that walks the index still sees every exercise once.
for (const [id, to] of Object.entries(EXALIAS)) {
  if (EXIDX[to]) Object.defineProperty(EXIDX, id, { value: EXIDX[to], enumerable: false, configurable: true })
}
// The exercise a drawing's id stands for; any other id as it is. For ids on their way in (a plan
// file, an import, the Coach's output), so the app goes on storing only exercise ids. An id
// already in state is left alone: rewriting it would move history behind the user's back.
export const canonicalExId = id => (typeof id === 'string' && Object.hasOwn(EXALIAS, id) && EXIDX[EXALIAS[id]] ? EXALIAS[id] : id)
export const BODYPARTS = [...new Set(CATALOGUE.map(e => e.bp))].sort()

// Equipment options present in a given list of exercises, most common first (issue #6).
// Deriving them from the *already filtered* list keeps the chip row short and means
// every body-part × equipment combination on screen has results behind it.
export function equipmentOf(list) {
  const c = {}
  list.forEach(e => { if (e.eq) c[e.eq] = (c[e.eq] || 0) + 1 })
  return Object.keys(c).sort((a, b) => c[b] - c[a] || (a < b ? -1 : 1))
}

// Kinds of exercise (catalogue "category") present in a list, in a fixed order that reads from
// lifting to everything around it. Custom exercises carry none and only show under "Any type".
export const CATEGORIES = ['strength', 'calisthenics', 'olympic', 'plyometrics', 'isometric', 'cardio', 'stretching', 'mobility', 'yoga', 'pilates', 'combat', 'rehab']
export function categoriesOf(list) {
  const have = new Set(list.map(e => e.cat).filter(Boolean))
  return CATEGORIES.filter(c => have.has(c))
}
// The Type chip row's filter, shared by the Library and the exercise picker (issue #521): the
// options left in `list`, the choice still in effect, and the list narrowed to it. A choice the
// search or body part has narrowed away is ignored for now, never a dead end.
export function byCategory(list, cat) {
  const opts = categoriesOf(list)
  const on = opts.includes(cat) ? cat : ''
  return { opts, on, list: on ? list.filter(e => e.cat === on) : list }
}

// Custom (user-created) exercises live in synced state S.customEx (issue #11) and are
// merged into the id index here so every EXIDX[id] lookup keeps working unchanged.
let customIds = new Set()
const BUILTIN = new Set(CATALOGUE)
export function registerCustom(list) {
  customIds.forEach(id => {
    delete EXIDX[id]
    const builtIn = CATALOGUE.find(ex => ex.id === id)
    if (builtIn) EXIDX[id] = builtIn
  })
  const xs = (Array.isArray(list) ? list : []).filter(e => e && e.id != null)
  customIds = new Set(xs.map(e => e.id))
  xs.forEach(e => { EXIDX[e.id] = e })
}

// Exercises the server knows and this build does not (this fork: lib/catalogue-extra.js). They are
// catalogue exercises like the bundled ones, in CATALOGUE, BUILTIN and EXIDX, so pickers, plans and
// history treat them the same. Registering again replaces the previous set; an id the bundle
// already has is never touched (the bundle's own entry wins), and a custom exercise with the same
// id keeps the index the way it keeps it over a bundled one. → the ids added.
const BUNDLED = new Set(CATALOGUE.map(e => e.id))
let extras = new Map()
export function registerCatalogueExtra(rows) {
  for (const [id, ex] of extras) {
    const i = CATALOGUE.indexOf(ex)
    if (i >= 0) CATALOGUE.splice(i, 1)
    BUILTIN.delete(ex)
    if (EXIDX[id] === ex) delete EXIDX[id]
  }
  extras = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.id !== 'string' || BUNDLED.has(row.id) || extras.has(row.id)) continue
    const ex = catalogueExercise(row)
    extras.set(row.id, ex)
    CATALOGUE.push(ex)
    BUILTIN.add(ex)
    if (!customIds.has(row.id)) EXIDX[row.id] = ex
  }
  return [...extras.keys()]
}

// A built-in catalogue entry itself (never a copy, a snapshot or a custom one). Those objects never
// change while the app runs, so what is derived from them alone can be remembered (muscles.js).
export const isBuiltinEx = ex => BUILTIN.has(ex)

// Whether an exercise is one of the user's own (#378, #358). Where it lives decides, not the
// `custom` flag alone: a plan import before 1.3.8 (a shared plan file, a plan from the AI coach)
// stored its exercises without the flag, and those were left with no Edit, no Delete and a
// broken thumbnail. A built-in catalogue entry is never custom, even if a custom one shadows its id.
export const isCustomEx = ex => !!ex && typeof ex === 'object' && !BUILTIN.has(ex) &&
  (ex.custom === true || customIds.has(ex.id))
// The name of your own exercise is shown as typed (lib/i18n-core.js exerciseNameClass).
bindOwnExercise(isCustomEx)

// The stored list with the flag put back on every entry that lost it — the same array when
// nothing is missing, so a copy that is already right is never rewritten. The entry keeps its own
// `_ts`: the heal is no edit, and a newer stamp would let it win a merge over a real rename made
// on another device that has not healed yet.
export function healCustomEx(list) {
  if (!Array.isArray(list)) return list
  let changed = false
  const out = list.map(c => {
    if (!c || typeof c !== 'object' || c.custom === true) return c
    changed = true
    return { ...c, custom: true, ...(c.eq == null ? { eq: '' } : {}) }
  })
  return changed ? out : list
}
// Full searchable catalogue — customs first so your own exercises are easy to find.
// Every exercise you can pick: yours, then the catalogue's, less any merged into another (#656,
// lib/exercise-merge.js): a catalogue exercise cannot be removed, so a merge hides it instead.
export const allExercises = st => {
  const all = [...(st?.customEx || []), ...CATALOGUE]
  const m = st?.exMerged
  if (!m || typeof m !== 'object') return all
  const away = new Set(Object.keys(m).filter(k => m[k] && m[k].into))
  return away.size ? all.filter(e => !away.has(e.id)) : all
}

// Media normally sits next to the app (img/ and gif/, mounted into the web container).
// A build can point them somewhere else — the demo build pulls them off a CDN instead of
// shipping ~140 MB of images into the deployment. `import.meta.env` is undefined in plain
// Node; the guard keeps this module loadable without Vite.
const ENV = import.meta.env || {}
// Under their own folder since v1.4.0: a docker-compose.yml from before then still mounts the old
// dataset's media over img/ and gif/, and would hide the catalogue's files if they lived there.
const IMG_BASE = ENV.VITE_IMG_BASE || 'exercise-media/still/'
const GIF_BASE = ENV.VITE_GIF_BASE || 'exercise-media/clip/'
// The animations are MP4 loops, except in the Android release: there they are animated WebP
// (VITE_CLIP_EXT=webp, staged from APP_MEDIA_DIR), shown as a plain image. The WebView's video
// player stalled at every loop of these 3-second clips on real phones; an image decodes like the
// GIFs the app had before and loops by itself.
const CLIP_EXT = ENV.VITE_CLIP_EXT === 'webp' ? '.webp' : '.mp4'
// About 940 exercises are drawn twice, on a male and on a female figure: `fv` names the female
// drawing of a male exercise, `mv` the male drawing of a female one. Which figure shows is a
// setting (figureOf); the exercise, its id and everything logged against it stay the same either
// way, so switching back and forth is only ever a different picture. An exercise drawn once shows
// that drawing whatever the setting.
export const figureOf = S => (S?.exFigure === 'female' || S?.exFigure === 'male')
  ? S.exFigure
  : (S?.body === 'female' ? 'female' : 'male')
const drawing = (ex, figure) => (figure === 'female' ? ex.fv : figure === 'male' ? ex.mv : null) || null
// nginx serves the media as immutable and the service worker keeps it for good, both by URL, so a
// drawing whose file was replaced (REDRAWN: the 3D clips) needs a new one. Raise the number when
// those files change again. Not in the phone app, which reads the files out of its own bundle by plain
// path, nor in dev, where nothing is cached.
const MEDIA_REV = ENV.PROD && ENV.VITE_MOBILE !== '1' ? '?v=2' : ''
const REDRAWN_IDS = new Set(REDRAWN)
const mediaRev = f => (MEDIA_REV && REDRAWN_IDS.has(String(f).split('.')[0]) ? f + MEDIA_REV : f)
// An exercise the server sent (registerCatalogueExtra) carries its files' local URLs.
export const imgSrc = (ex, figure) => ex.imgUrl || (IMG_BASE + mediaRev(drawing(ex, figure) ? drawing(ex, figure) + '.webp' : ex.img))
const clipFile = f => (CLIP_EXT !== '.mp4' && f.endsWith('.mp4') ? f.slice(0, -4) + CLIP_EXT : f)
export const gifSrc = (ex, figure) => ex.gifUrl || (GIF_BASE + mediaRev(clipFile(drawing(ex, figure) ? drawing(ex, figure) + '.mp4' : ex.gif)))
// The catalogue's animations are short MP4 loops; a fork's or an older build's may still be GIFs.
export const isVideoSrc = src => /\.(mp4|webm)(\?|$)/i.test(src || '')

// An exercise from either its id or itself: most helpers below take both.
export const exerciseOf = idOrEx => (typeof idOrEx === 'string' ? EXIDX[idOrEx] : idOrEx)

// Cardio exercises log time + speed instead of weight × reps.
export const isCardio = idOrEx => exerciseOf(idOrEx)?.bp === 'cardio'

// Static holds (planks, wall sits, levers, hangs): the catalogue marks the exercises that are only
// ever held ("hold": true), so a freshly added one starts as a timed hold rather than as reps.
export const isHold = idOrEx => !!(typeof idOrEx === 'string' ? EXIDX[idOrEx] : idOrEx)?.hd
// Carries, sleds and sprints a plan measures in metres (catalogue "track": "distance", #1011).
export const isDistanceEx = idOrEx => !!(typeof idOrEx === 'string' ? EXIDX[idOrEx] : idOrEx)?.ds

// Exercises done one arm or leg at a time, by their catalogue name: "single leg", "one arm",
// "single-arm", "unilateral". Stretches and rollers are mobility, not sets, and a single-leg
// push-up or plank is a two-arm exercise with a leg lifted. Like `isBodyweightEq`, this only seeds
// a fresh config (`side: true`); the flag lives on the config, so either way can be switched.
const ONE_LIMB = /\b(single|one)[\s-]+(arm|leg|hand)\b|\bunilateral\b/i
const NOT_ONE_LIMB = /stretch|\broll(er|ball)?\b|two to one|single leg (push|plank)|leg push up/i
export const isOneLimb = idOrEx => {
  const ex = typeof idOrEx === 'string' ? EXIDX[idOrEx] : idOrEx
  if (!ex || ex.custom || ex.bp === 'cardio') return false
  return ONE_LIMB.test(ex.n || '') && !NOT_ONE_LIMB.test(ex.n || '')
}

// Exercises the dataset already knows carry no external load (issue #32) — a quarter of the
// catalogue. This seeds the `bw` flag on a fresh config so a push-up never asks for a weight
// nobody was going to enter. It is only the default: the flag lives on the config, so a dip
// done with a belt can turn it off and a custom exercise can turn it on.
// Equipment with no meaningful load in kg: your own body, or a band whose "weight" is a colour.
// Both default to the bodyweight model (one reps stepper, progression in reps then sets); the
// per-exercise Bodyweight switch still overrides it either way (issue #39).
const BODYWEIGHT_EQ = new Set(['body weight', 'band', 'resistance band'])
export const isBodyweightEq = idOrEx =>
  BODYWEIGHT_EQ.has(exerciseOf(idOrEx)?.eq)

// Equipment that is a load in its own right: a bar, a bell, a stack, a sled, a weight. A set on
// one of these logged at 0 kg is a number nobody typed in. The rest of the catalogue that is not
// bodyweight — an ab wheel, a stability ball, a bosu, a rope, a roller, the "assisted" straps —
// often has no load to enter at all, so 0 there is the honest number and progression moves the
// reps instead (lib/progression.js).
const LOADED_EQ = new Set(['barbell', 'ez barbell', 'olympic barbell', 'trap bar', 'dumbbell', 'kettlebell', 'clubbell', 'macebell', 'cable', 'leverage machine', 'smith machine', 'sled machine', 'weighted'])
export const isLoadedEq = idOrEx =>
  LOADED_EQ.has(exerciseOf(idOrEx)?.eq)

/* Assistance machines run the other way round: the stack carries part of your body weight, so
 * a smaller number is the harder set and the record (issue #232). Getting the set wrong is
 * worse than not having the feature — inverting a normal lift would hide real progress — so the
 * rule is deliberately narrow: the machine that takes load off you is the leverage machine whose
 * name says "assisted". That is eight exercises in the catalogue (assisted pull-up, chin-up,
 * chest dip, triceps dip and their variants) and nothing else.
 *
 * The name alone is not enough. Twenty-nine catalogue entries say "assisted": partner-assisted
 * stretches, a medicine-ball twist, band and bodyweight leg curls. On those the weight is
 * ordinary load — heavier is harder — and inverting them would be the same bug pointed the
 * other way. Equipment is what separates the two.
 *
 * `assisted: true` (or `false`) on a custom exercise or on a routine's config overrides the
 * rule in either direction, which is how anything the catalogue does not know gets marked.
 */
const ASSISTED_EQ = 'leverage machine'
const assistedName = n => /\bassist(ed)?\b/i.test(String(n || ''))

// The catalogue entry itself carries an `id`, so this never recurses through it — one lookup,
// then the shape is read directly.
const assistedShape = ex => (typeof ex?.assisted === 'boolean' ? ex.assisted : ex?.eq === ASSISTED_EQ && assistedName(ex?.n))

// Body parts where a 5 kg jump is normal rather than brutal.
const HEAVY_BP = ['upper legs', 'lower legs', 'back', 'hips', 'glutes']

// Default load step. Lower-body lifts take the bigger jump — that is the "lift-specific
// increment" a linear program lives on; an exercise can override it with cfg.inc.
// (progression.js re-exports this; it lives here so history.js can reach it without a cycle.)
// The profile's own default step (Settings → Weight step, lib/weight-step.js), one per unit, read
// here rather than passed through every caller, the way format.js reads the weight decimals;
// App.jsx pushes it whenever `S.wstep` changes. Nothing set keeps the per-lift default below.
let profileSteps = {}
export const setProfileSteps = map => {
  const out = {}
  for (const u of ['kg', 'lb']) { const v = Number(map?.[u]); if (v > 0 && v <= 50) out[u] = v }
  profileSteps = out
}
export function defaultIncrement(exId, unit) {
  const own = profileSteps[unit === 'lb' ? 'lb' : 'kg']
  if (own) return own
  const ex = EXIDX[exId]
  const heavy = ex && HEAVY_BP.includes(ex.bp)
  if (unit === 'lb') return heavy ? 10 : 5
  return heavy ? 5 : 2.5
}

export function isAssisted(idOrEx) {
  if (!idOrEx) return false
  if (typeof idOrEx === 'string') return !!assistedShape(EXIDX[idOrEx])
  if (typeof idOrEx.assisted === 'boolean') return idOrEx.assisted
  if (typeof idOrEx.target?.assisted === 'boolean') return idOrEx.target.assisted
  const known = idOrEx.id ? EXIDX[idOrEx.id] : null
  return !!assistedShape(known || idOrEx)
}

/** The better of two loads for this exercise: less assistance, or more weight. */
export const betterWeight = (idOrEx, a, b) => (isAssisted(idOrEx) ? Math.min(a, b) : Math.max(a, b))

/** Is `w` a better load than `prev`? `prev` of 0 means nothing logged yet. */
export const beatsWeight = (idOrEx, w, prev) =>
  w > 0 && (prev <= 0 || (isAssisted(idOrEx) ? w < prev : w > prev))

// An id that resolves to nothing — a plan file built against a different exercise dataset,
// a custom exercise deleted on another device before the sync arrived — still has to
// render. A placeholder keeps it visible (and removable) instead of taking the whole view
// down on the first `ex.n`.
export const exOr = id => EXIDX[id] ||
  { id, n: t('Unknown exercise'), bp: '', tg: '', eq: '', sm: [], st: [], missing: true }

// Normalizes text by lowercasing and stripping diacritics/accents (e.g. "elevação" -> "elevacao")
export const normalizeStr = s => (s || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()

// The exercise search, one for the app's pickers and for the MCP server's search_exercises.
//
// Every word of the query is looked for in the exercise's names (English, the reader's language, the
// user's own names for it), then in its equipment, target muscle, body part, secondary muscles and
// description. Accents, case and ё / е do not matter, nor do Russian case endings; gym shorthand
// (SYNONYMS), Russian gym words (search-words-ru.js) and a few typos are understood.
//
// What is searched is built once per exercise and cached: NFD-normalising the whole catalogue on
// every keystroke is slow on a phone. The key is the i18n version (bumped by every setLang) and the
// exercise's own other names. Custom exercises are re-cached automatically: the store clones state
// on update, so an edited exercise arrives as a new object the WeakMap has never seen.
const corpusCache = new WeakMap()

// Names in one more language, { exId: name }, searched whatever language is on. The app loads the
// pack of its own language; the MCP server speaks English and is asked in Russian too.
let searchNames = null
export const registerSearchNames = pack => { searchNames = pack && typeof pack === 'object' ? pack : null }

// Every distinct word of every name the search has seen (a few thousand for the whole catalogue) by
// number: 5,600 exercises share them, so a query compares each word once, however many names it is in.
const wordIds = new Map(), wordList = []
function idOfWord(w) {
  let id = wordIds.get(w)
  if (id === undefined) { id = wordList.length; wordIds.set(w, id); wordList.push(w) }
  return id
}

const wordsOf = text => text.split(/[\s\-‐-―()/,]+/).filter(Boolean)
const plainOf = title => title.split(' (')[0].replace(/[-‐-―]/g, ' ')

// A muscle, body part or equipment word in English and in the reader's language: a hundred or so of
// them for the whole catalogue, so each is worked out once per language.
const fields = new Map()
let fieldsFor = -1
function field(word) {
  if (!word) return ''
  if (fieldsFor !== getVersion()) { fields.clear(); fieldsFor = getVersion() }
  let out = fields.get(word)
  if (out === undefined) fields.set(word, out = ' ' + normalizeStr(word + ' ' + t(word)))
  return out
}

function corpusOf(e) {
  const v = getVersion(), al = aliasSourceOf(e)
  const hit = corpusCache.get(e)
  if (hit && hit.v === v && hit.names === searchNames && hit.al === al) return hit
  const sm = Array.isArray(e?.sm) ? e.sm : []
  const own = e?.n || '', shown = exerciseNameSearchText(e)
  // The catalogue's titles apart: "жим ногами" is the whole of one, not a part of both run together.
  const titles = [...new Set([shown === own ? '' : shown.slice(0, shown.length - own.length - 1), searchNames?.[e?.id] || '', own])].filter(Boolean).map(normalizeStr)
  const aliases = exerciseAliases(e).map(normalizeStr)
  const name = [...titles, ...aliases].join(' ')
  const words = wordsOf(name)
  const desc = e?.desc ? ' ' + normalizeStr(e.desc) : ''
  const entry = {
    v, names: searchNames, al, name, titles, aliases, pad: ' ' + words.join(' ') + ' ',
    // Starts with a space, so a whole word can be looked for as " row" and not found in "narrow".
    s: ' ' + name + field(e?.tg) + field(e?.eq) + field(e?.bp) + sm.map(field).join('') + desc,
    words: Uint32Array.from(new Set(words), idOfWord), ru: /[а-я]/.test(name),
    // How many words its shortest title has.
    len: titles.length > 1 ? Math.min(...titles.map(x => wordsOf(x).length)) : words.length - aliases.reduce((n, x) => n + wordsOf(x).length, 0),
    // The name run together, so "benchpress" or "bench-press" finds "bench press" the way "pullup"
    // already found the names that spell it that way (QA 1.3.9). Name only: joined across fields,
    // a body part and an equipment word would start matching as one.
    // The joined form only counts from the start of a name word, or "thigh" would find "sumo
    // deadlift high pull" through "deadlifthighpull".
    ...joinedOf(name),
    scores: null, scoredFor: null, body: null,
  }
  corpusCache.set(e, entry)
  return entry
}

// How many single-character edits (insert, delete, substitute, swap two neighbours) apart two
// words are, or `max + 1` as soon as it is clear they are further apart than `max`.
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1)
      cur.push(v)
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev2 = prev
    prev = cur
  }
  return prev[b.length]
}

// Typos allowed in a query word against a name word: none below four letters ("row" and "curl"
// are too common for a neighbour to mean anything), one up to six, two from seven.
const typosFor = word => (word.length < 4 ? 0 : word.length < 7 ? 1 : 2)

// Allow typos (typosFor) in a query token against one name word, or against its first letters
// once the token is long enough to be a word in progress ("dumbel" for "dumbbell").
//
// Only the exercise's own name words are ever compared this way. Body part, target and
// equipment words are shared by a whole slice of the catalogue, so one accidental neighbour
// ("wrist" ~ "waist", "power" ~ "lower arms", "drucken" ~ "rucken") would list hundreds of
// unrelated exercises ahead of the real hits (QA C26).
function nearWord(a, b) {
  const max = typosFor(a)
  if (!max) return false
  if (editDistance(a, b, max) <= max) return true
  return a.length >= 5 && b.length > a.length && editDistance(a, b.slice(0, a.length), max) <= max
}

// Gym shorthand and spellings people type, each read as the words the catalogue uses. A query
// token matches when it or any of its expansions does; the expansions are phrases (all words).
const SYNONYMS = {
  db: ['dumbbell'], dbs: ['dumbbell'], bb: ['barbell'], kb: ['kettlebell'], kbs: ['kettlebell'],
  ez: ['ez barbell'], sm: ['smith'], bw: ['body weight'], bodyweight: ['body weight'],
  ohp: ['overhead press', 'shoulder press', 'military press'], rdl: ['romanian deadlift'],
  sldl: ['stiff leg deadlift'], dl: ['deadlift'], bp: ['bench press'], skullcrusher: ['lying triceps extension', 'skull crusher'],
  skullcrushers: ['lying triceps extension', 'skull crusher'], pulldown: ['pull down', 'pulldown'],
  pullup: ['pull up', 'pull-up'], chinup: ['chin up', 'chin-up'], pushup: ['push up', 'push-up'],
  pressup: ['push up', 'push-up'], situp: ['sit up', 'sit-up'], flye: ['fly'], flyes: ['fly'], flies: ['fly'],
  machine: ['lever', 'machine', 'sled'], lever: ['lever', 'machine'], abs: ['crunch', 'abs'],
  hammy: ['hamstring'], hammies: ['hamstring'], quad: ['quads', 'quadriceps'], tricep: ['triceps'], bicep: ['biceps'],
  delt: ['delts', 'shoulder'], lat: ['lats', 'latissimus', 'pulldown'], trap: ['traps', 'shrug'],
  glute: ['glutes', 'gluteus'], calf: ['calf', 'calves'], hip: ['hip'], rope: ['rope'], trx: ['suspension'],
  underhand: ['underhand', 'supinated'], overhand: ['overhand', 'pronated'], seatedrow: ['seated row', 'low row'],
  ring: ['ring', 'suspension'], rings: ['ring', 'suspension'], kettle: ['kettlebell'], dumbel: ['dumbbell'],
}

// The forms a word of the query may take: as typed, the shorthand it stands for, the singular of a
// plural ("curls" finds "curl", "raises" finds "raise", "presses" finds "press") and, for a Russian
// word long enough to be told apart inside another, its stem.
function formsOf(tok) {
  const out = [tok]
  for (const s of SYNONYMS[tok] || []) out.push(s)
  if (tok.length >= 4 && tok.endsWith('es') && !tok.endsWith('ses')) out.push(tok.slice(0, -2), tok.slice(0, -1))
  else if (tok.length >= 4 && tok.endsWith('ses')) out.push(tok.slice(0, -2))
  // Three letters is enough for "ups" ("pull ups" is "pull-up"); "abs" is a word of its own.
  else if (tok.length >= 3 && tok.endsWith('s') && !tok.endsWith('ss') && tok !== 'abs') out.push(tok.slice(0, -1))
  const stem = stemRu(tok)
  if (stem.length >= 5) out.push(stem)
  return [...new Set(out)]
}

const queryWords = query => normalizeStr(query).split(/[\s,;:"«»()]+/).filter(Boolean)
const SEPARATOR = /[\s\-‐-―]/
const WORD_CHAR = /[\p{L}\p{N}]/u
const joinWords = str => str.replace(/[\s\-‐-―]+/g, '')

// The name with its spaces and hyphens left out, and where each of its words starts in that.
function joinedOf(name) {
  let joined = ''
  const starts = new Set()
  for (let i = 0; i < name.length; i++) {
    if (SEPARATOR.test(name[i])) continue
    if (i === 0 || !WORD_CHAR.test(name[i - 1])) starts.add(joined.length)
    joined += name[i]
  }
  return { joined, starts }
}

// The query taken apart: its words as typed (`typed`) and what to look for (`terms`), without the
// words that say nothing ("with", "на") and with phrases that are one thing read as one.
// Kept for the query in hand, with what each word of a name is worth to each term.
let lastQuery = null
function readQuery(query) {
  if (lastQuery && lastQuery.query === query) return lastQuery
  const typed = queryWords(query)
  const said = new Map()
  let text = typed.join(' ')
  for (const [re, as] of PHRASES) {
    text = text.replace(re, (m, before) => { said.set(as, [said.get(as), m.trim()].filter(Boolean).join(', ')); return before + as })
  }
  // "кошка-корова" is two words; "pull-up" is left as it is, the names spell it that way.
  let toks = [...new Set(text.split(/\s+/).flatMap(w => (/^[а-я]+(-[а-я]+)+$/.test(w) ? w.split('-') : [w])).filter(Boolean))]
  const telling = toks.filter(w => !FILLER.has(w))
  if (telling.length) toks = telling
  const terms = toks.map(tok => {
    const { stem, always, moves } = russianWords(tok)
    const all = formsOf(tok).map(form => ({
      form,
      // A singular or a spelling variant counts a little less than what was typed; the meaning of
      // a short abbreviation ("rdl", "ohp", "db") is exactly what was meant and counts in full.
      less: form === tok || (tok.length <= 4 && SYNONYMS[tok]?.includes(form)) ? 0 : 5,
      joined: form.length >= 4 ? joinWords(form) : '',
    }))
    return {
      tok, said: said.get(tok) || tok, stem, all,
      words: all.filter(f => !/[\s-]/.test(f.form)), phrases: all.filter(f => f.form.includes(' ')), hyphened: all.filter(f => !f.form.includes(' ') && f.form.includes('-')),
      apart: APART[tok] || [], always, moves, ru: [], en: [], far: [],
    }
  })
  return (lastQuery = { query, typed, terms })
}

// What one word of a name is worth to a term: the word itself 100, the start of it 80, inside it
// 60, a typo away -40. Below zero because a typo only counts when nothing matches as typed.
function wordScore(term, id, ru) {
  const memo = ru ? term.ru : term.en
  return memo[id] ?? (memo[id] = compareWord(term, wordList[id], ru))
}
function compareWord(term, w, ru) {
  let best = 0
  for (const { form, less } of term.words) {
    if (w === form) best = Math.max(best, 100 - less)
    else if (w.startsWith(form)) best = Math.max(best, 80 - less)
    else if (w.includes(form)) best = Math.max(best, 60 - less)
  }
  if (best < 95) {
    if (term.stem && stemRu(w) === term.stem) best = 95
    // English for a Russian word. The plain movements only where the name is not in Russian.
    else for (const word of ru ? term.always : [...term.always, ...term.moves]) {
      if (w === word) best = 95
      else if (w.startsWith(word)) best = Math.max(best, 75)
    }
  }
  if (!best) for (const { form, less } of term.words) if (nearWord(form, w)) best = Math.min(best, less - 40)
  return best
}

// How well one term sits in an exercise: a whole word of the name beats the start of one, which
// beats anywhere in the name, the name run together, a typo in the name (below zero, see
// wordScore), and last of all another field (target, equipment, body part, muscles) at 20. Zero
// when it is not there at all.
//
// Only the names' own words are ever compared with typos. Body part, target and equipment words
// are shared by a whole slice of the catalogue, so one accidental neighbour ("wrist" ~ "waist",
// "power" ~ "lower arms", "drucken" ~ "rucken") would list hundreds of unrelated exercises ahead
// of the real hits (QA C26).
function termScore(entry, term) {
  let best = 0, near = 0
  for (const id of entry.words) {
    const v = wordScore(term, id, entry.ru)
    if (v > best) best = v
    else if (v < near) near = v
  }
  if (best < 100) {
    for (const { form, less } of term.phrases) if (best < 100 - less && entry.name.includes(form)) best = 100 - less
    for (const parts of term.apart) if (parts.every(w => entry.pad.includes(' ' + w))) best = 100
    if (best < 95) for (const list of entry.ru ? [term.always] : [term.always, term.moves]) for (const w of list) if (w.includes(' ') && entry.pad.includes(' ' + w)) best = 95
  }
  if (best < 60) for (const { form, less } of term.hyphened) if (entry.name.includes(form)) best = Math.max(best, 60 - less)
  if (best < 55) for (const { joined, less } of term.all) if (joined && joinedHit(entry, joined)) best = Math.max(best, 55 - less)
  if (best) return best
  // In another field; with a typo in the name as well, the name is what it is worth.
  let field = 0
  for (const { form, less } of term.all) if (entry.s.includes(form)) field = Math.max(field, 20 - less)
  if (!field && term.always.some(w => entry.s.includes(' ' + w))) field = 15
  return field && near ? -near : field || near
}

function joinedHit(entry, needle) {
  for (let at = entry.joined.indexOf(needle); at !== -1; at = entry.joined.indexOf(needle, at + 1)) {
    if (entry.starts.has(at)) return true
  }
  return false
}

// The score of term `i` in one exercise, worked out when first asked for and kept until the query
// changes: an exercise without the first word is not looked at for the second, and the similar
// list, asked for right after the exact one, starts from what that found.
function scoreAt(e, q, i) {
  const entry = corpusOf(e)
  if (entry.scoredFor !== q) { entry.scores = []; entry.scoredFor = q }
  return entry.scores[i] ?? (entry.scores[i] = termScore(entry, q.terms[i]))
}
const scoresOf = (e, q) => q.terms.map((_, i) => scoreAt(e, q, i))

// Single-exercise check, used where the list is filtered one option at a time (the exercise
// progress picker). Every word may be a typo away; lists go through searchExercises below, which
// knows whether a word needs that at all.
export function matchExercise(e, query) {
  const q = readQuery(query)
  if (!q.terms.length) return true
  if (!e || typeof e !== 'object') return false
  return q.terms.every((_, i) => scoreAt(e, q, i) !== 0)
}

// Search a list, best match first. A word that appears literally in at least one exercise is taken
// at its word for the whole list, and only one with no exact hit anywhere ("bnech", "dumbell",
// "wirst") is allowed the typo tolerance. Otherwise a correctly spelled query such as "squat" or
// "clean" would also drag in "squad" and "lean" (QA C26).
//
// `yours` (favourites.js yoursRank): exercise -> 0 when it is nothing to the user, else its rank,
// 1 first. Theirs then lead among the matches that are as good: having done something never puts
// a weak match above a better one.
export function searchExercises(list, query, yours) {
  const q = readQuery(query)
  if (!q.terms.length) return list
  const literal = q.terms.map((_, i) => list.some(e => scoreAt(e, q, i) > 0))
  const found = list.filter(e => q.terms.every((_, i) => { const v = scoreAt(e, q, i); return v > 0 || (v < 0 && !literal[i]) }))
  return yoursAmongEquals(rankByRelevance(found, q), yours)
}

// How close a match is, apart from what is only likely (common kit, a shorter name): for each term
// 3 for a word of the name, 2 for a part of one or a typo, 1 for another field.
const closeness = scores => scores.reduce((sum, v) => sum + (v >= 70 ? 3 : v > 20 || v < 0 ? 2 : v > 0 ? 1 : 0), 0)

// `scored` in the search's order, { e, score, close }: each of the user's own moves up in front of
// the first match that is no closer than it. Nobody else's order changes.
function yoursAmongEquals(scored, yours) {
  const mine = yours ? scored.filter(x => (x.rank = yours(x.e))) : []
  if (!mine.length) return scored.map(x => x.e)
  mine.sort((a, b) => b.close - a.close || a.rank - b.rank || b.score - a.score)
  const out = []
  let m = 0
  for (const x of scored) {
    if (x.rank) continue
    while (m < mine.length && (mine[m].close >= x.close || mine[m].score >= x.score)) out.push(mine[m++].e)
    out.push(x.e)
  }
  while (m < mine.length) out.push(mine[m++].e)
  return out
}

// Among equally good matches, the one people most likely mean: the familiar core of the
// catalogue (the exercises openGym shipped before v1.4.0), the common equipment, and a lift
// before a stretch. Small on purpose: it orders ties, it never beats a better match.
const CLASSIC = new Set(V13_IDS)
const EQ_PRIOR = { barbell: 4, dumbbell: 4, cable: 3, 'leverage machine': 3, 'body weight': 3, 'smith machine': 2, kettlebell: 2, 'ez barbell': 2, 'sled machine': 2 }
const CAT_PRIOR = { strength: 3, calisthenics: 3, olympic: 2, plyometrics: 1, isometric: 1, stretching: -3, mobility: -3, rehab: -4, yoga: -2, pilates: -2 }
// The one version every gym has, where the catalogue's name hides it: "leg press" means the 45°
// sled, not the Smith machine or a one-leg variant (Discord, 2026-10-09).
const EVERYDAY = { '0739': 6 }
// A bare word that means one exercise in every gym, though no catalogue name is just that word:
// "plank" is the front plank, not the jack plank (Discord, 2026-11-04). It counts as typing the
// whole name, so the everyday one leads and the variations follow.
const MEANT = {
  plank: '0463', crunch: '0274', row: '0027',
  планка: '0463', скручивание: '0274', скручивания: '0274', присед: '0043', приседание: '0043', приседания: '0043',
  становая: '0032', 'становая тяга': '0032', подтягивание: '0652', подтягивания: '0652', отжимание: '0662', отжимания: '0662',
}
const meantScore = (e, typedForms) => (typedForms.some(q => MEANT[q] === e.id) ? 50 : 0)
const priorOf = e => (CLASSIC.has(e.id) ? 3 : 0) + (EQ_PRIOR[e.eq] || 0) + (CAT_PRIOR[e.cat] || 0) + (EVERYDAY[e.id] || 0)

// The lifts most people mean when they search a muscle ("chest", "back", "Beine"): the staples of
// a commercial gym, so a muscle search opens on the bench press and the pulldown instead of the
// alphabetically first stretches (Discord, 2026-10-27).
const STAPLES = new Set([
  '0025', '0047', '0289', '0314', '0251', '0155', '0308', '0662', '0596', '0576',          // chest
  '0652', '1326', '0198', '0027', '0861', '0032', '0292', '0293', '0606',                 // back
  '0043', '3593', '0739', '0585', '0586', '0599', '0085', '0336', '1060', '0605', '1372', // legs, glutes, calves
  '1162', '0405', '0334', '0178',                                                         // shoulders
  '0031', '0294', '0313', '2249', '0060', '0061',                                         // arms
  '0274', '0463', '0472', '0175',                                                         // core
])
const STRETCHY = new Set(['stretching', 'mobility', 'rehab', 'yoga', 'pilates'])
/**
 * How everyday an exercise is: a gym staple, the classic core of the catalogue, the common kit
 * and a lift before a stretch, the same signals the search breaks ties with. Higher is more
 * familiar; the session builder (lib/session-builder.js) leans on it.
 */
export const everydayScore = e => (e ? (STAPLES.has(e.id) ? 6 : 0) + priorOf(e) : 0)
export const isClassicEx = e => !!e && CLASSIC.has(e.id)
// Body part and target muscle words of an exercise, in English and in the reader's language.
// "Бицепс бедра" is the hamstrings, no answer to a search for "бицепс".
const bodyWordsOf = e => {
  const entry = corpusOf(e)
  return (entry.body ||= new Set(normalizeStr([e?.bp || '', t(e?.bp || ''), e?.tg || '', t(e?.tg || '')].join(' ')).replace('бицепс бедра', 'бедро').split(' ').filter(Boolean)))
}

// A name that is the query itself wins outright: as typed or in the singular 50, in another
// Russian case 45, with the typos the search allows for its length 40 ("sqat" is the exercise
// called "squat", not "dumbbell squat").
function wholeNameScore(entry, typedForms, typedStems) {
  const plain = [...entry.titles, ...entry.aliases].map(plainOf)
  if (typedForms.some(q => plain.includes(q))) return 50
  if (typedStems && entry.ru && plain.some(p => stemsOf(p.split(' ')) === typedStems)) return 45
  return typedForms.some(q => { const max = typosFor(q); return max && plain.some(p => editDistance(q, p, max) <= max) }) ? 40 : 0
}
const stemsOf = words => words.map(w => stemRu(w) || w).join(' ')

// The matches in order of how well they match, shorter names first among equals (the plain
// "barbell squat" before its six variations), and the list's own order after that: custom
// exercises, which callers put first, stay first among equal matches. → [{ e, score, close }]
function rankByRelevance(found, q) {
  const words = q.typed
  // The query as typed, and with each word in its singular: "pull ups" is the name "pull-up".
  const typedForms = [...new Set([words, words.map(tok => formsOf(tok).find(f => f !== tok && !f.includes(' ')) || tok)]
    .map(list => list.join(' ').replace(/[-‐-―]/g, ' ')))]
  const typedStems = words.some(stemRu) ? stemsOf(words) : ''
  // A search that is only muscle or body-part words ranks by what the exercise trains and how
  // common it is, not by which names happen to contain the word: otherwise "chest" opens on
  // "above head chest stretch". A stretch only leads when the search asks for one.
  const named = (term, body) => term.all.some(f => body.has(f.form)) || term.always.some(w => body.has(w))
  const bodyMode = q.terms.every(term => found.some(e => named(term, bodyWordsOf(e))))
  const wantsStretch = q.terms.some(({ tok }) => /^(stretch|mobil|yoga|dehn|étir|estir|allung|растяж|мобил|иог)/.test(tok))
  const scored = found.map((e, i) => {
    const entry = corpusOf(e), scores = scoresOf(e, q)
    const sum = scores.reduce((n, v) => n + Math.abs(v), 0)
    if (bodyMode) {
      const body = bodyWordsOf(e)
      const trains = q.terms.every(term => named(term, body)), aside = STRETCHY.has(e.cat) && !wantsStretch
      const score = (trains ? 70 : Math.min(60, sum)) + (STAPLES.has(e.id) ? 30 : 0) + priorOf(e) + (aside ? -25 : 0)
      return { e, i, score, len: entry.len, close: (trains ? 2 : 0) - (aside ? 1 : 0) }
    }
    // The name exactly as typed wins outright ("burpee" before "dumbbell burpee"), and every
    // word the name has beyond the query costs a little, more than the equipment preference.
    const whole = wholeNameScore(entry, typedForms, typedStems)
    const extra = Math.max(0, entry.len - words.length) * 3
    return { e, i, score: sum + priorOf(e) + Math.max(whole, meantScore(e, typedForms)) - extra, len: entry.len, close: closeness(scores) + (whole >= 45 ? 1 : 0) }
  })
  return scored.sort((a, b) => b.score - a.score || a.len - b.len || a.i - b.i)
}

// One typo more than the exact search allows, name words only and only for words of six letters
// and up: "pull" is two letters from "curl", and that is a different exercise, not a typo.
function farWord(term, id) {
  if (term.far[id] === undefined) {
    const max = term.tok.length >= 6 ? typosFor(term.tok) + 1 : typosFor(term.tok)
    term.far[id] = term.tok.length >= 4 && term.words.some(f => editDistance(f.form, wordList[id], max) <= max)
  }
  return term.far[id]
}

// Exercises that come close to a query without matching all of it: most of the words found, or
// the words found with more typos than the exact search allows, or the name of something
// similar. For the "Similar exercises" section under the results, so a search almost never ends
// on "No match". `exclude` holds what the exact search already listed. Best first, at most `limit`.
// `yours` as in searchExercises. matchGaps says what an exercise here lacks.
export function similarExercises(list, query, exclude = [], limit = 30, yours) {
  const q = readQuery(query), n = q.terms.length
  if (!n) return []
  const skip = new Set(exclude)
  // What the exact hits train most: "similar" leans towards the same muscle, so a curl search
  // offers other biceps work rather than anything else that happens to say "dumbbell".
  const tgCount = {}
  for (const e of exclude.slice(0, 8)) if (e?.tg) tgCount[e.tg] = (tgCount[e.tg] || 0) + 1
  const mainTg = Object.keys(tgCount).sort((a, b) => tgCount[b] - tgCount[a])[0]
  const all = []
  list.forEach((e, i) => {
    if (skip.has(e)) return
    const entry = corpusOf(e)
    let score = 0, found = 0, word = false
    const scores = scoresOf(e, q).map((v, k) => {
      const got = v || (entry.words.some(id => farWord(q.terms[k], id)) ? 25 : 0)
      if (got) { found++; score += Math.abs(got); if (got >= 75) word = true }
      return got
    })
    if (!found) return
    all.push({ e, i, found, word, score: score + found * 30 + priorOf(e) + (mainTg && e.tg === mainTg ? 40 : 0), len: entry.len, close: found * 10 + closeness(scores) })
  })
  // Half the words at least (one of one, one of two, two of three...), and for a one-word query
  // a hit in the name, not just a shared body part. A longer query with nothing that good (and
  // nothing exact) settles for one of its words as a whole word of a name.
  let out = all.filter(x => x.found * 2 >= n && (n > 1 || x.score - x.found * 30 - priorOf(x.e) >= 25))
  if (!out.length && !exclude.length) out = all.filter(x => x.word)
  out.sort((a, b) => b.score - a.score || a.len - b.len || a.i - b.i)
  return yoursAmongEquals(out, yours).slice(0, limit)
}

/**
 * Why an exercise is only close to `query`: { missing, typos }. `missing` are the words, as typed,
 * that are nowhere in it; `typos` the ones it was taken for, [{ typed, name }].
 */
export function matchGaps(e, query) {
  const q = readQuery(query), entry = corpusOf(e), scores = scoresOf(e, q)
  const missing = [], typos = []
  q.terms.forEach((term, i) => {
    if (scores[i] > 0) return
    const id = entry.words.find(w => (scores[i] < 0 ? wordScore(term, w, entry.ru) < 0 : farWord(term, w)))
    if (id !== undefined) typos.push({ typed: term.said, name: wordList[id] })
    else missing.push(term.said)
  })
  return { missing, typos }
}
