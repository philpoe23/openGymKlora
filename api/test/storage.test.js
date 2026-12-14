/* storage.js: the files under DATA_DIR, and PocketBase as a write-through store (against the
   in-process fake in helpers/fake-pocketbase.js, whose answers were checked against a real
   PocketBase v0.40.6), plus the one-time move of DATA_DIR into PocketBase. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileStorage, createPocketBaseStorage, migrateFiles, openStorage, COLLECTIONS } from '../storage.js';
import { startFakePocketBase } from './helpers/fake-pocketbase.js';

const silent = { log() {}, warn() {}, error() {} };
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const readAll = s => new Promise((res, rej) => { const parts = []; s.on('data', d => parts.push(d)).on('end', () => res(Buffer.concat(parts))).on('error', rej); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fake(t, opts) { const pb = await startFakePocketBase(opts); t.after(() => pb.close()); return pb; }
const open = (pb, extra = {}) => createPocketBaseStorage({ url: pb.url, email: pb.email, password: pb.password, log: silent, waitMs: 2000, ...extra });
const writesSeen = pb => pb.requests.filter(r => r.method !== 'GET' && r.path.includes('/records')).length;
const row = (pb, coll, key) => pb.rows(coll).find(r => r.key === key);
// User ids as the API makes them: they are PocketBase record ids of the users auth collection (15-32 chars).
const [U1, U2, U3] = ['user-one-0000001', 'user-two-0000002', 'user-three-00003'];
const parsedLines = t => t.trim().split('\n').map(l => JSON.parse(l));

/* ------------------------------------------------------------------ files */

test('files: read, write, append, remove, version', t => {
  const s = createFileStorage(tmp(t));
  assert.equal(s.kind, 'json');
  assert.equal(s.read('db.json'), null);
  assert.equal(s.version('db.json'), null);
  s.write('db.json', '{"users":[]}');
  assert.equal(s.read('db.json'), '{"users":[]}');
  const v1 = s.version('db.json');
  assert.ok(v1);
  s.write('db.json', '{"users":[1]}');
  assert.notEqual(s.version('db.json'), v1);
  s.append('audit.log', '{"id":1}');
  s.append('audit.log', '{"id":2}');
  assert.equal(s.read('audit.log'), '{"id":1}\n{"id":2}\n');
  s.remove('db.json');
  s.remove('db.json');                 // already gone: no throw
  assert.equal(s.read('db.json'), null);
  assert.throws(() => s.read('../etc/passwd'), /bad storage key/);
  assert.throws(() => s.write('a/../b', '{}'), /bad storage key/);
  assert.equal(s.health().ok, true);
});

test('files: keys, folders, removePrefix, blobs', async t => {
  const dir = tmp(t);
  const s = createFileStorage(dir);
  s.write('state-u1.json', '{}');
  s.write('state-u2.json', '{}');
  s.write('db.json', '{}');
  s.write('photos/u1/index.json', '{}');
  s.write('photos/u10/index.json', '{}');
  fs.writeFileSync(path.join(dir, 'state-u3.json.tmp'), '');
  assert.deepEqual(s.keys('state-').sort(), ['state-u1.json', 'state-u2.json']);
  assert.deepEqual(s.keys('photos/u1/'), ['photos/u1/index.json']);
  assert.deepEqual(s.folders('photos/').sort(), ['u1', 'u10']);
  assert.deepEqual(s.keys('nothing/'), []);
  const buf = Buffer.from([1, 2, 3, 4]);
  s.putBlob('photos/u1/a.jpg', buf);
  const b = await s.blob('photos/u1/a.jpg');
  assert.equal(b.size, 4);
  assert.deepEqual(await readAll(b.stream()), buf);
  assert.equal(await s.blob('photos/u1/none.jpg'), null);
  s.removeBlob('photos/u1/a.jpg');
  assert.equal(await s.blob('photos/u1/a.jpg'), null);
  s.removePrefix('photos/u1/');
  assert.deepEqual(s.folders('photos/'), ['u10']);
  await s.idle();
});

/* ------------------------------------------------------------------ PocketBase */

test('pocketbase: start-up creates the collections, replaces the stock users one, sets backups', async t => {
  const pb = await fake(t);
  assert.equal(pb.collection('users').type, 'auth');
  const s = await open(pb);
  for (const name of COLLECTIONS) assert.equal(pb.collection(name)?.type, name === 'users' ? 'auth' : 'base', name);
  assert.ok(pb.collection('users').fields.some(f => f.name === 'key'), 'ours, not the stock one');
  assert.ok(pb.collection('files').fields.some(f => f.name === 'file' && f.protected));
  assert.equal(pb.settings().backups.cron, '0 3 * * *');
  assert.equal(pb.settings().meta.appName, 'Klora');
  assert.equal(s.read('db.json'), null);
  assert.deepEqual(s.keys(), []);
  assert.deepEqual(s.health(), { ok: true, pending: 0, rejected: 0 });
  await open(pb);                      // a second start finds everything in place
});

test('pocketbase: the typed record collections are created with relations to users', async t => {
  const pb = await fake(t);
  await open(pb);
  const usersId = pb.collection('users').id;
  for (const name of ['push_subscriptions', 'invites', 'bookings', 'programs', 'forms', 'exercise_videos', 'exercise_howtos', 'training', 'training_notes', 'training_messages', 'training_assignments', 'training_goals', 'form_responses']) {
    const c = pb.collection(name);
    assert.equal(c?.type, 'base', name);
    assert.ok(c.fields.some(f => f.name === 'extra'), name);
    assert.ok(!c.fields.some(f => f.name === 'raw'), name + ' has no raw');
  }
  assert.equal(pb.collection('bookings').fields.find(f => f.name === 'client').collectionId, usersId);
  assert.ok(pb.collection('bookings').indexes.some(i => /idx_bookings_rec_start/.test(i)));
  await open(pb);   // a second start changes nothing
});

test('pocketbase: a typed collection missing a field or a plain index gets it at start-up', async t => {
  const pb = await fake(t);
  await open(pb);
  const tok = await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json();
  const c = pb.collection('bookings');
  await fetch(pb.url + '/api/collections/bookings', { method: 'PATCH', headers: { 'content-type': 'application/json', Authorization: tok.token },
    body: JSON.stringify({ fields: c.fields.filter(f => f.name !== 'note'), indexes: c.indexes.filter(i => !/idx_bookings_rec_client/.test(i)) }) });
  const logs = [];
  await open(pb, { log: { ...silent, log: m => logs.push(m) } });
  assert.ok(pb.collection('bookings').fields.some(f => f.name === 'note'));
  assert.ok(pb.collection('bookings').indexes.some(i => /idx_bookings_rec_client/.test(i)));
  assert.equal(pb.collection('bookings').indexes.length, 3);
  assert.match(logs.join('\n'), /updated the bookings collection \(added note, index idx_bookings_rec_client\)/);
  const patches = () => pb.requests.filter(r => r.method === 'PATCH' && r.path.startsWith('/api/collections/') && !r.path.includes('/records')).length;
  const before = patches();
  await open(pb);
  assert.equal(patches(), before);
});

test('pocketbase: a foreign collection under one of our names stops the start', async t => {
  const pb = await fake(t, { withStockUsers: false });
  const r = await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) });
  const { token } = await r.json();
  await fetch(pb.url + '/api/collections', { method: 'POST', headers: { Authorization: token, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'training', fields: [{ name: 'title', type: 'text' }] }) });
  await assert.rejects(open(pb), /training already exists and is not one of ours/);
  assert.ok(pb.collection('training'));        // left alone
});

test('pocketbase: wrong superuser password is a clear error', async t => {
  const pb = await fake(t);
  await assert.rejects(open(pb, { password: 'nope' }), /superuser sign-in failed \(400\)/);
});

test('pocketbase: documents of every kind land in their collection and read back', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const docs = {
    'state-u1.json': { _rev: 2, workouts: [{ id: 'w1', sets: [1, 2] }] },
    'training-u1.json': { blocks: [{ z: 1, a: 2 }] },
    'photos/u1/index.json': { photos: [{ id: 'p1' }] },
    'bookings.json': { list: [] },
    'forms.json': [{ id: 'f1' }],
    'programs.json': { p: 1 }
  };
  for (const [k, v] of Object.entries(docs)) s.write(k, JSON.stringify(v));
  for (const [k, v] of Object.entries(docs)) assert.equal(s.read(k), JSON.stringify(v), 'read before idle: ' + k);
  await s.idle();
  assert.equal(row(pb, 'workout_state', 'u1').rev, 2);   // a state document is typed rows (sub-project 3)
  assert.equal(row(pb, 'workouts', 'u1/w1').raw, JSON.stringify(docs['state-u1.json'].workouts[0]));
  assert.deepEqual(row(pb, 'training', 'u1').extra.blocks, docs['training-u1.json'].blocks);   // the coaching record's own fields: no column holds `blocks`
  assert.equal(row(pb, 'training', 'u1').raw, undefined);
  assert.deepEqual(row(pb, 'photo_albums', 'u1').data, docs['photos/u1/index.json']);
  assert.deepEqual(row(pb, 'documents', 'meta:forms.json').data, { '~whole': docs['forms.json'] });   // not an object: kept whole in its meta row
  assert.deepEqual(s.keys('state-'), ['state-u1.json']);
  assert.deepEqual(s.folders('photos/'), ['u1']);
  assert.throws(() => s.write('x.json', 'not json'));
  const v = s.version('bookings.json');
  s.write('bookings.json', '{"list":[1]}');
  assert.notEqual(s.version('bookings.json'), v);
  s.remove('bookings.json');
  assert.equal(s.read('bookings.json'), null);
  assert.equal(s.version('bookings.json'), null);
  await s.idle();
  assert.equal(row(pb, 'documents', 'bookings.json'), undefined);
  assert.equal(row(pb, 'documents', 'meta:bookings.json'), undefined);

  const again = await open(pb);
  for (const [k, v] of Object.entries(docs)) if (k !== 'bookings.json') assert.deepEqual(JSON.parse(again.read(k)), v, 'reloaded: ' + k);
  assert.equal(again.read('bookings.json'), null);
});

