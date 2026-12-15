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

test('workouts: one workout logged among 300 writes that workout, the changed setting and the meta row, meta last', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  const doc = storedState(300);
  s.write(KEY, JSON.stringify(doc));
  await s.idle();
  const from = pb.requests.length;
  const next = JSON.parse(JSON.stringify(doc));
  next.workouts.push(workout(300, 'app'));
  next.exWeights = { '0001': { w: 22.5 } };
  Object.assign(next, { _rev: 3, _wid: 'c1b2c3d4e5f60718', _wids: [...doc._wids, doc._wid], _ts: T + 400 * DAY });
  s.write(KEY, JSON.stringify(next));
  await s.idle();
  const w = recordWrites(pb, from);
  assert.deepEqual(w.map(r => collOfPath(r.path)).sort(), ['workout_settings', 'workout_state', 'workouts']);
  assert.equal(collOfPath(w.at(-1).path), 'workout_state', 'the revision moves last');
  assert.equal((await open(pb)).read(KEY), JSON.stringify(next));
});

test('workouts: an edited weigh-in, a removed routine, a reorder: only those rows', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  const doc = storedState(20);
  doc.routines.push({ id: 'r2', name: 'B', ex: [] }, { id: 'r3', name: 'C', ex: [] });
  s.write(KEY, JSON.stringify(doc));
  await s.idle();
  const from = pb.requests.length;
  const next = JSON.parse(JSON.stringify(doc));
  next.bodyweight[0].w = 79;
  next.routines = [next.routines[2], next.routines[0]];       // r2 gone, r3 moved first
  next._rev = 3;
  s.write(KEY, JSON.stringify(next));
  await s.idle();
  const w = recordWrites(pb, from);
  assert.deepEqual(w.map(r => r.method + ' ' + collOfPath(r.path)).sort(),
    ['DELETE routines', 'PATCH bodyweight', 'PATCH routines', 'PATCH workout_state']);
  assert.equal((await open(pb)).read(KEY), JSON.stringify(next));
});

test('workouts: rewriting the same document after a restart sends nothing', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  const text = JSON.stringify(storedState(50));
  s.write(KEY, text);
  await s.idle();
  const s2 = await open(pb);
  const from = pb.requests.length;
  s2.write(KEY, text);
  await s2.idle();
  assert.equal(recordWrites(pb, from).length, 0);
});

