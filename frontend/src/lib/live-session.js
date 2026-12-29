// The channel between the workout on this device and an assistant (docs/API_TOKENS.md, "The workout
// in progress"). The running session never travels in the profile's document (store/useStore.js), so
// it has a line of its own: this device says what is on its screen, or that nothing is, and gets the
// changes waiting for it. It applies them itself (lib/session-ops.js), says what became of each, and
// only that answer makes a change more than "queued" for whoever asked for it.
//
// Two requests: a PUT when the session changed or an answer is owed, and a GET the server holds open
// for up to 25 s. The GET runs while a workout is under way or the app is on screen, so an app open
// at home costs one held request, and one in the background without a workout costs none.
//
// Every batch is applied once. Its id is written into the session with the change itself
// (S.active.applied, one write), so an app killed before it could answer knows it on the next start
// and answers then. A start is known by the workout's id, a finish by the saved workout, a discard by
// a note made before it. The ids also stay in this device's own list, for a session that has ended.
//
// A server without the routes (404) is an older one: the channel stays off until the app starts again.
import { api } from './api.js'
import { deviceId } from './push.js'
import { MOBILE } from './mobile.js'
import { t, tn, exerciseNameFor } from './i18n.js'
import { exOr } from './exercises.js'
import { fmtRest } from './duration.js'
import { setLabel, supersetUnits, unitOf } from './history.js'
import { restSecFor } from './supersetFlow.js'
import { findEntry, findSet, withIds } from './session-ids.js'
import { applySessionBatch, changesPlaces, KEPT, lifecycleOf, remapPlaces, sessionBack, sessionSnapshot, withOwnActive, workSetCount } from './session-ops.js'

const KEY = 'gym_live_session_v1'
const TAB_KEY = 'gym_live_tab'
// The last discarded session, whole: the server's copy has no pictures in it.
const KEPT_KEY = 'gym_live_discarded'
const PUSH_MS = 1200
const WAIT_TIMEOUT_MS = 40000
const PUT_TIMEOUT_MS = 20000
const BACKOFF_S = [2, 5, 15, 30, 60]
const DONE_MAX = 200
// Applied batches kept in the session with their whole answer; of older ones only the id.
const FULL_ANSWERS = 5
const APPLIED_MAX = 100

const list = v => (Array.isArray(v) ? v : [])
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const realStorage = () => { try { return typeof localStorage === 'undefined' ? memory() : localStorage } catch { return memory() } }
const read = (ls, key) => { try { return JSON.parse(ls.getItem(key) || 'null') } catch { return null } }
const put = (ls, key, v) => { try { if (v == null) ls.removeItem(key); else ls.setItem(key, JSON.stringify(v)); return true } catch { return false } }

/**
 * Ends the running workout without saving it: what Discard on the workout screen does once it is
 * confirmed, and what a discard through the channel does. `leave` goes where Discard leads.
 */
export function discardRunning({ useStore, useUI, markDiscarded, leave = () => {} }) {
  const { S, update } = useStore.getState()
  markDiscarded(S.active?.id)
  update(s => { s.active = null })
  const ui = useUI.getState()
  ui.stopRest(); ui.stopWork()
  leave()
}