test('pocketbase: each split document round-trips through PocketBase and a restart, columns typed', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('db.json', JSON.stringify({ users: [{ id: U1, name: 'A', email: 'a@x.io' }], subs: [], invites: [] }));
  const NOW = 1765706400000;
  const docs = {
    'bookings.json': { slots: [{ id: 'b_1', start: NOW, minutes: 30, kind: 'session', note: '', client: U1, by: 'client', bookedAt: NOW - 5, created: NOW - 9 }] },
    'programs.json': { programs: [{ id: 'p1', owner: U1, name: 'S', note: '', bundle: { opengym_plan: 1, routines: [{ ex: [] }] }, created: NOW, updated: NOW }] },
    'forms.json': { forms: [{ id: 'f1', title: 'T', description: '', fields: [], published: true, repeat: false, onboarding: false, created: NOW, updated: NOW }], seeded: true },
    'videos.json': { videos: { squat: { url: 'https://youtu.be/a', at: NOW } }, howto: { squat: { steps: ['a'], at: NOW } } },
    ['training-' + U1 + '.json']: { notes: [{ id: 'n1', text: 'x', at: NOW }], assignments: [], messages: [{ id: 'm1', from: 'client', text: 'hi', at: NOW }], goals: [], forms: [], seen: { trainer: 0, client: NOW }, intake: null, onboarded: 0 }
  };
  for (const [k, v] of Object.entries(docs)) s.write(k, JSON.stringify(v));
  for (const [k, v] of Object.entries(docs)) assert.deepEqual(JSON.parse(s.read(k)), v, 'before idle: ' + k);
  await s.idle();
  assert.equal(row(pb, 'bookings', 'b_1').client, U1);
  assert.equal(row(pb, 'bookings', 'b_1').start, '2025-12-14 10:00:00.000Z');   // NOW is 2025-12-14 10:00 UTC
  assert.deepEqual(row(pb, 'documents', 'meta:forms.json').data, { seeded: true });
  assert.equal(row(pb, 'training_messages', U1 + '/m1').from, 'client');
  assert.equal(row(pb, 'training', U1).user, U1);
  assert.equal(row(pb, 'documents', 'bookings.json'), undefined, 'no blob row any more');
  const again = await open(pb);
  for (const [k, v] of Object.entries(docs)) assert.deepEqual(JSON.parse(again.read(k)), v, 'reloaded: ' + k);
  assert.ok(again.keys('').includes('bookings.json'));
  again.remove('training-' + U1 + '.json');
  await again.idle();
  assert.equal(pb.rows('training_messages').length, 0);
  assert.equal(row(pb, 'training', U1), undefined);
  assert.equal((await open(pb)).read('training-' + U1 + '.json'), null);
});

test('pocketbase: one new booking among many, one new message, a program at the top: one row each', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const NOW = 1765706400000;
  const slots = Array.from({ length: 50 }, (_, i) => ({ id: 'b_' + i, start: NOW + i * 3600000, minutes: 30, kind: 'session', note: '', client: null, by: null, bookedAt: null, created: NOW }));
  s.write('bookings.json', JSON.stringify({ slots }));
  await s.idle();
  let before = writesSeen(pb);
  const mid = { ...slots[0], id: 'b_new', start: NOW + 25.5 * 3600000 };
  s.write('bookings.json', JSON.stringify({ slots: [...slots.slice(0, 26), mid, ...slots.slice(26)] }));
  await s.idle();
  assert.equal(writesSeen(pb) - before, 1);
  // A capped thread: the oldest drops, a new one arrives: one create, one delete.
  const msgs = Array.from({ length: 5 }, (_, i) => ({ id: 'm' + i, from: 'client', text: 't', at: NOW + i }));
  s.write('training-' + U1 + '.json', JSON.stringify({ messages: msgs }));
  await s.idle();
  before = writesSeen(pb);
  s.write('training-' + U1 + '.json', JSON.stringify({ messages: [...msgs.slice(1), { id: 'm5', from: 'trainer', text: 't', at: NOW + 5 }] }));
  await s.idle();
  assert.equal(writesSeen(pb) - before, 2);
  const progs = Array.from({ length: 5 }, (_, i) => ({ id: 'p' + i, owner: U1, name: 'n', note: '', bundle: { opengym_plan: 1, routines: [{ ex: [] }] }, created: NOW, updated: NOW }));
  s.write('programs.json', JSON.stringify({ programs: progs }));
  await s.idle();
  before = writesSeen(pb);
  s.write('programs.json', JSON.stringify({ programs: [{ ...progs[0], id: 'pnew' }, ...progs] }));
  await s.idle();
  assert.equal(writesSeen(pb) - before, 1);
  assert.deepEqual(JSON.parse((await open(pb)).read('programs.json')).programs.map(p => p.id), ['pnew', 'p0', 'p1', 'p2', 'p3', 'p4']);
});

test('pocketbase: rewriting split documents unchanged after a restart sends nothing', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const doc = JSON.stringify({ slots: [{ id: 'b_1', start: 1765706400000, minutes: 30, kind: 'session', note: '', client: null, by: null, bookedAt: null, created: 0 }] });
  s.write('bookings.json', doc);
  await s.idle();
  const s2 = await open(pb);
  const before = writesSeen(pb);
  s2.write('bookings.json', doc);
  await s2.idle();
  assert.equal(writesSeen(pb), before);
});

test('pocketbase: a coaching record whose account is gone still reads back, grouped by its key prefix', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const gone = 'gone-user-000009';
  const rec = { notes: [{ id: 'n1', text: 'x', at: 1765706400000 }], messages: [{ id: 'm1', from: 'trainer', text: 'hi', at: 1765706400000 }], seen: { trainer: 1, client: 0 } };
  s.write('training-' + gone + '.json', JSON.stringify(rec));
  await s.idle();
  assert.equal(row(pb, 'training_notes', gone + '/n1').user, '');      // no account: the relation is blank
  assert.equal(row(pb, 'training', gone).user, '');
  assert.deepEqual(JSON.parse((await open(pb)).read('training-' + gone + '.json')), rec);
});

test('pocketbase: rows of a split document without their meta row (a crash between writes) still read back', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('bookings.json', JSON.stringify({ slots: [{ id: 'b_1', start: 1765706400000, minutes: 30, kind: 'session', note: '', client: null, by: null, bookedAt: null, created: 0 }] }));
  await s.idle();
  const tok = (await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json()).token;
  await fetch(pb.url + '/api/collections/documents/records/' + row(pb, 'documents', 'meta:bookings.json').id, { method: 'DELETE', headers: { Authorization: tok } });
  const back = await open(pb);
  assert.deepEqual(JSON.parse(back.read('bookings.json')).slots.map(x => x.id), ['b_1']);
});

test('pocketbase: the load fallback: a split document still in a blob row (no longer made by the first open) reads back, and its next write replaces that row', async t => {
  const pb = await fake(t);
  await open(pb);
  const tok = (await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json()).token;
  const old = '{"slots":[{"id":"b_1","start":1765706400000}]}';
  await fetch(pb.url + '/api/collections/documents/records', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify({ key: 'bookings.json', pos: 0, raw: old, data: JSON.parse(old) }) });
  const s = await open(pb);
  assert.equal(s.read('bookings.json'), old);
  s.write('bookings.json', '{"slots":[{"id":"b_2","start":1765706400000}]}');
  await s.idle();
  assert.equal(row(pb, 'documents', 'bookings.json'), undefined);
  assert.deepEqual(pb.rows('bookings').map(r => r.key), ['b_2']);
  assert.deepEqual(JSON.parse((await open(pb)).read('bookings.json')), { slots: [{ id: 'b_2', start: 1765706400000 }] });
});

test('pocketbase: db.json becomes one row per item, order kept, removals delete the row', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const db = {
    users: [{ id: U2, name: 'Bea', email: 'bea@x.io' }, { id: U1, name: "O'Neil \\ A", email: 'a@x.io', admin: true }, { id: U3, name: 'Cy' }],
    creds: [{ id: 'c1', userId: U1, name: 'Pixel' }],
    subs: [{ endpoint: 'https://push.example/1', userId: U1 }],
    invites: [{ code: 'INV1', note: 'gym' }],
    deviceLinks: [{ h: 'abc', userId: U2, exp: 1 }],
    nextId: 7
  };
  s.write('db.json', JSON.stringify(db));
  await s.idle();
  const users = pb.rows('users');
  assert.equal(users.length, 3);
  assert.deepEqual(users.map(u => [u.key, u.name, u.email, u.admin, u.pos]),
    [[U2, 'Bea', 'bea@x.io', false, 0], [U1, "O'Neil \\ A", 'a@x.io', true, 1], [U3, 'Cy', '', false, 2]]);
  assert.deepEqual(row(pb, 'push_subscriptions', 'https://push.example/1').user, U1);
  assert.deepEqual(row(pb, 'invites', 'INV1').note, 'gym');
  // The passkey lists are no longer rows of their own: they stay in db.json, through db.extra.
  assert.equal(pb.collection('credentials'), null);
  assert.equal(pb.collection('device_links'), null);
  assert.deepEqual(row(pb, 'documents', 'db.extra').data, { nextId: 7, creds: db.creds, deviceLinks: db.deviceLinks });

  const back = await open(pb);
  assert.deepEqual(JSON.parse(back.read('db.json')), db);
  assert.deepEqual(JSON.parse(back.read('db.json')).users.map(u => u.id), [U2, U1, U3]);
  assert.ok(back.version('db.json'));

  // u1 leaves (by the user's own key — the one with a quote and backslash), u3 is renamed.
  const next = JSON.parse(back.read('db.json'));
  next.users = next.users.filter(u => u.id !== U1);
  next.users[1].name = 'Cyrus';
  back.write('db.json', JSON.stringify(next));
  await back.idle();
  assert.deepEqual(pb.rows('users').map(u => u.key).sort(), [U2, U3].sort());
  assert.equal(row(pb, 'users', U3).name, 'Cyrus');
  assert.deepEqual(JSON.parse((await open(pb)).read('db.json')).users.map(u => u.id), [U2, U3]);
});

test('pocketbase: subscriptions and invites are typed rows; db.json reads back the same', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const db = { users: [{ id: U1, name: 'A', email: 'a@x.io' }],
    subs: [{ userId: U1, endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' }, deviceId: 'd1', created: '2026-12-14T09:00:00.000Z' },
           { userId: 'gone-user-000001', endpoint: 'https://push.example/2', keys: { p256dh: 'p', auth: 'a' }, created: 'not a date' }],
    invites: [{ code: 'INV1', note: 'gym', createdBy: U1, created: '2026-12-14T09:00:00.000Z', usedBy: U1, usedAt: '2026-12-14T10:00:00.000Z' }] };
  s.write('db.json', JSON.stringify(db));
  await s.idle();
  const s1 = row(pb, 'push_subscriptions', 'https://push.example/1');
  assert.equal(s1.user, U1); assert.equal(s1.createdAt, '2026-12-14 09:00:00.000Z'); assert.equal(s1.extra, null); assert.equal(s1.raw, undefined);
  const s2 = row(pb, 'push_subscriptions', 'https://push.example/2');
  assert.equal(s2.user, ''); assert.deepEqual(s2.extra, { created: 'not a date', userId: 'gone-user-000001' });
  assert.equal(row(pb, 'invites', 'INV1').usedBy, U1);
  assert.deepEqual(JSON.parse((await open(pb)).read('db.json')), db);
});

test('pocketbase: a row pointing at a user waits for that user, also after an outage', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  pb.down(true);
  s.write('training-' + U2 + '.json', JSON.stringify({ notes: [] }));            // queued first, no user yet
  s.write('db.json', JSON.stringify({ users: [{ id: U2, name: 'B', email: 'b@x.io' }], subs: [], invites: [] }));
  s.write('training-' + U2 + '.json', JSON.stringify({ notes: [{ id: 'n1', text: 'hi', at: 1765706400000 }] }));
  pb.down(false);
  await s.idle();
  assert.equal(s.health().rejected, 0);
  assert.equal(row(pb, 'training', U2).user, U2);   // the relation is filled: the user landed first
});

