/* POST /api/pocketbase/token (sub-project 4, optional direct access), end to end: real server.js in
 * a child, STORAGE=pocketbase against the fake. The route exists only with PB_DIRECT_URL; it hands
 * the caller a PocketBase token for its own record, and the API's session events end those tokens
 * (tokenKey rotation). What the token may read is the rules' business (checked on the binary). */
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
const STAFF = 'Ab-_cdEFgh123456', CLIENT = 'Zz9_yx8-WV7utS6r', OTHER = 'Oo0_otherCLIENT1';

async function seed(dir) {
  const created = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ users: [
    { id: STAFF, name: 'Sam', email: 'sam@x.test', admin: true, created, pw: { h: await hashPassword('sam password 1'), set: created } },
    { id: CLIENT, name: 'Cat', email: 'cat@x.test', created, pw: { h: await hashPassword('cat password 1'), set: created } },
    { id: OTHER, name: 'Olly', email: 'olly@x.test', created, pw: { h: await hashPassword('olly password 1'), set: created } }
  ], subs: [], invites: [] }));
}

async function start(t, pb, env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pbdirect-'));
  await seed(dataDir);
  const child = spawn(process.execPath, ['server.js'], { cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN, STORAGE: 'pocketbase', POCKETBASE_URL: pb.url,
      PB_ADMIN_EMAIL: pb.email, PB_ADMIN_PASSWORD: pb.password, PB_BACKUP_CRON: '', STAFF_ONLY_WEB: '0', PASSWORD_LOGIN: '1',
      INVITE_ONLY: '0', ADMIN_UIDS: '', PB_DIRECT_URL: '', ...env } });
  const h = { log: '' };
  child.stdout.on('data', d => h.log += d); child.stderr.on('data', d => h.log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  h.port = await boundPort(child, () => h.log);
  h.call = (method, p, body, headers = {}) => fetch(`http://127.0.0.1:${h.port}${p}`, { method, headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers }, body: body && JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null), headers: r.headers }));
  return h;
}
const until = async ok => { for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 50)); };
const signIn = async (h, email, pw) => {
  const r = await h.call('POST', '/api/login/password', { identifier: email, password: pw, token: true });
  assert.equal(r.status, 200, h.log);
  return r.body.token;
};
const bearer = tok => ({ Authorization: 'Bearer ' + tok });
const ON = { PB_DIRECT_URL: 'https://db.example.test/' };

test('off: the route does not exist', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb, {});
  const tok = await signIn(h, 'cat@x.test', 'cat password 1');
  const r = await h.call('POST', '/api/pocketbase/token', {}, bearer(tok));
  assert.equal(r.status, 404); assert.deepEqual(r.body, { error: 'not found' });
  assert.deepEqual(pb.impersonations(), []);
  assert.doesNotMatch(h.log, /API rules/);
});

test('on: a client and a staff member get an hour-long token for themselves, never for another account', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb, ON);
  const none = await h.call('POST', '/api/pocketbase/token', {});
  assert.equal(none.status, 401);
  assert.equal((await h.call('POST', '/api/pocketbase/token', {}, bearer('not-a-session'))).status, 401);
  assert.deepEqual(pb.impersonations(), [], 'nothing is asked of PocketBase without a session');
  for (const [id, email, pw] of [[CLIENT, 'cat@x.test', 'cat password 1'], [STAFF, 'sam@x.test', 'sam password 1']]) {
    const tok = await signIn(h, email, pw);
    const t0 = Date.now();
    // An id in the body (or the query) is not looked at: the token is always the caller's own.
    const r = await h.call('POST', '/api/pocketbase/token?id=' + OTHER, { id: OTHER, uid: OTHER }, bearer(tok));
    assert.equal(r.status, 200, h.log);
    assert.deepEqual(Object.keys(r.body).sort(), ['expires', 'token', 'url']);
    assert.equal(r.body.url, 'https://db.example.test');
    assert.match(r.body.token, /^imp_/);
    assert.ok(r.body.expires >= t0 + 3600000 - 1000 && r.body.expires <= Date.now() + 3600000);
    assert.deepEqual(pb.impersonations().at(-1), { coll: 'users', id, duration: 3600 });
  }
  assert.ok(!pb.impersonations().some(x => x.id === OTHER));
  assert.match(h.log, /direct access is on: API rules set on 19 collections/);
});

