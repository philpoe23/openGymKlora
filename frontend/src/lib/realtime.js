// Realtime: the app's end of GET /api/realtime (api/realtime.js), PocketBase-style.
//
// One server-sent-events stream for the whole page, opened when the first listener arrives and
// closed when the last one leaves. It is read with fetch rather than EventSource, because the
// paired mobile app authenticates with an Authorization header and EventSource cannot send one.
//
// Events: `connect` first, on every (re)connect: a listener re-reads what it shows, since
// nothing sent while the stream was down is replayed. Then `checkin` ({ client, message }).
// A dropped stream comes back on its own, sooner when the page is visible again.

import { apiEndpoint } from './api.js'

/**
 * Feeds raw SSE text in and calls `onEvent({ event, data })` for every complete event.
 * `data` is JSON-parsed (left as a string if it is not JSON). Comments (`: ping`) are skipped.
 * Returns a function taking the next chunk; it also reports the server's `retry:` hint.
 */
export function sseParser(onEvent, onRetry) {
  let buf = ''
  return chunk => {
    buf += chunk
    // Blank line ends an event; tolerate \r\n and bare \r line endings.
    buf = buf.replace(/\r\n?/g, '\n')
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i)
      buf = buf.slice(i + 2)
      let event = 'message'
      const data = []
      for (const line of block.split('\n')) {
        if (!line || line[0] === ':') continue
        const c = line.indexOf(':')
        const field = c < 0 ? line : line.slice(0, c)
        let value = c < 0 ? '' : line.slice(c + 1)
        if (value[0] === ' ') value = value.slice(1)
        if (field === 'event') event = value
        else if (field === 'data') data.push(value)
        else if (field === 'retry' && /^\d+$/.test(value) && onRetry) onRetry(+value)
      }
      if (!data.length && event === 'message') continue
      const raw = data.join('\n')
      let parsed = raw
      try { parsed = JSON.parse(raw) } catch { /* plain text */ }
      onEvent({ event, data: parsed })
    }
  }
}

/** Wait before reconnect attempt `n` (0-based): the server's hint, doubling to a 30 s cap. */
export const backoff = (n, base = 3000) => Math.min(30000, base * 2 ** Math.min(n, 4))

const listeners = new Set()   // { event, fn }
let ctl = null                // the live stream's AbortController
let timer = null
let attempt = 0
let retryBase = 3000

function emit(e) {
  for (const l of [...listeners]) if (l.event === e.event || l.event === '*') { try { l.fn(e.data) } catch (err) { console.error(err) } }
}

function schedule() {
  clearTimeout(timer)
  if (!listeners.size) return
  timer = setTimeout(connect, backoff(attempt++, retryBase))
}

async function connect() {
  clearTimeout(timer)
  if (ctl || !listeners.size || typeof fetch !== 'function') return
  const ep = apiEndpoint('/api/realtime')
  if (!ep) return
  const mine = ctl = new AbortController()
  try {
    const r = await fetch(ep.url, { headers: { Accept: 'text/event-stream', ...ep.headers }, credentials: 'same-origin', cache: 'no-store', signal: mine.signal })
    // Signed out, or a server from before realtime: stop here rather than knocking forever.
    if (r.status === 401 || r.status === 404) { ctl = null; return }
    if (!r.ok || !r.body) throw new Error('HTTP ' + r.status)
    const feed = sseParser(e => { if (e.event === 'connect') attempt = 0; emit(e) }, ms => { retryBase = ms })
    const reader = r.body.getReader()
    const dec = new TextDecoder()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      feed(dec.decode(value, { stream: true }))
    }
  } catch { /* dropped, aborted or unreachable — reconnect below unless we were stopped */ }
  if (ctl === mine) { ctl = null; schedule() }
}

function stop() {
  clearTimeout(timer)
  if (ctl) { const c = ctl; ctl = null; c.abort() }
}

if (typeof document !== 'undefined') {
  // A phone that slept, or a tab that was in the background: come back now, not after a backoff.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && listeners.size && !ctl) { attempt = 0; connect() }
  })
}

/**
 * Calls `fn(data)` for every `event` on the stream ('*' for all). Returns the unsubscribe.
 * Subscribing to `checkin` alone is not enough to stay right: also subscribe to `connect`
 * and re-read then.
 */
export function subscribe(event, fn) {
  const l = { event, fn }
  listeners.add(l)
  connect()
  return () => {
    listeners.delete(l)
    if (!listeners.size) stop()
  }
}

/** Drops the stream and opens a fresh one (after sign-in or sign-out, or a new pairing). */
export function restart() {
  stop()
  attempt = 0
  connect()
}
