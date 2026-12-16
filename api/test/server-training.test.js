/* Trainer ↔ client routes end to end, on the real server.js in a child: the trainer sends a
   routine and a reply, the client sees both but never her notes, and a client cannot reach the
   trainer routes at all. */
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
function mintSession(uid) {
  const payload = `${uid}:${Date.now() + 86400000}:0`;
  return payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}
const PT = 'u_pt_1', CLIENT = 'u_cl_1';
const as = uid => ({ Cookie: `gymsid=${mintSession(uid)}`, 'Content-Type': 'application/json' });
const plan = { opengym_plan: 1, unit: 'kg', routines: [{ id: 'r1', name: 'Glutes A', ex: [{ id: '0001', sets: 3, reps: 10 }] }], week: {}, customEx: [] };

async function startServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-training-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [
      { id: PT, name: 'Klora', created: new Date().toISOString(), admin: true },
      { id: CLIENT, name: 'Sam', created: new Date().toISOString() }
    ], creds: [], subs: [], invites: []
  }));
  fs.writeFileSync(path.join(dataDir, `state-${CLIENT}.json`), JSON.stringify({ unit: 'kg', workouts: [{ id: 'w', d: new Date().toISOString().slice(0, 10), entries: [] }] }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' }
  });
  let log = '';
  child.stdout.on('data', d => log += d);
  child.stderr.on('data', d => log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const port = await boundPort(child, () => log);
  const call = async (who, method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: as(who), ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  return { call, dataDir };
}

test('trainer assigns, notes and replies; the client sees all but the notes', async t => {
  const { call } = await startServer(t);
  let r = await call(PT, 'GET', '/api/trainer/clients');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.clients.map(c => c.name), ['Sam'], 'the trainer is not her own client');
  assert.equal(r.body.clients[0].week, 1);

  assert.equal((await call(CLIENT, 'POST', '/api/client/message', { text: 'Legs done, felt great' })).status, 200);
  r = await call(PT, 'GET', '/api/trainer/clients');
  assert.equal(r.body.clients[0].unread, 1);

  assert.equal((await call(PT, 'POST', '/api/trainer/client/note', { id: CLIENT, text: 'PRIVATE: watch left knee' })).status, 200);
  const a = await call(PT, 'POST', '/api/trainer/client/assign', { id: CLIENT, note: 'Mon + Thu', bundle: plan });
  assert.equal(a.status, 200);
  assert.equal(a.body.assignment.name, 'Glutes A');
  assert.equal((await call(PT, 'POST', '/api/trainer/client/assign', { id: CLIENT, bundle: { nope: 1 } })).status, 400);
  assert.equal((await call(PT, 'POST', '/api/trainer/client/message', { id: CLIENT, text: '' })).status, 400);
  await call(PT, 'POST', '/api/trainer/client/message', { id: CLIENT, text: 'Proud of you!' });

  r = await call(PT, 'GET', `/api/trainer/client?id=${CLIENT}`);
  assert.equal(r.body.notes.length, 1);
  assert.equal(r.body.messages.length, 2);
  assert.equal(r.body.assignments[0].bundle, undefined, 'the roster does not ship the plan itself');

  r = await call(CLIENT, 'GET', '/api/client/training');
  assert.equal(r.status, 200);
  assert.equal(r.body.trainer.name, 'Klora');
  assert.equal(JSON.stringify(r.body).includes('PRIVATE'), false);
  assert.equal(r.body.unread, 1);
  assert.equal(r.body.assignments[0].bundle.routines[0].name, 'Glutes A');

  const id = r.body.assignments[0].id;
  assert.equal((await call(CLIENT, 'POST', '/api/client/assignment/accept', { assignmentId: id })).status, 200);
  assert.equal((await call(PT, 'POST', '/api/trainer/client/assign/withdraw', { id: CLIENT, assignmentId: id })).status, 400);

  await call(CLIENT, 'GET', '/api/client/training?read=1');
  assert.equal((await call(CLIENT, 'GET', '/api/client/training')).body.unread, 0);
});

test('the trainer builds a program once and sends it to a client', async t => {
  const { call } = await startServer(t);
  let r = await call(PT, 'POST', '/api/trainer/program/save', { id: 'prog1', name: 'Glute builder', note: '3 days a week', bundle: plan });
  assert.equal(r.status, 200);
  assert.equal(r.body.program.bundle, undefined);
  assert.equal((await call(PT, 'POST', '/api/trainer/program/save', { name: 'x', bundle: { opengym_plan: 1, routines: [] } })).status, 400);

  r = await call(PT, 'GET', '/api/trainer/program?id=prog1');
  assert.equal(r.body.program.bundle.routines[0].name, 'Glutes A');

  await call(PT, 'POST', '/api/trainer/client/assign', { id: CLIENT, name: 'Glute builder', bundle: r.body.program.bundle, programId: 'prog1' });
  r = await call(PT, 'GET', '/api/trainer/programs');
  assert.deepEqual(r.body.programs.map(p => [p.id, p.days, p.assigned]), [['prog1', 1, 1]]);

  assert.equal((await call(CLIENT, 'GET', '/api/trainer/programs')).status, 403);
  assert.equal((await call(PT, 'POST', '/api/trainer/program/delete', { id: 'prog1' })).status, 200);
  assert.equal((await call(PT, 'GET', '/api/trainer/program?id=prog1')).status, 404);
  r = await call(CLIENT, 'GET', '/api/client/training');
  assert.equal(r.body.assignments.length, 1, 'deleting a program leaves what the client was sent');
});

