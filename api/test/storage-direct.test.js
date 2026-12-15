/* storage.js, sub-project 4: PocketBase API rules for optional direct access, applied at start-up
 * against the in-process fake (which stores rules; their meaning is checked on the binary). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPocketBaseStorage, openStorage, COLLECTIONS } from '../storage.js';
import { rulesFor, NO_RULES, RULE_KEYS } from '../pb-rules.js';
import { startFakePocketBase } from './helpers/fake-pocketbase.js';

const silent = { log() {}, warn() {}, error() {} };
const logs = () => { const lines = []; const f = m => lines.push(String(m)); return { lines, log: { log: f, warn: f, error: f } }; };
async function fake(t, opts) { const pb = await startFakePocketBase(opts); t.after(() => pb.close()); return pb; }
const open = (pb, extra = {}) => createPocketBaseStorage({ url: pb.url, email: pb.email, password: pb.password, log: silent, waitMs: 2000, backupCron: '', ...extra });
const DIRECT = { url: 'https://db.example.test', staffIds: ['envStaff-0000001'] };
const rulesOf = (pb, name) => Object.fromEntries(RULE_KEYS.map(k => [k, pb.collection(name)[k] ?? null]));
const collPatches = pb => pb.requests.filter(r => r.method === 'PATCH' && /^\/api\/collections\/[^/]+$/.test(r.path.split('?')[0]));
const hiddenOf = (pb, name, field) => !!pb.collection(name).fields.find(f => f.name === field)?.hidden;

test('off: every collection keeps all-null rules, and a second start changes no collection', async t => {
  const pb = await fake(t);
  const s1 = await open(pb); s1.close?.();
  for (const name of COLLECTIONS) assert.deepEqual(rulesOf(pb, name), { ...NO_RULES }, name);
  assert.equal(s1.direct, undefined);
  assert.equal(typeof s1.directToken, 'undefined');
  assert.ok(!('direct' in s1));
  const before = pb.requests.length;
  const s2 = await open(pb); s2.close?.();
  const second = pb.requests.slice(before);
  assert.deepEqual(collPatches({ requests: second }), []);
  // Only reads, and the superuser sign-in.
  assert.deepEqual(second.filter(r => r.method !== 'GET').map(r => r.path), ['/api/collections/_superusers/auth-with-password']);
});

test('on: the table\'s rules everywhere, users raw/data hidden, store.direct; a second start PATCHes nothing', async t => {
  const pb = await fake(t);
  const { lines, log } = logs();
  const s = await open(pb, { direct: DIRECT, log });
  for (const name of COLLECTIONS) assert.deepEqual(rulesOf(pb, name), rulesFor(name, DIRECT), name);
  assert.equal(hiddenOf(pb, 'users', 'raw'), true);
  assert.equal(hiddenOf(pb, 'users', 'data'), true);
  assert.equal(hiddenOf(pb, 'users', 'googleId'), true);
  assert.equal(hiddenOf(pb, 'users', 'legacyPw'), true);
  assert.equal(hiddenOf(pb, 'users', 'secrets'), true);
  assert.equal(pb.collection('users').authRule ?? null, null, 'authRule is never touched');
  assert.deepEqual(s.direct, { url: 'https://db.example.test' });
  assert.ok(lines.includes('pocketbase: direct access is on: API rules set on 19 collections'), lines.join('\n'));
  s.close?.();
  const before = pb.requests.length;
  const { lines: l2, log: log2 } = logs();
  (await open(pb, { direct: DIRECT, log: log2 })).close?.();
  assert.deepEqual(collPatches({ requests: pb.requests.slice(before) }), []);
  assert.ok(!l2.some(l => l.includes('API rules')), l2.join('\n'));
});

test('on: every column a rule names exists in its collection', async t => {
  const pb = await fake(t);
  (await open(pb, { direct: DIRECT })).close?.();
  const KEYWORDS = new Set(['true', 'false', 'null']);
  for (const name of COLLECTIONS) {
    const rule = rulesFor(name, DIRECT).listRule;
    if (!rule) continue;
    const bare = rule.replace(/"[^"]*"/g, '""').replace(/@request\.auth\.\w+/g, '');
    const idents = [...bare.matchAll(/\b([A-Za-z_]\w*)\s*(?:!=|=)/g)].map(m => m[1]).filter(x => !KEYWORDS.has(x));
    const have = new Set(pb.collection(name).fields.map(f => f.name));
    for (const id of idents) assert.ok(have.has(id), `${name}: rule names ${id}, which the collection lacks`);
  }
  const users = new Set(pb.collection('users').fields.map(f => f.name));
  for (const f of ['admin', 'disabled']) assert.ok(users.has(f), 'users.' + f);
});

test('a changed ADMIN_UIDS rewrites the rules that name staff, and nothing else', async t => {
  const pb = await fake(t);
  (await open(pb, { direct: DIRECT })).close?.();
  const before = pb.requests.length;
  (await open(pb, { direct: { ...DIRECT, staffIds: ['envStaff-0000002'] } })).close?.();
  const patched = collPatches({ requests: pb.requests.slice(before) }).map(r => r.path.split('/').pop()).sort();
  const naming = COLLECTIONS.filter(n => (rulesFor(n, DIRECT).listRule || '').includes('envStaff-0000001')).sort();
  assert.deepEqual(patched, naming);
  assert.ok(!naming.includes('exercise_videos'));
  assert.ok(naming.includes('workouts'));
});

test('off after on: rules cleared, raw/data shown again, legacyPw stays hidden', async t => {
  const pb = await fake(t);
  (await open(pb, { direct: DIRECT })).close?.();
  const { lines, log } = logs();
  const s = await open(pb, { log });
  for (const name of COLLECTIONS) assert.deepEqual(rulesOf(pb, name), { ...NO_RULES }, name);
  assert.equal(hiddenOf(pb, 'users', 'raw'), false);
  assert.equal(hiddenOf(pb, 'users', 'data'), false);
  assert.equal(hiddenOf(pb, 'users', 'googleId'), false);
  assert.equal(hiddenOf(pb, 'users', 'legacyPw'), true);
  assert.equal(hiddenOf(pb, 'users', 'secrets'), true);
  assert.ok(lines.includes('pocketbase: direct access is off: API rules cleared on 19 collections'), lines.join('\n'));
  s.close?.();
});

test('a rule set by hand in the dashboard is put back, on and off', async t => {
  const pb = await fake(t);
  (await open(pb)).close?.();
  pb.collection('invites').listRule = '';           // someone opened invites to everybody
  (await open(pb)).close?.();
  assert.equal(pb.collection('invites').listRule, null);
  pb.collection('workouts').updateRule = '@request.auth.id != ""';
  (await open(pb, { direct: DIRECT })).close?.();
  assert.deepEqual(rulesOf(pb, 'workouts'), rulesFor('workouts', DIRECT));
  pb.collection('invites').viewRule = '@request.auth.id != ""';   // and a closed one, while on
  (await open(pb, { direct: DIRECT })).close?.();
  assert.deepEqual(rulesOf(pb, 'invites'), { ...NO_RULES });
  pb.collection('users').fields.find(f => f.name === 'raw').hidden = false;   // raw shown by hand, while on
  (await open(pb, { direct: DIRECT })).close?.();
  assert.equal(hiddenOf(pb, 'users', 'raw'), true);
});

test('a rules PATCH PocketBase refuses stops the start, naming the collection', async t => {
  const pb = await fake(t);
  (await open(pb)).close?.();
  pb.fault({ count: 1, status: 400, message: 'Failed to update collection.', when: r => r.method === 'PATCH' && r.path === '/api/collections/bookings' });
  await assert.rejects(open(pb, { direct: DIRECT }), /pocketbase: PocketBase refused the API rules of bookings \(.*Failed to update collection/);
});

test('a rules PATCH that fails for another reason says so, and is not called a refusal (review A, M-6)', async t => {
  const pb = await fake(t);
  (await open(pb)).close?.();
  pb.fault({ count: 1, status: 404, message: 'Missing collection context.', when: r => r.method === 'PATCH' && r.path === '/api/collections/forms' });
  await assert.rejects(open(pb, { direct: DIRECT }), e => /pocketbase: the API rules of forms could not be set \(.*404/.test(e.message) && !/refused/.test(e.message));
});

test('openStorage: PB_DIRECT_URL and ADMIN_UIDS', async t => {
  const pb = await fake(t);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-')); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const env = { STORAGE: 'pocketbase', POCKETBASE_URL: pb.url, PB_ADMIN_EMAIL: pb.email, PB_ADMIN_PASSWORD: pb.password, PB_BACKUP_CRON: '' };
  const { lines, log } = logs();
  const s = await openStorage({ dataDir, env: { ...env, PB_DIRECT_URL: ' https://db.example.test/ ', ADMIN_UIDS: 'envStaff-0000001, bad id!' }, log });
  assert.deepEqual(s.direct, { url: 'https://db.example.test' });
  assert.deepEqual(rulesOf(pb, 'workouts'), rulesFor('workouts', { staffIds: ['envStaff-0000001'] }));
  assert.ok(lines.some(l => l.includes('ADMIN_UIDS entry is not a user id')), lines.join('\n'));
  s.close?.();
  for (const bad of ['db.example.test', 'http://', 'ftp://db.example.test', 'javascript:alert(1)']) await assert.rejects(openStorage({ dataDir, env: { ...env, PB_DIRECT_URL: bad }, log: silent }), /PB_DIRECT_URL must start with http/, bad);
  const off = await openStorage({ dataDir, env: { ...env, PB_DIRECT_URL: '' }, log: silent });
  assert.equal(off.direct, undefined); off.close?.();
  assert.deepEqual(rulesOf(pb, 'workouts'), { ...NO_RULES });
  const unset = await openStorage({ dataDir, env, log: silent });
  assert.equal(unset.direct, undefined); unset.close?.();
  const { lines: jl, log: jlog } = logs();
  const files = await openStorage({ dataDir, env: { STORAGE: 'json', PB_DIRECT_URL: 'https://db.example.test' }, log: jlog });
  assert.equal(files.kind, 'json'); assert.equal(files.direct, undefined);
  assert.ok(jl.some(l => l.includes('PB_DIRECT_URL is ignored')), jl.join('\n'));
  const { lines: jl2, log: jlog2 } = logs();
  await openStorage({ dataDir, env: { STORAGE: 'json' }, log: jlog2 });
  assert.deepEqual(jl2, [], 'json without PB_DIRECT_URL logs nothing new');
});

/* --- Task 4: PocketBase tokens for the apps, and tokenKey rotation with the API's sessions --- */
const U1 = 'Ann0000000000001';
const dbWith = users => JSON.stringify({ users, subs: [], invites: [] });
const ann = (sv, extra = {}) => ({ id: U1, name: 'Ann', email: 'ann@x.test', created: '2026-12-14T00:00:00.000Z', ...(sv ? { sv } : {}), ...extra });
const userBodies = pb => pb.requests.filter(r => r.method === 'PATCH' && r.path.startsWith('/api/collections/users/records/')).map(r => r.body || {});

