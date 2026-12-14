/* Klora: POST /api/admin/user/staff makes an existing profile staff (an admin), or a client again,
   and refuses your own profile and the last staff member. Real server.js in a child, the same
   harness as server-admin-delete.test.js. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const mintSession = uid => {
  const payload = `${uid}:${Date.now() + 86400000}:0`;
  return payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
};
const ADMIN = 'u_adm_1', CLIENT = 'u_cli_1';
const as = uid => ({ Cookie: `gymsid=${mintSession(uid)}`, 'Content-Type': 'application/json', Origin: 'http://localhost:8080' });

async function startServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-staff-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [
      { id: ADMIN, name: 'Nicolas', created: new Date().toISOString(), admin: true },
      { id: CLIENT, name: 'Chloe', email: 'chloe@example.com', created: new Date().toISOString(), disabled: true },
    ],
    creds: [], subs: [], invites: [],
  }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' },
  });
  const h = { log: '' };
  child.stdout.on('data', d => h.log += d);
  child.stderr.on('data', d => h.log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  h.api = `http://127.0.0.1:${await boundPort(child, () => h.log)}`;
  h.staff = async (id, staff, uid = ADMIN) => {
    const r = await fetch(`${h.api}/api/admin/user/staff`, { method: 'POST', headers: as(uid), body: JSON.stringify({ id, staff }) });
    return { status: r.status, body: await r.json() };
  };
  h.user = id => JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8')).users.find(u => u.id === id);
  return h;
}

test('a client becomes staff and back, and only staff may do it', async t => {
  const h = await startServer(t);
  // Disabled, so not even signed in: 401. Either way, no promoting anyone.
  assert.ok([401, 403].includes((await h.staff(CLIENT, true, CLIENT)).status), 'a client cannot promote anyone');
  assert.equal(h.user(CLIENT).admin, undefined);
  const up = await h.staff(CLIENT, true);
  assert.equal(up.status, 200);
  assert.deepEqual(up.body, { ok: true, id: CLIENT, staff: true });
  assert.equal(h.user(CLIENT).admin, true);
  assert.equal(h.user(CLIENT).disabled, undefined, 'staff cannot stay disabled');
  const down = await h.staff(CLIENT, false);
  assert.equal(down.status, 200);
  assert.equal(h.user(CLIENT).admin, undefined);
});

test('refuses your own profile, the last staff member and an unknown id', async t => {
  const h = await startServer(t);
  assert.equal((await h.staff(ADMIN, false)).status, 400);
  assert.equal((await h.staff('nobody', true)).status, 404);
  await h.staff(CLIENT, true);
  // Now two staff: the newcomer may remove the founder, but then not themselves as the last one.
  assert.equal((await h.staff(ADMIN, false, CLIENT)).status, 200);
  const last = await h.staff(CLIENT, false, CLIENT);
  assert.equal(last.status, 400);
  assert.equal(h.user(CLIENT).admin, true);
});