test('on: a disabled account and a client cookie under STAFF_ONLY_WEB are refused, as everywhere', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb, ON);
  const staff = await signIn(h, 'sam@x.test', 'sam password 1');
  const cat = await signIn(h, 'cat@x.test', 'cat password 1');
  assert.equal((await h.call('POST', '/api/pocketbase/token', {}, bearer(cat))).status, 200);
  assert.equal((await h.call('POST', '/api/admin/user/disable', { id: CLIENT, disabled: true }, bearer(staff))).status, 200);
  const n = pb.impersonations().length;
  assert.equal((await h.call('POST', '/api/pocketbase/token', {}, bearer(cat))).status, 401);
  assert.equal(pb.impersonations().length, n);
  pb.close();

  const pb2 = await startFakePocketBase(); t.after(() => pb2.close());
  const h2 = await start(t, pb2, { ...ON, STAFF_ONLY_WEB: '1' });
  // A browser cookie of a client is not a session while STAFF_ONLY_WEB is on; the app's Bearer is.
  const login = await fetch(`http://127.0.0.1:${h2.port}/api/login/password`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ identifier: 'olly@x.test', password: 'olly password 1' }) });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  if (login.status === 200 && cookie) {
    assert.equal((await h2.call('POST', '/api/pocketbase/token', {}, { Cookie: cookie })).status, 401);
  } else {
    assert.ok(login.status >= 400, 'a client is refused web sign-in while STAFF_ONLY_WEB is on');
  }
  assert.ok(!pb2.impersonations().some(x => x.id === OTHER));
});

test('on: 60 an hour per account, then 429; busy while PocketBase is down', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb, ON);
  const tok = await signIn(h, 'cat@x.test', 'cat password 1');
  // The first sign-in moves the old password into PocketBase after answering; let it land, or the
  // busy answer below is held back with every other response until PocketBase takes that write
  // (holdUntilStored) rather than being about the token.
  await until(() => pb.passwordOf('users', CLIENT) === 'cat password 1' && !pb.rows('users').find(r => r.id === CLIENT).legacyPw);
  assert.equal((await h.call('GET', '/api/me', undefined, bearer(tok))).status, 200);
  pb.down(true);
  const busy = await h.call('POST', '/api/pocketbase/token', {}, bearer(tok));
  assert.equal(busy.status, 503); assert.equal(busy.body.code, 'busy');
  pb.down(false);
  // The busy call counted: the window is taken before PocketBase is asked.
  for (let i = 1; i < 60; i++) assert.equal((await h.call('POST', '/api/pocketbase/token', {}, bearer(tok))).status, 200, 'call ' + i);
  const r = await h.call('POST', '/api/pocketbase/token', {}, bearer(tok));
  assert.equal(r.status, 429); assert.equal(r.body.code, 'locked');
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  // Per account: another account is not held up by it.
  const other = await signIn(h, 'olly@x.test', 'olly password 1');
  assert.equal((await h.call('POST', '/api/pocketbase/token', {}, bearer(other))).status, 200);
});

test('on: sign out everywhere, a new password and an admin reset rotate the PocketBase tokenKey', async t => {
  const pb = await startFakePocketBase(); t.after(() => pb.close());
  const h = await start(t, pb, ON);
  await until(() => pb.tokenKeyOf('users', CLIENT));
  const changed = async (id, k) => { await until(() => pb.tokenKeyOf('users', id) !== k); return pb.tokenKeyOf('users', id) !== k; };

  let tok = await signIn(h, 'cat@x.test', 'cat password 1');
  let k = pb.tokenKeyOf('users', CLIENT);
  assert.equal((await h.call('POST', '/api/logout/all', {}, bearer(tok))).status, 200);
  assert.ok(await changed(CLIENT, k), 'sign out everywhere');
  assert.equal((await h.call('POST', '/api/pocketbase/token', {}, bearer(tok))).status, 401, 'the old session gets no new token');

  tok = await signIn(h, 'cat@x.test', 'cat password 1');
  await h.call('GET', '/api/me', undefined, bearer(tok));
  k = pb.tokenKeyOf('users', CLIENT);
  const pw = await h.call('POST', '/api/account/password', { current: 'cat password 1', next: 'cat password 2' }, bearer(tok));
  assert.equal(pw.status, 200, JSON.stringify(pw.body));
  assert.ok(await changed(CLIENT, k), 'a new password');

  const staff = await signIn(h, 'sam@x.test', 'sam password 1');
  k = pb.tokenKeyOf('users', OTHER);
  assert.equal((await h.call('POST', '/api/admin/user/password-reset', { id: OTHER }, bearer(staff))).status, 200);
  assert.ok(await changed(OTHER, k), 'an admin reset');
});
