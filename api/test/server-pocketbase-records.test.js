/* The record routes on typed PocketBase tables, end to end: the same seed served by two real
 * server.js children, one on STORAGE=json and one on STORAGE=pocketbase against the fake (which
 * moves the files in through migrateFiles and keeps them as typed rows). Every record route must
 * answer the same on both, and what the PocketBase one writes must come back after a restart. */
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
import * as bookings from '../bookings.js';
import * as forms from '../forms.js';
import * as training from '../training.js';
import * as intake from '../intake.js';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'http://localhost:8080';
const STAFF = 'Staff_klora_0001', CLIENT = 'Client_sam_00001';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/sam-device-1';
const PLAN = { opengym_plan: 1, unit: 'kg', routines: [{ id: 'r1', name: 'Glutes A', ex: [{ id: '0001', sets: 3, reps: 10 }] }], week: {}, customEx: [] };
const DAY = 86400000;

// The previous release's DATA_DIR, built with the real helpers.
async function seed(dir) {
  const now = Date.now(), created = new Date(now - 30 * DAY).toISOString();
  const w = (name, v) => fs.writeFileSync(path.join(dir, name), JSON.stringify(v));
  w('db.json', {
    users: [
      { id: STAFF, name: 'Klora', email: 'klora@x.test', created, admin: true, pw: { h: await hashPassword('staff password 1'), set: created } },
      { id: CLIENT, name: 'Sam', email: 'sam@x.test', created, invitedBy: 'ABCDEF0123456789', pw: { h: await hashPassword('client password 1'), set: created } }
    ],
    subs: [{ userId: CLIENT, endpoint: ENDPOINT, keys: { p256dh: 'BPx-key', auth: 'auth-key' }, deviceId: 'dev1', created }],
    invites: [
      { code: 'ABCDEF0123456789', note: 'for Sam', createdBy: STAFF, created, usedBy: CLIENT, usedAt: created },
      { code: 'FEDCBA9876543210', note: '', createdBy: STAFF, created }
    ]
  });
  const slots = { slots: [] };
  const made = bookings.addSlots(slots, { start: now + 10 * DAY, minutes: 60, kind: 'session', note: 'Gym floor', repeat: 2 }, now);
  bookings.book(slots, made[0].id, CLIENT, 'trainer', now);
  w('bookings.json', slots);
  const progs = training.normalizePrograms(null);
  const p1 = training.saveProgram(progs, { name: 'Strength block', note: 'Four weeks', bundle: PLAN }, STAFF, now - 2 * DAY);
  training.saveProgram(progs, { name: 'Draft for Sam', bundle: PLAN, forClient: CLIENT }, STAFF, now - DAY);
  w('programs.json', progs);
  const lib = forms.normalizeForms(null);
  forms.seedBuiltins(lib, now - 3 * DAY);
  const own = forms.saveForm(lib, { title: 'Weekly check-in', description: 'How it went', published: true, repeat: true,
    fields: [{ type: 'short', label: 'How was the week?' }, { type: 'scale', label: 'Energy' }] }, now - 2 * DAY);
  w('forms.json', lib);
  const vids = training.normalizeVideos(null);
  training.setVideo(vids, '0001', 'https://youtu.be/abc', now - DAY);
  training.setHowto(vids, '0002', ['Stand tall', 'Squat down'], now - DAY);
  w('videos.json', vids);
  const rec = training.normalize(null);
  training.addNote(rec, 'Watch the left knee', now - 5 * DAY);
  training.addMessage(rec, 'client', 'Legs done', now - 4 * DAY);
  training.addMessage(rec, 'trainer', 'Proud of you', now - 3 * DAY);
  training.addAssignment(rec, { name: 'Block 1', note: 'Mon + Thu', bundle: PLAN, programId: p1.id }, now - 3 * DAY);
  training.setGoal(rec, { kind: 'lift', ex: '0001', w: 100, r: 1, unit: 'kg' }, 'trainer', now - 3 * DAY);
  training.setGoal(rec, { kind: 'reps', ex: '0002', r: 15, exName: 'Pull-up' }, 'client', now - 3 * DAY);
  training.setGoal(rec, { kind: 'hold', ex: '0003', sec: 180 }, 'trainer', now - 3 * DAY);
  training.setGoal(rec, { kind: 'cardio', ex: '0004', km: 5, min: 25, due: '2027-06-01', note: 'by winter' }, 'client', now - 3 * DAY);
  forms.addResponse(rec, own, forms.cleanAnswers(own, { [own.fields[0].id]: 'Good', [own.fields[1].id]: 7 }), now - 2 * DAY);
  rec.intake = { answers: intake.sanitize({ about: { name: 'Sam', dob: '1990-05-01', sex: 'female' } }), at: now - 20 * DAY };
  w(`training-${CLIENT}.json`, rec);
  return { open: made[1].id };
}

