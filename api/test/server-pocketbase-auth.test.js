/* Sign-in on PocketBase, end to end: real server.js in a child, STORAGE=pocketbase against the fake.
 * The child's DATA_DIR holds the previous release's db.json; server.js moves it into the empty
 * PocketBase on start-up (openStorage -> migrateFiles), as a real upgrade does. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';
import { startFakePocketBase } from './helpers/fake-pocketbase.js';
import { hashPassword } from '../password.js';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'http://localhost:8080';
const UID = 'Ab-_cdEFgh123456', NOMAIL = 'Zz9_yx8-WV7utS6r';

// The previous release's data: db.json with two scrypt-password accounts, one without an e-mail.
async function seed(dir, bobEmail) {
  const created = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ users: [
    { id: UID, name: 'Ann', email: 'ann@x.test', created, pw: { h: await hashPassword('old password 1'), set: created } },
    { id: NOMAIL, name: 'Bob', ...(bobEmail ? { email: bobEmail } : {}), created, pw: { h: await hashPassword('bob password 1'), set: created } }
  ], subs: [], invites: [] }));
}

async function start(t, pb, { bobEmail } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pbauth-'));
  await seed(dataDir, bobEmail);
  const child = spawn(process.execPath, ['server.js'], { cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN, STORAGE: 'pocketbase', POCKETBASE_URL: pb.url,
      PB_ADMIN_EMAIL: pb.email, PB_ADMIN_PASSWORD: pb.password, PB_BACKUP_CRON: '', STAFF_ONLY_WEB: '0', PASSWORD_LOGIN: '1',
      INVITE_ONLY: '0', ADMIN_UIDS: '' } });
  const h = { log: '' };
  child.stdout.on('data', d => h.log += d); child.stderr.on('data', d => h.log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  h.port = await boundPort(child, () => h.log);
  h.call = (method, p, body, headers = {}) => fetch(`http://127.0.0.1:${h.port}${p}`, { method, headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers }, body: body && JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie') }));
  return h;
}
const until = async ok => { for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 50)); };
const userAuths = pb => pb.requests.filter(r => r.path.endsWith('/auth-with-password') && !r.path.includes('_superusers')).length;

test('an old password signs in and moves to PocketBase; the second sign-in goes through PocketBase', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb);
  const r1 = await h.call('POST', '/api/login/password', { identifier: 'ann@x.test', password: 'old password 1', token: true });
  assert.equal(r1.status, 200, h.log);
  assert.equal(r1.body.user.needsEmail, undefined);
  await until(() => pb.passwordOf('users', UID) === 'old password 1');
  assert.equal(pb.passwordOf('users', UID), 'old password 1');
  await until(() => !pb.rows('users').find(r => r.id === UID).legacyPw);
  assert.equal(pb.rows('users').find(r => r.id === UID).legacyPw, '');
  const before = userAuths(pb);
  const r2 = await h.call('POST', '/api/login/password', { identifier: 'Ann', password: 'old password 1', token: true });
  assert.equal(r2.status, 200, h.log);
  assert.equal(userAuths(pb), before + 1);
  assert.equal((await h.call('POST', '/api/login/password', { identifier: 'ann@x.test', password: 'wrong password', token: true })).status, 401);
  pb.down(true);
  const busy = await h.call('POST', '/api/login/password', { identifier: 'ann@x.test', password: 'old password 1', token: true });
  assert.equal(busy.status, 503); assert.equal(busy.body.code, 'busy');
  pb.down(false);
});

test('a PocketBase that refuses the superuser sign-in answers busy, never 500', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb);
  assert.equal((await h.call('POST', '/api/login/password', { identifier: 'Ann', password: 'old password 1', token: true })).status, 200);
  await until(() => !pb.rows('users').find(r => r.id === UID).legacyPw);
  // Every user check and the superuser sign-in it retries with answer 403: a configuration problem.
  pb.fault({ count: 2, status: 403, when: r => r.path.endsWith('/auth-with-password') });
  const r = await h.call('POST', '/api/login/password', { identifier: 'Ann', password: 'old password 1', token: true });
  assert.equal(r.status, 503, h.log); assert.equal(r.body.code, 'busy');
  assert.match(h.log, /PocketBase/);
});

test('needsEmail, adding the address, sign-up needs an e-mail, an address cannot be removed', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb);
  const bob = await h.call('POST', '/api/login/password', { identifier: 'Bob', password: 'bob password 1', token: true });
  assert.equal(bob.status, 200, h.log);
  assert.equal(bob.body.user.needsEmail, true);
  const auth = { Authorization: 'Bearer ' + bob.body.token };
  assert.equal((await h.call('GET', '/api/me', undefined, auth)).body.user.needsEmail, true);
  const set = await h.call('POST', '/api/account/email', { email: 'bob@x.test', current: 'bob password 1' }, auth);
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal((await h.call('GET', '/api/me', undefined, auth)).body.user.needsEmail, undefined);
  await until(() => pb.passwordOf('users', NOMAIL) === 'bob password 1');
  assert.equal(pb.passwordOf('users', NOMAIL), 'bob password 1');
  const del = await h.call('DELETE', '/api/account/email', { current: 'bob password 1' }, auth);
  assert.equal(del.status, 400); assert.equal(del.body.code, 'email-required');
  const empty = await h.call('POST', '/api/account/email', { email: '', current: 'bob password 1' }, auth);
  assert.equal(empty.status, 400); assert.equal(empty.body.code, 'email-required');
  const noMail = await h.call('POST', '/api/register/password', { name: 'Cat', password: 'cat password 1' });
  assert.equal(noMail.status, 400); assert.equal(noMail.body.code, 'email-required');
  const cat = await h.call('POST', '/api/register/password', { name: 'Cat', password: 'cat password 1', email: 'cat@x.test' });
  assert.equal(cat.status, 200, JSON.stringify(cat.body));
  const catMoved = () => pb.rows('users').find(r => r.email === 'cat@x.test' && pb.passwordOf('users', r.id) === 'cat password 1');
  await until(catMoved);
  assert.ok(catMoved());
});

test('passkey and device-link routes are gone', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb);
  for (const p of ['/api/register/options', '/api/register/verify', '/api/login/options', '/api/login/verify', '/api/account/passkeys/options',
    '/api/account/passkeys/verify', '/api/account/passkeys/rename', '/api/account/device-link', '/api/device-link/options', '/api/device-link/verify']) {
    assert.equal((await h.call('POST', p, {})).status, 404, p);
  }
  assert.equal((await h.call('GET', '/api/account/passkeys')).status, 404);
  assert.equal((await h.call('DELETE', '/api/account/passkeys', {})).status, 404);
});

test('an account whose e-mail PocketBase refused keeps signing in with its old password (no lockout)', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  // Bob's address is Ann's too (an old db.json allowed that): PocketBase leaves his column empty.
  const h = await start(t, pb, { bobEmail: 'ann@x.test' });
  await until(() => pb.rows('users').length === 2);
  assert.equal(pb.rows('users').find(r => r.id === NOMAIL).email, '');
  const first = await h.call('POST', '/api/login/password', { identifier: 'Bob', password: 'bob password 1', token: true });
  assert.equal(first.status, 200, h.log);
  await until(() => /e-mail column of user Zz9_yx8-WV7utS6r does not hold/.test(h.log));
  assert.match(h.log, /e-mail column of user Zz9_yx8-WV7utS6r does not hold/);
  assert.match(pb.rows('users').find(r => r.id === NOMAIL).legacyPw, /^\$scrypt\$/);   // the hash stayed
  assert.notEqual(pb.passwordOf('users', NOMAIL), 'bob password 1');
  for (let i = 0; i < 2; i++) {
    const again = await h.call('POST', '/api/login/password', { identifier: 'Bob', password: 'bob password 1', token: true });
    assert.equal(again.status, 200, h.log);
  }
  assert.equal((await h.call('POST', '/api/login/password', { identifier: 'Bob', password: 'wrong password', token: true })).status, 401);
  assert.equal(h.log.match(/e-mail column of user Zz9_yx8-WV7utS6r does not hold/g).length, 1, 'logged once');
});
