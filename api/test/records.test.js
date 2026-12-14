/* records.js: the lossless record <-> typed columns codec, the document splitter, positions. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ABSENT, encodeColumns, decodeColumns } from '../records.js';

const known = new Set(['user-one-0000001']);
const ctx = { userKnown: id => known.has(id), owner: 'user-one-0000001' };
const COLS = [
  { col: 'ref', prop: 'id', kind: 'text', max: 100, empty: ABSENT },
  { col: 'start', kind: 'ms', empty: ABSENT },
  { col: 'n', kind: 'number', empty: ABSENT },
  { col: 'note', kind: 'text', max: 10, empty: '' },
  { col: 'client', kind: 'relation', empty: null },
  { col: 'by', kind: 'select', values: ['client', 'trainer'], empty: null },
  { col: 'bookedAt', kind: 'ms', empty: null },
  { col: 'createdAt', prop: 'created', kind: 'ms', empty: 0 },
  { col: 'made', kind: 'iso', empty: ABSENT },
  { col: 'on', kind: 'bool', empty: false },
  { col: 'bundle', kind: 'json', empty: ABSENT },
  { col: 'user', kind: 'relation', from: 'owner', empty: ABSENT }
];
const round = item => decodeColumns(COLS, { ...encodeColumns(COLS, item, ctx).columns, extra: encodeColumns(COLS, item, ctx).extra });

test('records: a normal record fills its columns and comes back identical, in column order', () => {
  const item = { id: 'b_1', start: 1765706400123, n: 2.5, note: 'hi', client: 'user-one-0000001', by: 'client', bookedAt: 1765706400000, created: 1765700000000, made: '2026-12-14T10:00:00.123Z', on: true, bundle: { routines: [{ ex: [] }] } };
  const { columns, extra } = encodeColumns(COLS, item, ctx);
  assert.equal(extra, null);
  assert.equal(columns.start, '2025-12-14 10:00:00.123Z');   // 1765706400123 is 2025-12-14 10:00 UTC
  assert.equal(columns.made, '2026-12-14 10:00:00.123Z');
  assert.equal(columns.client, 'user-one-0000001');
  assert.equal(columns.user, 'user-one-0000001');
  assert.deepEqual(Object.keys(round(item)), Object.keys(item));
  assert.deepEqual(round(item), item);
});

test('records: empty values read back as declared (null, 0, false, absent)', () => {
  const item = { id: 'b_2', start: 1765706400000, note: '', client: null, by: null, bookedAt: null, created: 0, on: false };
  const { columns, extra } = encodeColumns(COLS, item, ctx);
  assert.equal(extra, null);
  assert.deepEqual([columns.client, columns.by, columns.bookedAt, columns.createdAt, columns.on], ['', '', '', '', false]);
  assert.deepEqual(round(item), item);
});

test('records: what a column cannot hold exactly goes to extra, and wins on the way back', () => {
  const cases = [
    { id: 'x', start: 1.5 },                       // not whole milliseconds
    { id: 'x', start: -5 },                        // before 1970
    { id: 'x', made: '2026-12-14' },               // not toISOString form
    { id: 'x', made: 'yesterday' },                // PocketBase would store '' silently
    { id: 'x', note: 'x'.repeat(11) },             // over max
    { id: 'x', by: 'robot' },                      // not a select value
    { id: 'x', client: 'gone-user-000001' },       // unknown user
    { id: 'x', n: 0 },                             // 0 where empty means absent
    { id: 'x', bundle: null },                     // null where empty means absent
    { id: 'x', note: 5 },                          // wrong type
    { id: 'x', later: { a: 1 } },                  // a property no column knows
    { id: 'x', created: null }                     // null where empty means 0
  ];
  for (const item of cases) {
    const { extra } = encodeColumns(COLS, item, ctx);
    assert.ok(extra, JSON.stringify(item));
    assert.deepEqual(round(item), item, JSON.stringify(item));
  }
});

test('records: absent properties whose empty column reads as a value are listed in ~absent', () => {
  const item = { id: 'x' };                        // no note (''), no on (false), no created (0), no client (null)
  const { extra } = encodeColumns(COLS, item, ctx);
  assert.deepEqual(extra['~absent'].sort(), ['bookedAt', 'by', 'client', 'created', 'note', 'on'].sort());
  assert.deepEqual(round(item), item);
});

test('records: non-objects and reserved keys are kept whole', () => {
  for (const item of [null, 3, 'text', [1, 2], { '~absent': 1 }, { '~whole': 2, id: 'x' }]) {
    const { columns, extra } = encodeColumns(COLS, item, ctx);
    assert.deepEqual(extra, { '~whole': item });
    assert.equal(columns.ref, '');
    assert.deepEqual(round(item), item);
  }
});

test('records: decoding reads PocketBase\'s own forms (space in dates, sorted json keys)', () => {
  const row = { ref: 'b_3', start: '2026-12-14 10:00:00.000Z', n: 0, note: '', client: '', by: '', bookedAt: '', createdAt: '', made: '', on: false, bundle: { b: 1, a: 2 }, user: 'user-one-0000001', extra: null };
  assert.deepEqual(decodeColumns(COLS, row), { id: 'b_3', start: Date.parse('2026-12-14T10:00:00.000Z'), note: '', client: null, by: null, bookedAt: null, created: 0, on: false, bundle: { a: 2, b: 1 } });
});

import { positions } from '../records.js';
const P = (entries) => new Map(entries);
const changed = (prev, next) => [...next].filter(([k, v]) => prev.get(k) !== v).map(([k]) => k);

test('positions: a fresh list is 0..n-1', () => {
  assert.deepEqual([...positions(new Map(), ['a', 'b', 'c'])], [['a', 0], ['b', 1], ['c', 2]]);
});
test('positions: append, prepend and insert change only the new row', () => {
  const prev = P([['a', 0], ['b', 1], ['c', 2]]);
  assert.deepEqual(changed(prev, positions(prev, ['a', 'b', 'c', 'd'])), ['d']);
  assert.equal(positions(prev, ['a', 'b', 'c', 'd']).get('d'), 3);
  assert.deepEqual(changed(prev, positions(prev, ['z', 'a', 'b', 'c'])), ['z']);
  assert.equal(positions(prev, ['z', 'a', 'b', 'c']).get('z'), -1);
  const mid = positions(prev, ['a', 'm', 'b', 'c']);
  assert.deepEqual(changed(prev, mid), ['m']);
  assert.ok(mid.get('m') > 0 && mid.get('m') < 1);
});
test('positions: dropping the oldest (a capped thread) changes nothing else', () => {
  const prev = P([['a', 0], ['b', 1], ['c', 2]]);
  assert.deepEqual(changed(prev, positions(prev, ['b', 'c', 'd'])), ['d']);
});
test('positions: a moved row gets a new pos, the order reads back right', () => {
  const prev = P([['a', 0], ['b', 1], ['c', 2], ['d', 3]]);
  const next = positions(prev, ['a', 'd', 'b', 'c']);
  assert.deepEqual(changed(prev, next), ['d']);
  assert.deepEqual([...next].sort((x, y) => x[1] - y[1]).map(([k]) => k), ['a', 'd', 'b', 'c']);
});
test('positions: no room left renumbers once', () => {
  const prev = P([['a', 0], ['b', 1e-7]]);
  assert.deepEqual([...positions(prev, ['a', 'm', 'b'])], [['a', 0], ['m', 1], ['b', 2]]);
});
test('positions: after any run of edits, sorting by pos gives the list back', () => {
  let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let list = ['a', 'b', 'c', 'd', 'e'], prev = positions(new Map(), list), next = 0;
  for (let step = 0; step < 500; step++) {
    const l = [...list], op = rnd(4);
    if (op === 0) l.splice(rnd(l.length + 1), 0, 'n' + next++);
    else if (op === 1 && l.length > 1) l.splice(rnd(l.length), 1);
    else if (op === 2 && l.length > 1) { const [x] = l.splice(rnd(l.length), 1); l.splice(rnd(l.length + 1), 0, x); }
    else l.push('n' + next++);
    const p = positions(prev, l);
    assert.deepEqual([...p].sort((x, y) => x[1] - y[1]).map(([k]) => k), l);
    list = l; prev = p;
  }
});

import { RECORD_COLLECTIONS, REFS_USERS, encodeItem, decodeItem, schemaOf } from '../records.js';
import * as bookings from '../bookings.js';
import * as training from '../training.js';
import * as forms from '../forms.js';

const U = 'user-one-0000001';
const kctx = { userKnown: id => id === U, owner: U };
const back = (coll, item, key = 'k') => { const e = encodeItem(coll, item, { ...kctx, key }); return decodeItem(coll, { key, ...e.columns, extra: e.extra }); };
const bundle = { opengym_plan: 1, routines: [{ id: 'r1', name: 'Day A', ex: [{ id: 'squat' }], blockWeeks: 6 }] };
const NOW = Date.parse('2026-12-14T09:00:00.000Z');

test('collections: the thirteen, each with key, pos, extra and its own index names', () => {
  assert.deepEqual(Object.keys(RECORD_COLLECTIONS).sort(), ['bookings', 'exercise_howtos', 'exercise_videos', 'form_responses', 'forms', 'invites', 'programs', 'push_subscriptions', 'training', 'training_assignments', 'training_goals', 'training_messages', 'training_notes']);
  const names = new Set();
  for (const coll of Object.keys(RECORD_COLLECTIONS)) {
    const s = schemaOf(coll, { usersId: 'pbc_users' });
    for (const f of ['key', 'pos', 'extra', 'created', 'updated']) assert.ok(s.fields.some(x => x.name === f), coll + ' ' + f);
    assert.ok(s.indexes.some(i => /CREATE UNIQUE INDEX idx_\w+_rec_key/.test(i)), coll);
    for (const i of s.indexes) { const n = /INDEX (\w+)/.exec(i)[1]; assert.ok(!names.has(n), n); names.add(n); assert.ok(!/^idx_\w+_key$/.test(n) || n.endsWith('_rec_key')); }
    for (const f of s.fields.filter(x => x.type === 'relation')) { assert.equal(f.collectionId, 'pbc_users'); assert.equal(f.required, false); }
    for (const f of s.fields.filter(x => x.type === 'text')) assert.ok(f.max > 0, coll + '.' + f.name + ' needs its own cap');
    assert.equal(s.listRule, null);
  }
  assert.deepEqual([...REFS_USERS].sort(), ['bodyweight', 'bookings', 'custom_exercises', 'form_responses', 'measurements', 'push_subscriptions', 'routines', 'training', 'training_assignments', 'training_goals', 'training_messages', 'training_notes', 'workout_settings', 'workout_state', 'workouts']);
  const rel = c => schemaOf(c, { usersId: 'x' }).fields.find(f => f.type === 'relation');
  assert.equal(rel('push_subscriptions').cascadeDelete, true);
  assert.equal(rel('bookings').cascadeDelete, false);
  assert.equal(rel('training_messages').cascadeDelete, true);
  for (const c of ['invites', 'programs']) assert.ok(!schemaOf(c, { usersId: 'x' }).fields.some(f => f.type === 'relation'), c + ' keeps its user ids as text');
});

test('collections: records made by the real helpers fill their columns and come back identical', () => {
  const lib = { slots: [] };
  const [slot] = bookings.addSlots(lib, { start: NOW + 86400000, minutes: 45, kind: 'consult', note: 'first', repeat: 0 }, NOW);
  const open = structuredClone(slot);
  bookings.book(lib, slot.id, U, 'trainer', NOW);
  const prog = training.saveProgram({ programs: [] }, { name: 'Strength', note: 'n', bundle, forClient: 'client-x-000001' }, U, NOW);
  const formLib = forms.normalizeForms(null); forms.seedBuiltins(formLib, NOW);
  const rec = training.normalize(null);
  const note = training.addNote(rec, 'watch the knees', NOW);
  const msg = training.addMessage(rec, 'client', 'hello', NOW);
  const a = training.addAssignment(rec, { name: 'Block 1', note: '', bundle, schedule: { mode: 'perWeek', days: 3 } }, NOW);
  const a2 = structuredClone(training.acceptAssignment(rec, a.id, NOW + 5));
  const goals = ['lift', 'reps', 'hold', 'cardio'].map((kind, i) => training.setGoal(rec, { kind, ex: 'squat', w: 100, r: 5, sec: 60, km: 5, min: i === 3 ? 25 : undefined, due: '2027-01-01' }, 'trainer', NOW));
  const resp = forms.addResponse(rec, formLib.forms[0], {}, NOW);
  const cases = [
    ['bookings', open], ['bookings', slot], ['programs', prog], ...formLib.forms.map(f => ['forms', f]),
    ['training_notes', note], ['training_messages', msg], ['training_assignments', a], ['training_assignments', a2],
    ...goals.map(g => ['training_goals', g]), ['form_responses', resp],
    ['push_subscriptions', { userId: U, endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' }, deviceId: 'dev1', created: '2026-12-14T09:00:00.000Z' }],
    ['invites', { code: 'ABCDEF0123456789', note: 'gym', createdBy: U, created: '2026-12-14T09:00:00.000Z', usedBy: 'gone-user-000001', usedAt: '2026-12-14T09:30:00.000Z' }],
    ['exercise_videos', { url: 'https://youtu.be/x', at: NOW }], ['exercise_howtos', { steps: ['one', 'two'], at: NOW }],
    ['training', { seen: { trainer: NOW, client: 0 }, intake: null, onboarded: 0 }]
  ];
  for (const [coll, item] of cases) {
    const e = encodeItem(coll, item, { ...kctx, key: 'squat' });
    assert.equal(e.extra, null, coll + ' should need no extra: ' + JSON.stringify(e.extra));
    assert.deepEqual(back(coll, item, 'squat'), item, coll);
  }
});

test('collections: an invite keeps used-by as text, even for an account that is gone', () => {
  const inv = { code: 'X1', usedBy: 'gone-user-000001' };
  assert.equal(encodeItem('invites', inv, kctx).columns.usedBy, 'gone-user-000001');
});

test('collections: an invite made without a note (server.js writes note: \'\') needs no extra', () => {
  const inv = { code: 'X2', note: '', createdBy: U, created: '2026-12-14T09:00:00.000Z' };
  const e = encodeItem('invites', inv, kctx);
  assert.equal(e.extra, null);
  assert.equal(e.columns.note, '');
  assert.deepEqual(back('invites', inv), inv);
  // One with no note at all still reads back without it.
  const bare = { code: 'X3' };
  assert.deepEqual(back('invites', bare), bare);
});

import { shapeOf, splitDoc, joinDoc } from '../records.js';
const same = (a, b, m) => assert.deepEqual(a, b, m);
const rejoin = (shape, doc, owner) => { const { meta, rows } = splitDoc(shape, doc, owner); return joinDoc(shape, meta, rows); };

test('shapes: which documents are split', () => {
  assert.deepEqual(shapeOf('bookings.json'), { shape: 'bookings', owner: null });
  assert.deepEqual(shapeOf('videos.json'), { shape: 'videos', owner: null });
  assert.deepEqual(shapeOf('training-Ab-_cdEFgh123456.json'), { shape: 'training', owner: 'Ab-_cdEFgh123456' });
  for (const k of ['db.json', 'state-u1.json', 'photos/u1/index.json', 'coach.json', 'meta:bookings.json']) assert.equal(shapeOf(k), null, k);
});

test('shapes: a coaching record splits into its five lists and the training row, and joins back in order', () => {
  const rec = training.normalize(null);
  training.addNote(rec, 'n1', NOW); training.addMessage(rec, 'trainer', 'm1', NOW); training.addMessage(rec, 'client', 'm2', NOW + 1);
  training.addAssignment(rec, { bundle }, NOW); training.setGoal(rec, { kind: 'reps', ex: 'pullup', r: 15 }, 'client', NOW);
  rec.intake = { answers: { a: 1 }, at: NOW }; rec.onboarded = NOW;
  const { meta, rows } = splitDoc('training', rec, U);
  same(Object.keys(meta), ['seen', 'intake', 'onboarded']);
  same(rows.map(r => r.coll), ['training_notes', 'training_assignments', 'training_messages', 'training_messages', 'training_goals']);
  assert.ok(rows.every(r => r.key.startsWith(U + '/')));
  const doc = joinDoc('training', meta, rows);
  same(Object.keys(doc), Object.keys(rec));
  same(doc, rec);
});

test('shapes: the instance documents', () => {
  const formLib = forms.normalizeForms(null); forms.seedBuiltins(formLib, NOW);
  const lib = { slots: [] }; bookings.addSlots(lib, { start: NOW + 3600000, minutes: 30, repeat: 3 }, NOW);
  const vids = training.normalizeVideos(null); training.setVideo(vids, 'squat', 'https://youtu.be/a', NOW); training.setHowto(vids, 'squat', ['a', 'b'], NOW);
  for (const [shape, doc] of [['forms', formLib], ['bookings', lib], ['videos', vids], ['programs', { programs: [] }]]) same(rejoin(shape, doc, null), doc, shape);
  same(splitDoc('forms', formLib, null).meta, { seeded: true });
  same(splitDoc('videos', vids, null).rows.map(r => [r.coll, r.key]), [['exercise_videos', 'squat'], ['exercise_howtos', 'squat']]);
});

test('shapes: odd documents stay lossless', () => {
  const odd = [
    ['bookings', {}],                                              // no slots at all
    ['bookings', { list: [] }],                                    // what old tests wrote
    ['forms', [{ id: 'f1' }]],                                      // not an object
    ['programs', { p: 1 }],
    ['programs', { programs: [{ id: 'a' }, { id: 'a', name: 'dup' }, { name: 'no id' }, { name: 'no id' }] }],
    ['programs', { programs: [1, 2] }],                             // not objects: left in meta
    ['videos', { videos: { squat: 'not an object' } }],
    ['training', { blocks: [{ z: 1, a: 2 }] }],
    ['training', { notes: null, '~missing': 'mine' }],
    ['training', null]
  ];
  for (const [shape, doc] of odd) same(rejoin(shape, doc, U), doc, shape + ' ' + JSON.stringify(doc));
  const keys = splitDoc('programs', odd[4][1], null).rows.map(r => r.key);
  assert.equal(new Set(keys).size, 4);
  assert.deepEqual(keys.slice(0, 2), ['a', 'a~2']);
});

// Beyond the plan's cases: what a reserved or hostile key would otherwise break.
test('shapes: reserved and awkward keys, and through the codec and JSON as storage will do it', () => {
  const odd = [
    ['programs', { '~whole': 1 }],                                  // would read as a whole document
    ['programs', { programs: [{ id: 'a' }, { id: 'a~2' }, { id: 'a' }] }],
    ['videos', { videos: { '': { url: 'u', at: 1 } } }],           // '' cannot be a row key
    ['videos', { videos: { ['x'.repeat(4001)]: { url: 'u', at: 1 } } }],
    ['programs', JSON.parse('{"programs":[{"id":"p","__proto__":{"x":1}}],"__proto__":{"y":2}}')],
    ['videos', JSON.parse('{"videos":{"__proto__":{"url":"u","at":1}},"howto":{}}')],
    ['training', null], ['training', { '~whole': 1 }], ['training', { notes: [{ id: 'n', text: 't', at: 5 }], seen: 3 }]
  ];
  // A coaching record's meta is its `training` row, so it goes through the codec too.
  const metaViaPb = (shape, meta) => { if (shape !== 'training') return JSON.parse(JSON.stringify(meta)); const e = encodeItem('training', meta, { ...kctx, key: U }); return decodeItem('training', JSON.parse(JSON.stringify({ ...e.columns, extra: e.extra }))); };
  for (const [shape, doc] of odd) {
    same(rejoin(shape, doc, U), doc, shape + ' ' + JSON.stringify(doc));
    const { meta, rows } = splitDoc(shape, doc, U);
    assert.equal(new Set(rows.map(r => r.coll + ' ' + r.key)).size, rows.length);
    assert.ok(rows.every(r => r.key && r.key.length <= 4000));
    // Each row through encodeItem/decodeItem and JSON, as PocketBase would hand it back.
    const viaPb = rows.map(r => { const e = encodeItem(r.coll, r.item, { ...kctx, key: r.key }); return { ...r, item: decodeItem(r.coll, JSON.parse(JSON.stringify({ ...e.columns, extra: e.extra }))) }; });
    same(JSON.stringify(joinDoc(shape, metaViaPb(shape, meta), viaPb)), JSON.stringify(doc), 'json ' + shape);
  }
});

test('records: a string in a json column goes to extra, so PocketBase cannot re-parse it (encode -> fake PocketBase -> decode)', async t => {
  const { startFakePocketBase } = await import('./helpers/fake-pocketbase.js');
  const { schemaOf, encodeItem, decodeItem } = await import('../records.js');
  const pb = await startFakePocketBase();
  t.after(() => pb.close());
  const tok = (await (await fetch(pb.url + '/api/collections/_superusers/auth-with-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: pb.email, password: pb.password }) })).json()).token;
  const call = async (p, body) => (await fetch(pb.url + p, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: tok }, body: JSON.stringify(body) })).json();
  await call('/api/collections', schemaOf('programs', { usersId: 'pbc_users' }));
  const strings = ['true', 'null', '123', '[1,2]', '{"a":1}', '"x"', 'plain'];
  for (const [i, s] of strings.entries()) {
    const item = { id: 'p' + i, owner: 'o', name: 'n', note: '', bundle: s, created: 1765706400000, updated: 1765706400000 };
    const e = encodeItem('programs', item, { userKnown: () => false, key: 'p' + i });
    assert.equal(e.columns.bundle, null, s + ' stays out of the json column');
    const stored = await call('/api/collections/programs/records', { key: 'p' + i, pos: i, ...e.columns, extra: e.extra });
    assert.deepEqual(decodeItem('programs', stored), item, s);
  }
});

/* ---------- sub-project 3: the workout collections, raw, decodeExact ---------- */
import { STATE_COLLECTIONS, hasRaw, decodeExact } from '../records.js';

