/* The PocketBase API rules of optional direct access (sub-project 4). Pure; the rules' meaning was
 * checked on the real binary (spec appendix) and is checked again end to end (plan Task 7). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { READ, NO_RULES, RULE_KEYS, SERVER_NOTES, HIDDEN_WHEN_DIRECT, rulesFor, staffIdsOf } from '../pb-rules.js';
import { COLLECTIONS } from '../storage.js';
import { encodeItem } from '../records.js';
import { addSlots, book, cancel } from '../bookings.js';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ME = '@request.auth.id != "" && @request.auth.collectionName = "users" && @request.auth.disabled = false';
const quiet = { warn() {} };
const OWNED = ['workout_state', 'workouts', 'routines', 'custom_exercises', 'bodyweight', 'measurements',
  'training', 'training_assignments', 'training_messages', 'training_goals', 'form_responses'];
const CLOSED = ['push_subscriptions', 'invites', 'photo_albums', 'documents', 'audit_log', 'files'];

test('every collection is named in the table, and nothing else is', () => {
  assert.deepEqual(Object.keys(READ).sort(), [...COLLECTIONS].sort());
});

test('write rules are null everywhere; list and view are equal', () => {
  for (const c of COLLECTIONS) {
    const r = rulesFor(c, { staffIds: ['adminUid-000001'] });
    assert.deepEqual(Object.keys(r).sort(), [...RULE_KEYS].sort(), c);
    assert.equal(r.createRule, null, c); assert.equal(r.updateRule, null, c); assert.equal(r.deleteRule, null, c);
    assert.equal(r.listRule, r.viewRule, c);
  }
});

test('closed collections and unknown names get no rules at all', () => {
  for (const c of [...CLOSED, 'no_such_collection', 'workout_state_pre_workouts', 'training_pre_records', 'toString', '__proto__']) assert.deepEqual(rulesFor(c), { ...NO_RULES }, c);
  assert.ok(Object.isFrozen(NO_RULES));
});

test('every open rule starts with ME, and none is the empty (public) rule', () => {
  let open = 0;
  for (const c of COLLECTIONS) {
    const r = rulesFor(c).listRule;
    if (r === null) continue;
    open++;
    assert.ok(r.startsWith(ME), c + ': ' + r);
  }
  assert.equal(open, COLLECTIONS.length - CLOSED.length);
});

test('owned rows: own, or staff; never a row with a blank user', () => {
  for (const c of OWNED) {
    const r = rulesFor(c).listRule;
    assert.ok(r.includes('user != ""'), c);
    assert.ok(r.includes('user = @request.auth.id'), c);
    assert.ok(r.includes('@request.auth.admin = true'), c);
  }
});

test('the exact workouts rule (the form checked on PocketBase v0.40.6)', () => {
  assert.equal(rulesFor('workouts', { staffIds: ['zz-staff-000001', 'aa_staff_000001', 'zz-staff-000001'] }).listRule,
    ME + ' && user != "" && (user = @request.auth.id || (@request.auth.admin = true || @request.auth.id = "aa_staff_000001" || @request.auth.id = "zz-staff-000001"))');
});

test('workout settings hide the server notes, the same names forClient strips', () => {
  assert.deepEqual(SERVER_NOTES, ['_prior', '_unstamped']);
  const r = rulesFor('workout_settings').listRule;
  for (const n of SERVER_NOTES) assert.ok(r.includes(`name != "${n}"`), n);
  const src = fs.readFileSync(path.join(API, 'server.js'), 'utf8');
  const fc = /function forClient\(S\) \{[\s\S]*?\n\}/.exec(src)?.[0] || '';
  for (const n of SERVER_NOTES) assert.ok(fc.includes(n), 'forClient no longer strips ' + n + ': update SERVER_NOTES');
});

test('workout settings: a raw-only row (blank name column) is hidden too, so a note in one cannot leak', () => {
  // A note whose value holds a lone surrogate is stored with its columns blank (records.js encodeItem,
  // `~raw`): its `name` is '' and only `raw` says it is `_prior`. `name != ""` keeps such rows closed.
  const enc = encodeItem('workout_settings', { name: '_prior', value: { x: 'bad \ud800' } }, { userKnown: () => true, owner: 'u1', key: 'u1/_prior' });
  assert.equal(enc.columns.name ?? '', '');
  assert.equal(rulesFor('workout_settings').listRule,
    ME + ' && user != "" && (user = @request.auth.id || (@request.auth.admin = true)) && name != "" && name != "_prior" && name != "_unstamped"');
});

test('staff-only, signed-in, published, slots, self', () => {
  assert.equal(rulesFor('training_notes').listRule, ME + ' && user != "" && (@request.auth.admin = true)');
  assert.equal(rulesFor('programs').listRule, ME + ' && (@request.auth.admin = true)');
  assert.equal(rulesFor('exercise_videos').listRule, ME);
  assert.equal(rulesFor('exercise_howtos').listRule, ME);
  assert.equal(rulesFor('forms').listRule, ME + ' && (published = true || (@request.auth.admin = true))');
  assert.equal(rulesFor('bookings').listRule, ME + ' && ((client = "" && by = "" && bookedAt = "" && extra = null) || client = @request.auth.id || (@request.auth.admin = true))');
  assert.equal(rulesFor('users').listRule, ME + ' && (id = @request.auth.id || (@request.auth.admin = true))');
  assert.deepEqual(HIDDEN_WHEN_DIRECT, { users: ['raw', 'data', 'googleId'] });
});

test('staffIdsOf: split, trimmed, valid ids only, sorted, unique; bad ones are logged', () => {
  const warned = [];
  assert.deepEqual(staffIdsOf(' bbbbbbbbbbbbbbb1, aaaaaaaaaaaaaaa1,,bbbbbbbbbbbbbbb1 ', quiet), ['aaaaaaaaaaaaaaa1', 'bbbbbbbbbbbbbbb1']);
  assert.deepEqual(staffIdsOf(['ok-id_1', 'x" || 1 = 1 || "', 'a'.repeat(33)], { warn: m => warned.push(m) }), ['ok-id_1']);
  assert.equal(warned.length, 2);
  assert.deepEqual(staffIdsOf('', quiet), []);
  assert.deepEqual(staffIdsOf(undefined, quiet), []);
});

test('rulesFor ignores staff ids that are not ids (nothing reaches a rule unchecked)', () => {
  for (const bad of ['x" || 1 = 1 || "', 'a\\" || "', 'id with space', 'é-id', '']) {
    const r = rulesFor('workouts', { staffIds: [bad] }).listRule;
    assert.equal(r, rulesFor('workouts').listRule, JSON.stringify(bad));
  }
  assert.ok(!rulesFor('workouts', { staffIds: 'x" || 1 = 1 || "' }).listRule.includes('1 = 1'));
});

// Review A, I-1: a booking whose client PocketBase does not know is stored with `client` blank (the
// id rides in `extra`). An "open slot" is one blank in every booked marker *and* with nothing in
// `extra`: such a booking must not read as open to every client (checked on the binary).
test('bookings: an open slot is blank in client, by, bookedAt and extra; a booking of an unknown client is not', () => {
  const now = Date.UTC(2026, 11, 14, 9);
  const lib = { slots: [] };
  const [slot] = addSlots(lib, { start: now + 86400000, minutes: 60, kind: 'session', note: 'Legs' }, now);
  const asOpen = s => { const e = encodeItem('bookings', s, { userKnown: () => true, key: s.id }); return e.columns.client === '' && e.columns.by === '' && e.columns.bookedAt === '' && e.extra === null; };
  assert.ok(asOpen(slot), 'a new slot reads as open');
  book(lib, slot.id, 'clientBBBBBBBBBB', 'client', now);
  const unknown = encodeItem('bookings', slot, { userKnown: () => false, key: slot.id });
  assert.equal(unknown.columns.client, '', 'the relation is blank for an unknown client');
  assert.notEqual(unknown.extra, null, 'the id rides in extra');
  assert.equal(unknown.extra.client, 'clientBBBBBBBBBB');
  // Even with by and bookedAt blank (old data), the client id in extra keeps it from looking open.
  const odd = encodeItem('bookings', { ...slot, by: null, bookedAt: null }, { userKnown: () => false, key: slot.id });
  assert.equal(odd.columns.by, ''); assert.equal(odd.columns.bookedAt, ''); assert.notEqual(odd.extra, null);
  cancel(lib, slot.id, null, now);
  assert.ok(asOpen(slot), 'a cancelled booking is open again');
  assert.match(rulesFor('bookings').listRule, /\(client = "" && by = "" && bookedAt = "" && extra = null\)/);
});
