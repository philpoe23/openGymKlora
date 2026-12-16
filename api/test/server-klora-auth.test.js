/* Klora's split front doors, on the real server.js in a child: with STAFF_ONLY_WEB the browser is
   for staff (a client's password sign-in and cookie are refused, a web signup is staff and needs
   an invite past the first), and the app's Google sign-in makes or links client profiles and
   never opens a staff one. Plus the trainer's exercise videos and assignment schedules. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';
import { hashPassword } from '../password.js';
import { publicKey, sign } from './google-keys.mjs';
import { fakeSmtp, decodeBody } from './smtp-fake.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const AUD = 'web-client.apps.googleusercontent.com';
function mintSession(uid) {
  const payload = `${uid}:${Date.now() + 86400000}:0`;
  return payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}
const PT = 'u_pt_1', SAM = 'u_cl_1';
const plan = { opengym_plan: 1, unit: 'kg', routines: [{ id: 'rA', name: 'Day A', ex: [{ id: '0001', sets: 3, reps: 10 }] }, { id: 'rB', name: 'Day B', ex: [{ id: '0002', sets: 3, reps: 10 }] }], week: {}, customEx: [] };

async function startServer(t, { users, env = {} } = {}) {
  const jwks = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=600' });
    res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' }] }));
  });
  await new Promise(r => jwks.listen(0, '127.0.0.1', r));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-klora-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  const h = await hashPassword('client-password-1');
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: users ?? [
      { id: PT, name: 'Klora', created: now, admin: true, email: 'owner@klora.example' },
      { id: SAM, name: 'Sam', created: now, email: 'sam@example.com', pw: { h, set: now } }
    ], creds: [], subs: [], invites: []
  }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost',
      STAFF_ONLY_WEB: '1', PASSWORD_LOGIN: '1', GOOGLE_CLIENT_IDS: AUD, GOOGLE_JWKS_URL: `http://127.0.0.1:${jwks.address().port}/certs`, ...env
    }
  });
  let log = '';
  child.stdout.on('data', d => log += d);
  child.stderr.on('data', d => log += d);
  t.after(() => { child.kill('SIGKILL'); jwks.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const port = await boundPort(child, () => log);
  const call = async (method, p, { body, cookie, bearer } = {}) => {
    const headers = { 'Content-Type': 'application/json', ...(cookie ? { Cookie: `gymsid=${mintSession(cookie)}` } : {}), ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) };
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie') };
  };
  return { call, dataDir };
}
const idToken = (over = {}) => {
  const n = Math.floor(Date.now() / 1000);
  return sign({ iss: 'accounts.google.com', aud: AUD, sub: 'g-sam', email: 'sam@example.com', email_verified: true, name: 'Sam G', iat: n, exp: n + 600, ...over });
};

test('the web is for staff: a client cannot sign in there, and their cookie stops working', async t => {
  const { call } = await startServer(t);
  let r = await call('POST', '/api/login/password', { body: { name: 'Sam', password: 'client-password-1' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'staff-only');
  assert.equal(r.cookie, null);
  r = await call('POST', '/api/login/password', { body: { name: 'Sam', password: 'client-password-1', token: true } });
  assert.equal(r.status, 200, 'the app still signs a client in with a password');
  assert.equal((await call('GET', '/api/me', { bearer: r.body.token })).status, 200);
  assert.equal((await call('GET', '/api/me', { cookie: SAM })).status, 401, 'a client\'s browser cookie is no session');
  assert.equal((await call('GET', '/api/me', { cookie: PT })).status, 200);
  r = await call('GET', '/api/config');
  assert.equal(r.body.staff_only, true);
  assert.equal(r.body.google_login, true);
  assert.equal(r.body.allow_guest, false);
  assert.equal(r.body.invite_only, true);
});

test('a web signup is staff, and needs an invite once there is anyone', async t => {
  const { call } = await startServer(t);
  let r = await call('POST', '/api/register/password', { body: { name: 'Jess', password: 'a-long-password-9' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'invite');
  const inv = await call('POST', '/api/admin/invites/new', { cookie: PT, body: { note: 'Jess' } });
  r = await call('POST', '/api/register/password', { body: { name: 'Jess', password: 'a-long-password-9', email: 'jess@example.com', code: inv.body.invite?.code ?? inv.body.code } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.admin, true);
});

test('a signup from the app is a client: no invite, never staff, and it is signed in', async t => {
  const { call } = await startServer(t, { env: { FIRST_USER_ADMIN: '1' } });
  const r = await call('POST', '/api/register/password', { body: { name: 'Mia', password: 'a-long-password-9', email: 'mia@example.com', token: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.notEqual(r.body.user.admin, true);
  const me = await call('GET', '/api/me', { bearer: r.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.name, 'Mia');
  // Not on an empty instance either, where a web signup would be the owner.
  const empty = await startServer(t, { users: [], env: { FIRST_USER_ADMIN: '1' } });
  const first = await empty.call('POST', '/api/register/password', { body: { name: 'Mia', password: 'a-long-password-9', email: 'mia@example.com', token: true } });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.notEqual(first.body.user.admin, true);
});

test('an app signup with first and last name, date of birth and phone keeps them all', async t => {
  const { call } = await startServer(t);
  const reg = body => call('POST', '/api/register/password', { body: { password: 'a-long-password-9', email: 'ola@example.com', token: true, ...body } });
  assert.equal((await reg({ firstName: 'Ola', lastName: ' ' })).body.code, 'missing');
  assert.equal((await reg({ firstName: 'Ola', lastName: 'Nordmann', phone: '+47 912 34 567' })).body.code, 'dob-invalid');
  assert.equal((await reg({ firstName: 'Ola', lastName: 'Nordmann', dob: '1990-02-28' })).body.code, 'phone-invalid');
  assert.equal((await reg({ firstName: 'Ola', lastName: 'Nordmann', dob: '1990-02-28', phone: '12-34' })).body.code, 'phone-invalid');
  assert.equal((await reg({ firstName: 'Ola', lastName: 'Nordmann', dob: '1990-02-28', phone: 'call me 1234567' })).body.code, 'phone-invalid');
  assert.equal((await reg({ firstName: 'Ola', lastName: 'Nordmann', dob: '2999-01-01' })).body.code, 'dob-invalid');
  assert.equal((await reg({ firstName: 'Ola', lastName: 'Nordmann', dob: '1990-02-30' })).body.code, 'dob-invalid');
  const r = await reg({ firstName: ' Ola ', lastName: 'Nordmann', dob: '1990-02-28', phone: ' +47 (912) 34-567 ', name: 'ignored' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.user.name, r.body.user.firstName, r.body.user.lastName, r.body.user.dob], ['Ola Nordmann', 'Ola', 'Nordmann', '1990-02-28']);
  const me = await call('GET', '/api/me', { bearer: r.body.token });
  assert.equal(me.body.user.dob, '1990-02-28');
  assert.equal(me.body.user.lastName, 'Nordmann');
  assert.equal(me.body.user.phone, '+47 (912) 34-567');
});

test('INVITE_ONLY still asks the app for a code', async t => {
  const { call } = await startServer(t, { env: { INVITE_ONLY: '1' } });
  const r = await call('POST', '/api/register/password', { body: { name: 'Mia', password: 'a-long-password-9', email: 'mia@example.com', token: true } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'invite');
});

test('the first web signup on an empty instance needs no invite and is staff', async t => {
  const { call } = await startServer(t, { users: [] });
  const r = await call('POST', '/api/register/password', { body: { name: 'Owner', password: 'a-long-password-9', email: 'owner@example.com' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.admin, true);
});

test('Google sign-in links a client by e-mail, makes a new one, and never opens a staff profile', async t => {
  const { call } = await startServer(t);
  let r = await call('POST', '/api/login/google', { body: { idToken: idToken() } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.id, SAM, 'matched Sam by e-mail');
  assert.equal(r.body.created, false);
  assert.equal(r.cookie, null, 'the app\'s door hands out no cookie');
  assert.equal((await call('GET', '/api/client/training', { bearer: r.body.token })).status, 200);
  r = await call('POST', '/api/login/google', { body: { idToken: idToken({ email: 'changed@example.com' }) } });
  assert.equal(r.body.user.id, SAM, 'linked by Google id from then on');

  r = await call('POST', '/api/login/google', { body: { idToken: idToken({ sub: 'g-new', email: 'new@example.com', name: 'Nina New' }) } });
  assert.equal(r.status, 200);
  assert.equal(r.body.created, true);
  assert.equal(r.body.user.name, 'Nina New');
  assert.equal(r.body.user.admin, false);
  const clients = await call('GET', '/api/trainer/clients', { cookie: PT });
  assert.ok(clients.body.clients.some(c => c.name === 'Nina New'), 'a new client shows on the roster');

  r = await call('POST', '/api/login/google', { body: { idToken: idToken({ sub: 'g-owner', email: 'owner@klora.example' }) } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'staff-account');
  r = await call('POST', '/api/login/google', { body: { idToken: idToken({ aud: 'other-app' }) } });
  assert.equal(r.status, 401);
});

test('Google fills first and last name from the token, and "Finish your profile" sets the rest', async t => {
  const { call } = await startServer(t);
  let r = await call('POST', '/api/login/google', { body: { idToken: idToken({ sub: 'g-nina', email: 'nina@example.com', name: 'Nina New', given_name: 'Nina', family_name: 'New' }) } });
  assert.deepEqual([r.body.user.firstName, r.body.user.lastName, r.body.user.dob], ['Nina', 'New', undefined]);
  const nina = r.body.token;
  r = await call('POST', '/api/login/google', { body: { idToken: idToken({ given_name: 'Sammy', family_name: 'G' }) } });
  assert.equal(r.body.user.firstName, 'Sammy', 'a linked profile without names gets them');
  const sam = r.body.token;

  const profile = { firstName: 'Nina', lastName: 'Newer', dob: '1991-03-04', phone: '+61 400 000 000' };
  assert.equal((await call('POST', '/api/me/profile', { body: profile })).status, 401);
  assert.equal((await call('POST', '/api/me/profile', { bearer: nina, body: { ...profile, phone: '12' } })).body.code, 'phone-invalid');
  assert.equal((await call('POST', '/api/me/profile', { bearer: nina, body: { ...profile, dob: '' } })).body.code, 'dob-invalid');
  assert.equal((await call('POST', '/api/me/profile', { bearer: nina, body: { ...profile, lastName: '' } })).body.code, 'missing');
  r = await call('POST', '/api/me/profile', { bearer: nina, body: profile });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const me = (await call('GET', '/api/me', { bearer: nina })).body.user;
  assert.deepEqual([me.name, me.lastName, me.dob, me.phone], ['Nina Newer', 'Newer', '1991-03-04', '+61 400 000 000']);
  // Sam signs in with a password by his name: that name stays.
  r = await call('POST', '/api/me/profile', { bearer: sam, body: profile });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.user.name, r.body.user.firstName], ['Sam', 'Nina']);
});

test('exercise videos: staff set and clear them, everyone signed in reads them', async t => {
  const { call } = await startServer(t);
  const r = await call('POST', '/api/login/google', { body: { idToken: idToken() } });
  const sam = r.body.token;
  assert.equal((await call('POST', '/api/trainer/exercise-video', { bearer: sam, body: { id: '0001', url: 'https://youtu.be/x' } })).status, 403);
  assert.equal((await call('POST', '/api/trainer/exercise-video', { cookie: PT, body: { id: '0001', url: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await call('POST', '/api/trainer/exercise-video', { cookie: PT, body: { id: '0001', url: 'https://youtu.be/abc' } })).status, 200);
  assert.deepEqual((await call('GET', '/api/exercise-videos', { bearer: sam })).body.videos, { '0001': 'https://youtu.be/abc' });
  await call('POST', '/api/trainer/exercise-video', { cookie: PT, body: { id: '0001', url: '' } });
  assert.deepEqual((await call('GET', '/api/exercise-videos', { bearer: sam })).body.videos, {});
  assert.equal((await call('GET', '/api/exercise-videos')).status, 401);
});

test('an assignment carries the week the trainer set: pinned days, or days per week', async t => {
  const { call } = await startServer(t);
  const sam = (await call('POST', '/api/login/google', { body: { idToken: idToken() } })).body.token;
  let r = await call('POST', '/api/trainer/client/assign', { cookie: PT, body: { id: SAM, bundle: plan, schedule: { mode: 'days', week: { 1: ['rA'], 4: ['rB', 'nope'], 9: ['rA'] } } } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.assignment.schedule, { mode: 'days', week: { 1: ['rA'], 4: ['rB'] } });
  await call('POST', '/api/trainer/client/assign', { cookie: PT, body: { id: SAM, bundle: plan, schedule: { mode: 'perWeek', days: 3 } } });
  r = await call('GET', '/api/client/training', { bearer: sam });
  const [perWeek, days] = r.body.assignments;
  assert.deepEqual(perWeek.schedule, { mode: 'perWeek', days: 3 });
  assert.deepEqual(days.bundle.week, { 1: ['rA'], 4: ['rB'] }, 'the pinned week travels in the bundle');
});

test('bookings: staff open a slot, a client books it from the app, nobody else can, and cancels', async t => {
  const { call } = await startServer(t);
  const sam = (await call('POST', '/api/login/google', { body: { idToken: idToken() } })).body.token;
  const nina = (await call('POST', '/api/login/google', { body: { idToken: idToken({ sub: 'g-n', email: 'n@example.com', name: 'Nina' }) } })).body.token;
  assert.equal((await call('POST', '/api/trainer/bookings/slots', { bearer: sam, body: { start: Date.now() + 86400000, minutes: 60 } })).status, 403);
  let r = await call('POST', '/api/trainer/bookings/slots', { cookie: PT, body: { start: new Date(Date.now() + 86400000).toISOString(), minutes: 60, kind: 'consult', repeat: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [first] = r.body.slots;
  r = await call('GET', '/api/client/bookings', { bearer: sam });
  assert.equal(r.body.open.length, 2);
  assert.equal((await call('POST', '/api/client/bookings/book', { bearer: sam, body: { id: first.id } })).status, 200);
  assert.equal((await call('POST', '/api/client/bookings/book', { bearer: nina, body: { id: first.id } })).status, 409);
  assert.equal((await call('POST', '/api/client/bookings/cancel', { bearer: nina, body: { id: first.id } })).status, 404);
  r = await call('GET', '/api/trainer/bookings', { cookie: PT });
  assert.equal(r.body.slots.find(s => s.id === first.id).clientName, 'Sam');
  r = await call('GET', '/api/client/bookings', { bearer: nina });
  assert.equal(r.body.open.length, 1, 'a booked slot is gone from the other clients lists');
  assert.equal((await call('POST', '/api/client/bookings/cancel', { bearer: sam, body: { id: first.id } })).status, 200);
  assert.equal((await call('POST', '/api/trainer/bookings/assign', { cookie: PT, body: { id: first.id, client: 'u_cl_1' } })).status, 200);
  assert.equal((await call('GET', '/api/client/bookings', { bearer: sam })).body.mine[0].by, 'trainer');
});

test('forgot password: a staff e-mail gets a one-hour link, a stranger or a client gets the same answer and no mail', async t => {
  const smtp = await fakeSmtp(); t.after(smtp.close);
  const { call } = await startServer(t, { env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_FROM: 'Klora <k@klora.example>', SMTP_STARTTLS: '0' } });
  assert.equal((await call('GET', '/api/config')).body.password_mail, true);
  for (const email of ['nobody@example.com', 'sam@example.com']) {
    const r = await call('POST', '/api/login/password-forgot', { body: { email } });
    assert.deepEqual([r.status, r.body], [200, { ok: true }]);
  }
  assert.equal(smtp.mails.length, 0, 'no mail for a stranger, nor for a client on the staff web');
  const r = await call('POST', '/api/login/password-forgot', { body: { email: 'Owner@Klora.example' } });
  assert.equal(r.status, 200);
  assert.equal(smtp.mails.length, 1);
  assert.deepEqual(smtp.mails[0].to, ['<owner@klora.example>']);
  const body = decodeBody(smtp.mails[0].data);
  const m = /#\/reset\?e=([^&\s]+)&c=([A-Z0-9-]+)/.exec(body);
  assert.ok(m, body);
  const email = decodeURIComponent(m[1]);
  let done = await call('POST', '/api/login/password-reset', { body: { name: email, code: 'WRON-GCOD-E123', next: 'a-brand-new-pass' } });
  assert.equal(done.status, 400);
  done = await call('POST', '/api/login/password-reset', { body: { name: email, code: m[2], next: 'a-brand-new-pass' } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.ok(done.cookie);
  assert.equal((await call('POST', '/api/login/password', { body: { name: 'Klora', password: 'a-brand-new-pass' } })).status, 200);
  assert.equal((await call('POST', '/api/login/password-reset', { body: { name: email, code: m[2], next: 'another-pass-123' } })).status, 400, 'used once');
});

test('forgot password is off without an SMTP server', async t => {
  const { call } = await startServer(t);
  assert.equal((await call('GET', '/api/config')).body.password_mail, undefined);
  assert.equal((await call('POST', '/api/login/password-forgot', { body: { email: 'owner@klora.example' } })).status, 404);
});

test('how-to steps: staff set and reset them, clients read them', async t => {
  const { call } = await startServer(t);
  const sam = (await call('POST', '/api/login/google', { body: { idToken: idToken() } })).body.token;
  assert.equal((await call('POST', '/api/trainer/exercise-howto', { bearer: sam, body: { id: '0001', steps: ['x'] } })).status, 403);
  assert.equal((await call('POST', '/api/trainer/exercise-howto', { cookie: PT, body: { id: '0001', steps: [' Brace first ', '', 'Then lift'] } })).status, 200);
  assert.deepEqual((await call('GET', '/api/exercise-videos', { bearer: sam })).body.howto, { '0001': ['Brace first', 'Then lift'] });
  await call('POST', '/api/trainer/exercise-howto', { cookie: PT, body: { id: '0001', steps: [] } });
  assert.deepEqual((await call('GET', '/api/exercise-videos', { bearer: sam })).body.howto, {});
});