async function start(t, { dataDir, pb }) {
  const env = { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN, STAFF_ONLY_WEB: '0', PASSWORD_LOGIN: '1', INVITE_ONLY: '0', ADMIN_UIDS: '' };
  if (pb) Object.assign(env, { STORAGE: 'pocketbase', POCKETBASE_URL: pb.url, PB_ADMIN_EMAIL: pb.email, PB_ADMIN_PASSWORD: pb.password, PB_BACKUP_CRON: '' });
  else Object.assign(env, { STORAGE: 'json' });
  const child = spawn(process.execPath, ['server.js'], { cwd: API, stdio: ['ignore', 'pipe', 'pipe'], env });
  const h = { log: '', child };
  child.stdout.on('data', d => h.log += d); child.stderr.on('data', d => h.log += d);
  // A killed child has signalCode set and exitCode null.
  h.stop = () => new Promise(r => { if (child.exitCode != null || child.signalCode != null) return r(); child.once('exit', r); child.kill('SIGKILL'); });
  t.after(h.stop);
  h.port = await boundPort(child, () => h.log);
  h.call = (method, p, body, token) => fetch(`http://127.0.0.1:${h.port}${p}`, { method,
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  h.signIn = async (identifier, password) => {
    const r = await h.call('POST', '/api/login/password', { identifier, password, token: true });
    assert.equal(r.status, 200, h.log);
    return r.body.token;
  };
  return h;
}

const copyDir = (from, t) => {
  const to = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pbrec-'));
  for (const f of fs.readdirSync(from)) fs.copyFileSync(path.join(from, f), path.join(to, f));
  t.after(() => fs.rmSync(to, { recursive: true, force: true }));
  return to;
};

test('every record route answers the same on json and on typed PocketBase tables; changes survive a restart', async t => {
  const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pbrec-seed-'));
  t.after(() => fs.rmSync(seedDir, { recursive: true, force: true }));
  const { open } = await seed(seedDir);
  const pb = await startFakePocketBase(); t.after(() => pb.close());

  const js = await start(t, { dataDir: copyDir(seedDir, t) });
  const pbs = await start(t, { dataDir: copyDir(seedDir, t), pb });
  const tok = {};
  for (const [name, h] of [['js', js], ['pb', pbs]]) {
    tok[name] = { staff: await h.signIn('klora@x.test', 'staff password 1'), client: await h.signIn('sam@x.test', 'client password 1') };
  }
  const programs = (await js.call('GET', '/api/trainer/programs', null, tok.js.staff)).body.programs;
  assert.equal(programs.length, 2);
  // Nothing time-dependent is compared: /api/trainer/clients (its `now`, lastSync, live) is left out.
  const gets = [
    ['staff', '/api/trainer/bookings'], ['staff', '/api/trainer/programs'],
    ...programs.map(p => ['staff', `/api/trainer/program?id=${p.id}`]),
    ['staff', '/api/trainer/forms'], ['staff', '/api/exercise-videos'], ['staff', `/api/trainer/client?id=${CLIENT}`],
    ['staff', '/api/admin/invites'],
    ['client', '/api/client/training'], ['client', '/api/client/forms'], ['client', '/api/client/bookings'],
    ['client', `/api/push/status?endpoint=${encodeURIComponent(ENDPOINT)}`], ['client', '/api/exercise-videos']
  ];
  for (const [who, p] of gets) {
    const a = await js.call('GET', p, null, tok.js[who]), b = await pbs.call('GET', p, null, tok.pb[who]);
    assert.equal(a.status, 200, p + ' ' + JSON.stringify(a.body));
    assert.deepEqual(b, a, p);
  }
  const client = (await pbs.call('GET', `/api/trainer/client?id=${CLIENT}`, null, tok.pb.staff)).body;
  assert.equal(client.messages.length, 2); assert.equal(client.goals.length, 4); assert.equal(client.forms.length, 1);
  assert.equal((await pbs.call('GET', `/api/push/status?endpoint=${encodeURIComponent(ENDPOINT)}`, null, tok.pb.client)).body.subscribed, true);

  // Four changes on the PocketBase server.
  assert.equal((await pbs.call('POST', '/api/client/bookings/book', { id: open }, tok.pb.client)).status, 200);
  assert.equal((await pbs.call('POST', '/api/client/message', { text: 'Sore but happy' }, tok.pb.client)).status, 200);
  const saved = await pbs.call('POST', '/api/trainer/program/save', { name: 'Hypertrophy', note: 'Six weeks', bundle: PLAN }, tok.pb.staff);
  assert.equal(saved.status, 200);
  assert.equal((await pbs.call('POST', '/api/trainer/exercise-video', { id: '0009', url: 'https://vimeo.com/123' }, tok.pb.staff)).status, 200);
  await pbs.stop();

  // Again on the same PocketBase, from an empty DATA_DIR: the move marker is in PocketBase, nothing moves again.
  const again = await start(t, { dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pbrec-empty-')), pb });
  const staff = await again.signIn('klora@x.test', 'staff password 1'), cl = await again.signIn('sam@x.test', 'client password 1');
  const mine = (await again.call('GET', '/api/client/bookings', null, cl)).body;
  assert.ok(JSON.stringify(mine).includes(open), 'the booking is there');
  const tr = (await again.call('GET', '/api/client/training', null, cl)).body;
  assert.ok(tr.messages.some(m => m.text === 'Sore but happy'));
  const progs = (await again.call('GET', '/api/trainer/programs', null, staff)).body.programs;
  assert.ok(progs.some(p => p.id === saved.body.program.id && p.name === 'Hypertrophy'));
  assert.equal((await again.call('GET', '/api/exercise-videos', null, staff)).body.videos['0009'], 'https://vimeo.com/123');

  // As typed rows.
  const booked = pb.rows('bookings').find(r => r.ref === open);
  assert.equal(booked.client, CLIENT); assert.equal(booked.by, 'client');
  assert.ok(pb.rows('training_messages').some(r => r.user === CLIENT && r.from === 'client' && r.text === 'Sore but happy'));
  assert.ok(pb.rows('programs').some(r => r.ref === saved.body.program.id && r.name === 'Hypertrophy' && r.bundle.opengym_plan === 1));
  assert.ok(pb.rows('exercise_videos').some(r => r.exercise === '0009' && r.url === 'https://vimeo.com/123'));
  assert.equal(pb.rows('documents').some(r => /^(bookings|programs|forms|videos)\.json$/.test(r.key)), false, 'no blob rows');
});
