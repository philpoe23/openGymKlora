/* Realtime: a server-sent-events hub, the same shape as PocketBase's realtime API.
 *
 * A signed-in device opens GET /api/realtime and keeps it open. The first event is `connect`
 * (PocketBase's PB_CONNECT), which is also the signal to re-read whatever the page shows: events
 * sent while a device was offline are not replayed, so a reconnect always re-reads. After that
 * the server pushes named events as things happen — today only `checkin`, a new message in a
 * trainer ↔ client thread, sent to that client and to every trainer (admin) on the instance.
 *
 * Plain SSE over node:http: no dependency, works through the bundled nginx (X-Accel-Buffering
 * turns its buffering off for this one response) and any proxy that passes a streamed body.
 * Purely in memory, like live presence; a restarted api just makes every device reconnect.
 */

export const HEARTBEAT_MS = 25000;   // under nginx's 300 s proxy_read_timeout, and most idle cuts
export const MAX_PER_USER = 8;       // tabs and phones one profile may hold open at once

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * @param {object} [opts]
 * @param {number} [opts.heartbeatMs]
 * @param {number} [opts.maxPerUser]
 */
export function createHub({ heartbeatMs = HEARTBEAT_MS, maxPerUser = MAX_PER_USER } = {}) {
  const subs = new Set();   // { id, user, res }
  let seq = 0;

  const drop = s => { subs.delete(s); };
  const send = (s, text) => {
    // A disabled account loses its open streams at the next event, not just its next request.
    if (s.user.disabled || s.res.destroyed || s.res.writableEnded) { drop(s); try { s.res.end(); } catch { /* gone */ } return; }
    try { s.res.write(text); } catch { drop(s); }
  };

  const timer = setInterval(() => { for (const s of subs) send(s, ': ping\n\n'); }, heartbeatMs);
  timer.unref?.();

  return {
    /** Holds `res` open as an event stream for `user`. */
    subscribe(req, res, user) {
      // The oldest stream of a profile at its cap makes room: a reloaded tab must never be shut
      // out by the stream it left behind and that the server has not yet seen close.
      const mine = [...subs].filter(s => s.user.id === user.id);
      if (mine.length >= maxPerUser) { const old = mine[0]; drop(old); try { old.res.end(); } catch { /* gone */ } }
      const s = { id: 'rt' + (++seq).toString(36) + Date.now().toString(36), user, res };
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      req.socket?.setTimeout?.(0);
      req.socket?.setNoDelay?.(true);
      subs.add(s);
      const gone = () => drop(s);
      req.on('close', gone);
      res.on('close', gone);
      // retry: how long EventSource waits before reconnecting; a fetch reader honours it too.
      res.write('retry: 3000\n' + frame('connect', { clientId: s.id }));
      return s.id;
    },

    /** Sends `event` to every open stream whose user `to(user)` accepts. Returns how many. */
    publish(to, event, data) {
      const text = frame(event, data);
      let n = 0;
      for (const s of subs) if (to(s.user)) { send(s, text); n++; }
      return n;
    },

    count: () => subs.size,
    close() { clearInterval(timer); for (const s of subs) { try { s.res.end(); } catch { /* gone */ } } subs.clear(); }
  };
}