test('pocketbase: a relation PocketBase refuses is sent again without it, nothing dropped', async t => {
  const pb = await fake(t);
  const errors = [];
  const s = await open(pb, { log: { ...silent, error: m => errors.push(m) } });
  // The user's own create is refused outright (400) and dropped, so the user never lands:
  pb.fault({ count: 1, status: 400, when: r => r.method === 'POST' && r.path.startsWith('/api/collections/users/records') });
  s.write('db.json', JSON.stringify({ users: [{ id: U3, name: 'C', email: 'c@x.io' }], subs: [{ userId: U3, endpoint: 'https://push.example/3', keys: { p256dh: 'p', auth: 'a' } }], invites: [] }));
  await s.idle();
  const r = row(pb, 'push_subscriptions', 'https://push.example/3');
  assert.ok(r, 'the subscription is saved');
  assert.equal(r.user, '');
  assert.equal(r.extra.userId, U3);
  assert.equal(s.health().rejected, 1);              // the user, not the subscription
  assert.match(errors.join('\n'), /push_subscriptions.*user-three-00003.*not in PocketBase/);
  // Once the user lands, the next write of the subscription fills the column.
  s.write('db.json', JSON.stringify({ users: [{ id: U3, name: 'C2', email: 'c@x.io' }], subs: [{ userId: U3, endpoint: 'https://push.example/3', keys: { p256dh: 'p', auth: 'a' } }], invites: [] }));
  await s.idle();
  assert.equal(row(pb, 'push_subscriptions', 'https://push.example/3').user, U3);
  assert.equal(row(pb, 'push_subscriptions', 'https://push.example/3').extra, null);
});

test('pocketbase: a push endpoint longer than the key column is keyed by its hash, and reads back', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const endpoint = 'https://push.example/' + 'x'.repeat(4100);
  const db = { users: [], subs: [{ endpoint, keys: { p256dh: 'p', auth: 'a' } }], invites: [] };
  s.write('db.json', JSON.stringify(db));
  await s.idle();
  assert.equal(s.health().rejected, 0);
  const [r] = pb.rows('push_subscriptions');
  assert.match(r.key, /^h-[0-9a-f]{32}$/);
  assert.equal(r.endpoint, '');
  assert.equal(r.extra.endpoint, endpoint);
  assert.deepEqual(JSON.parse((await open(pb)).read('db.json')), db);
});

test('pocketbase: a record reads back as the exact text written, not with its keys sorted', async t => {
  // The sync merge (sync-stamps.js) compares records as JSON text: a document that came back
  // with its keys reordered would look edited everywhere.
  const pb = await fake(t);
  const s = await open(pb);
  const state = '{"z":1,"workouts":[{"start":2,"d":"2026-12-01","id":"w1"}],"a":{"y":1,"b":2}}';
  const db = '{"users":[{"name":"B","id":"user-two-0000002","admin":true}],"creds":[],"subs":[],"invites":[],"deviceLinks":[]}';
  const audit = '{"ts":5,"id":1,"ev":"login"}\n';
  s.write('state-u2.json', state);
  s.write('db.json', db);
  s.write('audit.log', audit);
  await s.idle();
  const s2 = await open(pb);
  assert.equal(s2.read('state-u2.json'), state);
  assert.equal(JSON.stringify(JSON.parse(s2.read('db.json')).users), '[{"name":"B","id":"user-two-0000002","admin":true}]');
  assert.equal(s2.read('audit.log'), audit);
  assert.deepEqual(row(pb, 'workout_settings', 'u2/a').value, { b: 2, y: 1 });
  assert.deepEqual(Object.keys(row(pb, 'workout_settings', 'u2/a').value), ['b', 'y'], 'the browsable copy is PocketBase-sorted');
});

test('pocketbase: rewriting unchanged records after a restart sends nothing (keys come back sorted)', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const db = { users: [{ id: U1, name: 'A', email: 'a@x.io' }], creds: [], subs: [], invites: [], deviceLinks: [] };
  const audit = '{"id":1,"ts":5,"ev":"login","uid":"u1","ok":true}\n{"id":2,"ts":6,"ev":"x"}\n';
  s.write('db.json', JSON.stringify(db));
  s.write('audit.log', audit);
  s.write('state-u1.json', '{"workouts":[],"_rev":1}');
  await s.idle();
  assert.deepEqual(Object.keys(row(pb, 'users', U1).data), ['email', 'id', 'name']);   // as PocketBase hands it back
  const s2 = await open(pb);
  const before = writesSeen(pb);
  s2.write('db.json', JSON.stringify(db));
  s2.write('audit.log', audit);
  s2.write('state-u1.json', '{"workouts":[],"_rev":1}');
  await s2.idle();
  assert.equal(writesSeen(pb), before);
});

test('pocketbase: audit log appends one row per line, a rewrite sends only the difference', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  assert.equal(s.read('audit.log'), null);
  for (let i = 1; i <= 3; i++) s.append('audit.log', JSON.stringify({ id: i, ts: 1000 + i, ev: 'login', uid: 'u1' }));
  s.append('audit.log', 'torn{');
  s.append('audit.log', '{"no":"id"}');
  await s.idle();
  assert.deepEqual(pb.rows('audit_log').map(r => [r.key, r.ts, r.event, r.user, r.ok, r.pos]),
    [['1', 1001, 'login', 'u1', true, 1], ['2', 1002, 'login', 'u1', true, 2], ['3', 1003, 'login', 'u1', true, 3]]);
  assert.equal(parsedLines(s.read('audit.log')).length, 3);

  const before = writesSeen(pb);
  s.write('audit.log', [
    { id: 2, ts: 1002, ev: 'login', uid: 'u1' },
    { id: 3, ts: 1003, ev: 'fail', uid: 'u1', ok: false },
    { id: 4, ts: 1004, ev: 'login' }
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  await s.idle();
  assert.equal(writesSeen(pb) - before, 3);          // delete 1, update 3, create 4
  assert.deepEqual(pb.rows('audit_log').map(r => r.key).sort(), ['2', '3', '4']);
  assert.equal(row(pb, 'audit_log', '3').ok, false);

  const back = await open(pb);
  assert.deepEqual(parsedLines(back.read('audit.log')).map(r => r.id), [2, 3, 4]);
  assert.ok(back.version('audit.log'));
  back.remove('audit.log');
  await back.idle();
  assert.equal(pb.rows('audit_log').length, 0);
  assert.equal(back.read('audit.log'), null);
});

test('pocketbase: blobs are served from memory until uploaded, then downloaded with a file token', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50000, 9)]);
  s.putBlob('photos/u1/p1.jpg', jpg, 'image/jpeg');
  s.write('photos/u1/index.json', '{"photos":["p1"]}');
  const pending = await s.blob('photos/u1/p1.jpg');
  assert.equal(pending.size, jpg.length);
  assert.equal(pending.mime, 'image/jpeg');
  assert.deepEqual(await readAll(pending.stream()), jpg);
  await s.idle();
  const r = row(pb, 'files', 'photos/u1/p1.jpg');
  assert.match(r.file, /^p1\w*_\w+\.jpg$/);
  assert.equal(r.size, jpg.length);
  assert.equal(r.mime, 'image/jpeg');
  assert.deepEqual(pb.fileBytes('files', r.id), jpg);
  assert.equal(await s.blob('photos/u1/none.jpg'), null);

  const back = await open(pb);
  assert.deepEqual(back.blobKeys('photos/'), ['photos/u1/p1.jpg']);
  const b = await back.blob('photos/u1/p1.jpg');
  assert.equal(b.size, jpg.length);
  assert.deepEqual(await readAll(b.stream()), jpg);
  assert.ok(pb.requests.some(q => q.method === 'POST' && q.path === '/api/files/token'));

  // A replaced photo updates the same row; a removed folder takes the photo and the album.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]);
  back.putBlob('photos/u1/p1.jpg', png, 'image/png');
  await back.idle();
  assert.equal(pb.rows('files').length, 1);
  assert.deepEqual(await readAll((await back.blob('photos/u1/p1.jpg')).stream()), png);
  back.write('photos/u10/index.json', '{}');
  back.removePrefix('photos/u1');                  // no trailing slash: still only that folder
  await back.idle();
  assert.equal(pb.rows('files').length, 0);
  assert.deepEqual(pb.rows('photo_albums').map(r => r.key), ['u10']);
  assert.equal(await back.blob('photos/u1/p1.jpg'), null);
});

test('pocketbase: a blob put and removed while still queued never reaches PocketBase', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('coach.json', '{"a":1}');             // in flight: the photo waits behind it
  s.putBlob('photos/u1/x.jpg', Buffer.from([1]), 'image/jpeg');
  s.removeBlob('photos/u1/x.jpg');
  await s.idle();
  assert.equal(pb.rows('files').length, 0);
  assert.ok(!pb.requests.some(r => r.path.startsWith('/api/collections/files/records') && r.method !== 'GET'));
});

test('pocketbase: removed while its create is in flight, a row is deleted after it lands (no resurrection)', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.putBlob('photos/u1/x.jpg', Buffer.from([1]), 'image/jpeg');   // sent straight away
  s.removeBlob('photos/u1/x.jpg');
  s.write('coach.json', '{"a":1}');
  s.remove('coach.json');                       // queued behind the photo: just dropped
  s.write('coach/u1.json', '{"a":1}');
  await s.idle();
  assert.equal(pb.rows('files').length, 0);
  assert.deepEqual(pb.rows('documents').map(r => r.key), ['coach/u1.json']);
  const back = await open(pb);
  assert.equal(await back.blob('photos/u1/x.jpg'), null);
  assert.equal(back.read('coach.json'), null);
  assert.deepEqual(JSON.parse(back.read('coach/u1.json')), { a: 1 });
  // the same for a document whose create is the one in flight
  back.write('training-u5.json', '{"t":1}');
  back.remove('training-u5.json');
  await back.idle();
  assert.equal(row(pb, 'training', 'u5'), undefined);
});

test('pocketbase: transient 500s are retried, idle() waits until the write lands', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  pb.fault({ count: 2, status: 500 });
  s.write('state-u1.json', '{"_rev":1}');
  await sleep(100);
  assert.equal(s.health().ok, false);
  assert.match(s.health().error, /500/);
  assert.equal(s.health().pending, 1);
  await s.idle();
  assert.equal(row(pb, 'workout_state', 'u1').rev, 1);
  assert.deepEqual(s.health(), { ok: true, pending: 0, rejected: 0 });
});

test('pocketbase: while PocketBase is unreachable writes wait, then land in order', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  pb.down(true);
  s.write('state-u1.json', '{"_rev":1}');
  s.write('state-u2.json', '{"_rev":1}');
  s.write('state-u1.json', '{"_rev":2}');
  await sleep(400);
  assert.equal(s.health().ok, false);
  assert.match(s.health().error, /unreachable/);
  assert.equal(s.read('state-u1.json'), '{"_rev":2}');   // reads stay answered from memory
  pb.down(false);
  await s.idle();
  assert.equal(row(pb, 'workout_state', 'u1').rev, 2);
  assert.equal(row(pb, 'workout_state', 'u2').rev, 1);
  assert.equal(s.health().ok, true);
});

test('pocketbase: a 401 mid-run signs in again and the write goes through', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const signIns = () => pb.requests.filter(r => r.path.endsWith('/auth-with-password')).length;
  const n = signIns();
  pb.fault({ count: 1, status: 401 });
  s.write('coach.json', '{"a":1}');
  await s.idle();
  assert.equal(signIns(), n + 1);
  assert.deepEqual(row(pb, 'documents', 'coach.json').data, { a: 1 });
  assert.equal(s.health().rejected, 0);
});

test('pocketbase: an expired token (records routes answer 403) signs in again instead of dropping writes', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  pb.expireTokens();
  s.write('coach.json', '{"a":2}');
  await s.idle();
  assert.deepEqual(row(pb, 'documents', 'coach.json').data, { a: 2 });
  assert.equal(s.health().rejected, 0);
  pb.expireTokens();
  s.putBlob('photos/u1/a.jpg', Buffer.from([1, 2]), 'image/jpeg');
  await s.idle();
  pb.expireTokens();
  assert.deepEqual(await readAll((await s.blob('photos/u1/a.jpg')).stream()), Buffer.from([1, 2]));
});