test('an sv change rotates the tokenKey; other changes do not; off never', async t => {
  const pb = await fake(t);
  const s = await open(pb, { direct: DIRECT });
  s.write('db.json', dbWith([ann(0)])); await s.idle();
  const k0 = pb.tokenKeyOf('users', U1);
  assert.ok(k0, 'a new user record has a key of its own');
  s.write('db.json', dbWith([ann(0, { name: 'Annie' })])); await s.idle();
  assert.equal(pb.tokenKeyOf('users', U1), k0, 'a name change keeps the key');
  s.write('db.json', dbWith([ann(1, { name: 'Annie' })])); await s.idle();
  const k1 = pb.tokenKeyOf('users', U1);
  assert.notEqual(k1, k0, 'sign out everywhere rotates');
  // PocketBase's tokenKey field holds 30 to 60 characters: a longer key is refused (400) and the
  // whole users row with it (found end to end on v0.40.6). 25 random bytes as hex: 50 characters.
  assert.match(k1, /^[0-9a-f]{50}$/);
  s.close?.();
  const s2 = await open(pb, { direct: DIRECT });           // svAt from the loaded row: 1
  s2.write('db.json', dbWith([ann(1, { name: 'Ann' })])); await s2.idle();
  assert.equal(pb.tokenKeyOf('users', U1), k1);
  s2.write('db.json', dbWith([ann(2, { name: 'Ann' })])); await s2.idle();
  assert.notEqual(pb.tokenKeyOf('users', U1), k1);
  s2.close?.();
  const before = pb.requests.length;
  const off = await open(pb);
  const k2 = pb.tokenKeyOf('users', U1);
  off.write('db.json', dbWith([ann(3)])); await off.idle();
  assert.equal(pb.tokenKeyOf('users', U1), k2, 'off: no tokenKey is ever sent');
  assert.ok(!userBodies({ requests: pb.requests.slice(before) }).some(b => 'tokenKey' in b));
  off.close?.();
});

