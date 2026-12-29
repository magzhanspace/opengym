// Making and changing a gym (an equipment profile, lib/gym-inventory.js) from a description: the name,
// what is there, and what each thing goes up to. putGym is the save of the app's own sheet (Settings,
// Equipment); createGym and updateGym put the assistant's words (mcp/src/gym-tools.js) through the
// same function and check them first. Weights are in the profile's unit throughout.
//
// "A home with adjustable dumbbells up to 15 kg" is one gym: { name: 'Home', dumbbells: { max: 15 } }.
// A maximum is not a field of its own. It is the end of the list of weights the gym has, which is what
// the weight steps, progression and warm-ups already read.
import { ACC_V, ALL_EQUIPMENT, KIT_MAX, benchIn, cleanKit, eqAvailable, kitAvailable, kitOf, newProfile, profileEquipment } from './equipment.js'
import { MACHINE_EQ, KIND_IDS, KIND_BY_ID, machineFields, profileMachines } from './machine-kinds.js'
import { INV_KEYS, gymLabel, gymsOf, switchGym, syncGymInventory } from './gym-inventory.js'
import { DB_PRESETS, canHaveStack, cleanWeights, dumbbellsOf, ownsNoDumbbells, stackOf, withDumbbells, withNoDumbbells, withStack } from './dumbbells.js'
import { PLATE_SIZES, inventoryFor, isPlateSize, ownsPlates, withStandardPlates } from './plates.js'
import { BAR_TYPES, barTypeWeight, ownBarDefault, withBarDefault } from './bar.js'
import { platesTotal } from './max-load.js'
import { nameKey } from './import-choices.js'
import { exerciseOf } from './exercises.js'
import { resolveExercise } from './log-workout.js'

export const GYM_NAME_MAX = 40
export const WEIGHTS_MAX = 200
const HEAVIEST = 1000

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const unitOf = S => (S?.unit === 'lb' ? 'lb' : 'kg')
const tidy = w => Math.round(w * 1000) / 1000

/**
 * Saves a gym's name and kit: gym `id`, or a new one with `id` null, which becomes the active one
 * when none is. `machines` left out keeps the gym's own machine list as it is. Mutates S and returns
 * the gym, or null when it is gone.
 */
export function putGym(S, id, { name, equipment, machines, kit }) {
  const fields = machines ? machineFields(equipment, machines) : { equipment: [...equipment] }
  let p
  if (id == null) {
    p = newProfile(name)
    S.equipProfiles = [...(Array.isArray(S.equipProfiles) ? S.equipProfiles : []), p]
    if (!S.activeEquipId) S.activeEquipId = p.id
  } else {
    p = gymsOf(S).find(x => x.id === id)
    if (!p) return null
  }
  p.name = name
  p.equipment = fields.equipment
  p.accV = ACC_V
  if (fields.machines && (id != null || fields.machines.length)) p.machines = fields.machines
  if (kit?.length) p.kit = kit; else delete p.kit
  return p
}

/* ---------- one gym as the readers tell it ---------- */

// The gym's inventories as a state of its own, for the helpers that read them from one.
const kitState = (S, p) => {
  const top = p.id === S.activeEquipId && (S.invGym == null || S.invGym === p.id)
  return { unit: S.unit, ...Object.fromEntries(INV_KEYS.map(k => [k, top || !(k in p) ? S[k] : p[k]])) }
}