test('a client cannot reach the trainer routes', async t => {
  const { call } = await startServer(t);
  for (const [m, p, b] of [['GET', '/api/trainer/clients'], ['GET', `/api/trainer/client?id=${CLIENT}`], ['POST', '/api/trainer/client/note', { id: CLIENT, text: 'x' }], ['POST', '/api/trainer/client/assign', { id: CLIENT, bundle: plan }]]) {
    assert.equal((await call(CLIENT, m, p, b)).status, 403, p);
  }
});

test('deleting a client removes their coaching file', async t => {
  const { call, dataDir } = await startServer(t);
  await call(PT, 'POST', '/api/trainer/client/note', { id: CLIENT, text: 'x' });
  assert.ok(fs.existsSync(path.join(dataDir, `training-${CLIENT}.json`)));
  assert.equal((await call(PT, 'POST', '/api/admin/user/delete', { id: CLIENT })).status, 200);
  assert.equal(fs.existsSync(path.join(dataDir, `training-${CLIENT}.json`)), false);
});

test('the client sends the onboarding forms; the trainer reads them with the APSS read-out', async t => {
  const { call } = await startServer(t);
  assert.deepEqual((await call(CLIENT, 'GET', '/api/client/intake')).body, { intake: null });
  const answers = {
    about: { name: 'Sam', dob: '1970-01-01', sex: 'male' },
    emergency: { name: 'Jo', phone: '0400' },
    stage1: [false, false, true, false, false, false],
    activity: { vigorous: { sessions: 2, minutes: 40 } },
    consent: { agreed: true, adult: true, accurate: true, signature: 'Sam' }
  };
  let r = await call(CLIENT, 'POST', '/api/client/intake', { answers: { ...answers, consent: {} } });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'intake-incomplete');

  r = await call(CLIENT, 'POST', '/api/client/intake', { answers });
  assert.equal(r.status, 200);
  assert.equal(r.body.assessment.seekGuidance, true);
  assert.equal(r.body.assessment.minutes, 80);
  assert.equal((await call(CLIENT, 'GET', '/api/client/intake')).body.intake.answers.about.name, 'Sam');

  r = await call(PT, 'GET', '/api/trainer/clients');
  assert.equal(r.body.clients[0].intake.seekGuidance, true);
  r = await call(PT, 'GET', `/api/trainer/client?id=${CLIENT}`);
  assert.deepEqual(r.body.intake.assessment.stage1Yes, [3]);
  assert.deepEqual(r.body.intake.assessment.risks.map(x => x.key), ['age']);

  r = await call(CLIENT, 'GET', '/api/client/training');
  assert.equal(r.body.intake, undefined, 'the coaching view does not carry it');
});

test('goals: the trainer sets one, the client sets their own and cannot touch hers', async t => {
  const { call } = await startServer(t);
  let r = await call(PT, 'POST', '/api/trainer/client/goal', { id: CLIENT, goal: { kind: 'lift', ex: '0025', w: 80, r: 1, unit: 'kg' } });
  assert.equal(r.status, 200);
  const hers = r.body.goal;
  r = await call(CLIENT, 'POST', '/api/client/goal', { goal: { kind: 'cardio', ex: 'run', km: 5, min: 30 } });
  assert.equal(r.status, 200);
  const mine = r.body.goal;
  assert.equal(mine.by, 'client');
  r = await call(CLIENT, 'GET', '/api/client/training');
  assert.deepEqual(r.body.goals.map(g => g.by), ['trainer', 'client']);
  assert.equal((await call(CLIENT, 'POST', '/api/client/goal', { goal: { ...hers, w: 40 } })).status, 403);
  assert.equal((await call(CLIENT, 'POST', '/api/client/goal/delete', { goalId: hers.id })).status, 403);
  assert.equal((await call(CLIENT, 'POST', '/api/client/goal', { goal: { kind: 'lift', ex: '' } })).status, 400);
  r = await call(PT, 'GET', `/api/trainer/client?id=${CLIENT}`);
  assert.equal(r.body.goals.length, 2);
  assert.equal((await call(PT, 'POST', '/api/trainer/client/goal/delete', { id: CLIENT, goalId: mine.id })).status, 200);
  assert.equal((await call(CLIENT, 'POST', '/api/client/goal/delete', { goalId: mine.id })).status, 404);
  assert.equal((await call(CLIENT, 'POST', '/api/trainer/client/goal', { id: CLIENT, goal: { kind: 'reps', ex: 'a', r: 5 } })).status, 403);
});