test('an unchanged users row sends nothing, also on; tokenKey is not part of the sig', async t => {
  const pb = await fake(t);
  const s = await open(pb, { direct: DIRECT });
  s.write('db.json', dbWith([ann(1)])); await s.idle();
  s.write('db.json', dbWith([ann(2)])); await s.idle();
  const before = pb.requests.length;
  s.write('db.json', dbWith([ann(2)])); await s.idle();
  assert.deepEqual(pb.requests.slice(before).filter(r => r.method !== 'GET'), []);
  s.close?.();
  const b2 = pb.requests.length;
  (await open(pb, { direct: DIRECT })).close?.();
  assert.ok(!pb.requests.slice(b2).some(r => r.method === 'PATCH' && r.path.startsWith('/api/collections/users/records/')), 'a restart rotates nothing');
});

test('a rotation survives a later write of the same row replacing it in the queue', async t => {
  const pb = await fake(t);
  const s = await open(pb, { direct: DIRECT });
  s.write('db.json', dbWith([ann(0)])); await s.idle();
  const k0 = pb.tokenKeyOf('users', U1);
  pb.down(true);
  s.write('db.json', dbWith([ann(1)]));                    // rotate queued
  s.write('db.json', dbWith([ann(1, { name: 'Annie' })])); // replaces it: same sv
  pb.down(false);
  await s.idle();
  assert.notEqual(pb.tokenKeyOf('users', U1), k0);
  s.close?.();
});