/** Gym `p` in words and numbers: what is there and how heavy it goes. */
export function gymDetail(S, p) {
  const G = kitState(S, p), equipment = profileEquipment(p), machines = profileMachines(p)
  const bells = dumbbellsOf(G), bars = BAR_TYPES.filter(b => equipment.includes(b)), all = platesTotal(G)
  const stacks = Object.keys(isMap(G.stackWeights) ? G.stackWeights : {}).map(id => ({ id, ws: stackOf(G, id) })).filter(x => x.ws.length)
  const hasBells = equipment.includes('dumbbell') && !ownsNoDumbbells(G)
  return {
    gym_id: p.id, name: gymLabel(p), active: p.id === S.activeEquipId, unit: unitOf(S),
    equipment, bench: benchIn(equipment),
    ...(machines.length ? { machines } : {}),
    ...(kitOf(p).length ? { own_kit: kitOf(p) } : {}),
    dumbbells: hasBells ? { weights: bells.length ? bells : null, max: bells.length ? bells[bells.length - 1] : null } : null,
    bars: bars.map(type => ({ type, weight: barTypeWeight(G, type), ...(ownBarDefault(G, type) != null ? { own: true } : {}), max_loaded: all == null ? null : tidy(barTypeWeight(G, type) + all) })),
    plates: ownsPlates(G) ? inventoryFor(G).map(x => ({ weight: x.w, pairs: x.n })) : null,
    stacks: stacks.map(({ id, ws }) => ({ exercise_id: id, name: exerciseOf(id)?.n || id, weights: ws, max: ws[ws.length - 1] })),
  }
}

/* ---------- reading a description ---------- */

const EQ_BY_KEY = new Map(ALL_EQUIPMENT.map(e => [nameKey(e), e]))
const eqOf = v => { const k = nameKey(v); return EQ_BY_KEY.get(k) || EQ_BY_KEY.get(k.replace(/e?s$/, '')) || EQ_BY_KEY.get(k.replace(/s$/, '')) || null }
function equipmentList(list, field, problems) {
  const out = []
  for (const v of list || []) {
    const e = eqOf(v)
    if (e) { if (!out.includes(e)) out.push(e); continue }
    const words = nameKey(v).split(/[^a-z]+/).filter(w => w.length > 2)
    const near = ALL_EQUIPMENT.filter(x => words.some(w => x.includes(w.replace(/s$/, ''))))
    problems.push({ code: 'unknown_equipment', field, value: v, problem: 'not a kind of equipment openGym knows. Something it has no word for goes into own_kit', candidates: near.length ? near : ALL_EQUIPMENT })
  }
  return out
}

/** A list of equipment as the user says it, in the catalogue's words: { equipment, problems }. */
export function equipmentFrom(list) {
  const problems = [], equipment = equipmentList(list, 'equipment', problems)
  if (equipment.includes('adjustable bench') && !equipment.includes('bench')) equipment.push('bench')
  return { equipment, problems }
}

/** The weights of { weights } or { min, max, step }, lightest first with `max` always among them; null with a problem noted. */
export function weightsOf(spec, unit, field, problems, warnings) {
  const bad = (problem, code = 'bad_weights') => { problems.push({ code, field, problem }); return null }
  if (Array.isArray(spec.weights)) {
    if (spec.max != null || spec.min != null || spec.step != null) return bad('pass either weights, or max with min and step')
    if (!spec.weights.length) return bad('name at least one weight, or pass null for "not listed"')
    if (spec.weights.some(w => !(Number(w) > 0) || Number(w) > HEAVIEST)) return bad(`every weight must be above 0 and up to ${HEAVIEST}`)
    if (spec.weights.length > WEIGHTS_MAX) return bad(`at most ${WEIGHTS_MAX} weights`)
    return cleanWeights(spec.weights)
  }
  const max = Number(spec.max)
  if (!(max > 0) || max > HEAVIEST) return bad(`pass weights (a list), or max (above 0, up to ${HEAVIEST}) with min and step`)
  const step = spec.step == null ? DB_PRESETS[unit].step : Number(spec.step), min = spec.min == null ? Math.min(step, max) : Number(spec.min)
  if (!(step > 0) || !(min > 0) || min > max) return bad('step and min must be above 0, and min not above max')
  if ((max - min) / step > WEIGHTS_MAX) return bad(`that is more than ${WEIGHTS_MAX} weights; take a larger step`)
  if (spec.step == null || spec.min == null) warnings.push({ code: 'assumed_step', field, warning: `the weights in between were not given: taken as from ${tidy(min)} in steps of ${tidy(step)} up to ${tidy(max)} ${unit}. Ask the user which ones there are and pass weights.` })
  const out = []
  for (let w = min; w < max - 1e-9; w += step) out.push(w)
  return cleanWeights([...out, max])
}