/** The exercise and set that have the keyboard: `[{ eid, sid }]`, empty when nothing is typed in. */
export function focusedPlaces(doc = typeof document === 'undefined' ? null : document) {
  const el = doc?.activeElement
  if (!el || !(el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return []
  const eid = el.closest?.('[data-eid]')?.getAttribute('data-eid')
  if (!eid) return []
  const sid = el.closest('[data-sid]')?.getAttribute('data-sid')
  return [{ eid, ...(sid ? { sid } : {}) }]
}

/** What the assistant did, in a line for the toast; '' when there is nothing to say. */
export function noticeFor(before, after, res) {
  const done = list(res?.parts).filter(p => p.status === 'applied' && p.changes?.length)
  const kept = list(res?.parts).some(p => p.status === 'skipped' && p.reason === KEPT)
  const said = done.length === 0 ? '' : done.length > 1 ? tn('Assistant made {0} change.', 'Assistant made {0} changes.', done.length) : oneChange(before, after, done[0])
  if (!kept) return said
  return said ? said + ' ' + t('Sets you were on stayed yours.') : t('Assistant had a change for a set you were on. Yours stayed.')
}
function oneChange(before, after, part) {
  const name = id => exerciseNameFor(exOr(id))
  const e = findEntry(after?.active, part.eid), was = findEntry(before?.active, part.eid)
  const ex = name((e || was)?.id ?? part.exercise)
  switch (part.op) {
    case 'start': return t('Assistant started the workout.')
    case 'finish': return t('Assistant finished the workout.')
    case 'discard': return t('Assistant discarded the workout.')
    case 'timer': return t('Assistant changed the rest timer.')
    case 'exercise_replace':
      return part.changes[0]?.inserted || !was ? t('Assistant added {0}.', name(part.changes[0]?.after?.id ?? part.exercise)) : t('Assistant swapped {0} for {1}.', name(was.id), name(e?.id))
    case 'exercise_add': return t('Assistant added {0}.', ex)
    case 'exercise_remove': return t('Assistant removed {0}.', name(was?.id ?? part.exercise))
    case 'exercise_move': return t('Assistant moved {0}.', ex)
    case 'rest_set': {
      const sec = part.changes[0]?.after
      return sec > 0 ? t('Assistant: {0}, rest {1}.', ex, fmtRest(sec)) : t('Assistant changed the rest of {0}.', ex)
    }
    case 'set_count': case 'set_add': case 'set_remove':
      return e ? tn('Assistant: {1}, now {0} set.', 'Assistant: {1}, now {0} sets.', workSetCount(e), ex) : ''
    case 'set_update': {
      const row = findSet(e, part.sid)
      if (row && part.set && !part.warmup) return t('Assistant: {0}, set {1} is now {2}.', ex, part.set, setLabel(e.id, row, e.target))
      return t('Assistant changed {0}.', ex)
    }
    default: return t('Assistant changed {0}.', ex)
  }
}

/**
 * Runs the channel until the returned function is called. The stores and what ends or starts a
 * workout are handed in: `actions` = { start(routineIds, { id }), finish(), discard(), restore(session) },
 * the functions behind the app's own buttons (sheets.jsx liveSessionActions). Call it once the store is ready.
 */
export function startLiveSession({
  useStore, useUI, useCircuit = null, actions, request = api, device = deviceId, now = Date.now, storage = realStorage(),
  mobile = MOBILE, win = typeof window === 'undefined' ? null : window, doc = typeof document === 'undefined' ? null : document,
}) {
  const me = Math.random().toString(36).slice(2)   // this tab
  let stopped = false
  let off = false            // this server has no such channel (until the next start of the app)
  let denied = false         // not signed in any more, until the profile changes
  let uid = null
  let gen = 0                // an answer from before a sign-out, or from a tab that lost the lead, is nobody's
  let srev = null
  let sent = null            // the snapshot the server confirmed, as text; null: it has to be told
  let pushing = null, waiting = false
  let pushTm = null, retryTm = null
  let blocked = false        // between two tries after a failure
  let fails = 0, quick = 0
  let queue = []             // batches here, not applied yet, in the order they were made
  let pendingNotice = ''
  let mem = { acks: [], done: [], intent: null }

  const S = () => useStore.getState().S
  const hidden = () => !!doc && (doc.hidden || doc.visibilityState === 'hidden')

  /* ---------- what this device remembers ---------- */
  const save = () => {
    const v = { uid, acks: mem.acks, done: mem.done, intent: mem.intent }
    // A full storage: the answers go without the way back before they do not go at all.
    if (!put(storage, KEY, v)) put(storage, KEY, { ...v, acks: v.acks.map(({ inverse: _inverse, ...a }) => a) })
  }
  const load = () => {
    const v = read(storage, KEY)
    mem = v && v.uid === uid ? { acks: list(v.acks), done: list(v.done), intent: v.intent || null } : { acks: [], done: [], intent: null }
  }
  const owe = ack => { mem.acks = [...mem.acks.filter(a => a.id !== ack.id), ack] }
  const settle = (id, ack) => {
    owe({ id, ...ack })
    if (!mem.done.includes(id)) mem.done = [...mem.done, id].slice(-DONE_MAX)
    queue = queue.filter(b => b.id !== id)
  }

  /* ---------- one tab speaks for the browser ---------- */
  // Tabs share the device id and the session. The one on screen has the channel; a hidden one keeps
  // it until another is looked at or it is closed.
  const leads = () => { if (mobile) return true; const v = read(storage, TAB_KEY); return !v || v.id === me }
  const lead = () => { if (!mobile && !leads()) { gen++; srev = null; sent = null; load() } if (!mobile) put(storage, TAB_KEY, { id: me }) }

  /* ---------- whether to talk at all ---------- */
  const usable = () => {
    const st = useStore.getState()
    return !stopped && !off && !denied && !!uid && st.user?.id === uid && !st.tourSandbox && !st.sync?.held && !!device() && leads()
  }
  const running = () => !!sessionSnapshot(S())

  function failed(e, what) {
    const status = e?.status
    // No such route, or an answer that is not the API's (a proxy sending the app's own page).
    if (status === 404 || status === 405 || status === 501 || (e?.code === 'bad-response' && status !== 204)) { off = true; return }
    if (status === 401 || status === 403 || e?.code === 'not-paired') { denied = true; return }
    // This snapshot, or this answer, is not one the server takes: the same again would be refused again.
    if (what && (status === 400 || status === 413)) { if ('session' in what) sent = what.text; else mem.acks = mem.acks.filter(a => !what.acks.includes(a)); save() }
    const wait = Math.max(BACKOFF_S[Math.min(fails, BACKOFF_S.length - 1)], Number(e?.retryAfter) || 0)
    fails++
    pause(wait * 1000)
  }
  function pause(ms) {
    blocked = true
    clearTimeout(retryTm)
    retryTm = setTimeout(() => { blocked = false; go() }, ms)
  }
  // Back on line, or looked at again: no reason to sit out the pause.
  function kick() {
    if (blocked && fails) { clearTimeout(retryTm); blocked = false }
    go()
  }

  /* ---------- telling the server ---------- */
  function owed() {
    const snap = sessionSnapshot(S(), useUI.getState().timer || null), text = JSON.stringify(snap)
    return { snap, text, changed: text !== sent, acks: mem.acks }
  }
  function schedule(ms = PUSH_MS) {
    if (pushTm && ms) return
    clearTimeout(pushTm)
    pushTm = setTimeout(() => { pushTm = null; push() }, ms)
  }
  async function push() {
    clearTimeout(pushTm); pushTm = null
    if (pushing) { await pushing; return push() }
    if (!usable() || blocked) return
    const o = owed()
    if (!o.changed && !o.acks.length && srev !== null) { listen(); return }
    const mine = gen
    // Without a workout this says so: only a device's own word takes a session off the server.
    const body = { device: device(), ...(o.changed || srev === null ? { sessionId: o.snap?.id ?? null, session: o.snap } : {}), ...(o.acks.length ? { acks: o.acks } : {}) }
    pushing = (async () => {
      try {
        const r = await request('/api/live-session', { method: 'PUT', body: JSON.stringify(body), timeout: PUT_TIMEOUT_MS })
        if (mine !== gen || stopped) return
        fails = 0
        if ('session' in body) sent = o.text
        srev = Number.isInteger(r?.srev) ? r.srev : 0
        mem.acks = mem.acks.filter(a => !o.acks.includes(a))
        save()
        take(r?.batches)
      } catch (e) {
        if (mine === gen && !stopped) failed(e, { ...body, text: o.text, acks: o.acks })
      }
    })()
    await pushing
    pushing = null
    go()
  }

  /* ---------- hearing from it ---------- */
  async function listen() {
    if (waiting || srev === null || pushing || pushTm || blocked || !usable() || !(running() || !hidden())) return
    waiting = true
    const mine = gen, t0 = now(), asked = srev
    let news = false
    try {
      const r = await request('/api/live-session/wait?device=' + encodeURIComponent(device()) + '&srev=' + srev, { timeout: WAIT_TIMEOUT_MS })
      if (mine === gen && !stopped) {
        fails = 0
        // The server holds another state of this device than it told us (it was restored): say it again.
        // Not when something was sent meanwhile, which is what ended this wait.
        if (Number.isInteger(r?.srev) && r.srev !== asked && srev === asked && !pushing) sent = null
        news = take(r?.batches)
      }
    } catch (e) {
      if (mine === gen && !stopped) { if (e?.status === 204) fails = 0; else failed(e) }
    }
    waiting = false
    // A server (or a proxy) that answers at once instead of holding on is not asked in a circle.
    quick = !news && srev === asked && !pushing && now() - t0 < 1000 ? quick + 1 : 0
    if (quick > 2 && !blocked) pause(Math.min(60, 2 ** quick) * 1000)
    go()
  }

  function go() {
    if (stopped) return
    settleUser()
    if (!usable()) return
    const o = owed()
    if (srev === null) { if (!blocked) push(); return }
    if (o.changed || o.acks.length) schedule(o.acks.length ? 0 : PUSH_MS)
    listen()
  }

  /* ---------- applying ---------- */
  // Adds what is new to the queue and works it off; whether there was anything new.
  function take(batches) {
    let news = false
    for (const b of list(batches)) {
      if (!b?.id || queue.some(q => q.id === b.id)) continue
      queue.push(b)
      news = true
    }
    queue.sort((a, b) => (a.at || 0) - (b.at || 0))
    if (queue.length) drain()
    return news
  }
  // Whether the person is in the middle of something that names sets by their place: an open sheet,
  // a circuit's player, a hold running into its set. Swapping an exercise waits for that, as the
  // screen's own move and swap buttons do; a weight does not.
  const busy = batch => {
    const ui = useUI.getState(), life = lifecycleOf(batch), run = useCircuit?.getState().run
    // A rest starting takes a running hold down with it (useUI.startRest): the hold comes first.
    if (ui.work && list(batch.ops).some(o => o?.op === 'timer' && o.action === 'start')) return true
    if (!life && !changesPlaces(batch)) return false
    if (ui.sheets?.length || (run && !run.ended)) return true
    return !life && !!(ui.work || ui.countIn)
  }
  function drain() {
    while (queue.length && usable()) {
      const b = queue[0]
      if (answered(b)) continue
      if (busy(b)) {
        if (!b.told) { b.told = true; owe({ id: b.id, status: 'delivered' }); save() }
        break
      }
      apply(b)
    }
  }
  // A batch this device applied before: its answer again, in case the first never arrived.
  function answered(b) {
    if (mem.acks.some(a => a.id === b.id && a.status !== 'delivered')) { queue.shift(); return true }
    const rec = list(S().active?.applied).find(r => r.id === b.id)
    const life = lifecycleOf(b), here = S().active?.id ?? null
    const whole = (sessionId, more = {}) => ({ status: 'applied', parts: list(b.ops).map((op, i) => ({ i, op: op.op, status: 'applied', ...more })), sessionId })
    let ack = null
    if (rec) ack = { status: rec.status, parts: rec.parts || [], inverse: rec.inverse || [], sessionId: here }
    else if (life === 'start' && (here === b.id || list(S().workouts).some(w => w?.id === b.id))) ack = { ...whole(b.id), inverse: [] }   // what it was like when it was started is not known: no way back
    else if (life === 'finish' && b.sessionId && here !== b.sessionId && list(S().workouts).some(w => w?.id === b.sessionId)) ack = whole(b.sessionId)
    else if (life === 'discard' && mem.intent?.id === b.id && here !== b.sessionId) ack = { ...whole(b.sessionId), inverse: mem.intent.inverse || [] }
    else if (mem.done.includes(b.id)) ack = whole(b.sessionId)
    if (!ack) return false
    settle(b.id, ack)
    save()
    return true
  }

  function apply(b) {
    const before = S(), next = withOwnActive(before), life = lifecycleOf(b)
    const ui = useUI.getState()
    const rest = ui.timer && !ui.timer.ready ? ui.timer : null
    const res = applySessionBatch(next, b, { focus: focus(), now: now(), timer: rest })
    const { effects } = res
    const ack = { status: res.status, parts: res.parts, inverse: res.inverse, sessionId: res.sessionId }
    const did = res.status === 'applied' || res.status === 'partial'
    try {
      if (!did) { settle(b.id, ack); save(); tell(noticeFor(before, before, res)); return }
      if (life) {
        // Noted first: killed in the middle, the next start still knows whose doing this was.
        mem.intent = { id: b.id, ...(life === 'discard' ? { inverse: res.inverse } : {}) }
        save()
        if (life === 'discard') put(storage, KEPT_KEY, { uid, id: before.active.id, session: before.active })
        if (effects.start) actions.start(effects.start.routineIds, { id: b.id })
        else if (effects.restore) { const own = read(storage, KEPT_KEY); actions.restore(own?.uid === uid && own.id === effects.restore.id ? own.session : effects.restore) }
        else if (effects.finish) actions.finish()
        else if (effects.discard) actions.discard()
        const on = S().active?.id ?? null
        const ok = effects.start ? on === b.id : effects.restore ? on === effects.restore.id : on !== before.active?.id
        if (!ok) Object.assign(ack, { status: 'rejected', inverse: [], parts: res.parts.map(({ changes: _changes, ...p }) => ({ ...p, status: 'skipped', reason: 'failed' })) })
        else if (effects.restore) put(storage, KEPT_KEY, null)
        // Taken back only while the workout is as it was started, which the workout itself remembers.
        if (ok && S().active && (effects.start || effects.restore)) {
          ack.inverse = [sessionBack(S().active)]
          useStore.getState().update(s => { s.active = { ...s.active, applied: kept([...list(s.active.applied), { id: b.id, at: now(), status: res.status, parts: res.parts, inverse: ack.inverse }]) } }, false)
        }
        settle(b.id, ack)
        save()
        if (ok) tell(noticeFor(before, S(), res))
      } else {
        next.active.applied = kept([...list(before.active.applied), { id: b.id, at: now(), status: res.status, parts: res.parts, inverse: res.inverse }])
        const place = remapPlaces(before.active.entries, next.active.entries)
        // Saved on this device at once, the phone's file too, but no push: the running workout is not in
        // the profile's document, and what tells the server is the channel's own message.
        useStore.getState().update(s => { s.active = next.active }, false)
        ui.moveOwners?.(place)
        for (const a of effects.timer) runTimer(a)
        settle(b.id, ack)
        save()
        tell(noticeFor(before, S(), res))
      }
    } catch (e) {
      // Whatever went wrong, this batch is not tried in a circle.
      console.error('live session: a change could not be applied', e)
      if (queue[0]?.id === b.id) { settle(b.id, { ...ack, status: 'rejected', inverse: [], parts: res.parts.map(({ changes: _changes, ...p }) => ({ ...p, status: 'skipped', reason: 'failed' })) }); save() }
    }
  }
  const kept = records => records.slice(-APPLIED_MAX).map((r, i, all) => (i >= all.length - FULL_ANSWERS ? r : { id: r.id, at: r.at, status: r.status }))
  // The set with the keyboard, and the one a hold is running or counting in for.
  function focus() {
    const out = focusedPlaces(doc), ui = useUI.getState()
    for (const o of [ui.work?.owner, ui.countIn?.owner]) {
      const e = o && withIds(S().active || {}).entries[o.idx]
      if (e) out.push({ eid: e.eid, ...(e.sets?.[o.i] ? { sid: e.sets[o.i].sid } : {}) })
    }
    return out
  }
  function runTimer({ action, seconds, eid }) {
    const ui = useUI.getState(), A = S().active
    if (action === 'start') {
      const at = eid != null ? A.entries.findIndex(e => e.eid === eid) : A.cur
      const idx = A.entries[at] ? at : undefined
      const sec = seconds ?? (idx == null ? S().restSec : restSecFor(A.entries, unitOf(supersetUnits(A.entries), idx), S().restSec))
      if (sec > 0) ui.startRest(sec, idx)
    } else if (action === 'stop' || action === 'skip') ui.skipRest()
    else if (action === 'pause') ui.pauseRest()
    else if (action === 'resume') ui.resumeRest()
    else if (action === 'add') ui.addRest(seconds)
  }

  /* ---------- saying so ---------- */
  function tell(text) {
    if (!text) return
    if (hidden()) { pendingNotice = pendingNotice ? t('Assistant changed the workout while you were away.') : text; return }
    useUI.getState().toast(text)
  }
  function catchUp() {
    if (!pendingNotice || hidden()) return
    useUI.getState().toast(pendingNotice)
    pendingNotice = ''
  }

  /* ---------- whose channel ---------- */
  function settleUser() {
    const id = useStore.getState().user?.id ?? null
    if (id === uid) return
    uid = id
    gen++
    off = false; denied = false; blocked = false
    clearTimeout(retryTm); clearTimeout(pushTm); pushTm = null
    srev = null; sent = null; fails = 0; quick = 0; queue = []; pendingNotice = ''
    load()
    // Applied, but the app was gone before it could write that down here: answered now.
    for (const r of list(S().active?.applied)) {
      if (r?.id && r.parts && !mem.done.includes(r.id)) settle(r.id, { status: r.status, parts: r.parts, inverse: r.inverse || [], sessionId: S().active.id })
    }
  }

  const stops = []
  const on = (target, type, fn) => { target?.addEventListener?.(type, fn); stops.push(() => target?.removeEventListener?.(type, fn)) }
  const look = () => { if (hidden()) return; lead(); catchUp(); kick() }
  on(doc, 'visibilitychange', look)
  on(win, 'focus', look)
  on(win, 'online', kick)
  on(win, 'pagehide', () => { if (!mobile && leads()) put(storage, TAB_KEY, null) })
  on(win, 'pageshow', e => { if (e?.persisted) look() })
  on(win, 'storage', e => {
    if (e.key !== TAB_KEY) return
    // Another tab took over, or closed and left it to whoever is there.
    if (!leads()) { gen++; srev = null; sent = null; queue = [] } else if (!hidden() || running()) { lead(); load(); kick() }
  })
  stops.push(useStore.subscribe((st, prev) => { if (st.S !== prev.S || st.user !== prev.user || st.sync !== prev.sync || st.tourSandbox !== prev.tourSandbox) go() }))
  // The rest started, was held or changed, or is over. Its countdown writes it each second, and that is
  // no news: what is told of it is its end.
  const restKey = tm => (!tm || tm.ready ? '' : [tm.forIdx, tm.total, tm.paused ? 'held ' + tm.left : tm.endsAt].join())
  stops.push(useUI.subscribe((st, prev) => { if (st.timer !== prev.timer && restKey(st.timer) !== restKey(prev.timer)) go() }))
  const freed = () => { if (queue.length && !stopped) { drain(); go() } }
  stops.push(useUI.subscribe((st, prev) => { if (st.sheets !== prev.sheets || !!st.work !== !!prev.work || !!st.countIn !== !!prev.countIn) setTimeout(freed, 0) }))
  if (useCircuit) stops.push(useCircuit.subscribe((st, prev) => { if (st.run !== prev.run) setTimeout(freed, 0) }))

  if (!hidden() || !read(storage, TAB_KEY)) lead()
  // A turn later: started and stopped in one go (React's StrictMode runs an effect twice), it asks nothing.
  const first = setTimeout(go, 0)
  return () => {
    stopped = true
    clearTimeout(first)
    clearTimeout(pushTm); clearTimeout(retryTm)
    for (const fn of stops) fn()
    if (!mobile && leads()) put(storage, TAB_KEY, null)
  }
}
