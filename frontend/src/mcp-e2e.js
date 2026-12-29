// What the end-to-end tests of the assistant share: the whole app (App.jsx) on happy-dom, talking to
// the real api/server.js, with an assistant on the real MCP server beside it (mcp/test/real-server.mjs).
// Only the wire is ours: happy-dom's fetch keeps a page from sending a cookie to another origin.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { createRoot } from 'react-dom/client'

const REPO = path.resolve(import.meta.dirname, '../..')
/** Whether the packages of api/ and mcp/ are here. In CI they have to be. */
export const HAVE_SERVERS = ['api/node_modules/@simplewebauthn/server', 'mcp/node_modules/@modelcontextprotocol/sdk'].every(p => fs.existsSync(path.join(REPO, p)))
if (!HAVE_SERVERS && process.env.CI) throw new Error('run `npm ci` in api/ and mcp/ before the frontend tests in CI')

const headersOf = h => (!h ? {} : typeof h.forEach === 'function' ? (() => { const o = {}; h.forEach((v, k) => { o[k] = v }); return o })() : { ...h })

/** fetch over node:http, without a page's origin rules. */
export function plainFetch(url, { method = 'GET', headers, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const stop = () => { req.destroy(); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }
    const req = http.request(new URL(url), { method, headers: headersOf(headers), agent: false }, res => {
      const parts = []
      res.on('data', d => parts.push(d))
      res.on('error', reject)
      res.on('end', () => {
        signal?.removeEventListener('abort', stop)
        const text = Buffer.concat(parts).toString('utf8')
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, statusText: res.statusMessage, url: String(url), body: null,
          headers: { get: k => res.headers[k.toLowerCase()] ?? null, has: k => k.toLowerCase() in res.headers },
          text: async () => text, json: async () => JSON.parse(text),
        })
      })
    })
    req.on('error', reject)
    if (signal?.aborted) return stop()
    signal?.addEventListener('abort', stop)
    if (body != null) req.write(body)
    req.end()
  })
}

/** The page's network: `net.uid` is who is signed in, `net.online` whether there is a line, and
 *  `net.server` the server the page is served from. Every request of the page is kept in `net.calls`. */
export const net = { server: null, uid: null, online: true, calls: [] }
export function usePageNetwork() {
  globalThis.fetch = window.fetch = (url, init = {}) => {
    const u = String(url?.url ?? url)
    if (/^https?:\/\/127\.0\.0\.1:/.test(u)) return plainFetch(u, init)
    const p = u.replace(/^https?:\/\/[^/]+/, '')
    net.calls.push({ method: init.method || 'GET', path: p })
    if (!net.online || !net.server) return Promise.reject(new TypeError('Failed to fetch'))
    return plainFetch(net.server.base + (p.startsWith('/') ? p : '/' + p), { ...init, headers: { ...headersOf(init.headers), Cookie: net.server.cookie(net.uid), 'Sec-Fetch-Site': 'same-origin' } })
  }
  navigator.sendBeacon = (url, body) => { fetch(url, { method: 'POST', body }).catch(() => {}); return true }
}

export const sleep = ms => new Promise(r => setTimeout(r, ms))
/** Does something on the page and gives React time to draw it: the timers and the network are real here. */
export const act = async fn => { await fn(); await sleep(20) }
/** Waits until `fn` stops throwing (and does not answer false). */
export async function until(fn, ms = 8000) {
  for (const end = Date.now() + ms; ;) {
    let err
    try { const v = await fn(); if (v !== false) return v } catch (e) { err = e }
    if (Date.now() > end) throw err || new Error('still not so: ' + fn)
    await sleep(25)
  }
}

/** Opens the app as a signed-in page does, and waits until it has the server's copy. */
export async function openApp({ App, useStore, hash = '#/home' }) {
  window.location.hash = hash
  window.scrollTo = () => {}
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  root.render(React.createElement(App))
  await until(() => useStore.getState().ready && useStore.getState().user?.id === net.uid && useStore.getState().S.routines.length > 0)
  return { host, close: () => { root.unmount(); host.remove() } }
}
