/* The sync on typed workout rows, end to end (sub-project 3,
 * docs/superpowers/specs/2026-12-14-pocketbase-workouts-design.md): one script of pushes and
 * reads run against two real server.js children, one on STORAGE=json and one on
 * STORAGE=pocketbase against the fake, both on the same driven clock (test/fake-clock.mjs). Every
 * answer is compared as text, key order included, because the sync (sync-stamps.js) compares
 * JSON text; the PocketBase child is restarted between steps, so what it answers after a restart
 * is what it read back from its rows. Write ids are random, so each server's are renamed W1, W2,
 * ... in order of first appearance before comparing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort, sampleState } from './helpers.mjs';
import { startFakePocketBase } from './helpers/fake-pocketbase.js';
import { hashPassword } from '../password.js';
import { createPocketBaseStorage } from '../storage.js';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'http://localhost:8080';
const UID = 'Athlete_sam_0001', EMAIL = 'sam@x.test', PASSWORD = 'sam password 1';
const KEY = `state-${UID}.json`;
const DAY = 86400000;
// Near the real time, so the session a sign-in hands out (stamped at the real time) is still valid.
const T = Math.floor(Date.now() / 60000) * 60000;
const silent = { log() {}, warn() {}, error() {} };

function workout(i, order = 'web') {
  const start = T - (10 - i) * DAY;
  const w = { id: 'w' + i, d: new Date(start).toISOString().slice(0, 10), start, end: start + 3600000,
    routineIds: ['r1'], routineId: 'r1', name: 'Full body A', bw: 80,
    entries: [{ id: '0001', sets: [{ w: 20, r: 10, done: true }, { w: 22.5, r: 8, done: true, rpe: 9 }], topW: 22.5, target: { sets: 3, reps: 10, weight: 20 } }],
    prs: [], _ts: start + 1 };
  // The Flutter app keeps its own key order.
  return order === 'web' ? w : Object.fromEntries(Object.entries(w).reverse());
}

async function start(t, { dataDir, pb }) {
  const env = { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN, STAFF_ONLY_WEB: '0', PASSWORD_LOGIN: '1', INVITE_ONLY: '0', ADMIN_UIDS: '' };
  if (pb) Object.assign(env, { STORAGE: 'pocketbase', POCKETBASE_URL: pb.url, PB_ADMIN_EMAIL: pb.email, PB_ADMIN_PASSWORD: pb.password, PB_BACKUP_CRON: '' });
  else Object.assign(env, { STORAGE: 'json' });
  const child = spawn(process.execPath, ['--import', './test/fake-clock.mjs', 'server.js'], { cwd: API, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env });
  const h = { log: '', child };
  child.stdout.on('data', d => h.log += d); child.stderr.on('data', d => h.log += d);
  // A killed child has signalCode set and exitCode null.
  h.stop = () => new Promise(r => { if (child.exitCode != null || child.signalCode != null) return r(); child.once('exit', r); child.kill('SIGKILL'); });
  t.after(h.stop);
  h.port = await boundPort(child, () => h.log);
  // Set the server's clock and wait until it has taken.
  h.clock = now => new Promise(resolve => {
    const done = m => { if (m && m.now === now) { child.off('message', done); resolve(); } };
    child.on('message', done);
    child.send({ now });
  });
  h.raw = (method, p, body, token) => fetch(`http://127.0.0.1:${h.port}${p}`, { method,
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, text: await r.text() }));
  h.signIn = async () => {
    const r = await h.raw('POST', '/api/login/password', { identifier: EMAIL, password: PASSWORD, token: true });
    assert.equal(r.status, 200, h.log);
    return JSON.parse(r.text).token;
  };
  return h;
}

const HEX = /"([0-9a-f]{16})"/g;
const mapper = () => { const m = new Map(); return text => text.replace(HEX, (_, x) => { if (!m.has(x)) m.set(x, 'W' + (m.size + 1)); return '"' + m.get(x) + '"'; }); };
const clone = v => JSON.parse(JSON.stringify(v));

test('the sync answers the same on json and on typed PocketBase rows, through restarts; the stored texts match', async t => {
  const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pbwk-seed-'));
  const dirs = [seedDir];
  t.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
  const created = new Date(T - 30 * DAY).toISOString();
  fs.writeFileSync(path.join(seedDir, 'db.json'), JSON.stringify({
    users: [{ id: UID, name: 'Sam', email: EMAIL, created, pw: { h: await hashPassword(PASSWORD), set: created } }], subs: [], invites: []
  }));
  const dirOf = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pbwk-'));
    dirs.push(d);
    for (const f of fs.readdirSync(seedDir)) fs.copyFileSync(path.join(seedDir, f), path.join(d, f));
    return d;
  };
  const emptyDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pbwk-empty-')); dirs.push(d); return d; };
  const pb = await startFakePocketBase(); t.after(() => pb.close());

  const jsDir = dirOf();
  const js = await start(t, { dataDir: jsDir });
  let pbs = await start(t, { dataDir: dirOf(), pb });
  const tok = { js: await js.signIn(), pb: await pbs.signIn() };
  const norm = { js: mapper(), pb: mapper() };
  const restart = async () => {
    await pbs.stop();
    pbs = await start(t, { dataDir: emptyDir(), pb });
    tok.pb = await pbs.signIn();
  };
  // Per-server memory of what each "device" holds, keyed 'js' / 'pb'.
  const mem = { js: {}, pb: {} };
  async function both(step, fn) {
    for (const h of [js, pbs]) await h.clock(T + step * 60000);
    const a = await fn(js, tok.js, mem.js), b = await fn(pbs, tok.pb, mem.pb);
    assert.equal(b.status, a.status, 'step ' + step + ': ' + a.text + '\n' + b.text + '\n' + pbs.log);
    assert.equal(norm.pb(b.text), norm.js(a.text), 'step ' + step);
    return [a, b];
  }
  const first = sampleState({ workouts: [workout(0), workout(1, 'app'), workout(2)] });
  const userRows = coll => pb.rows(coll).filter(r => r.key === UID || r.key.startsWith(UID + '/'));

  // 1. A stamped app pushes the profile.
  const ok = ([a]) => assert.equal(a.status, 200, a.text);
  ok(await both(1, (h, tk) => h.raw('PUT', '/api/data', { state: first, stamped: true, baseRev: 0 }, tk)));
  // 2. Read back.
  await both(2, async (h, tk, m) => { const r = await h.raw('GET', '/api/data', null, tk); m.read2 = JSON.parse(r.text); return r; });
  // 3. An older app (stamps nothing) changes a setting, renames a routine, removes a weigh-in, adds a workout.
  ok(await both(3, async (h, tk, m) => {
    const s = clone(m.read2.state);
    s.unit = 'lb'; s.routines[0].name = 'Full body B'; s.bodyweight = s.bodyweight.slice(1);
    const added = workout(3); delete added._ts;
    s.workouts.push(added);
    m.copy3 = s;
    const r = await h.raw('PUT', '/api/data', { state: s, stamped: false, baseRev: m.read2.rev }, tk);
    m.told3 = JSON.parse(r.text).rev;
    return r;
  }));
  // 4. Restart the PocketBase server; the revision and the document come back the same.
  await restart();
  await both(4, (h, tk) => h.raw('GET', '/api/data/rev', null, tk));
  await both(4, (h, tk) => h.raw('GET', '/api/data', null, tk));
  // 5. The same older app again, over the revision it was told, from its own copy (it never read
  //    the stamps): sync-stamps' `_unstamped` fingerprint and `_prior` path.
  ok(await both(5, (h, tk, m) => {
    const s = clone(m.copy3);
    s.unit = 'st'; s.routines[0].name = 'Full body C';
    return h.raw('PUT', '/api/data', { state: s, stamped: false, baseRev: m.told3 }, tk);
  }));
  assert.ok(userRows('workout_settings').some(r => r.name === '_prior'), 'a _prior row after step 5');
  // 6. A stamped push over a stale revision: 409 with the document.
  const [six] = await both(6, (h, tk, m) => h.raw('PUT', '/api/data', { state: clone(m.read2.state), stamped: true, baseRev: 1 }, tk)
    .then(r => { m.conflict = JSON.parse(r.text); return r; }));
  assert.equal(six.status, 409);
  // 7. Restart; a reset (empty lists, resetAt) over the current revision.
  await restart();
  ok(await both(7, (h, tk, m) => {
    const s = clone(m.conflict.state);
    Object.assign(s, { resetAt: T + 7 * 60000, workouts: [], routines: [], bodyweight: [] });
    return h.raw('PUT', '/api/data', { state: s, stamped: true, baseRev: m.conflict.rev }, tk);
  }));
  // 8. Restart; read back.
  await restart();
  const [eight] = await both(8, (h, tk) => h.raw('GET', '/api/data', null, tk));
  assert.deepEqual(JSON.parse(eight.text).state.workouts, []);
  assert.equal(userRows('workouts').length, 0, 'no workout rows after the reset');

  await js.stop(); await pbs.stop();
  const jsText = fs.readFileSync(path.join(jsDir, KEY), 'utf8');
  const store = await createPocketBaseStorage({ url: pb.url, email: pb.email, password: pb.password, log: silent, waitMs: 2000 });
  const pbText = store.read(KEY);
  assert.equal(typeof pbText, 'string');
  assert.equal(norm.pb(pbText), norm.js(jsText), 'the stored texts');
});