test('pocketbase: a write PocketBase refuses outright (400) is dropped and counted, the rest go on', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  pb.fault({ count: 1, status: 400, when: r => r.method === 'POST' && r.path === '/api/collections/documents/records' });
  s.write('coach.json', '{"bad":1}');
  s.write('coach/u1.json', '{"ok":1}');
  await s.idle();
  assert.equal(row(pb, 'documents', 'coach.json'), undefined);
  assert.deepEqual(row(pb, 'documents', 'coach/u1.json').data, { ok: 1 });
  assert.deepEqual(s.health(), { ok: true, pending: 0, rejected: 1 });
  s.write('coach.json', '{"bad":2}');           // a later write of the same document still lands
  await s.idle();
  assert.deepEqual(row(pb, 'documents', 'coach.json').data, { bad: 2 });
});

test('pocketbase: a row left by an earlier run under another id is found and updated', async t => {
  const pb = await fake(t);
  await open(pb);
  const s = await open(pb);                        // loaded before the row exists
  const other = await open(pb);
  other.write('coach.json', '{"v":"old"}');
  await other.idle();
  s.write('coach.json', '{"v":"new"}');
  await s.idle();
  assert.equal(pb.rows('documents').filter(r => r.key === 'coach.json').length, 1);
  assert.deepEqual(row(pb, 'documents', 'coach.json').data, { v: 'new' });
  assert.equal(s.health().rejected, 0);
});

test('pocketbase: rapid writes to one document coalesce, the last one wins', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const before = writesSeen(pb);
  for (let i = 1; i <= 50; i++) s.write('state-u1.json', JSON.stringify({ _rev: i }));
  await s.idle();
  assert.ok(writesSeen(pb) - before <= 2, `sent ${writesSeen(pb) - before} writes for 50 saves`);
  assert.equal(row(pb, 'workout_state', 'u1').rev, 50);
  s.write('state-u1.json', JSON.stringify({ _rev: 50 }));   // unchanged: nothing to send
  await s.idle();
  assert.ok(writesSeen(pb) - before <= 2);
});

/* ------------------------------------------------------------------ the move */

function realisticDataDir(dir) {
  const w = (k, v) => { fs.mkdirSync(path.dirname(path.join(dir, k)), { recursive: true }); fs.writeFileSync(path.join(dir, k), typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v, null, 2)); };
  // An older db.json: no deviceLinks list yet, and passkeys (creds), which now ride along in db.extra.
  w('db.json', {
    users: [{ id: U1, name: 'Ana', email: 'ana@x.io', admin: true, created: 1, pw: { h: '$scrypt$v=1$ln=15,r=8,p=1$c2FsdA==$a2V5a2V5a2V5a2V5a2V5aw==', set: 1 } }, { id: U2, name: 'Ben', email: 'ben@x.io' }],
    creds: [{ id: 'cred-1', userId: 'u1', name: 'Phone', publicKey: 'AAEC', counter: 3 }],
    subs: [{ endpoint: 'https://fcm.example/send/1', userId: 'u1', keys: { p256dh: 'x', auth: 'y' } }],
    invites: [{ code: 'ABCD1234', note: 'Ben', usedBy: 'u2' }]
  });
  w('state-u1.json', { _rev: 12, workouts: [{ id: 'w1', exercises: [{ name: 'Squat', sets: [{ kg: 100, reps: 5 }] }] }] });
  w('state-u2.json', { _rev: 1, workouts: [] });
  w('training-u1.json', { blocks: [{ id: 'b1', weeks: 4 }] });
  w('bookings.json', { slots: [{ at: '2026-12-15T10:00', uid: 'u2' }] });
  w('forms.json', { templates: [{ id: 'intake' }] });
  w('programs.json', [{ id: 'p1', name: '5x5' }]);
  w('audit.log', '{"id":1,"ts":1,"ev":"login","uid":"u1","ok":true}\n{"id":2,"ts":2,"ev":"register","uid":"u2"}\n{"torn\n{"id":2,"ts":2,"ev":"register","uid":"u2","name":"Ben"}\n');
  w('photos/u1/index.json', { photos: [{ id: 'front', file: 'front.jpg' }] });
  w('photos/u1/front.jpg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3000, 5)]));
  w('secret', 'abc123sessionsecret\n');
  w('vapid.json', { publicKey: 'k' });
  w('coach.json', { provider: 'fixture' });
  w('coach/u1.json', { history: [] });
  w('uploads/u1/' + 'a'.repeat(64) + '.mp4', Buffer.concat([Buffer.from('....ftypisom'), Buffer.alloc(6 * 1024 * 1024, 3)]));
  w('uploads/u1/.gc.json', { ['a'.repeat(64)]: 5 });
  return fs.readFileSync(path.join(dir, 'photos/u1/front.jpg'));
}

test('migrateFiles: copies a DATA_DIR into an empty PocketBase, verifies it, then never again', async t => {
  const dir = tmp(t);
  const jpg = realisticDataDir(dir);
  const pb = await fake(t);
  const s = await open(pb);
  const files = createFileStorage(dir);
  const summary = await migrateFiles(files, s, { reopen: () => open(pb, { backupCron: '' }), log: silent });
  // 9 records + the session secret, the push keys, coach.json, coach/u1.json and the media marks.
  assert.equal(summary.documents, 14);
  assert.equal(summary.photos, 1);
  assert.equal(summary.media, 1);

  assert.deepEqual(pb.rows('users').map(u => [u.key, u.name, u.admin]), [[U1, 'Ana', true], [U2, 'Ben', false]]);
  assert.equal(row(pb, 'users', U1).legacyPw.slice(0, 7), '$scrypt');
  assert.equal(row(pb, 'documents', 'db.extra').data.creds[0].id, 'cred-1');
  assert.equal(pb.rows('push_subscriptions')[0].key, 'https://fcm.example/send/1');
  assert.equal(pb.rows('invites')[0].key, 'ABCD1234');
  assert.deepEqual(pb.rows('workout_state').map(r => r.key).sort(), ['u1', 'u2']);
  assert.deepEqual(pb.rows('training').map(r => r.key), ['u1']);
  assert.deepEqual(pb.rows('photo_albums').map(r => r.key), ['u1']);
  assert.deepEqual(pb.rows('documents').map(r => r.key).sort(), ['_keys/secret.json', '_keys/vapid.json', '_klora/migrated.json', 'coach.json', 'coach/u1.json', 'db.extra', 'meta:bookings.json', 'meta:forms.json', 'meta:programs.json', 'uploads/u1/gc.json']);
  assert.equal(pb.rows('bookings').length, 1);                       // the documents split on the way in
  assert.deepEqual(pb.rows('audit_log').map(r => r.key), ['1', '2']);
  assert.equal(row(pb, 'audit_log', '2').data.name, 'Ben');      // the later line for an id wins
  assert.deepEqual(pb.fileBytes('files', row(pb, 'files', 'photos/u1/front.jpg').id), jpg);

  const back = await open(pb);
  assert.deepEqual(JSON.parse(back.read('state-u1.json')), JSON.parse(files.read('state-u1.json')));
  // The keys are documents of their own, the secret trimmed of its newline.
  assert.deepEqual(JSON.parse(back.read('_keys/secret.json')), { value: 'abc123sessionsecret' });
  assert.deepEqual(JSON.parse(back.read('_keys/vapid.json')), { value: { publicKey: 'k' } });
  assert.deepEqual(JSON.parse(back.read('coach/u1.json')), { history: [] });
  assert.deepEqual(JSON.parse(back.read('uploads/u1/gc.json')), { ['a'.repeat(64)]: 5 });
  const video = await back.blob('uploads/u1/' + 'a'.repeat(64) + '.mp4');
  assert.equal(video.size, 6 * 1024 * 1024 + 12);
  assert.equal(video.mime, 'video/mp4');
  video.stream().resume();
  assert.deepEqual(JSON.parse(back.read('_klora/migrated.json')), summary);
  assert.equal(fs.readFileSync(path.join(dir, 'db.json'), 'utf8').includes('Ana'), true);   // files left as they were

  const before = writesSeen(pb);
  assert.equal(await migrateFiles(files, back, { reopen: () => open(pb), log: silent }), null);
  assert.equal(writesSeen(pb), before);
});

test('migrateFiles: an unreadable db.json stops the move and leaves no marker', async t => {
  const dir = tmp(t);
  realisticDataDir(dir);
  fs.writeFileSync(path.join(dir, 'db.json'), '{"users":[{"id":"u1"');
  const pb = await fake(t);
  const s = await open(pb);
  await assert.rejects(migrateFiles(createFileStorage(dir), s, { reopen: () => open(pb), log: silent }), /db\.json cannot be read/);
  await s.idle();
  assert.equal(s.read('_klora/migrated.json'), null);
  assert.equal(row(pb, 'documents', '_klora/migrated.json'), undefined);
  assert.equal((await open(pb)).read('_klora/migrated.json'), null);
});

test('migrateFiles: a damaged other document is left out with a warning, the rest moves', async t => {
  const dir = tmp(t);
  realisticDataDir(dir);
  fs.writeFileSync(path.join(dir, 'state-u2.json'), '{oops');
  const warnings = [];
  const pb = await fake(t);
  const s = await open(pb);
  const summary = await migrateFiles(createFileStorage(dir), s, { reopen: () => open(pb), log: { ...silent, warn: m => warnings.push(m) } });
  assert.equal(summary.documents, 13);
  assert.match(warnings.join('\n'), /state-u2\.json cannot be read/);
  assert.deepEqual(pb.rows('workout_state').map(r => r.key), ['u1']);
});

test('openStorage: STORAGE=json is the files; STORAGE=pocketbase moves DATA_DIR in once', async t => {
  const dir = tmp(t);
  realisticDataDir(dir);
  const j = await openStorage({ dataDir: dir, env: {}, log: silent });
  assert.equal(j.kind, 'json');
  assert.equal((await openStorage({ dataDir: dir, env: { STORAGE: 'JSON' }, log: silent })).kind, 'json');
  await assert.rejects(openStorage({ dataDir: dir, env: { STORAGE: 'mongo' }, log: silent }), /STORAGE=mongo/);
  await assert.rejects(openStorage({ dataDir: dir, env: { STORAGE: 'pocketbase' }, log: silent }), /needs POCKETBASE_URL/);

  const pb = await fake(t);
  const env = { STORAGE: 'pocketbase', POCKETBASE_URL: pb.url + '/', PB_ADMIN_EMAIL: pb.email, PB_ADMIN_PASSWORD: pb.password, POCKETBASE_WAIT_MS: '2000', PB_BACKUP_CRON: '0 4 * * *' };
  const s = await openStorage({ dataDir: dir, env, log: silent });
  assert.equal(s.kind, 'pocketbase');
  assert.equal(pb.settings().backups.cron, '0 4 * * *');
  const marker = JSON.parse(s.read('_klora/migrated.json'));
  assert.equal(marker.documents, 14);
  assert.deepEqual(JSON.parse(s.read('db.json')).users.map(u => u.id), [U1, U2]);

  fs.writeFileSync(path.join(dir, 'state-u9.json'), '{"late":true}');    // written to the files after the move
  const s2 = await openStorage({ dataDir: dir, env, log: silent });
  assert.deepEqual(JSON.parse(s2.read('_klora/migrated.json')), marker);
  assert.equal(s2.read('state-u9.json'), null);
});

