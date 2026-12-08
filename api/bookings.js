/* Klora bookings: the trainer opens time slots (a gym session or a consult) and a client books one
 * from the app; she can also book a client in herself. One file for the instance, bookings.json.
 *
 * A slot is `{ id, start, minutes, kind, note, client, by, bookedAt, created }`: `start` epoch ms,
 * `kind` 'session' | 'consult', `client` the booked profile's id or null while it is open, `by`
 * who booked it ('client' | 'trainer'). Pure helpers here; server.js does the reading, the
 * permissions and the events.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BOOKING_LIMITS = {
  slots: 3000,            // kept in the file, past ones included until they age out
  minMinutes: 5,
  maxMinutes: 480,
  note: 200,
  repeatWeeks: 12,        // one call opens the same slot on up to 12 more weeks
  aheadDays: 120,         // how far ahead a slot may be opened
  clientUpcoming: 6,      // bookings one client may hold at once
  keepDays: 90            // past slots kept for the trainer's history
};
export const KINDS = ['session', 'consult'];
const DAY = 86400000;

const str = v => (typeof v === 'string' ? v : '');
const newId = () => 'b_' + crypto.randomBytes(6).toString('hex');

function cleanSlot(s) {
  if (!s || typeof s !== 'object') return null;
  const start = Number(s.start), minutes = Math.round(Number(s.minutes));
  if (!Number.isFinite(start) || !Number.isFinite(minutes)) return null;
  if (typeof s.id !== 'string' || !s.id) return null;
  return {
    id: s.id,
    start,
    minutes: Math.min(BOOKING_LIMITS.maxMinutes, Math.max(BOOKING_LIMITS.minMinutes, minutes)),
    kind: KINDS.includes(s.kind) ? s.kind : 'session',
    note: str(s.note).slice(0, BOOKING_LIMITS.note),
    client: typeof s.client === 'string' && s.client ? s.client : null,
    by: s.by === 'trainer' ? 'trainer' : s.client ? 'client' : null,
    bookedAt: Number(s.bookedAt) || null,
    created: Number(s.created) || 0
  };
}

export function normalizeBookings(raw) {
  const slots = Array.isArray(raw?.slots) ? raw.slots.map(cleanSlot).filter(Boolean) : [];
  return { slots: slots.sort((a, b) => a.start - b.start).slice(-BOOKING_LIMITS.slots) };
}

/** Drops slots that ended more than keepDays ago. */
export function prune(lib, now) {
  const cut = now - BOOKING_LIMITS.keepDays * DAY;
  lib.slots = lib.slots.filter(s => s.start + s.minutes * 60000 >= cut);
}

/**
 * Opens a slot, and the same one on the next `repeat` weeks. Returns the new slots, or an error
 * string: 'bad-time' (not a time, in the past, too far ahead), 'full'.
 */
export function addSlots(lib, { start, minutes, kind, note, repeat }, now) {
  const t = typeof start === 'string' ? Date.parse(start) : Number(start);
  const min = Math.round(Number(minutes));
  if (!Number.isFinite(t) || t < now - 60000 || t > now + BOOKING_LIMITS.aheadDays * DAY) return 'bad-time';
  if (!Number.isFinite(min) || min < BOOKING_LIMITS.minMinutes || min > BOOKING_LIMITS.maxMinutes) return 'bad-length';
  const weeks = Math.max(0, Math.min(BOOKING_LIMITS.repeatWeeks, Math.floor(Number(repeat) || 0)));
  prune(lib, now);
  if (lib.slots.length + weeks + 1 > BOOKING_LIMITS.slots) return 'full';
  const made = [];
  for (let w = 0; w <= weeks; w++) {
    // Same wall-clock time each week: step the date, not 7×24 h, so a DST change keeps the hour.
    const d = new Date(t); d.setDate(d.getDate() + 7 * w);
    made.push({
      id: newId(), start: d.getTime(), minutes: min, kind: KINDS.includes(kind) ? kind : 'session',
      note: str(note).trim().slice(0, BOOKING_LIMITS.note), client: null, by: null, bookedAt: null, created: now
    });
  }
  lib.slots.push(...made);
  lib.slots.sort((a, b) => a.start - b.start);
  return made;
}

export function removeSlot(lib, id) {
  const i = lib.slots.findIndex(s => s.id === id);
  if (i < 0) return null;
  return lib.slots.splice(i, 1)[0];
}

/**
 * Books `clientId` into slot `id`. `by` 'client' | 'trainer'. Returns the slot, or 'missing',
 * 'past', 'taken', 'limit' (the client already holds clientUpcoming bookings; a client only).
 */
export function book(lib, id, clientId, by, now) {
  const s = lib.slots.find(x => x.id === id);
  if (!s) return 'missing';
  if (s.start <= now) return 'past';
  if (s.client && s.client !== clientId) return 'taken';
  if (s.client === clientId) return s;
  if (by === 'client' && upcomingFor(lib, clientId, now).length >= BOOKING_LIMITS.clientUpcoming) return 'limit';
  Object.assign(s, { client: clientId, by: by === 'trainer' ? 'trainer' : 'client', bookedAt: now });
  return s;
}

/**
 * Frees slot `id`. `clientId` set: only that client's own booking, and only before it starts.
 * Null: the trainer, any time. Returns the slot (with the client it had) or 'missing',
 * 'not-yours', 'past'.
 */
export function cancel(lib, id, clientId, now) {
  const s = lib.slots.find(x => x.id === id);
  if (!s) return 'missing';
  if (clientId != null) {
    if (s.client !== clientId) return 'not-yours';
    if (s.start <= now) return 'past';
  }
  const had = { ...s };
  Object.assign(s, { client: null, by: null, bookedAt: null });
  return had;
}

export const upcomingFor = (lib, uid, now) => lib.slots.filter(s => s.client === uid && s.start > now);

const pub = s => ({ id: s.id, start: s.start, minutes: s.minutes, kind: s.kind, note: s.note });

/** What a client sees: the open slots ahead, and their own bookings ahead. Never who else booked. */
export function clientView(lib, uid, now) {
  const until = now + BOOKING_LIMITS.aheadDays * DAY;
  return {
    open: lib.slots.filter(s => !s.client && s.start > now && s.start < until).map(pub),
    mine: upcomingFor(lib, uid, now).map(s => ({ ...pub(s), by: s.by })),
    limit: BOOKING_LIMITS.clientUpcoming
  };
}

/** What the trainer sees: from a week back on, each with the client's name. */
export function trainerView(lib, now, nameOf) {
  const from = now - 7 * DAY;
  return lib.slots.filter(s => s.start >= from).map(s => ({
    ...pub(s), client: s.client, clientName: s.client ? (nameOf(s.client) || 'Removed client') : null, by: s.by, bookedAt: s.bookedAt
  }));
}

/** A deleted profile's bookings are freed. */
export function dropClient(lib, uid) {
  let n = 0;
  for (const s of lib.slots) if (s.client === uid) { Object.assign(s, { client: null, by: null, bookedAt: null }); n++; }
  return n;
}

export function createBookingStore(dataDir, write) {
  const file = path.join(dataDir, 'bookings.json');
  return {
    read() {
      try { return normalizeBookings(JSON.parse(fs.readFileSync(file, 'utf8'))); }
      catch { return normalizeBookings(null); }
    },
    save(lib) { write(file, JSON.stringify(lib)); }
  };
}