const WORKOUT_COLLS = ['bodyweight', 'custom_exercises', 'measurements', 'routines', 'workout_settings', 'workout_state', 'workouts'];

test('workouts: seven collections with raw, a user relation that cascades, and their indexes', () => {
  assert.deepEqual(Object.keys(STATE_COLLECTIONS).sort(), WORKOUT_COLLS);
  for (const c of WORKOUT_COLLS) {
    assert.ok(hasRaw(c), c);
    const s = schemaOf(c, { usersId: 'pbc_users' });
    const raw = s.fields.find(f => f.name === 'raw');
    assert.deepEqual(raw, { name: 'raw', type: 'text', max: 16 * 1024 * 1024 }, c);
    const rel = s.fields.find(f => f.name === 'user');
    assert.equal(rel.type, 'relation'); assert.equal(rel.cascadeDelete, true); assert.equal(rel.required, false);
    assert.ok(s.indexes.includes(`CREATE INDEX idx_${c}_rec_user ON ${c} (\`user\`)`), c);
    assert.ok(REFS_USERS.has(c), c);
  }
  assert.ok(schemaOf('workouts', { usersId: 'x' }).indexes.includes('CREATE INDEX idx_workouts_rec_start ON workouts (`start`)'));
  for (const c of ['bookings', 'training', 'invites']) assert.equal(hasRaw(c), false, c);
  assert.ok(!schemaOf('bookings', { usersId: 'x' }).fields.some(f => f.name === 'raw'));
});

