/* The workout in progress, as a channel of its own (docs/API_TOKENS.md "The workout in progress").
 *
 * S.active never travels in the profile's document: commitState drops it, and an app from before
 * this channel does not send it. So a push of the document says nothing about a workout, and only
 * a device's own message here puts its snapshot in or takes it out.
 *
 *   phone  → putSnapshot   what is on its screen now (or that nothing is), and what became of the
 *                          operations it was given
 *   phone  → wait          held open until there is something for this device
 *   client → view          the snapshot, and how far to trust it (state, below)
 *   client → enqueue       operations for the phone to apply; the phone decides, set by set
 *   client → waitResult    what the phone answered
 *
 * Nothing here applies an operation. A batch on the server is "queued", however often it was
 * sent; only the device's ack moves it on. A batch belongs to one device, so two open devices
 * never both apply it, and the device remembers the ids it applied, so sending it again is safe.
 *
 * Stored per profile in DATA_DIR/active-<uid>.json, written temp-then-rename. A file that cannot
 * be read starts empty: the next message of the phone fills it again. */
import crypto from 'node:crypto';
import fs from 'node:fs';

export const WAIT_MS = 25000;
export const BATCH_TTL_MS = 12 * 3600000;
export const START_TTL_MS = 30 * 60000;
/** Heard from this recently (or waiting right now): on line. A little over two waits. */
export const ONLINE_MS = 60000;
/** A snapshot nobody confirmed for a day is no workout in progress any more. */
export const SESSION_MAX_AGE_MS = 24 * 3600000;
const DEVICE_KEEP_MS = 30 * 86400000;
const RESULT_KEEP_MS = 24 * 3600000;
const SEEN_SAVE_MS = 60000;
// A batch already handed over is not a reason to answer a wait at once again: a client that
// waits before it acks would otherwise loop without a pause.
const RESEND_MS = 10000;
const MAX_DEVICES = 8;
const MAX_WAITERS = 12;
const MAX_PENDING = 20;
const MAX_BATCHES = 100;
export const MAX_SESSION = 512 * 1024;
const MAX_OPS_BYTES = 64 * 1024;
const MAX_PARTS = 64 * 1024;

export const OPS = new Set([
  'set_update', 'set_add', 'set_remove', 'set_move',
  'exercise_replace', 'exercise_add', 'exercise_remove', 'exercise_move', 'exercise_update',
  'rest_set', 'set_count', 'timer', 'start', 'finish', 'discard',
]);
// Each changes what a workout is, so nothing else may ride in the same batch.
const ALONE = new Set(['start', 'finish', 'discard']);
const ACKS = new Set(['delivered', 'applied', 'partial', 'rejected', 'expired']);
export const DONE = new Set(['applied', 'partial', 'rejected', 'expired']);
export const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ID_RE = /^[A-Za-z0-9._:|~-]{1,80}$/;
// Never stored, whatever a client sends: pictures, recordings and keys have no use here, and the
// notes that belong to an exercise, a gym or a day are the profile's, behind their own right.
// What was typed about this workout (its `note`, an entry's or a set's, pinned or not) stays, as it
// does in a finished one.
// `media: true` is no picture, only word that there is one on the phone.
const PRIVATE_RE = /^media$|^(ex|gym|day)Notes$|photo|video|avatar|voice|audio|clip|secret|token|password/i;

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v);
const refuse = (status, code, error, extra = {}) => ({ status, body: { error, code, ...extra } });
const size = v => { try { return Buffer.byteLength(JSON.stringify(v) ?? ''); } catch { return Infinity; } };
/** A snapshot as text, without its rest timer. */
const untimed = s => JSON.stringify(isMap(s) ? { ...s, timer: undefined } : s ?? null);
/** The hash a repeated request is told apart by, when the caller sends none of its own. */
const hashOf = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