// `map` with entry `key` stamped later than the one it replaces: a clock that runs behind must not
// lose the change to the copy it was made on.
const later = (map, key, old, now) => ({ ...map, [key]: { ...map[key], _ts: Math.max(now, (Number(old?.[key]?._ts) || 0) + 1) } })

/** What `patch` makes of gym inventory `G` and kit `have`. Notes problems and returns the new values. */
function read(S, p, patch, now, problems, warnings) {
  const unit = unitOf(S)
  if (patch.unit != null && patch.unit !== unit) problems.push({ code: 'unit', field: 'unit', problem: `weights of a gym are kept in the profile's unit, ${unit}. Plates and dumbbells are marked in one unit, so nothing is converted: pass what is stamped on them in ${unit}` })
  const G = clone(kitState(S, p)), was = clone(G)

  // The kit.
  const before = profileEquipment(p)
  const drop = equipmentList(patch.remove_equipment, 'remove_equipment', problems)
  let have = patch.equipment ? equipmentList(patch.equipment, 'equipment', problems) : [...before]
  have = [...new Set([...have, ...equipmentList(patch.add_equipment, 'add_equipment', problems)])].filter(e => !drop.includes(e))
  if (drop.includes('bench')) have = have.filter(e => e !== 'adjustable bench')
  else if (have.includes('adjustable bench') && !have.includes('bench')) have.push('bench')

  if (patch.dumbbells !== undefined) {
    const ws = patch.dumbbells === null ? [] : weightsOf(patch.dumbbells, unit, 'dumbbells', problems, warnings)
    if (ws) {
      G.dumbbells = later(withDumbbells(G, ws, now), unit, was.dumbbells, now)
      if (ws.length && !have.includes('dumbbell')) have.push('dumbbell')
      if (ownsNoDumbbells(G) && have.includes('dumbbell')) G.dumbbells = later(withNoDumbbells(G, false, now), 'none', was.dumbbells, now)
    }
  } else if (ownsNoDumbbells(G) && have.includes('dumbbell') && (!before.includes('dumbbell') || p.isNew)) {
    // Named now, so the inventory it started from (which says there are none) no longer holds.
    G.dumbbells = later(withNoDumbbells(G, false, now), 'none', was.dumbbells, now)
  }

  if (patch.plates !== undefined) {
    if (patch.plates === null) G.plates = later(withStandardPlates(G, now), unit, was.plates, now)
    else {
      const list = {}
      for (const [i, x] of patch.plates.entries()) {
        const w = Number(x?.weight), n = Number(x?.pairs)
        if (!isPlateSize(w) || !Number.isInteger(n) || n < 0 || n > 50) problems.push({ code: 'bad_plate', field: `plates[${i}]`, problem: 'a plate is { weight, pairs }: the weight above 0 and under 100 in quarters, pairs a whole number from 0 to 50' })
        else list[w] = n
      }
      // Nothing left would read as the standard set; one zero keeps it "none" (lib/plates.js).
      if (!Object.keys(list).length) list[PLATE_SIZES[unit][0]] = 0
      G.plates = later({ ...G.plates, [unit]: list }, unit, was.plates, now)
    }
  }

  for (const [i, b] of (patch.bars || []).entries()) {
    const type = eqOf(b?.type), w = b?.weight
    if (!BAR_TYPES.includes(type)) { problems.push({ code: 'unknown_bar', field: `bars[${i}].type`, value: b?.type, problem: 'not a type of bar', candidates: BAR_TYPES }); continue }
    if (w !== null && !(Number(w) > 0 && Number(w) <= 200)) { problems.push({ code: 'bad_bar', field: `bars[${i}].weight`, problem: 'the weight of the bar alone, above 0 and up to 200, or null for the usual one' }); continue }
    G.barDefaults = withBarDefault(G, type, w ?? 0)
    if (w !== null && !have.includes(type)) have.push(type)
  }

  for (const [i, s] of (patch.stacks || []).entries()) {
    const at = `stacks[${i}]`, hit = resolveExercise(S, s?.exercise_id)
    if (hit.problem) { problems.push({ code: 'unknown_exercise', field: at + '.exercise_id', value: s?.exercise_id, problem: hit.problem, ...(hit.candidates ? { candidates: hit.candidates } : {}) }); continue }
    if (!canHaveStack((S.customEx || []).find(c => c?.id === hit.id) || hit.id)) { problems.push({ code: 'no_stack', field: at + '.exercise_id', value: hit.id, problem: `${hit.name} is not done on a machine or cable with a stack of weights` }); continue }
    const clear = s.weights === null
    const ws = clear ? [] : weightsOf(s, unit, at, problems, warnings)
    if (ws) G.stackWeights = later(withStack(G, hit.id, ws, now), hit.id, was.stackWeights, now)
  }

  const kit = patch.own_kit === undefined ? kitOf(p) : cleanKit(patch.own_kit)
  if (patch.own_kit && kit.length < new Set(patch.own_kit.map(nameKey)).size) problems.push({ code: 'own_kit', field: 'own_kit', problem: `at most ${KIT_MAX} names, none of them empty` })

  let machines
  if (patch.machines) {
    const bad = patch.machines.filter(k => !KIND_BY_ID[k])
    if (bad.length) problems.push({ code: 'unknown_machine', field: 'machines', value: bad, problem: 'not a kind of machine openGym knows', candidates: KIND_IDS })
    machines = patch.machines
  } else if (profileMachines(p).length) {
    const eqs = list => MACHINE_EQ.filter(e => list.includes(e))
    if (!same(eqs(before), eqs(have))) problems.push({ code: 'machines_listed', field: 'machines', problem: 'this gym lists its machines one by one, so the machine kinds of equipment follow from that list: pass machines instead', machines: profileMachines(p) })
  }
  return { equipment: have, machines, kit, G }
}

