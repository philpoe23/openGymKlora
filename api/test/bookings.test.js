/* bookings.js: slots open, repeat weekly, book once, cancel only your own and only before it starts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as b from '../bookings.js';

const NOW = Date.UTC(2026, 11, 7, 9);
const H = 3600000;

test('a slot opens ahead, repeats weekly at the same hour, and refuses the past', () => {
  const lib = b.normalizeBookings(null);
  const made = b.addSlots(lib, { start: NOW + 24 * H, minutes: 60, kind: 'consult', note: ' First chat ', repeat: 2 }, NOW);
  assert.equal(made.length, 3);
  assert.equal(made[0].note, 'First chat');
  assert.equal(new Date(made[2].start).getHours(), new Date(made[0].start).getHours());
  assert.equal(b.addSlots(lib, { start: NOW - 2 * H, minutes: 60 }, NOW), 'bad-time');
  assert.equal(b.addSlots(lib, { start: NOW + H, minutes: 2 }, NOW), 'bad-length');
  assert.equal(b.addSlots(lib, { start: NOW + 200 * 24 * H, minutes: 30 }, NOW), 'bad-time');
});

test('booking: once, not after it starts, cancel only your own', () => {
  const lib = b.normalizeBookings(null);
  const [s] = b.addSlots(lib, { start: NOW + 5 * H, minutes: 45 }, NOW);
  assert.equal(b.book(lib, s.id, 'sam', 'client', NOW).client, 'sam');
  assert.equal(b.book(lib, s.id, 'alex', 'client', NOW), 'taken');
  assert.equal(b.cancel(lib, s.id, 'alex', NOW), 'not-yours');
  assert.equal(b.cancel(lib, s.id, 'sam', NOW + 6 * H), 'past');
  assert.equal(b.cancel(lib, s.id, 'sam', NOW).client, 'sam');
  assert.equal(lib.slots[0].client, null);
  assert.equal(b.book(lib, s.id, 'sam', 'client', NOW + 6 * H), 'past');
  assert.equal(b.book(lib, 'nope', 'sam', 'client', NOW), 'missing');
});

test('a client holds at most the limit; the trainer can book past it', () => {
  const lib = b.normalizeBookings(null);
  const made = b.addSlots(lib, { start: NOW + H, minutes: 30, repeat: b.BOOKING_LIMITS.clientUpcoming }, NOW);
  for (const s of made.slice(0, -1)) assert.equal(typeof b.book(lib, s.id, 'sam', 'client', NOW), 'object');
  assert.equal(b.book(lib, made.at(-1).id, 'sam', 'client', NOW), 'limit');
  assert.equal(b.book(lib, made.at(-1).id, 'sam', 'trainer', NOW).by, 'trainer');
});

test('the client view hides who else booked; old slots age out; a removed client is freed', () => {
  const lib = b.normalizeBookings(null);
  const [x, y] = b.addSlots(lib, { start: NOW + H, minutes: 30, repeat: 1 }, NOW);
  b.book(lib, x.id, 'alex', 'client', NOW);
  const v = b.clientView(lib, 'sam', NOW);
  assert.deepEqual(v.open.map(s => s.id), [y.id]);
  assert.deepEqual(v.mine, []);
  assert.equal(JSON.stringify(v).includes('alex'), false);
  assert.equal(b.trainerView(lib, NOW, id => id === 'alex' ? 'Alex' : null)[0].clientName, 'Alex');
  assert.equal(b.dropClient(lib, 'alex'), 1);
  b.prune(lib, NOW + 200 * 24 * H);
  assert.equal(lib.slots.length, 0);
});
