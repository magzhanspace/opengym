/* A real server.js on a throwaway data directory, for the live-session and journal tests: two
   profiles, session and token calls, and the profile's files to look at. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
export const session = (uid, sv = 0) => {
  const payload = uid + ':' + (Date.now() + 86400000) + ':' + sv;
  return { Cookie: 'gymsid=' + payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url'), 'Sec-Fetch-Site': 'same-origin' };
};
export const bearer = tok => ({ Authorization: 'Bearer ' + tok });
export const ALL = { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', notes: 'view', session: 'apply', delete: 'apply' };

export async function startServer(t, { env = {}, states = {}, dataDir = null, api = API } = {}) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'gym-live-'));
  if (!dataDir) {
    fs.writeFileSync(path.join(dir, 'secret'), SECRET, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ users: [{ id: 'u_one', name: 'One' }, { id: 'u_two', name: 'Two' }], creds: [], subs: [], invites: [] }));
    for (const [uid, S] of Object.entries(states)) fs.writeFileSync(path.join(dir, 'state-' + uid + '.json'), JSON.stringify(S));
  }
  const child = spawn(process.execPath, ['server.js'], {
    cwd: api, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost', ADMIN_UIDS: 'u_one', ...env }
  });
  const h = { log: '', dir, child, exited: new Promise(r => child.once('exit', (code, signal) => r({ code, signal }))) };
  child.stdout.on('data', d => h.log += d);
  child.stderr.on('data', d => h.log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
  h.url = 'http://127.0.0.1:' + await boundPort(child, () => h.log);
  h.call = async (method, p, headers = {}, body, opts = {}) => {
    const r = await fetch(h.url + p, { method, headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers, body: body && JSON.stringify(body), ...opts });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  h.token = async (uid, scopes, name = 'Claude') => (await h.call('POST', '/api/tokens', session(uid), { name, scopes })).body.token;
  h.read = name => { try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return null; } };
  return h;
}