/* ------------------------------------------------------------------ users as an auth collection */

const UID = 'Ab-_cdEFgh123456';
const userDb = (u = {}) => JSON.stringify({ users: [{ id: UID, name: 'Ann', email: 'ann@x.test', created: '2026-01-01T00:00:00.000Z', sv: 2, pw: { h: '$scrypt$v=1$ln=15,r=8,p=1$c2FsdA==$a2V5a2V5a2V5a2V5a2V5aw==', set: '2026-01-01T00:00:00.000Z' }, pwReset: { h: 'abc', exp: 1, by: 'x' }, ...u }], subs: [], invites: [] });

test('pocketbase: users is an auth collection, record id = user id, no secret in raw or data', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('db.json', userDb());
  await s.idle();
  assert.equal(pb.collection('users').type, 'auth');
  const r = row(pb, 'users', UID);
  assert.equal(r.id, UID);
  assert.equal(r.email, 'ann@x.test');
  assert.equal(r.name, 'Ann');
  assert.match(r.legacyPw, /^\$scrypt\$/);
  assert.deepEqual(r.secrets, { pwReset: { by: 'x', exp: 1, h: 'abc' } });
  assert.ok(!r.raw.includes('scrypt') && !r.raw.includes('"abc"'));
  assert.ok(!JSON.stringify(r.data).includes('scrypt'));
  assert.ok(pb.passwordOf('users', UID).length >= 40);              // a random one nobody knows
  s.close();
  const again = await open(pb);
  assert.deepEqual(JSON.parse(again.read('db.json')).users[0], JSON.parse(userDb()).users[0]);
  const before = writesSeen(pb);
  again.write('db.json', again.read('db.json'));
  await again.idle();
  assert.equal(writesSeen(pb), before);                              // nothing rewritten after a restart
  again.close();
});

test('pocketbase: a moved password keeps no hash anywhere', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('db.json', userDb({ pw: { pb: true, set: '2026-02-02T00:00:00.000Z' }, pwReset: undefined }));
  await s.idle();
  const r = row(pb, 'users', UID);
  assert.equal(r.legacyPw, '');
  assert.deepEqual(JSON.parse(r.raw).pw, { pb: true, set: '2026-02-02T00:00:00.000Z' });
  s.close();
});

test('pocketbase: userPasswordSet then userPasswordCheck', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('db.json', userDb());
  await s.userPasswordSet(UID, 'correct horse 1');                   // waits for the row to exist
  assert.equal(pb.passwordOf('users', UID), 'correct horse 1');
  assert.equal(await s.userPasswordCheck(UID, 'ann@x.test', 'correct horse 1'), true);
  assert.equal(await s.userPasswordCheck(UID, 'ann@x.test', 'wrong'), false);
  assert.equal(await s.userPasswordCheck('Someone_else_123', 'ann@x.test', 'correct horse 1'), false);
  pb.down(true);
  await assert.rejects(s.userPasswordCheck(UID, 'ann@x.test', 'correct horse 1'), e => e.transient === true);
  pb.down(false);
  s.close();
});

test('pocketbase: an account with no e-mail', async t => {
  // A PocketBase that insists on an e-mail gets a placeholder that never reaches db.json.
  const pb = await fake(t, { emailOptional: false });
  const s = await open(pb, { emailOptional: false });
  s.write('db.json', userDb({ email: undefined }));
  await s.idle();
  assert.equal(row(pb, 'users', UID).email, `${UID}@no-email.invalid`);
  s.close();
  const again = await open(pb, { emailOptional: false });
  assert.equal(JSON.parse(again.read('db.json')).users[0].email, undefined);
  again.close();
});

test('pocketbase: credentials and device_links are deleted, and not in COLLECTIONS', async t => {
  const pb = await fake(t);
  const tok = await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json();
  for (const name of ['credentials', 'device_links']) {
    await fetch(pb.url + '/api/collections', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok.token }, body: JSON.stringify({ name, fields: [{ name: 'key', type: 'text' }, { name: 'data', type: 'json' }] }) });
  }
  const s = await open(pb);
  assert.equal(pb.collection('credentials'), null);
  assert.equal(pb.collection('device_links'), null);
  assert.ok(!COLLECTIONS.includes('credentials') && !COLLECTIONS.includes('device_links'));
  s.close();
});

test('pocketbase: a base users collection that is not ours stops the start, left alone', async t => {
  const pb = await fake(t, { withStockUsers: false });
  const tok = await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json();
  await fetch(pb.url + '/api/collections', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok.token }, body: JSON.stringify({ name: 'users', fields: [{ name: 'title', type: 'text' }] }) });
  await assert.rejects(open(pb), /not one of ours/);
  assert.equal(pb.collection('users').type, 'base');
  assert.equal(pb.collection('users_pre_auth'), null);
});

// The users collection as the previous release made it (base, our fields, PocketBase's own record ids).
async function oldShape(pb, users) {
  const tok = (await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json()).token;
  const post = (p, b) => fetch(pb.url + p, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify(b) }).then(r => r.json());
  await fetch(pb.url + '/api/collections/users', { method: 'DELETE', headers: { Authorization: tok } });
  await post('/api/collections', { name: 'users', type: 'base', fields: [{ name: 'key', type: 'text', required: true }, { name: 'name', type: 'text' }, { name: 'email', type: 'text' }, { name: 'admin', type: 'bool' }, { name: 'pos', type: 'number' }, { name: 'raw', type: 'text', max: 16777216 }, { name: 'data', type: 'json', maxSize: 16777216 }], indexes: ['CREATE UNIQUE INDEX idx_users_key ON users (`key`)'] });
  let pos = 0;
  for (const u of users) await post('/api/collections/users/records', { key: u.id, name: u.name, email: u.email || '', admin: u.admin === true, pos: pos++, raw: JSON.stringify(u), data: u });
  return { tok, post };
}
const OLD = [
  { id: UID, name: 'Ann', email: 'ann@x.test', admin: true, sv: 3, pw: { h: '$scrypt$v=1$ln=15,r=8,p=1$c2FsdA==$a2V5a2V5a2V5a2V5a2V5aw==', set: '2026-01-01T00:00:00.000Z' }, pwReset: { h: 'abc', exp: 1, by: 'x' } },
  { id: 'Zz9_yx8-WV7utS6r', name: 'Bob', google: 'g-123' }
];

test('pocketbase: a base users collection is converted to auth, rows and ids kept', async t => {
  const pb = await fake(t);
  await oldShape(pb, OLD);
  const logs = [];
  const s = await open(pb, { log: { ...silent, log: m => logs.push(m) } });
  assert.equal(pb.collection('users').type, 'auth');
  assert.equal(pb.collection('users_pre_auth'), null);
  assert.deepEqual(pb.rows('users').map(r => r.id).sort(), [UID, 'Zz9_yx8-WV7utS6r'].sort());
  assert.match(row(pb, 'users', UID).legacyPw, /^\$scrypt\$/);
  assert.deepEqual(row(pb, 'users', UID).secrets, { pwReset: { by: 'x', exp: 1, h: 'abc' } });
  assert.ok(!row(pb, 'users', UID).raw.includes('scrypt') && !row(pb, 'users', UID).raw.includes('"abc"'));
  assert.equal(row(pb, 'users', 'Zz9_yx8-WV7utS6r').googleId, 'g-123');
  assert.ok(pb.passwordOf('users', 'Zz9_yx8-WV7utS6r').length >= 40);  // a random one nobody knows
  assert.deepEqual(JSON.parse(s.read('db.json')).users, OLD);
  assert.match(logs.join('\n'), /2 accounts moved/);
  s.close();
  // A second start finds nothing to convert and writes nothing.
  const changes = () => pb.requests.filter(r => r.method !== 'GET' && !r.path.endsWith('/auth-with-password')).length;
  const before = changes();
  const again = await open(pb);
  assert.equal(changes(), before);
  assert.deepEqual(JSON.parse(again.read('db.json')).users, OLD);
  again.close();
});

test('pocketbase: a conversion that stopped after the rename picks up again', async t => {
  const pb = await fake(t);
  const { tok } = await oldShape(pb, OLD);
  await fetch(pb.url + '/api/collections/users', { method: 'PATCH', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify({ name: 'users_pre_auth' }) });
  const s = await open(pb);
  assert.equal(pb.collection('users').type, 'auth');
  assert.equal(pb.collection('users_pre_auth'), null);
  assert.deepEqual(JSON.parse(s.read('db.json')).users, OLD);
  s.close();
});

test('pocketbase: a conversion that stopped half-way through the copy picks up again', async t => {
  const pb = await fake(t);
  await oldShape(pb, OLD);
  pb.fault({ count: 1, status: 'drop', when: r => r.method === 'POST' && r.path.startsWith('/api/collections/users/records') && r.body?.id === 'Zz9_yx8-WV7utS6r' });
  await assert.rejects(open(pb, { waitMs: 0 }));
  assert.equal(pb.collection('users_pre_auth').type, 'base');           // the source is still there
  assert.equal(pb.rows('users').length, 1);
  const s = await open(pb);
  assert.deepEqual(JSON.parse(s.read('db.json')).users, OLD);
  assert.equal(pb.collection('users_pre_auth'), null);
  s.close();
});

test('pocketbase: a conversion that stopped before deleting the source picks up again', async t => {
  const pb = await fake(t);
  await oldShape(pb, OLD);
  pb.fault({ count: 1, status: 'drop', when: r => r.method === 'DELETE' && r.path === '/api/collections/users_pre_auth' });
  await assert.rejects(open(pb, { waitMs: 0 }));
  assert.equal(pb.rows('users').length, 2);
  assert.equal(pb.rows('users_pre_auth').length, 2);
  const s = await open(pb);
  assert.equal(pb.collection('users_pre_auth'), null);
  assert.deepEqual(JSON.parse(s.read('db.json')).users, OLD);
  s.close();
});

test('pocketbase: a copy that does not match leaves the source in place', async t => {
  const pb = await fake(t);
  await oldShape(pb, OLD);
  // The read-back of the copy shows Bob without his Google account (as if a field were lost).
  const fetchImpl = async (u, o) => {
    const res = await fetch(u, o);
    if (o.method !== 'GET' || !String(u).includes('/api/collections/users/records?')) return res;
    const j = await res.json();
    for (const r of j.items || []) if (r.key === 'Zz9_yx8-WV7utS6r') r.raw = r.raw.replace(/,"google":"g-123"/, '');
    return new Response(JSON.stringify(j), { status: res.status, headers: { 'content-type': 'application/json' } });
  };
  await assert.rejects(open(pb, { fetchImpl }), /users did not copy over for Zz9_yx8-WV7utS6r; nothing deleted/);
  assert.equal(pb.rows('users_pre_auth').length, 2);
  assert.equal(pb.collection('users_pre_auth').type, 'base');
});

test('pocketbase: an old user whose e-mail PocketBase refuses is moved without it in the column', async t => {
  const pb = await fake(t);
  const twins = [{ id: U1, email: 'same@x.test' }, { id: U2, name: 'Twin', email: 'same@x.test' }];
  await oldShape(pb, twins);
  const errors = [];
  const s = await open(pb, { log: { ...silent, error: m => errors.push(m) } });
  assert.deepEqual(pb.rows('users').map(r => [r.id, r.email]), [[U1, 'same@x.test'], [U2, '']]);
  assert.equal(pb.collection('users_pre_auth'), null);
  assert.match(errors.join('\n'), new RegExp(`e-mail of user ${U2}`));
  assert.ok(!errors.join('\n').includes('same@x.test'), 'the address is masked');
  assert.deepEqual(JSON.parse(s.read('db.json')).users, twins);
  s.close();
});