test('workouts: rows made from real items come back exact through raw, in their own key order', () => {
  const U = 'user-one-0000001';
  const ctx = { userKnown: id => id === U, owner: U };
  // A workout as the web app finishes it (finish-workout.js), and the same in another key order (the Flutter app's).
  const w = { id: 'w1', d: '2026-12-14', start: 1765706400000, end: 1765710000000, routineIds: ['r1'], routineId: 'r1', name: 'Full body A', bw: 80,
    entries: [{ id: '0001', sets: [{ w: 20, r: 10, done: true }], topW: 20, target: { sets: 3, reps: 10, weight: 20 } }], prs: [], _ts: 1765710000001, _f: { name: 1765710000001 } };
  const flipped = Object.fromEntries(Object.entries(w).reverse());
  for (const [coll, item] of [['workouts', w], ['workouts', flipped], ['bodyweight', { d: '2026-12-14', w: 78.4, t: 1765706400000 }],
    ['routines', { id: 'r1', name: 'Full body A', emoji: '💪', ex: [{ id: '0001', sets: 3, reps: 10 }] }],
    ['custom_exercises', { id: 'cx1', n: 'hip thrust', eq: 'barbell', tg: 'glutes', desc: '', custom: true }],
    ['measurements', { d: '2026-12-14', t: 1765706400000, waist: 80.5, other: [{ id: 'o1', name: 'Calf', value: null }] }],
    ['workout_settings', { name: 'unit', value: 'kg' }], ['workout_settings', { name: 'week', value: { 1: 'r1', 3: 'r1' } }],
    ['workout_state', { _rev: 7, _wid: 'a1b2c3d4e5f60718', _wids: ['x'], _ts: 1765710000001, '~keys': ['unit', '_rev'], '~lists': [] }]]) {
    const e = encodeItem(coll, item, ctx);
    // PocketBase hands json columns back with their keys sorted at every depth; raw (a string) is what keeps the order.
    const sorted = v => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v);
    const stored = sorted({ ...e.columns, extra: e.extra, raw: JSON.stringify(item) });
    const got = decodeExact(coll, stored);
    assert.equal(got.outside, false, coll);
    assert.equal(JSON.stringify(got.item), JSON.stringify(item), coll);
  }
  const e = encodeItem('workouts', w, ctx);
  assert.equal(e.columns.start, '2025-12-14 10:00:00.000Z');
  assert.equal(e.columns.ref, 'w1');
  assert.equal(e.columns.user, U);
});

test('workouts: a column changed outside the API wins over raw; no raw at all reads the columns', () => {
  const ctx = { userKnown: () => true, owner: 'user-one-0000001' };
  const item = { d: '2026-12-14', w: 78.4, t: 1765706400000 };
  const e = encodeItem('bodyweight', item, ctx);
  const edited = { ...e.columns, w: 79, extra: e.extra, raw: JSON.stringify(item) };
  assert.deepEqual(decodeExact('bodyweight', edited), { item: { d: '2026-12-14', w: 79, t: 1765706400000 }, outside: true });
  assert.deepEqual(decodeExact('bodyweight', { ...e.columns, extra: e.extra }), { item, outside: true });
  assert.deepEqual(decodeExact('bodyweight', { ...e.columns, extra: e.extra, raw: 'not json' }), { item, outside: true });
});
