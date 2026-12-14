/* storage.js: workout state documents (state-<uid>.json) as typed PocketBase rows, against the fake
   (sub-project 3, docs/superpowers/specs/2026-12-14-pocketbase-workouts-design.md). Every state
   document is compared as a string: the sync (sync-stamps.js) compares JSON text, key order included. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPocketBaseStorage } from '../storage.js';
import { startFakePocketBase } from './helpers/fake-pocketbase.js';
import { sampleState } from './helpers.mjs';
import { stampPut } from '../sync-stamps.js';

const silent = { log() {}, warn() {}, error() {} };
async function fake(t, opts) { const pb = await startFakePocketBase(opts); t.after(() => pb.close()); return pb; }
const open = (pb, extra = {}) => createPocketBaseStorage({ url: pb.url, email: pb.email, password: pb.password, log: silent, waitMs: 2000, ...extra });
const row = (pb, coll, key) => pb.rows(coll).find(r => r.key === key);
const recordWrites = (pb, from = 0) => pb.requests.slice(from).filter(r => r.method !== 'GET' && r.path.includes('/records'));
const collOfPath = p => p.split('/')[3];
const U1 = 'user-one-0000001';
const KEY = `state-${U1}.json`;
const T = 1765706400000, DAY = 86400000;
const DB = JSON.stringify({ users: [{ id: U1, name: 'A', email: 'a@x.io' }], subs: [], invites: [] });

function workout(i, order = 'web') {
  const w = { id: 'w' + i, d: new Date(T + i * DAY).toISOString().slice(0, 10), start: T + i * DAY, end: T + i * DAY + 3600000,
    routineIds: ['r1'], routineId: 'r1', name: 'Full body A', bw: 80,
    entries: [{ id: '0001', sets: [{ w: 20, r: 10, done: true }, { w: 22.5, r: 8, done: true, rpe: 9 }], topW: 22.5, target: { sets: 3, reps: 10, weight: 20 } }],
    prs: [], _ts: T + i * DAY + 1 };
  // The Flutter app keeps its own key order: storage must hand back whichever it was given.
  return order === 'web' ? w : Object.fromEntries(Object.entries(w).reverse());
}
// A document as PUT /api/data stores it after an older app's push: _prior, _unstamped, deleted, edited.
function storedState(n = 3) {
  const first = sampleState({ workouts: Array.from({ length: n }, (_, i) => workout(i, i % 2 ? 'app' : 'web')) });
  Object.assign(first, { _rev: 1, _wid: 'a1b2c3d4e5f60718', _wids: [] });
  const next = JSON.parse(JSON.stringify(first));
  next.unit = 'lb'; next.bodyweight = next.bodyweight.slice(1); next.routines[0].name = 'Full body B';
  stampPut(first, next, { overRead: true, stamped: false, now: T + 100 * DAY });
  Object.assign(next, { _rev: 2, _wid: 'b1b2c3d4e5f60718', _wids: ['a1b2c3d4e5f60718'], _ts: T + 100 * DAY });
  return next;
}
async function withUser(pb) { const s = await open(pb); s.write('db.json', DB); await s.idle(); return s; }

test('workouts: a state document comes back as the same string after a restart, its rows typed', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  const text = JSON.stringify(storedState());
  s.write(KEY, text);
  assert.equal(s.read(KEY), text);
  await s.idle();
  const again = await open(pb);
  assert.equal(again.read(KEY), text);
  assert.ok(again.keys('state-').includes(KEY));
  const w0 = row(pb, 'workouts', U1 + '/w0');
  assert.equal(w0.user, U1); assert.equal(w0.ref, 'w0'); assert.equal(w0.start, '2025-12-14 10:00:00.000Z');
  assert.equal(w0.raw, JSON.stringify(JSON.parse(text).workouts[0]));
  assert.equal(row(pb, 'bodyweight', U1 + '/2026-07-20').w, 78.5);
  assert.equal(row(pb, 'workout_state', U1).rev, 2);
  assert.equal(row(pb, 'workout_settings', U1 + '/unit').extra.value, 'lb');
  assert.ok(row(pb, 'workout_settings', U1 + '/_prior'));
  assert.equal(pb.rows('documents').some(r => r.key.startsWith('state-')), false);
  assert.equal(pb.collection('workout_state').fields.some(f => f.name === 'data'), false, 'typed, not a blob');
});

test('workouts: odd state documents (old files) come back as the same string', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  const docs = { 'state-u1.json': '{}', 'state-u2.json': '{"_rev":1}', 'state-u3.json': '[1,2]',
    'state-u4.json': '{"workouts":null,"bodyweight":[1],"z":{"b":1,"a":2},"routines":[{"id":"r","ex":[]},{"id":"r"}]}' };
  for (const [k, v] of Object.entries(docs)) s.write(k, v);
  await s.idle();
  const again = await open(pb);
  for (const [k, v] of Object.entries(docs)) assert.equal(again.read(k), v, k);
});

test('workouts: remove deletes every row of the profile; deleting the user cascades', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  s.write(KEY, JSON.stringify(storedState()));
  s.write('state-user-two-0000002.json', '{"unit":"kg","workouts":[{"id":"x"}]}');
  await s.idle();
  s.remove(KEY);
  await s.idle();
  for (const c of ['workout_state', 'workouts', 'routines', 'bodyweight', 'workout_settings']) assert.equal(pb.rows(c).filter(r => r.key.startsWith(U1)).length, 0, c);
  assert.equal((await open(pb)).read(KEY), null);
  assert.equal((await open(pb)).read('state-user-two-0000002.json'), '{"unit":"kg","workouts":[{"id":"x"}]}');
  // A user deleted with rows still pointing at it (a delete made in the dashboard): the cascade removes them.
  s.write(KEY, JSON.stringify(storedState()));
  s.write('db.json', JSON.stringify({ users: [], subs: [], invites: [] }));
  await s.idle();
  for (const c of ['workout_state', 'workouts', 'routines', 'bodyweight', 'workout_settings']) assert.equal(pb.rows(c).filter(r => r.user === U1).length, 0, c);
});

test('workouts: ids holding quotes, backslashes, newlines, slashes and emoji are row keys that work', async t => {
  // Row keys carry the client's id text: the key='…' filter (a create that finds its row already
  // there, written by another process) must find them, and grouping by the uid before the first `/` holds.
  const pb = await fake(t);
  const s = await withUser(pb);
  const other = await open(pb);                        // loaded before s writes: knows no ids
  const ids = ["it's", 'back\\slash', 'new\nline', 'a/b/c', 'emoji 💪', '"quoted"'];
  const text = JSON.stringify({ unit: 'kg', workouts: ids.map(id => ({ id, d: '2026-01-01' })), routines: [{ id: "r'1", name: 'x' }] });
  s.write(KEY, text);
  await s.idle();
  other.write(KEY, text.replace('"kg"', '"lb"'));
  await other.idle();
  assert.equal(other.health().rejected, 0);
  for (const id of ids) assert.equal(pb.rows('workouts').filter(r => r.key === U1 + '/' + id).length, 1, id);
  assert.equal((await open(pb)).read(KEY), text.replace('"kg"', '"lb"'));
});

test('workouts: lone surrogates (a name cut mid-emoji) are stored, read back as the same string, nothing refused', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  const doc = storedState(2);
  doc.routines[0].name = 'Push \ud83d';
  doc.workouts.push({ id: 'w\udc00', d: '2026-01-01', start: T, entries: [{ id: '0001', note: 'x\ud800' }] });
  doc['odd\ud83d'] = { 'k\udfff': 1 };
  const text = JSON.stringify(doc);
  s.write(KEY, text);
  await s.idle();
  assert.equal(s.health().rejected, 0);
  assert.equal((await open(pb)).read(KEY), text);
  // The fake refuses a lone surrogate, as the binary does: the rows were stored with blank columns.
  assert.equal(row(pb, 'routines', U1 + '/r1').name, '');
  assert.deepEqual(row(pb, 'routines', U1 + '/r1').extra, { '~raw': true });
});
