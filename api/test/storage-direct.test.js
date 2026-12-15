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
