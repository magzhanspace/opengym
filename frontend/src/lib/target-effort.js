// The effort a routine asks for on an exercise's sets: "leave two in the tank" (`tRir`) or an RPE
// (`rpeMin`, up to `rpeMax`), one of the two. A goal on the plan, shown beside the reps; what a set
// felt like is rated by the lifter and is never filled in from it.
import { fmtNum } from './format.js'

const readRir = cfg => (cfg?.tRir != null && cfg.tRir !== '' && Number.isFinite(Number(cfg.tRir)) && Number(cfg.tRir) >= 0 ? Number(cfg.tRir) : null)
const readRpe = cfg => (Number(cfg?.rpeMin) > 0 ? Number(cfg.rpeMin) : null)
// The one set last is the one that counts. A write leaves only one of the two (the other missing or
// null); both are there only where a server from before these fields put the replaced one back, and
// it adds what it puts back behind the keys that were written: the first of the two is the choice.
const rirFirst = cfg => { const keys = Object.keys(cfg); return keys.indexOf('tRir') < keys.indexOf('rpeMin') }
const rirOf = cfg => { const v = readRir(cfg); return v == null || readRpe(cfg) == null || rirFirst(cfg) ? v : null }
const rpeOf = cfg => { const v = readRpe(cfg); return v == null || readRir(cfg) == null || !rirFirst(cfg) ? v : null }

/** "RIR 2", "RPE 8", "RPE 8–9", or '' when the plan asks for none. */
export function targetEffort(cfg) {
  const rir = rirOf(cfg), rpe = rpeOf(cfg)
  if (rir != null) return `RIR ${fmtNum(rir)}`
  if (rpe == null) return ''
  return `RPE ${fmtNum(rpe)}${Number(cfg.rpeMax) > rpe ? `–${fmtNum(cfg.rpeMax)}` : ''}`
}

/** The fields as a slot stores them, to spread into a saved config; none when nothing is asked. */
export function effortFields(cfg) {
  const rir = rirOf(cfg), rpe = rpeOf(cfg)
  if (rir != null) return { tRir: rir }
  return rpe == null ? {} : { rpeMin: rpe, ...(Number(cfg.rpeMax) > rpe ? { rpeMax: Number(cfg.rpeMax) } : {}) }
}

// What the editor offers, on the scale the profile rates in (RIR when it rates nothing).
const RIRS = [0, 1, 2, 3, 4, 5]
const RPES = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10]
const keyOf = f => (f.tRir != null ? 'rir:' + f.tRir : f.rpeMin ? 'rpe:' + f.rpeMin + (f.rpeMax ? '-' + f.rpeMax : '') : '')

/** The choice a config stands on: '' for none. */
export const effortKey = cfg => keyOf(effortFields(cfg))
/** The choices as `{ value, label }`, the config's own always among them. */
export function effortChoices(cfg, scale) {
  const own = effortFields(cfg)
  const rpe = own.rpeMin ? true : own.tRir != null ? false : scale === 'rpe'
  const list = rpe ? RPES.map(v => ({ rpeMin: v })) : RIRS.map(v => ({ tRir: v }))
  if (keyOf(own) && !list.some(f => keyOf(f) === keyOf(own))) list.unshift(own)
  return list.map(f => ({ value: keyOf(f), label: targetEffort(f) }))
}
/** The config with a choice picked, the other scale's fields gone. */
export function withEffort(cfg, value) {
  const { tRir: _r, rpeMin: _a, rpeMax: _b, ...rest } = cfg
  const [k, v] = String(value || '').split(':')
  if (!v) return rest
  if (k === 'rir') return { ...rest, tRir: Number(v) }
  const [min, max] = v.split('-').map(Number)
  return { ...rest, rpeMin: min, ...(max ? { rpeMax: max } : {}) }
}