test('forms: the trainer builds and publishes one, the client answers it, she reads every answer', async t => {
  const { call } = await startServer(t);
  let r = await call(PT, 'POST', '/api/trainer/form/save', { form: { title: 'Check-in', fields: [{ id: 'sleep', type: 'scale', label: 'Sleep', required: true }] } });
  assert.equal(r.status, 200);
  const form = r.body.form;
  // A draft is not offered to clients, nor can it be answered. (The three onboarding forms every
  // instance starts with are.)
  const ids = async () => (await call(CLIENT, 'GET', '/api/client/forms')).body.forms.map(f => f.id);
  assert.equal((await ids()).includes(form.id), false);
  assert.equal((await call(CLIENT, 'POST', '/api/client/form/submit', { formId: form.id, answers: { sleep: 5 } })).status, 404);
  await call(PT, 'POST', '/api/trainer/form/save', { form: { ...form, published: true } });
  assert.equal((await ids()).at(-1), form.id);
  assert.equal((await call(CLIENT, 'POST', '/api/client/form/submit', { formId: form.id, answers: {} })).status, 400);
  assert.equal((await call(CLIENT, 'POST', '/api/client/form/submit', { formId: form.id, answers: { sleep: 8 } })).status, 200);
  r = await call(PT, 'GET', '/api/trainer/form/responses?id=' + form.id);
  assert.deepEqual(r.body.responses.map(x => [x.client.id, x.answers.sleep]), [[CLIENT, 8]]);
  assert.equal((await call(PT, 'GET', '/api/trainer/forms')).body.forms.find(f => f.id === form.id).responses, 1);
  assert.equal((await call(PT, 'GET', '/api/trainer/client?id=' + CLIENT)).body.forms.length, 1);
  assert.equal((await call(CLIENT, 'POST', '/api/trainer/form/save', { form: { title: 'x' } })).status, 403);
  assert.equal((await call(PT, 'POST', '/api/trainer/form/delete', { id: form.id })).status, 200);
});

test('onboarding: the starting forms, in order; sent, the client is onboarded and the trainer has the read-out', async t => {
  const { call } = await startServer(t);
  let r = await call(CLIENT, 'GET', '/api/client/forms');
  assert.equal(r.body.onboarded, false);
  const [consult, screening, agreement] = r.body.forms;
  assert.deepEqual(r.body.forms.map(f => [f.builtin, f.onboarding]), [['consultation', true], ['screening', true], ['agreement', true]]);
  // The agreement's ticks must be ticked.
  r = await call(CLIENT, 'POST', '/api/client/form/submit', { formId: agreement.id, answers: { agreed: true, adult: false, accurate: true, signature: 'Sam Lee' } });
  assert.equal(r.status, 400);
  r = await call(CLIENT, 'POST', '/api/client/form/submit', { formId: consult.id, answers: { firstName: 'Sam', lastName: 'Lee', dob: '1970-01-02', sex: 'Male', emName: 'Jo', emPhone: '0400' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.onboarded, false);
  const no = Object.fromEntries(['s1', 's2', 's3', 's4', 's5', 's6'].map(k => [k, false]));
  r = await call(CLIENT, 'POST', '/api/client/form/submit', { formId: screening.id, answers: { ...no, s3: true, minLight: 60, minVigorous: 30, weight: 100, height: 175, smoking: true } });
  assert.deepEqual(r.body.screening, { seekGuidance: true, minutes: 120 });
  r = await call(CLIENT, 'POST', '/api/client/form/submit', { formId: agreement.id, answers: { agreed: true, adult: true, accurate: true, signature: 'Sam Lee' } });
  assert.equal(r.body.onboarded, true);
  // A form made onboarding afterwards does not put them back through sign-up.
  await call(PT, 'POST', '/api/trainer/form/save', { form: { title: 'Nutrition', published: true, onboarding: true, fields: [{ id: 'q', type: 'long', label: 'A normal day?' }] } });
  assert.equal((await call(CLIENT, 'GET', '/api/client/forms')).body.onboarded, true);
  r = await call(PT, 'GET', '/api/trainer/client?id=' + CLIENT);
  assert.equal(r.body.onboarded, true);
  assert.equal(r.body.screening.seekGuidance, true);
  assert.deepEqual(r.body.screening.clearance, ['Faint, dizzy or loses balance during exercise']);
  assert.deepEqual(r.body.screening.risks.map(x => x.key).sort(), ['age', 'bmi', 'smoking']);
  const row = (await call(PT, 'GET', '/api/trainer/clients')).body.clients.find(c => c.id === CLIENT);
  assert.deepEqual([row.intake.seekGuidance, row.intake.risks], [true, 3]);
  // Deleted, a starting form stays deleted.
  assert.equal((await call(PT, 'POST', '/api/trainer/form/delete', { id: agreement.id })).status, 200);
  assert.equal((await call(PT, 'GET', '/api/trainer/forms')).body.forms.some(f => f.builtin === 'agreement'), false);
});