test('pocketbase: googleId is unique when set; a user PocketBase refuses is logged as not saved', async t => {
  const pb = await fake(t);
  const errors = [];
  const s = await open(pb, { log: { ...silent, error: m => errors.push(m) } });
  assert.ok(pb.collection('users').indexes.some(i => /UNIQUE INDEX \w+ ON users \(`googleId`\) WHERE `googleId` != ''/.test(i)));
  const U4 = 'user-four-000004';
  s.write('db.json', JSON.stringify({ users: [{ id: U1, google: 'g-1' }, { id: U2, google: 'g-1' }, { id: U3 }, { id: U4, google: '' }], subs: [], invites: [] }));
  await s.idle();
  assert.deepEqual(pb.rows('users').map(r => r.key), [U1, U3, U4]);       // empty googleIds don't clash
  assert.equal(s.health().rejected, 1);
  assert.match(errors.join('\n'), new RegExp(`USER ${U2} WAS NOT SAVED`));
});

test('pocketbase: an auth users collection without the googleId index gets it at start-up', async t => {
  const pb = await fake(t);
  await open(pb);
  const tok = await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json();
  // As the first version of the auth collection had it: one key index, under the old name.
  await fetch(pb.url + '/api/collections/users', { method: 'PATCH', headers: { 'content-type': 'application/json', Authorization: tok.token }, body: JSON.stringify({ indexes: ['CREATE UNIQUE INDEX idx_users_key ON users (`key`)'] }) });
  await open(pb);
  const idx = pb.collection('users').indexes;
  assert.equal(idx.length, 2, idx.join(' | '));                        // no second index on `key`
  assert.ok(idx.includes('CREATE UNIQUE INDEX idx_users_key ON users (`key`)'));
  assert.ok(idx.some(i => i.includes('(`googleId`)')));
  await open(pb);                                                        // a third start changes nothing
  assert.equal(pb.collection('users').indexes.length, 2);
});

test('pocketbase: a user whose e-mail PocketBase refuses is saved without it; db.json keeps the address', async t => {
  const pb = await fake(t);
  const errors = [];
  const s = await open(pb, { log: { ...silent, error: m => errors.push(m) } });
  const db = { users: [{ id: U1, email: 'same@x.test' }, { id: U2, name: 'Twin', email: 'same@x.test' }], subs: [], invites: [] };
  s.write('db.json', JSON.stringify(db));
  await s.idle();
  assert.deepEqual(pb.rows('users').map(r => [r.key, r.email]), [[U1, 'same@x.test'], [U2, '']]);
  assert.equal(s.health().rejected, 0);
  const log = errors.join('\n');
  assert.match(log, new RegExp(`e-mail of user ${U2}`));
  assert.ok(!log.includes('same@x.test'), 'the address is masked');
  assert.equal(JSON.parse(row(pb, 'users', U2).raw).email, 'same@x.test');
  const again = await open(pb, { log: silent });
  assert.deepEqual(JSON.parse(again.read('db.json')), db);
  const before = writesSeen(pb);
  again.write('db.json', again.read('db.json'));
  await again.idle();
  assert.equal(writesSeen(pb), before);
});

test('pocketbase: the same, when PocketBase needs an e-mail: the placeholder goes in the column', async t => {
  const pb = await fake(t, { emailOptional: false });
  const s = await open(pb, { emailOptional: false, log: silent });
  s.write('db.json', JSON.stringify({ users: [{ id: U1, email: 'same@x.test' }, { id: U2, email: 'same@x.test' }], subs: [], invites: [] }));
  await s.idle();
  assert.deepEqual(pb.rows('users').map(r => r.email), ['same@x.test', `${U2}@no-email.invalid`]);
  assert.equal(JSON.parse((await open(pb, { emailOptional: false })).read('db.json')).users[1].email, 'same@x.test');
});

test('pocketbase: userPasswordSet with an address moves nothing while the e-mail column does not hold it', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('db.json', JSON.stringify({ users: [{ id: U1, email: 'same@x.test' }, { id: U2, email: 'same@x.test' }], subs: [], invites: [] }));
  const before = pb.passwordOf('users', U1);
  await s.userPasswordSet(U1, 'correct horse 1', 'SAME@x.test');            // case aside, the column holds it
  assert.equal(pb.passwordOf('users', U1), 'correct horse 1');
  assert.notEqual(before, 'correct horse 1');
  const random = pb.passwordOf('users', U2);
  await assert.rejects(s.userPasswordSet(U2, 'correct horse 2', 'same@x.test'), /e-mail column of user user-two-0000002 does not hold/);
  assert.equal(pb.passwordOf('users', U2), random);                         // untouched
  await s.userPasswordSet(U2, 'scrambled password 2');                      // no address (scramble): no condition
  assert.equal(pb.passwordOf('users', U2), 'scrambled password 2');
  s.close();
});

test('pocketbase: a moved password whose e-mail column is not the address: checked by the column, or false and logged', async t => {
  const pb = await fake(t);
  const errors = [];
  const s = await open(pb, { log: { ...silent, error: m => errors.push(m) } });
  const db = u2 => JSON.stringify({ users: [{ id: U1, email: 'one@x.test' }, { id: U2, email: u2, pw: { pb: true, set: 'x' } }], subs: [], invites: [] });
  s.write('db.json', db('two@x.test'));
  await s.userPasswordSet(U2, 'correct horse 2', 'two@x.test');
  // U2 changes to U1's address: PocketBase refuses it, the column is left empty.
  s.write('db.json', db('one@x.test'));
  await s.idle();
  assert.equal(row(pb, 'users', U2).email, '');
  errors.length = 0;
  assert.equal(await s.userPasswordCheck(U2, 'one@x.test', 'correct horse 2'), false);
  assert.equal(await s.userPasswordCheck(U2, 'one@x.test', 'correct horse 2'), false);
  assert.equal(errors.length, 1, errors.join('\n'));                       // logged once
  assert.match(errors[0], /user-two-0000002's password is in PocketBase, but its e-mail column is empty/);
  s.close();
  // When PocketBase needs an e-mail the column holds the placeholder, which still finds the record.
  const pb2 = await fake(t, { emailOptional: false });
  const s2 = await open(pb2, { emailOptional: false, log: silent });
  s2.write('db.json', db('two@x.test'));
  await s2.userPasswordSet(U2, 'correct horse 2', 'two@x.test');
  s2.write('db.json', db('one@x.test'));
  await s2.idle();
  assert.equal(row(pb2, 'users', U2).email, `${U2}@no-email.invalid`);
  assert.equal(await s2.userPasswordCheck(U2, 'one@x.test', 'correct horse 2'), true);
  assert.equal(await s2.userPasswordCheck(U2, 'one@x.test', 'wrong horse 2'), false);
  s2.close();
});

test('pocketbase: userPasswordCheck waits for an e-mail change still on its way', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  s.write('db.json', userDb());
  await s.userPasswordSet(UID, 'correct horse 1', 'ann@x.test');
  // The new address is held up (one 500, then a retry after a back-off).
  pb.fault({ count: 1, status: 500, when: r => r.method === 'PATCH' && r.path.startsWith('/api/collections/users/records/') });
  s.write('db.json', userDb({ email: 'new@x.test' }));
  const from = pb.requests.length;
  assert.equal(await s.userPasswordCheck(UID, 'new@x.test', 'correct horse 1'), true);
  const seen = pb.requests.slice(from);
  const landed = seen.findLastIndex(r => r.method === 'PATCH' && r.path.startsWith('/api/collections/users/records/'));
  const asked = seen.findIndex(r => r.path === '/api/collections/users/auth-with-password');
  assert.ok(landed >= 0 && asked > landed, JSON.stringify(seen));
  assert.equal(seen.filter(r => r.path === '/api/collections/users/auth-with-password').length, 1);   // by the new address, at once
  s.close();
});

test('pocketbase: a source row PocketBase refuses stops the conversion, naming the user; nothing deleted', async t => {
  const pb = await fake(t);
  await oldShape(pb, [OLD[0], { id: 'short', name: 'Tiny' }]);
  await assert.rejects(open(pb, { waitMs: 0 }), /^Error: pocketbase: user short could not be copied into the auth users collection \(PocketBase POST .*\)\. Nothing was deleted: users_pre_auth keeps every account\. Fix that row and restart; do not start the previous release \(see release notes\)$/);
  assert.equal(pb.collection('users_pre_auth').type, 'base');
  assert.equal(pb.rows('users_pre_auth').length, 2);
});

test('pocketbase: the auth users collection has the sign-in alert e-mail off, patched on at start-up', async t => {
  const pb = await fake(t);
  await open(pb);
  assert.equal(pb.collection('users').authAlert?.enabled, false);
  const tok = await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json();
  await fetch(pb.url + '/api/collections/users', { method: 'PATCH', headers: { 'content-type': 'application/json', Authorization: tok.token }, body: JSON.stringify({ authAlert: { enabled: true, emailTemplate: { subject: 'x', body: 'y' } } }) });
  const logs = [];
  await open(pb, { log: { ...silent, log: m => logs.push(m) } });
  assert.deepEqual(pb.collection('users').authAlert, { enabled: false, emailTemplate: { subject: 'x', body: 'y' } });
  assert.match(logs.join('\n'), /sign-in alert e-mail off/);
  const changes = () => pb.requests.filter(r => r.method === 'PATCH' && r.path === '/api/collections/users').length;
  const before = changes();
  await open(pb);                                                        // a third start changes nothing
  assert.equal(changes(), before);
});

/* ------------------------------------------------------------------ converting the records (spec section 4) */

const suToken = async pb => (await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json()).token;
// The previous release's shape: one `documents` row per library, the record in raw/data.
async function seedOldDoc(pb, key, value, { raw = JSON.stringify(value) } = {}) {
  if (!pb.collection('documents')) (await open(pb)).close();      // creates documents etc.; then the old row goes in by hand
  const tok = await suToken(pb);
  const r = await fetch(pb.url + '/api/collections/documents/records', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify({ key, pos: 0, raw, data: value }) });
  assert.equal(r.status, 200);
}
const OLD_BOOKINGS = { slots: [{ id: 'b_1', start: 1765706400000, minutes: 30, kind: 'session', note: 'x', client: null, by: null, bookedAt: null, created: 1 }] };

test('pocketbase: an old bookings.json row is converted, checked, then deleted', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  await seedOldDoc(pb, 'forms.json', { forms: [], seeded: true });
  const logs = [];
  const s = await open(pb, { log: { ...silent, log: m => logs.push(m) } });
  assert.deepEqual(JSON.parse(s.read('bookings.json')), OLD_BOOKINGS);
  assert.deepEqual(JSON.parse(s.read('forms.json')), { forms: [], seeded: true });
  assert.equal(row(pb, 'documents', 'bookings.json'), undefined);
  assert.equal(row(pb, 'documents', 'forms.json'), undefined);
  assert.equal(row(pb, 'bookings', 'b_1').note, 'x');
  assert.ok(row(pb, 'documents', 'meta:bookings.json'));
  assert.match(logs.join('\n'), /pocketbase: bookings\.json moved into bookings \(1 records\)/);
  s.close();
  const changes = () => pb.requests.filter(r => r.method !== 'GET' && !r.path.endsWith('/auth-with-password')).length;
  const before = changes();
  const again = await open(pb);                 // nothing left to convert
  assert.equal(changes(), before);
  assert.deepEqual(JSON.parse(again.read('bookings.json')), OLD_BOOKINGS);
});