test('workouts: a column changed behind the API\'s back wins, is logged, and the row is rewritten next time', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  const doc = storedState();
  s.write(KEY, JSON.stringify(doc));
  await s.idle();
  const tok = (await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json()).token;
  const bw = row(pb, 'bodyweight', U1 + '/2026-07-20');
  assert.equal((await fetch(`${pb.url}/api/collections/bodyweight/records/${bw.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify({ w: 80.1 }) })).status, 200);
  const errors = [];
  const s2 = await open(pb, { log: { ...silent, log: m => errors.push(m), warn: m => errors.push(m), error: m => errors.push(m) } });
  const got = JSON.parse(s2.read(KEY));
  assert.equal(got.bodyweight[0].w, 80.1);
  assert.ok(errors.some(m => /bodyweight\/user-one-0000001\/2026-07-20 was changed outside the API; its columns are used/.test(m)), errors.join('\n'));
  const from = pb.requests.length;
  s2.write(KEY, JSON.stringify(got));
  await s2.idle();
  assert.deepEqual(recordWrites(pb, from).map(r => collOfPath(r.path)), ['bodyweight']);
  assert.equal(row(pb, 'bodyweight', U1 + '/2026-07-20').raw, JSON.stringify(got.bodyweight[0]));
});

const suToken = async pb => (await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json()).token;
// A PocketBase as #2's release left it: users and the typed records in place, workout_state a blob collection.
async function seedOldStates(pb, states) {
  (await withUser(pb)).close();
  const tok = await suToken(pb);
  const c = (m, p, b) => fetch(pb.url + p, { method: m, headers: { 'content-type': 'application/json', Authorization: tok }, body: b && JSON.stringify(b) });
  assert.equal((await c('DELETE', '/api/collections/workout_state')).status, 204);
  await c('POST', '/api/collections', { name: 'workout_state', type: 'base', fields: [{ name: 'key', type: 'text', required: true, max: 4000 }, { name: 'pos', type: 'number' }, { name: 'raw', type: 'text', max: 16777216 }, { name: 'data', type: 'json', maxSize: 16777216 }, { name: 'created', type: 'autodate', onCreate: true, onUpdate: false }, { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }], indexes: ['CREATE UNIQUE INDEX idx_workout_state_key ON workout_state (`key`)'] });
  for (const [uid, raw] of Object.entries(states)) {
    let data = null; try { data = JSON.parse(raw); } catch { /* kept as text only */ }
    assert.equal((await c('POST', '/api/collections/workout_state/records', { key: uid, pos: 0, raw, data })).status, 200);
  }
}
const OLD = () => ({ [U1]: JSON.stringify(storedState(30)), 'gone-user-000001': JSON.stringify({ unit: 'kg', workouts: [{ id: 'x', d: '2026-01-01' }] }), 'spaced-user-0001': JSON.stringify({ b: 1, a: [1] }, null, 2) });

test('conversion: old workout_state blobs become typed rows, the same text, a backup first, the source gone', async t => {
  const pb = await fake(t);
  const old = OLD();
  await seedOldStates(pb, old);
  const logs = [];
  const s = await open(pb, { log: { ...silent, log: m => logs.push(m) } });
  for (const [uid, raw] of Object.entries(old)) assert.equal(s.read(`state-${uid}.json`), JSON.stringify(JSON.parse(raw)), uid);
  assert.equal(pb.collection('workout_state_pre_workouts'), null);
  assert.ok(pb.collection('workout_state').fields.some(f => f.name === 'extra'));
  assert.equal(row(pb, 'workouts', U1 + '/w0').user, U1);
  assert.equal(row(pb, 'workouts', 'gone-user-000001/x').user, '', 'an account that is gone: no relation');
  assert.equal(pb.backups().filter(b => /^pre_workouts_\d{8}_\d{6}\.zip$/.test(b)).length, 1);
  assert.ok(logs.some(m => /^pocketbase: workout_state is now typed \(3 profiles, \d+ rows\)$/.test(m)), logs.join('\n'));
  const before = pb.requests.length;
  await open(pb);                                      // nothing left to convert, no second backup
  assert.equal(pb.backups().length, 1);
  assert.equal(recordWrites(pb, before).length, 0);
});

test('conversion: a restart after a cut-off copy, or before the source was deleted, finishes it', async t => {
  const pb = await fake(t);
  const old = OLD();
  await seedOldStates(pb, old);
  let n = 0;
  pb.fault({ count: 1, status: 500, when: r => r.method === 'POST' && r.path === '/api/collections/workouts/records' && ++n === 10 });
  await assert.rejects(open(pb));
  assert.ok(pb.collection('workout_state_pre_workouts'), 'source kept');
  const posts = pb.requests.filter(r => r.method === 'POST' && r.path === '/api/collections/workouts/records').length;
  const at = pb.requests.length;
  pb.fault({ count: 1, status: 500, when: r => r.method === 'DELETE' && r.path === '/api/collections/workout_state_pre_workouts' });
  await assert.rejects(open(pb));
  const resent = pb.requests.filter(r => r.method === 'POST' && r.path === '/api/collections/workouts/records').length - posts;
  assert.ok(resent < 30, 'only what was missing is sent again: ' + resent);
  // and what was already copied is not sent again either (review B, M-3)
  assert.equal(pb.requests.slice(at).filter(r => r.method === 'PATCH' && r.path.startsWith('/api/collections/workouts/records/')).length, 0, 'no copied row patched again');
  const at2 = pb.requests.length;
  const s = await open(pb);
  assert.equal(recordWrites(pb, at2).filter(r => !r.path.startsWith('/api/collections/users/')).length, 0, 'the last run only reads back and deletes');
  assert.equal(s.read(`state-${U1}.json`), old[U1]);
  assert.equal(pb.collection('workout_state_pre_workouts'), null);
});

test('conversion: a copy that does not read back the same leaves the source and names it', async t => {
  const pb = await fake(t);
  const old = OLD();                                   // once: sampleState stamps the time of the call
  await seedOldStates(pb, old);
  pb.tamper('bodyweight', r => { r.w = 99; });
  await assert.rejects(open(pb), /^Error: pocketbase: workout_state did not copy over \(user-one-0000001, first difference at bodyweight\/user-one-0000001\/2026-07-20\); nothing deleted, restart to try again$/);
  assert.equal(pb.rows('workout_state_pre_workouts').length, 3);
  pb.tamper('bodyweight', null);
  assert.equal((await open(pb)).read(`state-${U1}.json`), old[U1]);
});

test('conversion: a source that is not JSON stops the start, naming it; a foreign _pre_workouts too', async t => {
  const pb = await fake(t);
  await seedOldStates(pb, { [U1]: '{"unit":' });
  await assert.rejects(open(pb), /pocketbase: workout_state_pre_workouts\/user-one-0000001 is not valid JSON and cannot be moved into typed rows; nothing was deleted/);
  assert.equal(pb.rows('workout_state_pre_workouts').length, 1);
  const pb2 = await fake(t);
  (await withUser(pb2)).close();
  const tok = await suToken(pb2);
  await fetch(pb2.url + '/api/collections', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify({ name: 'workout_state_pre_workouts', type: 'base', fields: [{ name: 'title', type: 'text' }] }) });
  await assert.rejects(open(pb2), /^Error: pocketbase: a collection named workout_state_pre_workouts exists and is not the old workout_state collection: rename or remove it in the dashboard$/);
});

test('conversion: a backup that cannot be made is a warning, and the conversion goes on', async t => {
  const pb = await fake(t);
  const old = OLD();
  await seedOldStates(pb, old);
  pb.fault({ count: 1, status: 500, when: r => r.method === 'POST' && r.path === '/api/backups' });
  const warns = [];
  const s = await open(pb, { log: { ...silent, warn: m => warns.push(m) } });
  assert.ok(warns.some(m => /could not make a backup before converting the workouts/.test(m)));
  assert.equal(s.read(`state-${U1}.json`), old[U1]);
});

test('conversion: an old workout_state next to an existing workout_state_pre_workouts stops with what to do, changing nothing (review B, M-2)', async t => {
  const pb = await fake(t);
  await seedOldStates(pb, { [U1]: JSON.stringify({ unit: 'kg' }) });
  const tok = await suToken(pb);
  const c = (m, p, b) => fetch(pb.url + p, { method: m, headers: { 'content-type': 'application/json', Authorization: tok }, body: b && JSON.stringify(b) });
  assert.equal((await c('POST', '/api/collections', { name: 'workout_state_pre_workouts', type: 'base', fields: [{ name: 'key', type: 'text', required: true, max: 4000 }, { name: 'pos', type: 'number' }, { name: 'raw', type: 'text', max: 16777216 }, { name: 'data', type: 'json', maxSize: 16777216 }] })).status, 200);
  const before = pb.requests.length;
  await assert.rejects(open(pb), /^Error: pocketbase: workout_state \(the old kind\) and workout_state_pre_workouts both exist: a conversion stopped part-way and workout_state was made again since\. Nothing was changed\. Keep the one with the profiles you want, rename or remove the other in the dashboard, then restart \(or restore the pre_workouts_\*\.zip backup\)$/);
  assert.ok(pb.collection('workout_state').fields.some(f => f.name === 'data'), 'the old collection is left as it was');
  assert.equal(pb.rows('workout_state').length, 1);
  assert.equal(pb.requests.slice(before).filter(r => r.method !== 'GET' && r.path.startsWith('/api/collections/workout_state')).length, 0);
  assert.equal(pb.backups().length, 0, 'no backup either: nothing is about to change');
});

test('workouts: a row saved before its account was known gets its user link on a later push (review B, M-4)', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('db.json', JSON.stringify({ users: [], subs: [], invites: [] }));
  const doc = storedState(3);
  s.write(KEY, JSON.stringify(doc));
  await s.idle();
  assert.equal(row(pb, 'workouts', U1 + '/w0').user, '', 'no account yet: no link');
  s.write('db.json', DB);
  await s.idle();
  doc.workouts.push({ id: 'w-new', d: '2026-12-01', start: T, entries: [] });
  const text = JSON.stringify(doc);
  s.write(KEY, text);
  await s.idle();
  for (const [coll, key] of [['workouts', U1 + '/w0'], ['workouts', U1 + '/w-new'], ['routines', U1 + '/r1'], ['workout_settings', U1 + '/unit'], ['workout_state', U1]]) {
    assert.equal(row(pb, coll, key).user, U1, `${coll}/${key} linked`);
  }
  assert.equal((await open(pb)).read(KEY), text);
});

// Task 8, on the real binary: `sort=pos,key` made PocketBase sort a whole 42,000-row workouts table
// for every page of 500 (60 s of a 71 s start-up); by `id` (its primary key) the same listing took
// 4 s. Rows are listed by id and put in pos, key order here.
test('start-up lists rows by id, not by pos,key, and still puts each list in its order', async t => {
  const pb = await fake(t);
  const s = await withUser(pb);
  const doc = storedState(6);
  s.write(KEY, JSON.stringify(doc));
  await s.idle();
  // Moved rows get new positions, so id order and pos order differ.
  doc.workouts.reverse(); doc.workouts.splice(2, 0, { id: 'w-mid', d: '2026-12-01', start: T, entries: [] });
  doc.routines.push({ id: 'r2', name: 'B', ex: [] }, { id: 'r0', name: 'Z', ex: [] });
  const text = JSON.stringify(doc);
  s.write(KEY, text);
  await s.idle();
  const from = pb.requests.length;
  const again = await open(pb);
  assert.equal(again.read(KEY), text);
  const lists = pb.requests.slice(from).filter(r => r.method === 'GET' && /\/records\?/.test(r.path));
  assert.ok(lists.length > 0);
  assert.deepEqual(lists.filter(r => /[?&]sort=(?!id(&|$))/.test(r.path)).map(r => r.path), [], 'every listing sorted by id');
});
