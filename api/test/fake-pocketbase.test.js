/* The fake PocketBase's auth collections, as checked against v0.40.6 (docs/superpowers/specs/2026-12-14-pocketbase-auth-design.md, appendix). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakePocketBase } from './helpers/fake-pocketbase.js';

async function su(pb) {
  const r = await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) });
  return (await r.json()).token;
}
const call = (pb, tok, method, p, body) => fetch(pb.url + p, { method, headers: { 'content-type': 'application/json', ...(tok ? { Authorization: tok } : {}) }, body: body && JSON.stringify(body) })
  .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
const AUTH = { name: 'users', type: 'auth', fields: [
  { name: 'id', type: 'text', primaryKey: true, system: true, required: true, pattern: '^[A-Za-z0-9_-]+$', min: 15, max: 32 },
  { name: 'email', type: 'email', system: true },
  { name: 'name', type: 'text' },
  { name: 'legacyPw', type: 'text', hidden: true }
], passwordAuth: { enabled: true, identityFields: ['email'] } };

test('fake pocketbase: auth collection records, passwords, auth-with-password, rename', async t => {
  const pb = await startFakePocketBase({ withStockUsers: false, authAsGuest: true });
  t.after(() => pb.close());
  const tok = await su(pb);
  assert.equal((await call(pb, tok, 'POST', '/api/collections', AUTH)).status, 200);
  const noPw = await call(pb, tok, 'POST', '/api/collections/users/records', { id: 'Ab-_cdEFgh123456', email: 'a@x.test' });
  assert.equal(noPw.status, 400);
  const badId = await call(pb, tok, 'POST', '/api/collections/users/records', { id: 'bad id!', email: 'a@x.test', password: 'pass-word-1', passwordConfirm: 'pass-word-1' });
  assert.equal(badId.status, 400);
  const a = await call(pb, tok, 'POST', '/api/collections/users/records', { id: 'Ab-_cdEFgh123456', email: 'a@x.test', password: 'pass-word-1', passwordConfirm: 'pass-word-1', legacyPw: 'h' });
  assert.equal(a.status, 200);
  assert.equal(a.body.id, 'Ab-_cdEFgh123456');
  assert.ok(!('password' in a.body));
  assert.equal(a.body.legacyPw, 'h');                                   // a superuser sees hidden fields
  const dup = await call(pb, tok, 'POST', '/api/collections/users/records', { id: 'Other_123456789', email: 'a@x.test', password: 'pass-word-1', passwordConfirm: 'pass-word-1' });
  assert.equal(dup.status, 400);
  const ok = await call(pb, null, 'POST', '/api/collections/users/auth-with-password', { identity: 'a@x.test', password: 'pass-word-1' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.record.id, 'Ab-_cdEFgh123456');
  assert.ok(!('legacyPw' in ok.body.record));                           // hidden from everyone else
  assert.equal((await call(pb, null, 'POST', '/api/collections/users/auth-with-password', { identity: 'a@x.test', password: 'wrong-pass' })).status, 400);
  assert.equal((await call(pb, tok, 'PATCH', '/api/collections/users/records/Ab-_cdEFgh123456', { password: 'new-pass-22', passwordConfirm: 'new-pass-22' })).status, 200);
  assert.equal((await call(pb, null, 'POST', '/api/collections/users/auth-with-password', { identity: 'a@x.test', password: 'new-pass-22' })).status, 200);
  assert.equal(pb.passwordOf('users', 'Ab-_cdEFgh123456'), 'new-pass-22');
  assert.equal((await call(pb, tok, 'PATCH', '/api/collections/users', { name: 'users_pre_auth' })).status, 200);
  assert.equal(pb.collection('users'), null);
  assert.equal(pb.collection('users_pre_auth').type, 'auth');
});

test('fake pocketbase: emailOptional and authAsGuest switches', async t => {
  const pb = await startFakePocketBase({ withStockUsers: false, emailOptional: false, authAsGuest: false });
  t.after(() => pb.close());
  const tok = await su(pb);
  await call(pb, tok, 'POST', '/api/collections', AUTH);
  assert.equal((await call(pb, tok, 'POST', '/api/collections/users/records', { id: 'NoMail_12345678', password: 'pass-word-1', passwordConfirm: 'pass-word-1' })).status, 400);
  await call(pb, tok, 'POST', '/api/collections/users/records', { id: 'Ab-_cdEFgh123456', email: 'a@x.test', password: 'pass-word-1', passwordConfirm: 'pass-word-1' });
  assert.equal((await call(pb, null, 'POST', '/api/collections/users/auth-with-password', { identity: 'a@x.test', password: 'pass-word-1' })).status, 403);
  assert.equal((await call(pb, tok, 'POST', '/api/collections/users/auth-with-password', { identity: 'a@x.test', password: 'pass-word-1' })).status, 200);
});

test('fake pocketbase: partial unique indexes, and index names are global', async t => {
  const pb = await startFakePocketBase({ withStockUsers: false });
  t.after(() => pb.close());
  const tok = await su(pb);
  const coll = { name: 'things', fields: [{ name: 'key', type: 'text' }, { name: 'g', type: 'text' }], indexes: ['CREATE UNIQUE INDEX idx_things_key ON things (`key`)', "CREATE UNIQUE INDEX idx_things_g ON things (`g`) WHERE `g` != ''"] };
  assert.equal((await call(pb, tok, 'POST', '/api/collections', coll)).status, 200);
  const add = body => call(pb, tok, 'POST', '/api/collections/things/records', body);
  assert.equal((await add({ key: 'a', g: 'x' })).status, 200);
  const dup = await add({ key: 'b', g: 'x' });
  assert.equal(dup.status, 400);
  assert.equal(dup.body.data.g.code, 'validation_not_unique');
  assert.equal((await add({ key: 'c', g: '' })).status, 200);
  assert.equal((await add({ key: 'd', g: '' })).status, 200);             // empty values never clash
  assert.equal((await add({ key: 'a', g: '' })).status, 400);             // the plain unique index
  // Renamed, a collection keeps its index names: another may not reuse them.
  assert.equal((await call(pb, tok, 'PATCH', '/api/collections/things', { name: 'things_old' })).status, 200);
  const again = await call(pb, tok, 'POST', '/api/collections', coll);
  assert.equal(again.status, 400);
  assert.equal(again.body.data.indexes.code, 'validation_existing_index_name');
});

test('fake pocketbase: a renamed collection keeps its index names, the indexes follow the table (as v0.40.6)', async t => {
  const pb = await startFakePocketBase({ withStockUsers: false });
  t.after(() => pb.close());
  const tok = await su(pb);
  await call(pb, tok, 'POST', '/api/collections', { name: 'users', type: 'base', fields: [{ name: 'key', type: 'text' }], indexes: ['CREATE UNIQUE INDEX idx_users_key ON users (`key`)'] });
  const ren = await call(pb, tok, 'PATCH', '/api/collections/users', { name: 'users_pre_auth' });
  // What the real binary answered (checked 2026-12-14, Task 4).
  assert.deepEqual(ren.body.indexes, ['CREATE UNIQUE INDEX `idx_users_key` ON `users_pre_auth` (`key`)']);
  // The name stays taken: a new collection cannot reuse it.
  assert.equal((await call(pb, tok, 'POST', '/api/collections', { name: 'users', type: 'base', fields: [{ name: 'key', type: 'text' }], indexes: ['CREATE UNIQUE INDEX idx_users_key ON users (`key`)'] })).status, 400);
});

// Relations, dates, selects, text caps and backups (spec 2026-12-14-pocketbase-records-design.md, appendix).
const callAs = (pb, tok) => (m, p, b) => fetch(pb.url + p, { method: m, headers: { 'content-type': 'application/json', Authorization: tok }, body: b && JSON.stringify(b) })
  .then(async r => ({ status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) }));

test('fake: relation fields check the id, and a user delete cascades, empties or is refused', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const c = callAs(pb, await su(pb));
  const usersId = pb.collection('users').id;
  for (const id of ['aaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbb']) assert.equal((await c('POST', '/api/collections/users/records', { id, email: id + '@x.test', password: 'pw-123456789', passwordConfirm: 'pw-123456789' })).status, 200);
  const rel = (name, o) => ({ name, type: 'relation', collectionId: usersId, maxSelect: 1, ...o });
  await c('POST', '/api/collections', { name: 'keep', type: 'base', fields: [rel('user', { cascadeDelete: false })] });
  await c('POST', '/api/collections', { name: 'casc', type: 'base', fields: [rel('user', { cascadeDelete: true })] });
  await c('POST', '/api/collections', { name: 'req', type: 'base', fields: [rel('user', { cascadeDelete: false, required: true })] });
  const missing = await c('POST', '/api/collections/keep/records', { user: 'nosuchuser00000' });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.data.user.code, 'validation_missing_rel_records');
  const k = (await c('POST', '/api/collections/keep/records', { user: 'aaaaaaaaaaaaaaa' })).body;
  assert.equal(k.user, 'aaaaaaaaaaaaaaa');
  const cs = (await c('POST', '/api/collections/casc/records', { user: 'aaaaaaaaaaaaaaa' })).body;
  assert.equal((await c('DELETE', '/api/collections/users/records/aaaaaaaaaaaaaaa')).status, 204);
  assert.equal((await c('GET', `/api/collections/keep/records/${k.id}`)).body.user, '');
  assert.equal((await c('GET', `/api/collections/casc/records/${cs.id}`)).status, 404);
  await c('POST', '/api/collections/req/records', { user: 'bbbbbbbbbbbbbbb' });
  const refused = await c('DELETE', '/api/collections/users/records/bbbbbbbbbbbbbbb');
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /required relation reference/);
});

test('fake: date, select and text caps behave like v0.40.6', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const c = callAs(pb, await su(pb));
  await c('POST', '/api/collections', { name: 'f', type: 'base', fields: [
    { name: 'when', type: 'date' }, { name: 's', type: 'select', values: ['a', 'b'], maxSelect: 1 },
    { name: 't', type: 'text' }, { name: 't9', type: 'text', max: 9 }] });
  const date = async v => (await c('POST', '/api/collections/f/records', { when: v })).body.when;
  assert.equal(await date('2026-12-14T10:00:00.123Z'), '2026-12-14 10:00:00.123Z');
  assert.equal(await date('2026-12-14 10:00:00.123Z'), '2026-12-14 10:00:00.123Z');
  assert.equal(await date('2026-12-14T10:00:00Z'), '2026-12-14 10:00:00.000Z');
  assert.equal(await date('yesterday'), '');
  assert.equal(await date(''), '');
  assert.equal((await c('POST', '/api/collections/f/records', { s: 'z' })).body.data.s.code, 'validation_invalid_value');
  assert.equal((await c('POST', '/api/collections/f/records', { s: '' })).status, 200);
  assert.equal((await c('POST', '/api/collections/f/records', { t: 'x'.repeat(5001) })).body.data.t.code, 'validation_max_text_constraint');
  assert.equal((await c('POST', '/api/collections/f/records', { t: 'x'.repeat(5000) })).status, 200);
  assert.equal((await c('POST', '/api/collections/f/records', { t9: 'x'.repeat(10) })).status, 400);
});

test('fake: non-unique index names are taken too; backups', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const c = callAs(pb, await su(pb));
  assert.equal((await c('POST', '/api/collections', { name: 'a', type: 'base', fields: [{ name: 'k', type: 'text' }], indexes: ['CREATE INDEX idx_same ON a (`k`)'] })).status, 200);
  assert.equal((await c('POST', '/api/collections', { name: 'b', type: 'base', fields: [{ name: 'k', type: 'text' }], indexes: ['CREATE INDEX idx_same ON b (`k`)'] })).status, 400);
  assert.equal((await c('POST', '/api/backups', { name: 'pre_records_20261214_101010.zip' })).status, 204);
  assert.equal((await c('POST', '/api/backups', { name: 'pre_records_20261214_101010.zip' })).body.data.name.code, 'validation_backup_name_exists');
  assert.equal((await c('POST', '/api/backups', { name: 'Bad Name.zip' })).body.data.name.code, 'validation_match_invalid');
  assert.deepEqual((await c('GET', '/api/backups')).body.map(b => b.key), ['pre_records_20261214_101010.zip']);
  assert.deepEqual(pb.backups(), ['pre_records_20261214_101010.zip']);
  assert.equal((await fetch(pb.url + '/api/backups')).status, 401);
});

test('fake pocketbase: a lone UTF-16 surrogate anywhere in a record is refused with 400, as on v0.40.6', async t => {
  const pb = await startFakePocketBase();
  t.after(() => pb.close());
  const tok = await su(pb);
  assert.equal((await call(pb, tok, 'POST', '/api/collections', { name: 'notes', type: 'base', fields: [{ name: 'key', type: 'text' }, { name: 'raw', type: 'text' }, { name: 'extra', type: 'json' }] })).status, 200);
  assert.equal((await call(pb, tok, 'POST', '/api/collections/notes/records', { key: 'a\ud83d' })).status, 400);
  assert.equal((await call(pb, tok, 'POST', '/api/collections/notes/records', { key: 'a', extra: { x: ['\udc00'] } })).status, 400);
  assert.equal((await call(pb, tok, 'POST', '/api/collections/notes/records', { key: 'a', extra: { ['\udc00']: 1 } })).status, 400);
  const ok = await call(pb, tok, 'POST', '/api/collections/notes/records', { key: 'a 💪', raw: JSON.stringify('\ud83d') });
  assert.equal(ok.status, 200);
  assert.equal((await call(pb, tok, 'PATCH', '/api/collections/notes/records/' + ok.body.id, { key: '\ud83d' })).status, 400);
  assert.equal(pb.rows('notes').length, 1);
});

test('fake pocketbase: impersonate (superuser only) and tokenKey kept, never answered', async t => {
  const pb = await startFakePocketBase({ withStockUsers: false });
  t.after(() => pb.close());
  const tok = await su(pb);
  assert.equal((await call(pb, tok, 'POST', '/api/collections', AUTH)).status, 200);
  assert.equal((await call(pb, tok, 'POST', '/api/collections', { name: 'notes', type: 'base', fields: [{ name: 'key', type: 'text' }] })).status, 200);
  const id = 'Ab-_cdEFgh123456';
  assert.equal((await call(pb, tok, 'POST', '/api/collections/users/records', { id, email: 'a@x.test', password: 'password 12', passwordConfirm: 'password 12', legacyPw: 'h' })).status, 200);
  const k0 = pb.tokenKeyOf('users', id);
  assert.equal(typeof k0, 'string'); assert.equal(k0.length, 50);
  assert.equal('tokenKey' in (await call(pb, tok, 'GET', `/api/collections/users/records/${id}`)).body, false);
  const imp = await call(pb, tok, 'POST', `/api/collections/users/impersonate/${id}`, { duration: 3600 });
  assert.equal(imp.status, 200);
  assert.match(imp.body.token, /^imp_/);
  assert.equal(imp.body.record.id, id);
  assert.equal('legacyPw' in imp.body.record, false);
  assert.equal('tokenKey' in imp.body.record, false);
  assert.deepEqual(pb.impersonations(), [{ coll: 'users', id, duration: 3600 }]);
  assert.equal((await call(pb, tok, 'POST', `/api/collections/users/impersonate/${id}`, {})).status, 200);
  assert.deepEqual(pb.impersonations().at(-1), { coll: 'users', id, duration: undefined });
  const denied = await call(pb, imp.body.token, 'POST', `/api/collections/users/impersonate/${id}`, {});
  assert.equal(denied.status, 403);
  assert.equal(denied.body.message, 'The authorized record is not allowed to perform this action.');
  assert.equal((await call(pb, null, 'POST', `/api/collections/users/impersonate/${id}`, {})).status, 403);
  assert.equal((await call(pb, tok, 'POST', '/api/collections/users/impersonate/Zz9_yx8-WV7utS6r', {})).status, 404);
  assert.equal((await call(pb, tok, 'POST', `/api/collections/notes/impersonate/${id}`, {})).status, 404);
  assert.equal(pb.impersonations().length, 2, 'refused calls are not recorded');
  const p = await call(pb, tok, 'PATCH', `/api/collections/users/records/${id}`, { tokenKey: 'k'.repeat(50) });
  assert.equal(p.status, 200);
  assert.equal('tokenKey' in p.body, false);
  assert.equal(pb.tokenKeyOf('users', id), 'k'.repeat(50));
  assert.equal((await call(pb, tok, 'PATCH', `/api/collections/users/records/${id}`, { name: 'Ann' })).status, 200);
  assert.equal(pb.tokenKeyOf('users', id), 'k'.repeat(50), 'a PATCH without tokenKey keeps it');
  // As the binary: the tokenKey field holds 30 to 60 characters (v0.40.6: min 30, max 60).
  for (const bad of ['k'.repeat(29), 'k'.repeat(61), 'x'.repeat(64)]) {
    const r = await call(pb, tok, 'PATCH', `/api/collections/users/records/${id}`, { tokenKey: bad });
    assert.equal(r.status, 400, bad.length + ' characters');
    assert.ok(r.body.data.tokenKey, JSON.stringify(r.body));
  }
  assert.equal(pb.tokenKeyOf('users', id), 'k'.repeat(50), 'a refused tokenKey changes nothing');
  assert.equal((await call(pb, tok, 'PATCH', `/api/collections/users/records/${id}`, { tokenKey: 'k'.repeat(30) })).status, 200);
  assert.equal((await call(pb, tok, 'PATCH', `/api/collections/users/records/${id}`, { tokenKey: 'k'.repeat(60) })).status, 200);
  // A new password renews the tokenKey, as the binary does (ends the record's tokens).
  assert.equal((await call(pb, tok, 'PATCH', `/api/collections/users/records/${id}`, { password: 'password 13', passwordConfirm: 'password 13' })).status, 200);
  assert.notEqual(pb.tokenKeyOf('users', id), 'k'.repeat(60));
  assert.equal(pb.tokenKeyOf('users', 'nobody-000000001'), null);
});