test('pocketbase: the four documents of every shape convert, videos as maps', async t => {
  const pb = await fake(t);
  const s0 = await open(pb);
  s0.write('db.json', JSON.stringify({ users: [{ id: U1, name: 'A', email: 'a@x.io' }], subs: [], invites: [] }));
  await s0.idle();
  const docs = {
    'bookings.json': { slots: [{ id: 'b_1', start: 1765706400000, minutes: 30, kind: 'session', note: '', client: U1, by: 'client', bookedAt: 1765706400001, created: 1 }, { id: 'b_2', start: 1765706400000, minutes: 45, kind: 'consult', note: '', client: 'gone-user-000001', by: 'trainer', bookedAt: 2, created: 2 }] },
    'programs.json': { programs: [{ id: 'p1', owner: U1, name: 'P', note: '', bundle: { routines: [] }, created: 1, updated: 2 }], odd: 1 },
    'forms.json': { forms: [{ id: 'f1', title: 'T', description: '', fields: [], published: true, repeat: false, onboarding: false, created: 1, updated: 1 }], seeded: true },
    'videos.json': { videos: { ex1: { url: 'https://v/1', at: 1 } }, howto: { ex2: { steps: ['a'], at: 2 } } }
  };
  for (const [k, v] of Object.entries(docs)) await seedOldDoc(pb, k, v);
  const s = await open(pb);
  for (const [k, v] of Object.entries(docs)) { assert.deepEqual(JSON.parse(s.read(k)), v, k); assert.equal(row(pb, 'documents', k), undefined, k); }
  assert.equal(row(pb, 'bookings', 'b_1').client, U1);
  assert.equal(row(pb, 'bookings', 'b_2').client, '');                   // no such account: kept in extra
  assert.equal(row(pb, 'exercise_videos', 'ex1').url, 'https://v/1');
  assert.deepEqual(pb.rows('bookings').map(r => r.pos), [0, 1]);
});

test('pocketbase: a document conversion that stopped half-way picks up again', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  pb.fault({ count: 1, status: 500, when: r => r.method === 'DELETE' && r.path.startsWith('/api/collections/documents/records') });
  await assert.rejects(open(pb));            // copied, not deleted
  assert.ok(row(pb, 'documents', 'bookings.json'));
  assert.ok(row(pb, 'bookings', 'b_1'));
  const s = await open(pb);
  assert.deepEqual(JSON.parse(s.read('bookings.json')), OLD_BOOKINGS);
  assert.equal(row(pb, 'documents', 'bookings.json'), undefined);
});

test('pocketbase: a document conversion that stopped in the middle of its copy copies again from the source', async t => {
  const pb = await fake(t);
  const two = { slots: [OLD_BOOKINGS.slots[0], { ...OLD_BOOKINGS.slots[0], id: 'b_2', note: 'y' }] };
  await seedOldDoc(pb, 'bookings.json', two);
  let n = 0;
  pb.fault({ count: 1, status: 'drop', when: r => r.method === 'POST' && r.path === '/api/collections/bookings/records' && ++n === 2 });
  await assert.rejects(open(pb, { waitMs: 0 }));
  assert.deepEqual(pb.rows('bookings').map(r => r.key), ['b_1']);       // one row in, no meta row yet
  assert.equal(row(pb, 'documents', 'meta:bookings.json'), undefined);
  const s = await open(pb);
  assert.deepEqual(JSON.parse(s.read('bookings.json')), two);
  assert.equal(row(pb, 'documents', 'bookings.json'), undefined);
});

test('pocketbase: an old document row left behind by a typed write is stale: deleted, not converted', async t => {
  const pb = await fake(t);
  const s0 = await open(pb);
  const now = { slots: [{ ...OLD_BOOKINGS.slots[0], id: 'b_9', note: 'newer' }] };
  s0.write('bookings.json', JSON.stringify(now));
  await s0.idle();
  s0.close();
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);                  // its delete did not land
  const logs = [];
  const s = await open(pb, { log: { ...silent, log: m => logs.push(m) } });
  assert.deepEqual(JSON.parse(s.read('bookings.json')), now);
  assert.equal(row(pb, 'documents', 'bookings.json'), undefined);
  assert.deepEqual(pb.rows('bookings').map(r => r.key), ['b_9']);
  assert.match(logs.join('\n'), /bookings\.json in documents is older than its typed rows/);
});

test('pocketbase: a document copy that does not read back the same leaves the source', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  // PocketBase "changes" the note on the way in, so the read-back differs.
  pb.tamper('bookings', r => { r.note = 'changed'; });
  await assert.rejects(open(pb), /pocketbase: bookings\.json did not copy over \(bookings\/b_1\); nothing deleted, restart to try again/);
  assert.ok(row(pb, 'documents', 'bookings.json'));
  assert.equal(row(pb, 'documents', 'meta:bookings.json'), undefined);
  await assert.rejects(open(pb), /did not copy over/);                  // and again: the source stays
  assert.ok(row(pb, 'documents', 'bookings.json'));
  pb.tamper('bookings', null);
  assert.deepEqual(JSON.parse((await open(pb)).read('bookings.json')), OLD_BOOKINGS);
});

test('pocketbase: an old document that is not JSON stops the start, nothing deleted', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'videos.json', null, { raw: '{"videos":' });
  await assert.rejects(open(pb), /^Error: pocketbase: videos\.json in documents is not valid JSON and cannot be moved into typed rows; nothing was deleted\. Look at that row in the dashboard\.$/);
  assert.ok(row(pb, 'documents', 'videos.json'));
});

test('pocketbase: a row PocketBase refuses stops the document conversion, naming it', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  pb.fault({ count: 1, status: 400, when: r => r.method === 'POST' && r.path === '/api/collections/bookings/records' });
  await assert.rejects(open(pb), /pocketbase: bookings\/b_1 could not be copied from bookings\.json \(PocketBase POST .*400.*\); nothing was deleted/);
  assert.ok(row(pb, 'documents', 'bookings.json'));
});

test('pocketbase: rows saved before their user existed get the relation on an unchanged rewrite after a restart', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const rec = { notes: [{ id: 'n1', text: 'x', at: 1765706400000 }], seen: { trainer: 0, client: 0 } };
  const slots = { slots: [{ id: 'b_1', start: 1765706400000, minutes: 30, kind: 'session', note: '', client: U2, by: 'client', bookedAt: 1, created: 1 }] };
  s.write('training-' + U2 + '.json', JSON.stringify(rec));             // no account yet: the relations stay blank
  s.write('bookings.json', JSON.stringify(slots));
  await s.idle();
  s.write('db.json', JSON.stringify({ users: [{ id: U2, name: 'B', email: 'b@x.io' }], subs: [], invites: [] }));
  await s.idle();
  assert.equal(row(pb, 'training_notes', U2 + '/n1').user, '');
  assert.equal(row(pb, 'bookings', 'b_1').client, '');
  s.close();
  const again = await open(pb);
  again.write('training-' + U2 + '.json', JSON.stringify(rec));          // unchanged
  again.write('bookings.json', JSON.stringify(slots));
  await again.idle();
  assert.equal(row(pb, 'training_notes', U2 + '/n1').user, U2);
  assert.equal(row(pb, 'training', U2).user, U2);
  assert.equal(row(pb, 'bookings', 'b_1').client, U2);
  assert.equal(row(pb, 'bookings', 'b_1').extra, null);
  // And once filled, a further restart and rewrite sends nothing.
  again.close();
  const third = await open(pb);
  const before = writesSeen(pb);
  third.write('training-' + U2 + '.json', JSON.stringify(rec));
  third.write('bookings.json', JSON.stringify(slots));
  await third.idle();
  assert.equal(writesSeen(pb), before);
});

test('pocketbase: deleting an account (as the admin route does) frees its bookings and removes its rows', async t => {
  const pb = await fake(t);
  const s = await open(pb);
  const sub = { userId: U1, endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } };
  s.write('db.json', JSON.stringify({ users: [{ id: U1, name: 'A', email: 'a@x.io' }, { id: U2, name: 'B', email: 'b@x.io' }], subs: [sub], invites: [] }));
  s.write('bookings.json', JSON.stringify({ slots: [{ id: 'b_1', start: 1765706400000, minutes: 30, kind: 'session', note: '', client: U1, by: 'client', bookedAt: 1, created: 1 }] }));
  s.write('training-' + U1 + '.json', JSON.stringify({ notes: [{ id: 'n1', text: 'x', at: 1 }], messages: [{ id: 'm1', from: 'client', text: 'hi', at: 2 }] }));
  await s.idle();
  // server.js: free the bookings, remove the coaching record, then save db.json without the user.
  const free = { slots: [{ id: 'b_1', start: 1765706400000, minutes: 30, kind: 'session', note: '', client: null, by: null, bookedAt: null, created: 1 }] };
  s.write('bookings.json', JSON.stringify(free));
  s.remove('training-' + U1 + '.json');
  s.write('db.json', JSON.stringify({ users: [{ id: U2, name: 'B', email: 'b@x.io' }], subs: [], invites: [] }));
  await s.idle();
  assert.equal(s.health().rejected, 0);
  assert.equal(row(pb, 'users', U1), undefined);
  assert.deepEqual(pb.rows('push_subscriptions'), []);
  assert.deepEqual(pb.rows('training_notes'), []);
  assert.deepEqual(pb.rows('training_messages'), []);
  assert.equal(row(pb, 'training', U1), undefined);
  assert.equal(row(pb, 'bookings', 'b_1').client, '');
  s.close();
  const back = await open(pb);
  assert.equal(back.read('training-' + U1 + '.json'), null);
  assert.deepEqual(JSON.parse(back.read('bookings.json')), free);
  assert.deepEqual(JSON.parse(back.read('db.json')).users.map(u => u.id), [U2]);
});

