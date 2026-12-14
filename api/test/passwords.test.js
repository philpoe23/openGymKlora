/* passwords.js: scrypt for an old hash, PocketBase for a moved one, and the move in between. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPasswords } from '../passwords.js';
import { hashPassword, BusyError } from '../password.js';

function fakeStore({ check = async () => true, set = async () => {} } = {}) {
  const calls = [];
  return { kind: 'pocketbase', calls,
    userPasswordCheck: async (...a) => { calls.push(['check', ...a]); return check(...a); },
    userPasswordSet: async (...a) => { calls.push(['set', ...a]); return set(...a); } };
}
const quiet = { error() {}, warn() {}, log() {} };

test('local: scrypt only, afterSet and scramble do nothing', async () => {
  const p = createPasswords({ store: { kind: 'json' }, save() {}, log: quiet });
  assert.equal(p.kind, 'local');
  const user = { id: 'u', pw: { h: await hashPassword('right pass 1'), set: 'x' } };
  assert.equal(await p.verify(user, user.pw, 'right pass 1'), true);
  assert.equal(await p.verify(user, user.pw, 'wrong pass 1'), false);
  assert.equal(await p.verify(user, undefined, 'right pass 1'), false);
  p.afterSet(user, user.pw, 'right pass 1'); p.scramble(user); await p.idle();
  assert.ok(user.pw.h);
});

test('pocketbase: an old hash is checked with scrypt, then moved in place', async () => {
  const store = fakeStore();
  let saves = 0;
  const p = createPasswords({ store, save: () => saves++, log: quiet });
  const user = { id: 'u', email: 'a@x.test', pw: { h: await hashPassword('right pass 1'), set: 'x' } };
  const rec = user.pw;
  assert.equal(await p.verify(user, rec, 'right pass 1'), true);
  await p.idle();
  assert.deepEqual(store.calls, [['set', 'u', 'right pass 1', 'a@x.test']]);
  assert.equal(user.pw, rec);                    // the same object, edited in place
  assert.deepEqual(rec, { set: 'x', pb: true });
  assert.equal(saves, 1);
  assert.equal(await p.verify(user, rec, 'right pass 1'), true);
  assert.deepEqual(store.calls.at(-1), ['check', 'u', 'a@x.test', 'right pass 1']);
});

test('pocketbase: no e-mail keeps the scrypt hash', async () => {
  const store = fakeStore();
  const p = createPasswords({ store, save() {}, log: quiet });
  const user = { id: 'u', pw: { h: await hashPassword('right pass 1'), set: 'x' } };
  assert.equal(await p.verify(user, user.pw, 'right pass 1'), true);
  await p.idle();
  assert.equal(store.calls.length, 0);
  assert.ok(user.pw.h);
});

test('pocketbase: a move that fails leaves the hash; a replaced rec is not marked', async () => {
  const store = fakeStore({ set: async () => { throw Object.assign(new Error('down'), { transient: true }); } });
  const p = createPasswords({ store, save() {}, log: quiet });
  const user = { id: 'u', email: 'a@x.test', pw: { h: await hashPassword('one pass 11'), set: 'x' } };
  p.afterSet(user, user.pw, 'one pass 11'); await p.idle();
  assert.ok(user.pw.h);
  const ok = fakeStore();
  const q = createPasswords({ store: ok, save() {}, log: quiet });
  const old = user.pw;
  q.afterSet(user, old, 'one pass 11');
  user.pw = { h: 'newer', set: 'y' };            // changed while the move was on its way
  await q.idle();
  assert.equal(old.pb, undefined);
  assert.equal(user.pw.h, 'newer');
});

test('pocketbase: moves for one account run in order', async () => {
  const order = [];
  let release;
  const gate = new Promise(r => { release = r; });
  const store = fakeStore({ set: async (id, pw) => { if (pw === 'first pass 1') await gate; order.push(pw); } });
  const p = createPasswords({ store, save() {}, log: quiet });
  const user = { id: 'u', email: 'a@x.test', pw: { h: 'a', set: '1' } };
  p.afterSet(user, user.pw, 'first pass 1');
  user.pw = { h: 'b', set: '2' };
  p.afterSet(user, user.pw, 'second pass 2');
  release(); await p.idle();
  assert.deepEqual(order, ['second pass 2']);    // the first rec was replaced before its turn: skipped
  assert.equal(user.pw.pb, true);
});

test('pocketbase: queued jobs that are still current run in order', async () => {
  const order = [];
  let release;
  const gate = new Promise(r => { release = r; });
  const store = fakeStore({ set: async (id, pw) => { if (pw === 'first pass 1') await gate; order.push(pw.length >= 40 ? 'random' : pw); } });
  const p = createPasswords({ store, save() {}, log: quiet });
  const user = { id: 'u', email: 'a@x.test', pw: { h: 'a', set: '1' } };
  p.afterSet(user, user.pw, 'first pass 1');
  p.scramble(user);
  release(); await p.idle();
  assert.deepEqual(order, ['first pass 1', 'random']);
});

test('pocketbase: a stale afterSet after a newer one does not overwrite it', async () => {
  const store = fakeStore();
  const p = createPasswords({ store, save() {}, log: quiet });
  const oldRec = { h: 'a', set: '1' };
  const user = { id: 'u', email: 'a@x.test', pw: { h: 'b', set: '2' } };
  p.afterSet(user, user.pw, 'newer pass 22');
  p.afterSet(user, oldRec, 'older pass 11');
  await p.idle();
  assert.deepEqual(store.calls, [['set', 'u', 'newer pass 22', 'a@x.test']]);
  assert.equal(user.pw.pb, true);
});

test('pocketbase: a stale afterSet after a reset and scramble does not restore the old password', async () => {
  const store = fakeStore();
  const p = createPasswords({ store, save() {}, log: quiet });
  const rec = { h: 'a', set: '1' };
  const user = { id: 'u', email: 'a@x.test', pw: rec };
  p.afterSet(user, rec, 'old pass 111');
  delete user.pw;
  p.scramble(user);
  await p.idle();
  assert.equal(store.calls.length, 1);
  assert.ok(store.calls.at(-1)[2].length >= 40);
  assert.equal(rec.pb, undefined);
});

test('pocketbase: a failed move is logged once per user until a write succeeds', async () => {
  let fail = true;
  const store = fakeStore({ set: async () => { if (fail) throw new Error('down'); } });
  let errors = 0;
  const p = createPasswords({ store, save() {}, log: { error() { errors++; } } });
  const mk = () => ({ id: 'u', email: 'a@x.test', pw: { h: 'a', set: '1' } });
  for (let i = 0; i < 3; i++) { const u = mk(); p.afterSet(u, u.pw, 'some pass 11'); await p.idle(); }
  assert.equal(errors, 1);
  fail = false;
  const ok = mk(); p.afterSet(ok, ok.pw, 'some pass 11'); await p.idle();
  fail = true;
  const again = mk(); p.afterSet(again, again.pw, 'some pass 11'); await p.idle();
  assert.equal(errors, 2);
});

test('pocketbase: unreachable means busy, not wrong', async () => {
  const store = fakeStore({ check: async () => { throw Object.assign(new Error('ECONNREFUSED'), { transient: true }); } });
  const p = createPasswords({ store, save() {}, log: quiet });
  const user = { id: 'u', email: 'a@x.test', pw: { pb: true, set: 'x' } };
  await assert.rejects(p.verify(user, user.pw, 'any pass 12'), BusyError);
});

test('pocketbase: a check that fails for another reason is busy too, and logged once', async () => {
  let broken = true;
  const store = fakeStore({ check: async () => { if (broken) throw Object.assign(new Error('PocketBase superuser sign-in failed (403)'), { status: 403, transient: false }); return true; } });
  const errors = [];
  const p = createPasswords({ store, save() {}, log: { error(m) { errors.push(m); } } });
  const user = { id: 'u', email: 'a@x.test', pw: { pb: true, set: 'x' } };
  await assert.rejects(p.verify(user, user.pw, 'any pass 12'), BusyError);
  await assert.rejects(p.verify(user, user.pw, 'any pass 12'), BusyError);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /superuser sign-in failed/);
  // Fixed, then broken again: the fault that comes back is logged again.
  broken = false;
  assert.equal(await p.verify(user, user.pw, 'any pass 12'), true);
  broken = true;
  await assert.rejects(p.verify(user, user.pw, 'any pass 12'), BusyError);
  assert.equal(errors.length, 2);
});

test('pocketbase: scramble sets a random password after queued moves', async () => {
  const store = fakeStore();
  const p = createPasswords({ store, save() {}, log: quiet });
  const user = { id: 'u', email: 'a@x.test' };
  p.scramble(user); await p.idle();
  assert.equal(store.calls[0][0], 'set');
  assert.ok(store.calls[0][2].length >= 40);
});

test('pocketbase: a move PocketBase refuses (e-mail column not the address) keeps the scrypt hash; scramble passes no address', async () => {
  const store = fakeStore({ set: async (id, pw, email) => { if (email) throw new Error('the e-mail column of user u does not hold the account\'s address'); } });
  const errors = [];
  const p = createPasswords({ store, save() {}, log: { error(m) { errors.push(m); } } });
  const user = { id: 'u', email: 'a@x.test', pw: { h: await hashPassword('right pass 1'), set: 'x' } };
  assert.equal(await p.verify(user, user.pw, 'right pass 1'), true);
  await p.idle();
  assert.ok(user.pw.h, 'a refused move keeps the scrypt hash');
  assert.equal(user.pw.pb, undefined);
  assert.equal(await p.verify(user, user.pw, 'right pass 1'), true);   // scrypt still checks it
  await p.idle();
  assert.equal(errors.length, 1);                                      // logged once
  p.scramble(user); await p.idle();
  assert.equal(store.calls.at(-1).length, 3);                           // ['set', id, pw]: no address
});