// The new inventories go into the gym, and into the working copy at the top when it is the active one.
function putInventory(S, p, G) {
  for (const k of INV_KEYS) {
    // Always a map: a key left out of a save says nothing to the server, so "no bars of its own"
    // has to be written down (absent and empty read the same, lib/bar.js).
    const v = G[k] === undefined ? {} : G[k]
    p[k] = clone(v)
    if (p.id === S.activeEquipId) { if (!same(S[k] ?? {}, v)) S[k] = clone(v) }
  }
  if (p.id === S.activeEquipId) S.invGym = p.id
}

// The two copies of the active gym's lists brought together first (lib/gym-inventory.js), as the app
// does on every change. It takes a map of bars that became empty away, which a save cannot say.
function settle(S, now) {
  const had = 'barDefaults' in S
  syncGymInventory(S, null, now)
  if (had && !('barDefaults' in S)) S.barDefaults = {}
}

/** Makes gym `id` the active one for someone who is not the app (switchGym, and the same care). Mutates S; false when it is already. */
export function activateGym(S, id, { now = Date.now() } = {}) {
  const had = 'barDefaults' in S
  settle(S, now)
  const moved = switchGym(S, id, now)
  if (had && !('barDefaults' in S)) S.barDefaults = {}
  return moved
}

function nameProblem(S, name, id) {
  if (!name) return { code: 'name', field: 'name', problem: 'a gym needs a name' }
  if (name.length > GYM_NAME_MAX) return { code: 'name', field: 'name', problem: `at most ${GYM_NAME_MAX} characters` }
  const twin = gymsOf(S).find(g => g.id !== id && nameKey(gymLabel(g)) === nameKey(name))
  return twin ? { code: 'name_taken', field: 'name', problem: 'there is a gym with this name already', gym_id: twin.id } : null
}

const exOf = (S, id) => (S.customEx || []).find(c => c?.id === id) || exerciseOf(id)
const doneAt = ({ equipment, machines, kit }, ex) => !!ex && kitAvailable({ kit }, ex) &&
  eqAvailable(machines ? machineFields(equipment, machines).equipment : equipment, ex, machines)

/**
 * A new gym from `patch` (see the tool, mcp/src/gym-tools.js). What it does not list starts as the
 * active gym has it, as in the app. Mutates S → { gym, changes, warnings } or { problems }.
 */
