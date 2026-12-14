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
