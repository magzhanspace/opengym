// The real api/server.js on a temp data directory, the MCP HTTP handler in front of it, and a phone:
// what the end-to-end tests of the write tools share. Needs api/'s dependencies (`npm ci` in api/).
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { sessionSnapshot } from '../../frontend/src/lib/session-ops.js'

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'api')
export const HAVE_API = fs.existsSync(path.join(API, 'node_modules', '@simplewebauthn', 'server'))
if (!HAVE_API && process.env.CI) throw new Error('api/node_modules is missing: run `npm ci` in api/ before the MCP tests in CI')

export const ALL = { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', session: 'apply', setup: 'apply', delete: 'apply' }

/** docs: { uid: document }. `api` is the server's folder (another version's, say), `dir` a data
 *  directory another server left (stop({ keep: true })), which then keeps what is in it. */
export async function startServer(docs, env = {}, { api = API, dir: kept = null } = {}) {
  const dir = kept || fs.mkdtempSync(path.join(os.tmpdir(), 'gym-mcp-real-'))
  const file = uid => path.join(dir, `state-${uid}.json`)
  if (!kept) {
    fs.writeFileSync(path.join(dir, 'secret'), crypto.randomBytes(32).toString('hex'), { mode: 0o600 })
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ users: Object.keys(docs).map(id => ({ id, name: id, created: new Date().toISOString() })), creds: [], subs: [], invites: [] }))
    for (const [uid, doc] of Object.entries(docs)) fs.writeFileSync(file(uid), JSON.stringify(doc))
  }
  const SECRET = fs.readFileSync(path.join(dir, 'secret'), 'utf8')
  let log = ''
  const child = spawn(process.execPath, ['server.js'], {
    cwd: api, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost', MCP: 'on', TOKEN_WRITES_PER_HOUR: '500', TOKEN_READS_PER_MIN: '5000', ...env },
  })
  child.stderr.on('data', d => { log += d })
  const port = await new Promise((resolve, reject) => {
    const give = setTimeout(() => reject(new Error('server never announced a port:\n' + log)), 20000)
    child.stdout.on('data', d => { log += d; const m = /gym-api on :(\d+)/.exec(log); if (m) { clearTimeout(give); resolve(+m[1]) } })
    child.once('exit', code => { clearTimeout(give); reject(new Error(`server exited (${code}):\n${log}`)) })
  })
  const base = `http://127.0.0.1:${port}`
  delete process.env.OPENGYM_DATA
  const { createMcpHandler } = await import('../src/http.js')
  const handle = createMcpHandler({ apiUrl: base, allowedOrigins: [] })
  const mcp = http.createServer((req, res) => handle(req, res))
  await new Promise(r => mcp.listen(0, '127.0.0.1', r))
  const cookie = uid => {
    const payload = `${uid}:${Date.now() + 86400000}:0:c`
    return 'gymsid=' + payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url')
  }
  // The app's own requests, as the signed-in page makes them.
  const app = async (uid, method, p, body, signal) => {
    const r = await fetch(base + p, { method, signal, headers: { Cookie: cookie(uid), 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) }
  }
  const clients = []
  return {
    base, dir, app, cookie, log: () => log,
    stored: uid => JSON.parse(fs.readFileSync(file(uid), 'utf8')),
    token: async (uid, scopes) => (await app(uid, 'POST', '/api/tokens', { name: 'Claude', scopes })).body,
    /** An assistant holding `token`: call(tool, args) → the answer, or { error } with its text. */
    async assistant(token) {
      const client = new Client({ name: 'test', version: '1' })
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcp.address().port}/mcp`), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }))
      clients.push(client)
      const call = async (name, args = {}) => {
        const r = await client.callTool({ name, arguments: args })
        const text = r.content[0].text
        if (!r.isError) return JSON.parse(text)
        return { error: text.startsWith('{') ? JSON.parse(text) : text }
      }
      return Object.assign(call, { client })
    },
    /** What an app does when it saves: pull, change, push over the revision it read. */
    async appSave(uid, change) {
      const { state, rev } = (await app(uid, 'GET', '/api/data')).body
      change(state)
      state._ts = Date.now()
      return (await app(uid, 'PUT', '/api/data', { state, baseRev: rev, baseWid: state._wid }))
    },
    async stop({ keep = false } = {}) {
      for (const c of clients) await c.close().catch(() => {})
      const gone = new Promise(r => child.once('exit', r))
      child.kill('SIGKILL')
      await gone
      mcp.closeAllConnections?.()
      mcp.close()
      if (!keep) fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** A phone with openGym open: it shows `S.active`, waits on the live channel, applies and answers. */
export function phone(server, uid, S, { device = 'phone-0001', apply, snapshot = sessionSnapshot }) {
  const hang = new AbortController()
  const p = {
    S, focus: [], srev: 0, stopped: false, seen: new Set(), notices: [],
    async report(acks) {
      const A = p.S.active
      const r = await server.app(uid, 'PUT', '/api/live-session', { device, sessionId: A?.id || null, session: A ? { ...snapshot(p.S), ...(A.timer !== undefined ? { timer: A.timer } : {}) } : null, ...(acks ? { acks } : {}) })
      if (r.status !== 200) throw new Error('live-session: ' + JSON.stringify(r))
      p.srev = r.body.srev
      await take(r.body.batches)
    },
    async run() {
      while (!p.stopped) {
        const r = await server.app(uid, 'GET', `/api/live-session/wait?device=${device}&srev=${p.srev}`, undefined, hang.signal).catch(() => null)
        if (p.stopped || !r) return
        if (r.status === 200) await take(r.body.batches)
      }
    },
    stop() { p.stopped = true; hang.abort() },
  }
  async function take(batches) {
    const fresh = (batches || []).filter(b => !p.seen.has(b.id))
    if (!fresh.length) return
    const acks = fresh.map(b => {
      p.seen.add(b.id)
      const r = apply(p.S, b, { focus: p.focus })
      // What the phone does with the functions behind its own buttons (lib/live-session.js).
      if (r.effects?.discard || r.effects?.finish) p.S.active = null
      if (r.effects?.start) p.S.active = { id: b.id, start: Date.now(), name: 'Started', routineIds: r.effects.start.routineIds, cur: 0, entries: [{ eid: 'n1', id: '0025', rid: r.effects.start.routineIds[0], target: { id: '0025' }, sets: [{ sid: 'n1a', w: 100, r: 5, done: false }] }] }
      return { id: b.id, status: r.status, parts: r.parts, inverse: r.inverse, sessionId: p.S.active?.id || null }
    })
    await p.report(acks)
  }
  return p
}