test('directToken: an hour, for the user asked; busy while PocketBase is down or the user is unknown', async t => {
  const pb = await fake(t);
  const s = await open(pb, { direct: DIRECT });
  s.write('db.json', dbWith([ann(0)]));
  const t0 = Date.now();
  const tok = await s.directToken(U1);                     // waits for the queued user row
  assert.match(tok.token, /^imp_/);
  assert.ok(tok.expires >= t0 + 3600000 && tok.expires <= Date.now() + 3600000);
  assert.deepEqual(Object.keys(tok).sort(), ['expires', 'token']);
  assert.deepEqual(pb.impersonations().at(-1), { coll: 'users', id: U1, duration: 3600 });
  await assert.rejects(s.directToken('nobody-000000001'), e => e.transient === true);
  pb.down(true);
  await assert.rejects(s.directToken(U1), e => e.transient === true);
  pb.down(false);
  s.close?.();
});

test('directToken: busy at once, not waiting, while the user\'s queued row cannot be written', async t => {
  const pb = await fake(t);
  const s = await open(pb, { direct: DIRECT });
  s.write('db.json', dbWith([ann(0)])); await s.idle();
  pb.down(true);
  s.write('db.json', dbWith([ann(0, { name: 'Annie' })]));  // queued, and PocketBase is down
  const t0 = Date.now();
  await assert.rejects(s.directToken(U1), e => e.transient === true);
  assert.ok(Date.now() - t0 < 5000, 'answered within seconds: ' + (Date.now() - t0) + ' ms');
  pb.down(false);
  await s.idle();
  assert.match((await s.directToken(U1)).token, /^imp_/);
  s.close?.();
});

test('PB_DIRECT_URL over plain http to a host other than localhost logs a warning; https and localhost do not', async t => {
  const warned = async url => {
    const pb = await fake(t);
    const { lines, log } = logs();
    const s = await openStorage({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'og-')), env: { STORAGE: 'pocketbase', POCKETBASE_URL: pb.url, PB_ADMIN_EMAIL: pb.email, PB_ADMIN_PASSWORD: pb.password, POCKETBASE_WAIT_MS: '2000', PB_DIRECT_URL: url }, log });
    s.close?.();
    return lines.some(l => /PB_DIRECT_URL is plain http/.test(l));
  };
  assert.equal(await warned('http://db.example.test'), true);
  assert.equal(await warned('https://db.example.test'), false);
  assert.equal(await warned('http://localhost:8090'), false);
  assert.equal(await warned('http://127.0.0.1:8090'), false);
});