// The previous release's blob collections: key, pos, raw, data, readable columns, idx_<name>_key.
async function seedOldColl(pb, name, rows, cols = []) {
  const tok = await suToken(pb);
  const c = (m, p, b) => fetch(pb.url + p, { method: m, headers: { 'content-type': 'application/json', Authorization: tok }, body: b && JSON.stringify(b) }).then(r => r.json().catch(() => ({})));
  await c('POST', '/api/collections', { name, type: 'base', fields: [{ name: 'key', type: 'text', required: true, max: 4000 }, ...cols, { name: 'pos', type: 'number' }, { name: 'raw', type: 'text', max: 16777216 }, { name: 'data', type: 'json', maxSize: 16777216 }, { name: 'created', type: 'autodate', onCreate: true, onUpdate: false }, { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }], indexes: [`CREATE UNIQUE INDEX idx_${name}_key ON ${name} (\`key\`)`] });
  for (const [i, [key, v]] of rows.entries()) await c('POST', `/api/collections/${name}/records`, { key, pos: i, raw: JSON.stringify(v), data: v });
}
async function deleteCollection(pb, name) {
  const r = await fetch(pb.url + '/api/collections/' + name, { method: 'DELETE', headers: { Authorization: await suToken(pb) } });
  assert.equal(r.status, 204, name);
}
const OLD_SUB = { userId: U1, endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' }, created: '2026-12-14T09:00:00.000Z' };
const OLD_REC = { notes: [{ id: 'n1', text: 'x', at: 1765706400000 }], assignments: [], messages: [], goals: [], forms: [], seen: { trainer: 0, client: 0 }, intake: null, onboarded: 0 };
// A PocketBase as the previous release left it: users in place, these collections still blobs.
async function seedOldColls(pb, which = ['push_subscriptions', 'invites', 'training']) {
  const s0 = await open(pb);
  s0.write('db.json', JSON.stringify({ users: [{ id: U1, name: 'A', email: 'a@x.io' }], subs: [], invites: [] }));
  await s0.idle();
  s0.close();
  for (const n of which) await deleteCollection(pb, n);
  if (which.includes('push_subscriptions')) await seedOldColl(pb, 'push_subscriptions', [[OLD_SUB.endpoint, OLD_SUB]], [{ name: 'user', type: 'text' }]);
  if (which.includes('invites')) await seedOldColl(pb, 'invites', [['INV1', { code: 'INV1', note: 'gym' }], ['INV0', { code: 'INV0', revoked: true }]], [{ name: 'note', type: 'text' }]);
  if (which.includes('training')) await seedOldColl(pb, 'training', [[U1, OLD_REC], ['gone-user-000001', { notes: [{ id: 'n9', text: 'orphan', at: 1 }] }]]);
}

test('pocketbase: old push_subscriptions, invites and training are converted, ids and order kept', async t => {
  const pb = await fake(t, { withStockUsers: false });
  await seedOldColls(pb);
  const logs = [];
  const s = await open(pb, { log: { ...silent, log: m => logs.push(m) } });
  const db = JSON.parse(s.read('db.json'));
  assert.deepEqual(db.subs, [OLD_SUB]);
  assert.deepEqual(db.invites, [{ code: 'INV1', note: 'gym' }, { code: 'INV0', revoked: true }]);
  assert.deepEqual(JSON.parse(s.read('training-' + U1 + '.json')), OLD_REC);
  assert.deepEqual(JSON.parse(s.read('training-gone-user-000001.json')), { notes: [{ id: 'n9', text: 'orphan', at: 1 }] });
  for (const n of ['push_subscriptions_pre_records', 'invites_pre_records', 'training_pre_records']) assert.equal(pb.collection(n), null, n);
  assert.equal(row(pb, 'push_subscriptions', OLD_SUB.endpoint).user, U1);
  assert.equal(row(pb, 'training_notes', U1 + '/n1').user, U1);
  assert.equal(row(pb, 'training_notes', 'gone-user-000001/n9').user, '');
  assert.equal(row(pb, 'invites', 'INV1').note, 'gym');
  assert.match(logs.join('\n'), /pocketbase: push_subscriptions is now typed \(1 records\)/);
  assert.match(logs.join('\n'), /pocketbase: invites is now typed \(2 records\)/);
  assert.match(logs.join('\n'), /pocketbase: training is now typed \(2 records\)/);
  s.close();
  const changes = () => pb.requests.filter(r => r.method !== 'GET' && !r.path.endsWith('/auth-with-password')).length;
  const before = changes();
  const again = await open(pb);                                          // nothing left to convert
  assert.equal(changes(), before);
  assert.deepEqual(JSON.parse(again.read('db.json')).subs, [OLD_SUB]);
});

const STOPS = {
  rename: r => r.method === 'PATCH' && r.path === '/api/collections/push_subscriptions',
  copy: r => r.method === 'POST' && r.path === '/api/collections/push_subscriptions/records',
  delete: r => r.method === 'DELETE' && r.path === '/api/collections/push_subscriptions_pre_records'
};
for (const [stopAt, when] of Object.entries(STOPS)) {
  test(`pocketbase: a collection conversion that stopped at ${stopAt} picks up again`, async t => {
    const pb = await fake(t, { withStockUsers: false });
    await seedOldColls(pb, ['push_subscriptions']);
    pb.fault({ count: 1, status: 500, when });
    await assert.rejects(open(pb), /500/);
    assert.ok(pb.collection('push_subscriptions_pre_records') || pb.collection('push_subscriptions').fields.some(f => f.name === 'raw'), 'the source is still there');
    const s = await open(pb);
    assert.deepEqual(JSON.parse(s.read('db.json')).subs, [OLD_SUB]);
    assert.equal(pb.collection('push_subscriptions_pre_records'), null);
    assert.ok(pb.collection('push_subscriptions').fields.some(f => f.name === 'extra'));
  });
}

test('pocketbase: a coaching-record conversion that stopped part-way copies again, dropping rows no longer in the source', async t => {
  const pb = await fake(t, { withStockUsers: false });
  await seedOldColls(pb, ['training']);
  pb.fault({ count: 1, status: 500, when: r => r.method === 'DELETE' && r.path === '/api/collections/training_pre_records' });
  await assert.rejects(open(pb));
  // A row of that client that is not in its source (as if left by an earlier copy).
  const tok = await suToken(pb);
  await fetch(pb.url + '/api/collections/training_notes/records', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify({ key: U1 + '/stray', pos: 5, text: 's', at: 1 }) });
  const s = await open(pb);
  assert.deepEqual(JSON.parse(s.read('training-' + U1 + '.json')), OLD_REC);
  assert.equal(row(pb, 'training_notes', U1 + '/stray'), undefined);
  assert.equal(pb.collection('training_pre_records'), null);
});

test('pocketbase: a collection copy that does not read back the same leaves the source', async t => {
  const pb = await fake(t, { withStockUsers: false });
  await seedOldColls(pb, ['invites']);
  pb.tamper('invites', r => { if (r.key === 'INV0') r.code = 'changed'; });
  await assert.rejects(open(pb), /^Error: pocketbase: invites did not copy over \(invites\/INV0\); nothing deleted, restart to try again$/);
  assert.equal(pb.rows('invites_pre_records').length, 2);
  pb.tamper('invites', null);
  assert.deepEqual(JSON.parse((await open(pb)).read('db.json')).invites, [{ code: 'INV1', note: 'gym' }, { code: 'INV0', revoked: true }]);
});

test('pocketbase: a row PocketBase refuses stops the collection conversion, naming it; nothing deleted', async t => {
  const pb = await fake(t, { withStockUsers: false });
  await seedOldColls(pb, ['invites']);
  pb.fault({ count: 1, status: 400, when: r => r.method === 'POST' && r.path === '/api/collections/invites/records' });
  await assert.rejects(open(pb), /pocketbase: invites\/INV1 could not be copied from invites_pre_records \(PocketBase POST .*400.*\); nothing was deleted/);
  assert.equal(pb.rows('invites_pre_records').length, 2);
});

test('pocketbase: a foreign <name>_pre_records stops the start, left alone', async t => {
  const pb = await fake(t);
  const tok = await suToken(pb);
  await fetch(pb.url + '/api/collections', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify({ name: 'invites_pre_records', type: 'base', fields: [{ name: 'title', type: 'text' }] }) });
  await assert.rejects(open(pb), /^Error: pocketbase: a collection named invites_pre_records exists and is not the old invites collection: rename or remove it in the dashboard$/);
  assert.ok(pb.collection('invites_pre_records'));
});

test('pocketbase: one backup before converting, none when there is nothing to convert', async t => {
  const pb = await fake(t);
  await open(pb);
  assert.deepEqual(pb.backups(), []);                     // fresh: nothing to convert
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  const logs = [];
  await open(pb, { log: { ...silent, log: m => logs.push(m) } });
  assert.equal(pb.backups().length, 1);
  assert.match(pb.backups()[0], /^pre_records_\d{8}_\d{6}\.zip$/);
  assert.match(logs.join('\n'), /pocketbase: made backup pre_records_\d{8}_\d{6}\.zip before converting the records/);
  // The backup comes before the first change.
  const backupAt = pb.requests.findIndex(r => r.method === 'POST' && r.path === '/api/backups');
  const firstWrite = pb.requests.findIndex(r => r.method !== 'GET' && r.path.startsWith('/api/collections/bookings/records'));
  assert.ok(backupAt >= 0 && backupAt < firstWrite);
  await seedOldDoc(pb, 'programs.json', { programs: [] });
  await open(pb);
  assert.equal(pb.backups().length, 1, 'not twice');
  await open(pb);
  assert.equal(pb.requests.filter(r => r.path === '/api/backups').length, 3, 'no backup call when nothing is to convert');
});

test('pocketbase: a failed backup is a warning, the conversion goes on', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  pb.fault({ count: 1, status: 500, when: r => r.path === '/api/backups' && r.method === 'POST' });
  const warns = [];
  const s = await open(pb, { log: { ...silent, warn: m => warns.push(m) } });
  assert.deepEqual(JSON.parse(s.read('bookings.json')), OLD_BOOKINGS);
  assert.ok(warns.some(w => /^pocketbase: could not make a backup before converting the records \(.*\); going on: nothing is deleted before it is checked$/.test(w)), warns.join('\n'));
});

test('pocketbase: a coaching-record copy that does not read back the same leaves the source', async t => {
  const pb = await fake(t, { withStockUsers: false });
  await seedOldColls(pb, ['training']);
  pb.tamper('training_notes', r => { r.text = 'changed'; });
  await assert.rejects(open(pb), /^Error: pocketbase: training did not copy over \(training_notes\/[^)]*\); nothing deleted, restart to try again$/);
  assert.equal(pb.rows('training_pre_records').length, 2);
  pb.tamper('training_notes', null);
  assert.deepEqual(JSON.parse((await open(pb)).read('training-' + U1 + '.json')), OLD_REC);
  assert.equal(pb.collection('training_pre_records'), null);
});

test('pocketbase: a meta row that does not read back the same is deleted and the source kept', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  pb.tamper('documents', r => { if (r.key === 'meta:bookings.json') { r.raw = '{"changed":1}'; r.data = { changed: 1 }; } });
  await assert.rejects(open(pb), /pocketbase: bookings\.json did not copy over \(documents\/meta:bookings\.json\); nothing deleted, restart to try again/);
  assert.ok(row(pb, 'documents', 'bookings.json'));
  assert.equal(row(pb, 'documents', 'meta:bookings.json'), undefined);
  pb.tamper('documents', null);
  assert.deepEqual(JSON.parse((await open(pb)).read('bookings.json')), OLD_BOOKINGS);
});

test('pocketbase: an unreadable meta row stops the start, naming it, nothing deleted', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  await seedOldDoc(pb, 'meta:bookings.json', null, { raw: '{"slots":' });
  await assert.rejects(open(pb), /pocketbase: documents\/meta:bookings\.json is not valid JSON .*nothing was deleted/);
  assert.ok(row(pb, 'documents', 'bookings.json'));
});

test('pocketbase: a failure while converting says so and that a restart resumes', async t => {
  const pb = await fake(t);
  await seedOldDoc(pb, 'bookings.json', OLD_BOOKINGS);
  pb.fault({ count: 1, status: 500, when: r => r.method === 'POST' && r.path === '/api/collections/bookings/records' });
  await assert.rejects(open(pb), /^Error: pocketbase: converting the records to typed tables stopped \(.*\); nothing that was not copied and checked has been deleted, and a restart resumes the conversion$/);
  assert.ok(row(pb, 'documents', 'bookings.json'));
  assert.deepEqual(JSON.parse((await open(pb)).read('bookings.json')), OLD_BOOKINGS);
});
