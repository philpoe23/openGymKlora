/* GET /api/realtime end to end, on the real server.js in a child: a check-in sent by either side
   arrives on the other side's open stream, a client never hears another client's thread, and
   the stream needs a session. Plus the hub's own bookkeeping (realtime.js) in-process. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';
import { createHub } from '../realtime.js';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
function mintSession(uid) {
  const payload = `${uid}:${Date.now() + 86400000}:0`;
  return payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}
const PT = 'u_pt_1', SAM = 'u_cl_1', ALEX = 'u_cl_2';

async function startServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-realtime-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [{ id: PT, name: 'Klora', created: now, admin: true }, { id: SAM, name: 'Sam', created: now }, { id: ALEX, name: 'Alex', created: now }],
    creds: [], subs: [], invites: []
  }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' }
  });
  let log = '';
  child.stdout.on('data', d => log += d);
  child.stderr.on('data', d => log += d);
  const streams = [];
  t.after(() => { for (const c of streams) c.abort(); child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const port = await boundPort(child, () => log);
  const base = `http://127.0.0.1:${port}`;
  const headers = uid => ({ Authorization: 'Bearer ' + mintSession(uid), 'Content-Type': 'application/json' });
  const post = (uid, p, body) => fetch(base + p, { method: 'POST', headers: headers(uid), body: JSON.stringify(body) }).then(r => r.json());

  // An open stream: every event parsed off it lands in `events`; `next(name)` waits for one.
  async function open(uid) {
    const ctl = new AbortController();
    streams.push(ctl);
    const r = await fetch(base + '/api/realtime', { headers: { Authorization: 'Bearer ' + mintSession(uid) }, signal: ctl.signal });
    const events = [];
    const bus = new EventEmitter();
    (async () => {
      const dec = new TextDecoder();
      let buf = '';
      try {
        for await (const chunk of r.body) {
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const raw = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(raw)?.[1], data = /^data: (.*)$/m.exec(raw)?.[1];
            if (ev) { const e = { event: ev, data: JSON.parse(data) }; events.push(e); bus.emit('e', e); }
          }
        }
      } catch { /* aborted */ }
    })();
    const next = (name, ms = 3000) => new Promise((resolve, reject) => {
      const have = events.find(e => e.event === name && !e.taken);
      if (have) { have.taken = true; return resolve(have); }
      const to = setTimeout(() => { bus.off('e', on); reject(new Error('no ' + name + ' event')); }, ms);
      const on = e => { if (e.event === name && !e.taken) { e.taken = true; clearTimeout(to); bus.off('e', on); resolve(e); } };
      bus.on('e', on);
    });
    return { status: r.status, type: r.headers.get('content-type'), events, next };
  }
  return { base, open, post };
}

test('a check-in reaches the other side of the thread as it is sent', async t => {
  const { open, post } = await startServer(t);
  const trainer = await open(PT), sam = await open(SAM), alex = await open(ALEX);
  assert.equal(trainer.status, 200);
  assert.match(trainer.type, /^text\/event-stream/);
  for (const s of [trainer, sam, alex]) assert.ok((await s.next('connect')).data.clientId);

  await post(SAM, '/api/client/message', { text: 'Legs done' });
  let e = await trainer.next('checkin');
  assert.equal(e.data.client, SAM);
  assert.equal(e.data.message.text, 'Legs done');
  assert.equal(e.data.message.from, 'client');
  assert.equal((await sam.next('checkin')).data.message.text, 'Legs done', 'the sender\'s other devices hear it too');

  await post(PT, '/api/trainer/client/message', { id: SAM, text: 'Proud of you!' });
  e = await sam.next('checkin');
  assert.equal(e.data.message.from, 'trainer');
  assert.equal(e.data.message.text, 'Proud of you!');

  await new Promise(r => setTimeout(r, 150));
  assert.equal(alex.events.filter(x => x.event === 'checkin').length, 0, 'another client never hears Sam\'s thread');
});

test('the stream needs a session', async t => {
  const { base } = await startServer(t);
  const r = await fetch(base + '/api/realtime');
  assert.equal(r.status, 401);
});

// A stand-in for node's req/res pair, enough for the hub.
function fakePair() {
  const req = new EventEmitter(), res = new EventEmitter();
  res.out = ''; res.destroyed = false; res.writableEnded = false;
  res.writeHead = (status, h) => { res.status = status; res.headers = h; };
  res.write = s => { res.out += s; return true; };
  res.end = () => { res.writableEnded = true; res.emit('close'); };
  return { req, res };
}

test('the hub: audience, the per-profile cap, closed and disabled streams', () => {
  const hub = createHub({ heartbeatMs: 60000, maxPerUser: 2 });
  try {
    const a = { id: 'a' }, b = { id: 'b' };
    const p1 = fakePair(), p2 = fakePair(), p3 = fakePair(), pb = fakePair();
    hub.subscribe(p1.req, p1.res, a);
    hub.subscribe(p2.req, p2.res, a);
    hub.subscribe(pb.req, pb.res, b);
    assert.equal(p1.res.status, 200);
    assert.equal(p1.res.headers['X-Accel-Buffering'], 'no');
    assert.match(p1.res.out, /event: connect\ndata: \{"clientId":"rt/);

    hub.subscribe(p3.req, p3.res, a);   // a third for `a`: the oldest makes room
    assert.equal(p1.res.writableEnded, true);
    assert.equal(hub.count(), 3);

    assert.equal(hub.publish(u => u.id === 'a', 'checkin', { x: 1 }), 2);
    assert.match(p3.res.out, /event: checkin\ndata: \{"x":1\}\n\n$/);
    assert.doesNotMatch(pb.res.out, /checkin/);

    p2.req.emit('close');
    assert.equal(hub.count(), 2);

    b.disabled = true;
    hub.publish(() => true, 'checkin', {});
    assert.equal(pb.res.writableEnded, true, 'a disabled profile loses its open stream');
    assert.equal(hub.count(), 1);
  } finally { hub.close(); }
});