/** A clean { key, hash } from a request, null when there is none, false when it is malformed. */
export function idemOf(v) {
  if (v == null) return null;
  if (!isMap(v) || typeof v.key !== 'string' || !v.key || v.key.length > 200) return false;
  if (v.hash != null && (typeof v.hash !== 'string' || v.hash.length > 200)) return false;
  return { key: v.key, hash: v.hash || null };
}

/**
 * The store. "fileOf(uid)" names a profile's file, "write(file, text)" writes it durably,
 * "onResult(uid, result)" hears what a device made of a batch (server.js keeps it in the journal).
 * "eraOf(uid)" names the reset the profile stands on, null when that cannot be told now: what was
 * asked before a later one is over, and what a device still says of it is not passed on.
 */
export function createActiveStore({ fileOf, write, onResult = () => {}, eraOf = () => 0, now = Date.now, waitMs = WAIT_MS }) {
  // uid -> document, all of it on disk but for seen in the last minute. A change is made on a draft,
  // which takes the document's place only once it is written: what failed never happened.
  const docs = new Map();
  const waiters = new Map();   // uid -> Set of { device?, check, end }
  let closed = false;

  function load(uid) {
    let d = docs.get(uid);
    if (d) { docs.delete(uid); docs.set(uid, d); return d; }
    try { d = JSON.parse(fs.readFileSync(fileOf(uid), 'utf8')); } catch { d = null; }
    // The counter starts at the clock, so a lost or restored file never hands out a number a
    // client may still hold for another snapshot.
    if (!isMap(d) || !isMap(d.devices) || !Array.isArray(d.batches)) d = { srev: Math.floor(now() / 1000), devices: {}, batches: [] };
    docs.set(uid, d);
    while (docs.size > 200) {
      const old = [...docs.keys()].find(k => k !== uid && !waiters.has(k));
      if (old == null) break;
      docs.delete(old);
    }
    return d;
  }
  // Sessions and operations are only ever replaced, so a copy down to each device and batch does.
  const each = v => ({ ...v });
  const draft = uid => { const d = load(uid); return { ...d, devices: Object.fromEntries(Object.entries(d.devices).map(([id, v]) => [id, each(v)])), batches: d.batches.map(each), told: [...(d.told || [])] }; };
  const save = (uid, d) => { d.saved = now(); write(fileOf(uid), JSON.stringify(d)); docs.set(uid, d); };

  /** Hands the journal what devices made of batches ("told", stored with the ack itself). What it
   *  could not take stays for the next call, a restart in between or not. */
  function settle(uid) {
    if (!load(uid).told?.length) return;
    const d = draft(uid), n = d.told.length, era = eraOf(uid);
    d.told = d.told.filter(r => { if (over(r, era)) return false; try { onResult(uid, r); return false; } catch (e) { console.error('live session: result not kept yet', e.message); return true; } });
    // Not written: told once more after a restart, and the journal knows the batch by then.
    if (d.told.length < n) try { save(uid, d); } catch { docs.set(uid, d); }
  }

  // A batch, or a result, of before the reset the profile stands on now.
  const over = (b, era) => era != null && (b.era || 0) !== era;
  function prune(uid, d) {
    const t = now(), era = eraOf(uid);
    // Neither handed to a device any more nor kept: an undo holds a workout from before the reset.
    for (const b of d.batches) if (over(b, era)) {
      if (!DONE.has(b.status)) { b.status = 'expired'; b.done = t; }
      b.ops = [];
      delete b.kept;
    }
    for (const [id, v] of Object.entries(d.devices)) {
      if (t - v.seen > DEVICE_KEEP_MS) delete d.devices[id];
      else if (v.session && t - v.seen > SESSION_MAX_AGE_MS) { v.session = null; v.sessionId = null; v.srev = ++d.srev; }
    }
    const ids = Object.keys(d.devices).sort((a, b) => d.devices[b].seen - d.devices[a].seen);
    for (const id of ids.slice(MAX_DEVICES)) delete d.devices[id];
    for (const b of d.batches) if (!DONE.has(b.status) && b.exp <= t) { b.status = 'expired'; b.done = t; }
    d.batches = d.batches.filter(b => !(DONE.has(b.status) && t - (b.done || b.at) > RESULT_KEEP_MS));
    while (d.batches.length > MAX_BATCHES) {
      const i = d.batches.findIndex(b => DONE.has(b.status));
      if (i < 0) break;
      d.batches.splice(i, 1);
    }
  }

  const waiting = (uid, device) => [...(waiters.get(uid) || [])].some(w => w.device === device);
  const online = (uid, id, v) => waiting(uid, id) || now() - v.seen < ONLINE_MS;

  function touch(uid, d, device) {
    const t = now();
    const v = d.devices[device] || (d.devices[device] = { srev: 0, sessionId: null, session: null, at: null });
    v.seen = t;
    return v;
  }

  /* Which device's word counts. A device with a workout goes before one without: an open tab at
     home that says "nothing here" does not speak for the phone in the gym. */
  function current(uid, d) {
    // A device that only listened so far (no snapshot, "at" empty) has said nothing yet.
    const all = Object.entries(d.devices).filter(([, v]) => v.at).map(([id, v]) => ({ id, v, on: online(uid, id, v) }));
    all.sort((a, b) => (!!b.v.session - !!a.v.session) || (b.on - a.on) || (b.v.seen - a.v.seen));
    return all[0] || null;
  }
  /* active: a fresh snapshot. none: a device on line says there is no workout. stale: the last we
     heard, from a device that is not on line now. unknown: no device ever spoke here (an older
     app, or never on line), or one shows a workout and does not know this channel. */
  function stateOf(uid, d, onScreen) {
    const c = current(uid, d);
    if (!c) return 'unknown';
    if (c.v.session) return c.on ? 'active' : 'stale';
    if (onScreen) return 'unknown';
    return c.on ? 'none' : 'stale';
  }
  const NOTE = {
    stale: 'The device is not on line. This is the last it said, and a workout may be under way on it.',
    unknown: 'No device has answered here (an older app, or off line). A workout may be under way on it.',
  };

  const pendingOf = d => d.batches.filter(b => !DONE.has(b.status));
  const forDevice = (b, device) => !DONE.has(b.status) && (b.device == null || b.device === device);
  const wire = b => ({ id: b.id, ops: b.ops, sessionId: b.sessionId, summary: b.summary, by: b.by, at: b.at, exp: b.exp });
  function hand(d, device, only) {
    const t = now(), out = [];
    for (const b of d.batches) {
      if (!forDevice(b, device) || (only && !only(b))) continue;
      b.device = device;
      b.sent = t;
      out.push(wire(b));
    }
    return out;
  }

  function wake(uid) { for (const w of [...(waiters.get(uid) || [])]) w.check(); }
  /** Holds a request until check() has an answer, the time is up (null), or "signal" goes. */
  function hold(uid, { device = null, ms, signal, check }) {
    return new Promise(resolve => {
      const set = waiters.get(uid) || new Set();
      let timer = null;
      const end = v => {
        if (!set.has(w)) return;
        set.delete(w);
        if (!set.size && waiters.get(uid) === set) waiters.delete(uid);
        clearTimeout(timer);
        signal?.removeEventListener('abort', gone);
        const d = device && docs.get(uid);
        if (d?.devices[device]) d.devices[device].seen = now();
        resolve(v);
      };
      const gone = () => end(null);
      const w = { device, end, check: () => { const v = check(); if (v) end(v); } };
      set.add(w);
      waiters.set(uid, set);
      timer = setTimeout(gone, ms);
      timer.unref?.();
      signal?.addEventListener('abort', gone, { once: true });
      if (signal?.aborted || closed) return gone();
      if (set.size > MAX_WAITERS) [...set][0].end(null);
      w.check();
    });
  }

  function takeAcks(uid, d, device, acks) {
    const results = [];
    for (const a of acks) {
      if (!isMap(a) || !ACKS.has(a.status)) continue;
      const b = d.batches.find(x => x.id === a.id);
      // Another device's batch is not this one's to answer; a second ack changes nothing.
      if (!b || (b.device != null && b.device !== device) || b.acked) continue;
      b.device = device;
      b.status = a.status;
      if (!DONE.has(a.status)) continue;
      b.acked = true;
      b.done = now();
      if (Array.isArray(a.parts) && size(a.parts) <= MAX_PARTS) b.parts = a.parts;
      const v = d.devices[device];
      const before = v.sessionId === b.sessionId && v.session ? v.session : b.kept || null;
      delete b.kept;
      if (a.status === 'applied' || a.status === 'partial') {
        results.push({
          id: b.id, at: b.done, era: b.era, status: a.status, ops: b.ops, summary: b.summary, by: b.by, parts: b.parts || [],
          ...(b.idem ? { idem: b.idem } : {}),
          sessionId: typeof a.sessionId === 'string' ? a.sessionId.slice(0, 80) : b.sessionId,
          inverse: a.inverse != null && size(a.inverse) <= MAX_SESSION ? a.inverse : null,
          ...(b.undoes ? { undoes: b.undoes } : {}),
          ...(b.ops.some(o => o.op === 'discard') && before ? { discarded: before } : {}),
        });
      }
    }
    return results;
  }

  /** PUT /api/live-session. No "session" key at all leaves the snapshot alone (acks only). */
  function putSnapshot(uid, body) {
    const { device, acks } = body;
    if (typeof device !== 'string' || !DEVICE_RE.test(device)) return refuse(400, 'device', 'device required');
    const says = 'session' in body;
    if (says && body.session !== null && (!isMap(body.session) || typeof body.sessionId !== 'string' || !ID_RE.test(body.sessionId))) {
      return refuse(400, 'session', 'session has to be an object with a sessionId, or null');
    }
    if (acks != null && !Array.isArray(acks)) return refuse(400, 'acks', 'acks has to be a list');
    let text = null;
    if (says && body.session) {
      try { text = JSON.stringify(body.session, (k, v) => (PRIVATE_RE.test(k) && !(k === 'media' && v === true) ? undefined : v)); }
      catch { return refuse(400, 'session', 'invalid session'); }
      if (Buffer.byteLength(text) > MAX_SESSION) return refuse(413, 'too-large', 'session too large');
    }
    settle(uid);
    const d = draft(uid);
    prune(uid, d);
    const v = touch(uid, d, device);
    d.told.push(...takeAcks(uid, d, device, (acks || []).slice(0, 100)));
    if (says) {
      const sid = text ? body.sessionId : null;
      if (!v.srev || v.sessionId !== sid || JSON.stringify(v.session) !== (text || 'null')) {
        if (v.sessionId && v.sessionId !== sid) {
          for (const b of pendingOf(d)) {
            if (b.sessionId !== v.sessionId || b.device !== device) continue;
            if (b.ops.some(o => o.op === 'discard') && b.sent) b.kept = v.session;
            // Never handed over, and its workout is gone: nobody will answer it any more.
            if (!b.sent) Object.assign(b, { status: 'rejected', done: now(), parts: [{ status: 'rejected', reason: 'session_ended' }] });
          }
        }
        // The rest timer starts, stops and ends by itself between two sets. Whoever read the workout
        // before that still knows it, so it is stored and told, and is no reason for a conflict.
        if (!v.srev || v.sessionId !== sid || untimed(v.session) !== untimed(text && JSON.parse(text))) v.srev = ++d.srev;
        v.sessionId = sid;
        v.session = text ? JSON.parse(text) : null;
      }
      v.at = now();
    }
    const batches = hand(d, device);
    save(uid, d);
    settle(uid);
    wake(uid);
    return { status: 200, body: { srev: v.srev, batches } };
  }

  /** GET /api/live-session/wait → { srev, batches } or null (204). */
  async function wait(uid, { device, srev = null, signal } = {}) {
    if (typeof device !== 'string' || !DEVICE_RE.test(device)) return refuse(400, 'device', 'device required');
    settle(uid);
    const d0 = load(uid);
    prune(uid, d0);
    touch(uid, d0, device);
    if (now() - (d0.saved || 0) > SEEN_SAVE_MS) save(uid, d0);
    const got = await hold(uid, {
      device, ms: waitMs, signal,
      check: () => {
        const d = draft(uid);
        prune(uid, d);
        const mine = d.devices[device]?.srev || 0;
        const batches = hand(d, device, b => !b.sent || b.device == null || now() - b.sent >= RESEND_MS);
        // Not stored, not handed over: the next look tries again. Whoever woke this wait has its own
        // answer already.
        if (batches.length) try { save(uid, d); } catch (e) { console.error('live session: could not be written', e.message); return null; }
        // The server holds another snapshot of this device than it thinks (a restored server):
        // told at once, so it sends the workout again.
        return batches.length || (srev != null && srev !== mine) ? { srev: mine, batches } : null;
      },
    });
    return got ? { status: 200, body: got } : { status: 204, body: null };
  }

  function view(uid, { onScreen = false } = {}) {
    const d = load(uid);
    prune(uid, d);
    const c = current(uid, d), state = stateOf(uid, d, onScreen);
    return {
      state, srev: c?.v.srev || 0, session: c?.v.session || null, sessionId: c?.v.sessionId || null,
      at: c?.v.at || null, device: { seen_at: c?.v.seen || null, online: !!c?.on },
      pending: pendingOf(d).map(b => ({ id: b.id, status: b.status, summary: b.summary, at: b.at, exp: b.exp })),
      ...(NOTE[state] ? { note: NOTE[state] } : {}),
    };
  }

  /** The answer to a request made before with the same key by "who", or null. */
  function replay(uid, idem, who) {
    if (!idem) return null;
    const d = load(uid);
    prune(uid, d);
    const b = d.batches.find(x => x.idem?.key === idem.key && x.idem.by === who);
    if (!b) return null;
    if (b.idem.hash !== idem.hash) return refuse(422, 'idempotency-mismatch', 'this idempotency key was used for another request');
    return { status: 202, body: { id: b.id, status: b.status, replayed: true, ...(b.undoes ? { undoes: b.undoes } : {}) } };
  }

  /** POST .../ops. "by" says who asks. "inverse": an undo, whose operations the phone itself wrote;
   *  "restore" with it: they bring a discarded workout back, so none may be in progress. */
  function enqueue(uid, body, { by, onScreen = false, inverse = false, restore = false, undoes = null } = {}) {
    const { ops } = body;
    if (!Array.isArray(ops) || !ops.length || ops.length > 100 || !ops.every(o => isMap(o) && typeof o.op === 'string')) {
      return refuse(400, 'ops', 'ops has to be a list of 1 to 100 operations');
    }
    const odd = inverse ? null : ops.find(o => !OPS.has(o.op));
    if (odd) return refuse(400, 'ops', 'unknown operation ' + JSON.stringify(odd.op).slice(0, 40));
    if (ops.length > 1 && ops.some(o => ALONE.has(o.op))) return refuse(400, 'op-alone', 'start, finish and discard go alone');
    if (size(ops) > (inverse ? MAX_SESSION + 1024 : MAX_OPS_BYTES)) return refuse(413, 'too-large', 'too many operations at once');
    if (body.expectedRevision != null && !Number.isInteger(body.expectedRevision)) return refuse(400, 'expected-revision', 'expectedRevision has to be a whole number');
    if (body.sessionId != null && typeof body.sessionId !== 'string') return refuse(400, 'session', 'sessionId has to be text');
    const idem = idemOf(body.idem);
    if (idem === false) return refuse(400, 'idem', 'idem has to be { key, hash }');
    if (idem && !idem.hash) idem.hash = hashOf([ops, body.sessionId ?? null, body.expectedRevision ?? null]);

    const d = draft(uid);
    prune(uid, d);
    // Before the revision: a repeat of a request that went through finds a workout that moved on.
    const again = replay(uid, idem, by?.id || by?.kind);
    if (again) return again;
    const c = current(uid, d), state = stateOf(uid, d, onScreen);
    const here = { srev: c?.v.srev || 0, session: c?.v.session || null, sessionId: c?.v.sessionId || null, state };
    const start = ops[0].op === 'start' || restore;
    if (body.expectedRevision != null && body.expectedRevision !== here.srev) return refuse(409, 'conflict', 'the workout moved on since you read it', here);
    if (!start && !here.sessionId) return refuse(409, 'no-session', NOTE[state] || 'no workout is in progress', here);
    if (!start && body.sessionId != null && body.sessionId !== here.sessionId) return refuse(409, 'conflict', 'another workout is in progress', here);
    if (start && state === 'active') return refuse(409, 'session-active', 'a workout is already in progress', here);
    if (pendingOf(d).length >= MAX_PENDING) return refuse(429, 'queue-full', 'too many changes are waiting for the phone');
    const t = now();
    const b = {
      id: 'b_' + crypto.randomBytes(9).toString('base64url'), at: t, era: eraOf(uid) || 0, exp: t + (start && !restore ? START_TTL_MS : BATCH_TTL_MS), status: 'queued', ops,
      sessionId: start ? null : here.sessionId,
      // A start goes to the device on line now, else to the first that comes.
      device: start && !c?.on ? null : c.id,
      summary: typeof body.summary === 'string' ? body.summary.slice(0, 300) : '',
      by: { kind: by?.kind || 'api', name: by?.name || '' },
      ...(idem ? { idem: { ...idem, by: by?.id || by?.kind } } : {}), ...(undoes ? { undoes } : {}),
    };
    d.batches.push(b);
    save(uid, d);
    wake(uid);
    return { status: 202, body: { id: b.id, status: 'queued', srev: here.srev, state, exp: b.exp, ...(NOTE[state] ? { warning: NOTE[state] } : {}) } };
  }

  const resultOf = (uid, id) => {
    const d = load(uid);
    prune(uid, d);
    const b = d.batches.find(x => x.id === id);
    return b ? { id: b.id, status: b.status, parts: b.parts || [], exp: b.exp } : null;
  };
  /** Whether an undo of change "id" is on its way to the phone already. */
  const undoing = (uid, id) => { const d = load(uid); prune(uid, d); return pendingOf(d).some(b => b.undoes === id); };
  /** GET .../ops: the result now, or once the phone has answered, at most "ms" from now. */
  async function waitResult(uid, id, { ms = 0, signal } = {}) {
    const first = resultOf(uid, id);
    if (!first) return refuse(404, 'unknown-batch', 'no such change');
    if (DONE.has(first.status) || !(ms > 0)) return { status: 200, body: first };
    await hold(uid, { ms: Math.min(ms, waitMs), signal, check: () => { const r = resultOf(uid, id); return !r || DONE.has(r.status) ? { r } : null; } });
    const last = resultOf(uid, id);
    return last ? { status: 200, body: last } : refuse(404, 'unknown-batch', 'no such change');
  }

  /** The account is gone: its waits end, and so does its file. */
  function drop(uid) {
    for (const w of [...(waiters.get(uid) || [])]) w.end(null);
    docs.delete(uid);
    try { fs.unlinkSync(fileOf(uid)); } catch { /* never had one */ }
  }
  /** The server is stopping: every wait is answered now. */
  function close() {
    closed = true;
    for (const set of [...waiters.values()]) for (const w of [...set]) w.end(null);
  }
  return { putSnapshot, wait, view, enqueue, replay, settle, undoing, waitResult, drop, close, get waiting() { return [...waiters.values()].reduce((n, s) => n + s.size, 0); } };
}