export function createGym(S, patch, { now = Date.now() } = {}) {
  const name = String(patch.name ?? '').trim(), problems = [], warnings = []
  const bad = nameProblem(S, name, null)
  if (bad) problems.push(bad)
  settle(S, now)
  // The lists a new gym starts from, with the key order and stamps of the active one.
  const blank = { id: null, equipment: [], accV: ACC_V, isNew: true, ...Object.fromEntries(INV_KEYS.map(k => [k, clone(S[k]) ?? {}])) }
  const v = read(S, blank, patch, now, problems, warnings)
  if (problems.length) return { problems }
  const given = new Set((patch.stacks || []).map(s => resolveExercise(S, s.exercise_id).id))
  // A stack is the one of a machine, so it comes along only where that machine is. The first gym takes
  // them all: until now they were the profile's own, and no other gym would keep them.
  if (S.activeEquipId) v.G.stackWeights = Object.fromEntries(Object.entries(v.G.stackWeights || {}).filter(([id]) => given.has(id) || doneAt(v, exOf(S, id))))
  const p = putGym(S, null, { name, equipment: v.equipment, machines: v.machines, kit: v.kit })
  putInventory(S, p, v.G)
  const gym = gymDetail(S, p)
  if (patch.dumbbells === undefined && gym.dumbbells?.weights) warnings.push({ code: 'copied', field: 'dumbbells', warning: 'not given, so it starts with the dumbbells of the active gym' })
  if (patch.plates === undefined && gym.bars.length && gym.plates) warnings.push({ code: 'copied', field: 'plates', warning: 'not given, so it starts with the plates of the active gym' })
  if (patch.bars === undefined && gym.bars.some(b => b.own)) warnings.push({ code: 'copied', field: 'bars', warning: 'not given, so its bars weigh what they weigh in the active gym' })
  const stacks = gym.stacks.map(s => s.exercise_id).filter(id => !given.has(id))
  if (stacks.length) warnings.push({ code: 'copied', field: 'stacks', exercise_ids: stacks, warning: 'not given, so these machines start with the weight stacks known so far. Ask whether they are the same there' })
  if (!gym.equipment.length && !gym.own_kit) warnings.push({ code: 'empty', field: 'equipment', warning: 'nothing is listed for this gym: only body-weight exercises that need no bar or bench will be offered there' })
  return { gym, changes: [{ field: 'gym', gym_id: p.id, before: null, after: name }], warnings }
}

const SAID = ['name', 'equipment', 'machines', 'own_kit', 'dumbbells', 'bars', 'plates', 'stacks']
/** Changes only what `patch` names of gym `id`. Mutates S → { gym, changes, warnings } or { problems }. */
export function updateGym(S, id, patch, { now = Date.now() } = {}) {
  const problems = [], warnings = []
  if (!Object.keys(patch).some(k => patch[k] !== undefined && k !== 'unit')) return { problems: [{ code: 'nothing', field: 'patch', problem: 'name at least one thing to change' }] }
  // An app from before gyms had inventories may have switched the gym without moving them.
  settle(S, now)
  const old = gymsOf(S).find(g => g.id === id)
  if (!old) return { problems: [{ code: 'unknown_gym', field: 'gym_id', problem: 'no such gym' }] }
  const name = patch.name === undefined ? gymLabel(old) : String(patch.name ?? '').trim()
  if (patch.name !== undefined) { const bad = nameProblem(S, name, id); if (bad) problems.push(bad) }
  const before = gymDetail(S, old)
  const v = read(S, old, patch, now, problems, warnings)
  if (problems.length) return { problems }
  // Its own copy: S may be a draft whose untouched parts are still the state before.
  S.equipProfiles = S.equipProfiles.map(g => (g === old ? clone(g) : g))
  const p = putGym(S, id, { name: patch.name === undefined ? old.name : name, equipment: v.equipment, machines: v.machines, kit: v.kit })
  putInventory(S, p, v.G)
  const gym = gymDetail(S, p)
  return { gym, warnings, changes: SAID.filter(k => !same(before[k], gym[k])).map(field => ({ field, gym_id: id, before: before[field] ?? null, after: gym[field] ?? null })) }
}
