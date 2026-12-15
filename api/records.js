/* Klora's server records as typed PocketBase rows: pure, no I/O, no imports beyond node:crypto.
 * (docs/superpowers/specs/2026-12-14-pocketbase-records-design.md, sections 1 and 2.)
 *
 * A record (one booking slot, one program, one message, …) is stored as one row whose columns
 * hold its properties with real types. The codec is lossless by construction: a property goes
 * into its column only when decoding the column gives back exactly that value (or its absence);
 * anything else (a time that is not whole milliseconds, a text over its cap, a value not in a
 * select's list, an unknown user, a property no column knows) goes to the row's `extra` json as
 * it is, and `extra` wins on the way back. So `decodeColumns(encodeColumns(x))` deep-equals `x`
 * for any JSON value, keys order aside.
 *
 * Two keys of `extra` are reserved:
 *   "~absent": [props]  properties the record did not have although their empty column would read
 *                       back as a value (an empty bool column reads `false`)
 *   "~whole":  value    a record that is not a plain object, or has an own `~absent`/`~whole`
 *                       property: kept whole, its columns left empty
 */
import crypto from 'node:crypto';

/** An empty column whose property the record leaves out. */
export const ABSENT = Symbol('absent');

// Object keys sorted at every depth: how PocketBase hands a json field back.
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  return v;
}
const isObj = v => typeof v === 'object' && v !== null;
// An object or array never prints like a primitive does, so that case needs no printing either.
const same = (a, b) => equalDeep(a, b) || (isObj(a) === isObj(b) && JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b)));
// The same values with the same keys at every depth, in any order: then `same` holds without
// building two sorted copies (which was 7 s of a 17 s start-up on 50,000 workout rows). Anything
// else is left to the exact test above.
function equalDeep(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!equalDeep(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !equalDeep(a[k], b[k])) return false;
  return true;
}
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// An own property, also for a key like `__proto__` (JSON.parse makes those own data properties).
const put = (o, k, v) => { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }); return o; };
const RESERVED = ['~absent', '~whole'];
const MAX_DATE = 253402300800000;   // 10000-01-01: past it toISOString() stops being YYYY-MM-DD…
// No lone UTF-16 surrogate in any string, object keys included: PocketBase (v0.40.6) refuses a
// whole request that holds one. A name cut mid-emoji by .slice or Dart's substring has one.
const wellFormed = v => (typeof v === 'string' ? v.isWellFormed()
  : Array.isArray(v) ? v.every(wellFormed)
  : v !== null && typeof v === 'object' ? Object.keys(v).every(k => k.isWellFormed() && wellFormed(v[k])) : true);

/** What PocketBase stores for an empty column of each kind. */
const BLANK = { text: '', select: '', relation: '', ms: '', iso: '', number: 0, bool: false, json: null };

/** Per kind: enc(v, c, ctx) -> the column value, or undefined when the column cannot take v;
 *  dec(stored) -> the record's value. */
const KINDS = {
  text: {
    enc: (v, c) => (typeof v === 'string' && v !== '' && v.length <= (c.max || 5000) ? v : undefined),
    dec: s => s
  },
  number: { enc: v => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : undefined), dec: n => n },
  bool: { enc: v => (v === true ? true : undefined), dec: () => true },
  // A string is left to `extra`: PocketBase parses a string given to a json field as JSON text
  // ("true" -> true, "[1,2]" -> an array, "\"x\"" -> "x"), so it would not come back as it was.
  // (Inside `extra`, an object, strings are kept.)
  json: { enc: v => (v === null || v === undefined || typeof v === 'string' ? undefined : v), dec: j => j },
  select: { enc: (v, c) => (typeof v === 'string' && v !== '' && (c.values || []).includes(v) ? v : undefined), dec: s => s },
  relation: { enc: (v, c, ctx) => (typeof v === 'string' && v !== '' && ctx.userKnown(v) ? v : undefined), dec: s => s },
  ms: {
    enc: v => (Number.isInteger(v) && v > 0 && v < MAX_DATE ? new Date(v).toISOString().replace('T', ' ') : undefined),
    dec: s => Date.parse(s.replace(' ', 'T'))
  },
  iso: {
    enc: v => {
      if (typeof v !== 'string') return undefined;
      const t = Date.parse(v);
      if (!Number.isFinite(t) || t <= 0 || t >= MAX_DATE || new Date(t).toISOString() !== v) return undefined;
      return v.replace('T', ' ');
    },
    dec: s => s.replace(' ', 'T')
  }
};
export const COLUMN_KINDS = Object.keys(KINDS);

const isBlank = (c, v) => v === undefined || v === null || same(v, BLANK[c.kind]);
const propOf = c => c.prop ?? c.col;
/** The value a `from` column takes: the document's owner, or the row key. */
function fromValue(c, ctx) {
  const v = c.from === 'owner' ? ctx.owner : ctx.key;
  const out = KINDS[c.kind].enc(v, c, ctx);
  return out === undefined ? BLANK[c.kind] : out;
}

/**
 * One record -> its columns and `extra` (null when nothing needed it).
 * cols: [{ col, prop = col, kind, max?, values?, empty, from? }]
 *   empty: what an empty column reads back as: ABSENT | null | 0 | false | ''
 *   from:  'owner' (ctx.owner, not a record property) | 'key' (ctx.key, the row key)
 * ctx: { userKnown(id), owner, key }
 */
export function encodeColumns(cols, item, ctx = {}) {
  const cx = { userKnown: () => false, ...ctx };
  const columns = {};
  for (const c of cols) columns[c.col] = c.from ? fromValue(c, cx) : BLANK[c.kind];
  if (!isPlain(item) || RESERVED.some(k => has(item, k))) return { columns, extra: { '~whole': item } };
  const extra = {};
  const absent = [];
  const claimed = new Set();
  for (const c of cols) {
    if (c.from) continue;
    const p = propOf(c);
    claimed.add(p);
    if (!has(item, p)) { if (c.empty !== ABSENT) absent.push(p); continue; }
    const v = item[p];
    if (c.empty !== ABSENT && same(v, c.empty)) continue;
    const k = KINDS[c.kind];
    const enc = k.enc(v, c, cx);
    if (enc === undefined || isBlank(c, enc) || !same(k.dec(enc), v)) { put(extra, p, v); continue; }
    columns[c.col] = enc;
  }
  for (const p of Object.keys(item)) if (!claimed.has(p)) put(extra, p, item[p]);
  if (absent.length) extra['~absent'] = absent;
  return { columns, extra: Object.keys(extra).length ? extra : null };
}

/** A row (columns plus `extra`) -> the record, columns in column-list order, then `extra` over them. */
export function decodeColumns(cols, row) {
  const extra = isPlain(row.extra) ? row.extra : null;
  if (extra && has(extra, '~whole')) return extra['~whole'];
  const out = {};
  for (const c of cols) {
    if (c.from) continue;
    // A value in `extra` takes the column's place, so the record keeps its property order.
    if (extra && has(extra, propOf(c)) && propOf(c) !== '~absent') { put(out, propOf(c), extra[propOf(c)]); continue; }
    const s = row[c.col];
    if (isBlank(c, s)) { if (c.empty !== ABSENT) put(out, propOf(c), c.empty); continue; }
    put(out, propOf(c), KINDS[c.kind].dec(s));
  }
  if (extra) {
    for (const p of Array.isArray(extra['~absent']) ? extra['~absent'] : []) delete out[p];
    for (const [p, v] of Object.entries(extra)) if (p !== '~absent') put(out, p, v);
  }
  return out;
}

const MIN_GAP = 1e-6;

/**
 * The `pos` of every row of a list (spec section 3). `prev`: Map key -> pos as stored; `keys`: the
 * new list, in order. Rows of `prev` that stay in order (the longest strictly increasing run of
 * their old pos, in the new order) keep their pos; the others get one between their neighbours
 * (after the last kept: previous + 1; before the first: next - 1). So an append, a prepend, an
 * insert or a move writes one row. When a gap would put two values closer than 1e-6, every row
 * is renumbered 0…n-1 once. Returns Map key -> pos, in `keys` order.
 */
export function positions(prev, keys) {
  const n = keys.length;
  const renumber = () => new Map(keys.map((k, i) => [k, i]));
  // Longest strictly increasing subsequence of old pos (patience sort, O(n log n)).
  const idx = [];
  for (let i = 0; i < n; i++) if (prev.has(keys[i]) && Number.isFinite(prev.get(keys[i]))) idx.push(i);
  const tails = [];                 // tails[l] = index into idx of the smallest tail of a run of length l+1
  const back = new Array(idx.length).fill(-1);
  for (let j = 0; j < idx.length; j++) {
    const v = prev.get(keys[idx[j]]);
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (prev.get(keys[idx[tails[mid]]]) < v) lo = mid + 1; else hi = mid; }
    if (lo > 0) back[j] = tails[lo - 1];
    tails[lo] = j;
  }
  if (!tails.length) return renumber();
  const kept = [];
  for (let j = tails[tails.length - 1]; j >= 0; j = back[j]) kept.unshift(idx[j]);
  const pos = new Array(n);
  for (const i of kept) pos[i] = prev.get(keys[i]);
  const first = kept[0], last = kept[kept.length - 1];
  for (let i = 0; i < first; i++) pos[i] = pos[first] - (first - i);
  for (let i = last + 1; i < n; i++) pos[i] = pos[last] + (i - last);
  for (let a = 0; a < kept.length - 1; a++) {
    const lo = kept[a], hi = kept[a + 1];
    if (hi - lo < 2) continue;
    const step = (pos[hi] - pos[lo]) / (hi - lo);
    if (!(step >= MIN_GAP)) return renumber();
    for (let i = lo + 1; i < hi; i++) pos[i] = pos[lo] + step * (i - lo);
  }
  // Very large or very far-out values can still collapse in floating point: then renumber.
  for (let i = 1; i < n; i++) if (!(pos[i] - pos[i - 1] >= MIN_GAP)) return renumber();
  return new Map(keys.map((k, i) => [k, pos[i]]));
}

/* ---------- the thirteen typed collections (spec section 1) ----------
 * One column def per column, in the order the API's own normalizers write the record. `empty` is
 * what an empty column reads back as; where the spec's table says nothing, the kind's plain value
 * (text '', number 0, bool false, json null, date 0), except `ref`, which is left out. */
const ref = { col: 'ref', prop: 'id', kind: 'text', max: 200, empty: ABSENT };
const owner = { col: 'user', kind: 'relation', from: 'owner', empty: ABSENT };
const text = (col, max, empty = '', prop) => ({ col, kind: 'text', max, empty, ...(prop ? { prop } : {}) });
const num = (col, empty = 0, prop) => ({ col, kind: 'number', empty, ...(prop ? { prop } : {}) });
const bool = col => ({ col, kind: 'bool', empty: false });
const json = (col, empty = null, prop) => ({ col, kind: 'json', empty, ...(prop ? { prop } : {}) });
const ms = (col, empty = 0, prop) => ({ col, kind: 'ms', empty, ...(prop ? { prop } : {}) });
const iso = (col, empty = ABSENT, prop) => ({ col, kind: 'iso', empty, ...(prop ? { prop } : {}) });
const select = (col, values, empty = '') => ({ col, kind: 'select', values, empty });
const relation = (col, cascadeDelete, empty = null, prop) => ({ col, kind: 'relation', cascadeDelete, empty, ...(prop ? { prop } : {}) });

export const RECORD_COLLECTIONS = {
  // db.json `subs`, key = endpoint
  push_subscriptions: { cols: [
    relation('user', true, ABSENT, 'userId'), text('endpoint', 4000), json('keys'), text('deviceId', 200, ABSENT),
    iso('createdAt', ABSENT, 'created')
  ], indexes: ['user'] },
  // db.json `invites`, key = code. createdBy/usedBy stay text: an emptied usedBy would make a used code good again.
  // note: server.js always writes one ('' without), so an empty column reads back as ''.
  invites: { cols: [
    text('code', 200), text('note', 1000), text('createdBy', 100, ABSENT), iso('createdAt', ABSENT, 'created'),
    text('usedBy', 100, ABSENT), iso('usedAt', ABSENT)
  ], indexes: [] },
  // bookings.json `slots`
  bookings: { cols: [
    ref, ms('start'), num('minutes'), select('kind', ['session', 'consult']), text('note', 1000),
    relation('client', false), select('by', ['client', 'trainer'], null), ms('bookedAt', null), ms('createdAt', 0, 'created')
  ], indexes: ['start', 'client'] },
  // programs.json `programs`. owner/forClient stay text: a program outlives its trainer and its client.
  programs: { cols: [
    ref, text('owner', 100), text('name', 500), text('note', 5000), text('forClient', 100, ABSENT), json('bundle'),
    ms('createdAt', 0, 'created'), ms('updatedAt', 0, 'updated')
  ], indexes: [] },
  // forms.json `forms`
  forms: { cols: [
    ref, text('title', 500), text('description', 5000), json('fields'), bool('published'), bool('repeat'), bool('onboarding'),
    text('builtin', 100, ABSENT), ms('createdAt', 0, 'created'), ms('updatedAt', 0, 'updated')
  ], indexes: [] },
  // videos.json `videos` and `howto`: maps, the key is the exercise id
  exercise_videos: { cols: [{ col: 'exercise', kind: 'text', max: 200, from: 'key', empty: ABSENT }, text('url', 2000), ms('at')], indexes: [] },
  exercise_howtos: { cols: [{ col: 'exercise', kind: 'text', max: 200, from: 'key', empty: ABSENT }, json('steps'), ms('at')], indexes: [] },
  // training-<uid>.json: what is left of the coaching record once its five lists are rows
  training: { cols: [owner, json('seen'), json('intake'), ms('onboarded')], indexes: ['user'] },
  training_notes: { cols: [owner, ref, text('text', 5000), ms('at')], indexes: ['user'] },
  training_assignments: { cols: [
    owner, ref, ms('at'), text('name', 500), text('note', 5000), num('routines'), num('exercises'),
    text('programId', 100, ABSENT), json('schedule', ABSENT), json('bundle'), ms('accepted', null)
  ], indexes: ['user'] },
  training_messages: { cols: [owner, ref, select('from', ['client', 'trainer']), text('text', 5000), ms('at')], indexes: ['user'] },
  training_goals: { cols: [
    owner, ref, select('by', ['trainer', 'client']), select('kind', ['lift', 'reps', 'hold', 'cardio']), text('ex', 200),
    ms('at'), text('exName', 500, ABSENT), num('w', ABSENT), num('r', ABSENT), num('sec', ABSENT), num('km', ABSENT),
    num('min', ABSENT), select('unit', ['kg', 'lb'], ABSENT), text('due', 20, ABSENT), text('note', 1000, ABSENT)
  ], indexes: ['user'] },
  // the coaching record's `forms`: the trainer's forms this client has answered
  form_responses: { cols: [owner, ref, text('formId', 100), text('title', 500), json('fields'), json('answers'), ms('at')], indexes: ['user'] }
};

/* ---------- the workout state as typed rows (sub-project 3, 2026-12-14-pocketbase-workouts-design.md) ----------
 * Kept apart from RECORD_COLLECTIONS: storage.js creates and recognises those by that map. Every
 * row also has a `raw` text column holding the item's exact JSON (spec section 2, decodeExact). */
const ts = ms('ts', ABSENT, '_ts');
export const STATE_COLLECTIONS = {
  // state-<uid>.json: the meta row, key = uid. `~keys`/`~lists` are made by splitDoc.
  workout_state: { cols: [owner, num('rev', ABSENT, '_rev'), text('wid', 100, ABSENT, '_wid'), json('wids', ABSENT, '_wids'), ts,
    json('keys', ABSENT, '~keys'), json('lists', ABSENT, '~lists')], indexes: ['user'], raw: true },
  // every other top-level property, key = <uid>/<name>
  workout_settings: { cols: [owner, text('name', 200), json('value')], indexes: ['user'], raw: true },
  workouts: { cols: [owner, ref, text('d', 20), ms('start'), ms('end', ABSENT), text('name', 500, ABSENT), text('routineId', 100, null),
    json('routineIds', ABSENT), num('bw', null), num('vol', ABSENT), json('entries'), json('prs', ABSENT), text('note', 5000, ABSENT), ts],
  indexes: ['user', 'start'], raw: true },
  routines: { cols: [owner, ref, text('name', 500), text('emoji', 50, ABSENT), json('ex'), text('note', 5000, ABSENT), ts], indexes: ['user'], raw: true },
  custom_exercises: { cols: [owner, ref, text('n', 500), text('eq', 100, ABSENT), text('tg', 200, ABSENT), ts], indexes: ['user'], raw: true },
  bodyweight: { cols: [owner, text('d', 20), num('w'), ms('t', ABSENT)], indexes: ['user'], raw: true },
  measurements: { cols: [owner, text('d', 20), ms('t', ABSENT), json('other', ABSENT)], indexes: ['user'], raw: true }
};

const defOf = coll => (has(RECORD_COLLECTIONS, coll) ? RECORD_COLLECTIONS[coll] : has(STATE_COLLECTIONS, coll) ? STATE_COLLECTIONS[coll] : undefined);
/** The collections with a relation to `users`. */
export const REFS_USERS = new Set([...Object.keys(RECORD_COLLECTIONS), ...Object.keys(STATE_COLLECTIONS)].filter(c => defOf(c).cols.some(x => x.kind === 'relation')));
/** Whether a collection's rows carry `raw`, the item's exact JSON. */
export const hasRaw = coll => defOf(coll)?.raw === true;

const colsOf = coll => {
  const def = defOf(coll);
  if (!def) throw new Error('records: no collection ' + coll);
  return def.cols;
};
/** One record of `coll` -> { columns, extra }. ctx: { userKnown(id), owner, key }.
 *  A row of a `raw` collection whose item holds a lone surrogate anywhere keeps its columns blank
 *  (its `from` columns aside) and `extra` is `{ "~raw": true }`: PocketBase would refuse the row,
 *  and `raw` (JSON.stringify writes a lone surrogate as `\udXXX`) holds the item. decodeExact reads it. */
export const encodeItem = (coll, item, ctx) => {
  const cols = colsOf(coll);
  if (hasRaw(coll) && !wellFormed(item)) return { columns: encodeColumns(cols, null, ctx).columns, extra: { [RAW_ONLY]: true } };
  return encodeColumns(cols, item, ctx);
};
const RAW_ONLY = '~raw';
// A row written with blank columns because of a lone surrogate, and not changed since.
const rawOnly = (coll, row) => isPlain(row.extra) && row.extra[RAW_ONLY] === true && Object.keys(row.extra).length === 1
  && colsOf(coll).every(c => c.from || isBlank(c, row[c.col]));
/** A row of `coll` (as PocketBase returns it) -> the record. */
export const decodeItem = (coll, row) => decodeColumns(colsOf(coll), row);

/** A row of a `raw` collection -> { item, outside }. When `raw` parses and agrees with the columns
 *  (keys order aside), it is the item, with its exact key order; otherwise the columns win and
 *  `outside` says the row was changed outside the API (or written without `raw`). */
export function decodeExact(coll, row) {
  const item = decodeItem(coll, row);
  if (typeof row.raw === 'string' && row.raw !== '') {
    let parsed;
    try { parsed = JSON.parse(row.raw); } catch { return { item, outside: true }; }
    if (same(parsed, item)) return { item: parsed, outside: false };
    // Columns left blank on purpose (encodeItem): `raw` is the item, if it really holds a lone surrogate.
    if (rawOnly(coll, row) && !wellFormed(parsed)) return { item: parsed, outside: false };
    // Such a row whose blank columns were since filled in by hand (the dashboard shows them empty):
    // the item is `raw` with the filled-in columns over it, not the columns alone, which would
    // lose everything else of the item (review B, M-1).
    if (isPlain(row.extra) && row.extra[RAW_ONLY] === true && isPlain(parsed)) {
      const cols = colsOf(coll);
      const fromCols = decodeColumns(cols, { ...row, extra: null });
      const out = { ...parsed };
      for (const c of cols) if (!c.from && !isBlank(c, row[c.col]) && has(fromCols, propOf(c))) put(out, propOf(c), fromCols[propOf(c)]);
      return { item: out, outside: true };
    }
  }
  return { item, outside: true };
}

const JSON_MAX = 16 * 1024 * 1024;
function fieldOf(c, usersId) {
  switch (c.kind) {
    case 'text': return { name: c.col, type: 'text', max: c.max || 5000 };
    case 'number': return { name: c.col, type: 'number' };
    case 'bool': return { name: c.col, type: 'bool' };
    case 'json': return { name: c.col, type: 'json', maxSize: JSON_MAX };
    case 'select': return { name: c.col, type: 'select', values: c.values.slice(), maxSelect: 1 };
    // Optional: PocketBase refuses to delete a user a required non-cascading relation points at.
    case 'relation': return { name: c.col, type: 'relation', collectionId: usersId, maxSelect: 1, cascadeDelete: c.from === 'owner' || c.cascadeDelete === true, required: false };
    case 'ms': case 'iso': return { name: c.col, type: 'date' };
    default: throw new Error('records: no kind ' + c.kind);
  }
}

/** The PocketBase collection body for `coll`; `usersId` is the `users` collection's id. */
export function schemaOf(coll, { usersId }) {
  const def = defOf(coll);
  if (!def) throw new Error('records: no collection ' + coll);
  const fields = [
    { name: 'key', type: 'text', required: true, max: 4000 },
    ...def.cols.map(c => fieldOf(c, usersId)),
    ...(def.raw ? [{ name: 'raw', type: 'text', max: JSON_MAX }] : []),
    { name: 'pos', type: 'number' },
    { name: 'extra', type: 'json', maxSize: JSON_MAX },
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ];
  // Index names are global in SQLite, and a renamed old collection keeps its own (idx_<coll>_key).
  const indexes = [`CREATE UNIQUE INDEX idx_${coll}_rec_key ON ${coll} (\`key\`)`,
    ...def.indexes.map(col => `CREATE INDEX idx_${coll}_rec_${col} ON ${coll} (\`${col}\`)`)];
  // No API rules: only a superuser (the API, and a person in the dashboard) reads or writes (sub-project 4 adds rules).
  return { name: coll, type: 'base', fields, indexes, listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null };
}

/* ---------- documents split into rows (spec section 2, "Documents are split into rows") ----------
 * A split document is its lists as rows (one per item, in the collections above) plus a `meta`:
 * whatever else it holds. `~missing` in meta names the lists the document did not have; a list
 * that is not an array of plain objects (or a map whose values are not, or whose keys cannot be
 * row keys) is not split and stays in meta as it is. A document that is not a plain object, or
 * has an own `~missing`/`~whole` key, is kept whole: `meta = { '~whole': doc }`, no rows.
 * `joinDoc(splitDoc(d))` deep-equals `d` for any JSON value, keys order aside. */

// Per shape, its lists in the order the API's normalizers write them: [property, collection, 'list' | 'map', idProp?].
export const SHAPES = {
  bookings: [['slots', 'bookings', 'list']],
  programs: [['programs', 'programs', 'list']],
  forms: [['forms', 'forms', 'list']],
  videos: [['videos', 'exercise_videos', 'map'], ['howto', 'exercise_howtos', 'map']],
  training: [['notes', 'training_notes', 'list'], ['assignments', 'training_assignments', 'list'],
    ['messages', 'training_messages', 'list'], ['goals', 'training_goals', 'list'], ['forms', 'form_responses', 'list']],
  // state-<uid>.json (sub-project 3): split by splitState/joinState below, not by the generic code.
  state: [['workouts', 'workouts', 'list'], ['routines', 'routines', 'list'], ['customEx', 'custom_exercises', 'list'],
    ['bodyweight', 'bodyweight', 'list', 'd'], ['measurements', 'measurements', 'list', 'd']]
};
/** The workout state's own bookkeeping, kept in its meta row (they change on every PUT). */
export const STATE_OWN = ['_rev', '_wid', '_wids', '_ts'];
/** Where every other top-level property of a workout state lives, one row each. */
export const SETTINGS_COLL = 'workout_settings';
const INSTANCE_DOCS = { 'bookings.json': 'bookings', 'programs.json': 'programs', 'forms.json': 'forms', 'videos.json': 'videos' };
const TRAINING_RE = /^training-([A-Za-z0-9_-]+)\.json$/;
const STATE_RE = /^state-([A-Za-z0-9_-]+)\.json$/;
const KEY_MAX = 4000;
// Room left under KEY_MAX for a `~n` a duplicate gets.
const ID_KEY_MAX = KEY_MAX - 40;
const META_RESERVED = ['~missing', '~whole'];

/** Which documents are split: { shape, owner } (owner: the client's uid for a coaching record), else null. */
export function shapeOf(docKey) {
  if (has(INSTANCE_DOCS, docKey)) return { shape: INSTANCE_DOCS[docKey], owner: null };
  const m = TRAINING_RE.exec(docKey);
  if (m) return { shape: 'training', owner: m[1] };
  const s = STATE_RE.exec(docKey);
  return s ? { shape: 'state', owner: s[1] } : null;
}
/** Where a document's meta lives: the coaching record's is its `training` row, a workout state's its
 *  `workout_state` row, the rest a `documents` row. */
export const metaCollOf = shape => (shape === 'training' ? 'training' : shape === 'state' ? 'workout_state' : 'documents');
// `:` cannot appear in an API key (server.js KEY_RE), so `meta:` never clashes with a document.
export const metaKeyOf = (shape, docKey, owner) => (shape === 'training' || shape === 'state' ? owner : 'meta:' + docKey);

/** The first `n` code points of `s`: never a lone UTF-16 surrogate at the cut (PocketBase refuses a row that has one). */
export const cut = (s, n) => (s.length <= n ? s : Array.from(s).slice(0, n).join(''));
const hashKey = item => 'h-' + crypto.createHash('sha256').update(JSON.stringify(item) ?? '').digest('hex').slice(0, 32);
/** The row keys of a list's items, in order: the item's own `idProp` (a non-empty string; with
 *  `numeric`, also a finite number as its decimal string), else a hash of the item; `prefix`
 *  first; a key already used earlier in the list gets `~2`, `~3`, …. */
export function rowKeys(items, prefix = '', { idProp = 'id', numeric = false } = {}) {
  const used = new Set();
  return items.map(item => {
    let v = isPlain(item) ? item[idProp] : undefined;
    if (numeric && typeof v === 'number' && Number.isFinite(v)) v = String(v);
    // An id holding a lone surrogate is hashed: PocketBase would refuse it in the key column.
    const id = typeof v === 'string' && v !== '' && (prefix + v).length <= ID_KEY_MAX && v.isWellFormed() ? v : hashKey(item);
    const base = prefix + id;
    let key = base;
    for (let n = 2; used.has(key); n++) key = base + '~' + n;
    used.add(key);
    return key;
  });
}
const splittable = (kind, v) => (kind === 'list'
  ? Array.isArray(v) && v.every(isPlain)
  : isPlain(v) && Object.entries(v).every(([k, x]) => k !== '' && k.length <= KEY_MAX && isPlain(x)));

/* The workout state (sub-project 3, spec section 3) is split exactly: joinState(splitState(d))
 * stringifies to the same text, top-level key order included. Its meta holds the four bookkeeping
 * fields, `~keys` (every top-level key, in order) and `~lists` (the lists split into rows); every
 * other property is a `workout_settings` row { name, value }. */
const settingKey = (owner, name) => owner + '/' + ((owner + '/' + name).length <= ID_KEY_MAX && name.isWellFormed() ? name : hashKey(name));
function splitState(doc, owner) {
  if (!isPlain(doc)) return { meta: { '~whole': doc }, rows: [] };
  const meta = {}, split = [], rows = [];
  const lists = new Map(SHAPES.state.map(l => [l[0], l]));
  for (const k of Object.keys(doc)) {
    const v = doc[k];
    if (STATE_OWN.includes(k)) { put(meta, k, v); continue; }
    const l = lists.get(k);
    if (l && splittable('list', v)) {
      split.push(k);
      const keys = rowKeys(v, owner + '/', { idProp: l[3] || 'id', numeric: true });
      v.forEach((item, i) => rows.push({ coll: l[1], key: keys[i], item }));
    } else rows.push({ coll: SETTINGS_COLL, key: settingKey(owner, k), item: { name: k, value: v } });
  }
  put(meta, '~keys', Object.keys(doc)); put(meta, '~lists', split);
  return { meta, rows };
}
// rows: sorted by pos within each collection. Without `~keys` (rows whose meta row never landed):
// the lists that have rows, then the settings.
function joinState(meta, rows) {
  if (isPlain(meta) && has(meta, '~whole')) return meta['~whole'];
  const m = isPlain(meta) ? meta : {};
  const hasKeys = Array.isArray(m['~keys']);
  const keys = hasKeys ? m['~keys'] : [];
  const lists = new Set(Array.isArray(m['~lists']) ? m['~lists'] : []);
  const collOf = new Map(SHAPES.state.map(l => [l[0], l[1]]));
  const settings = new Map();
  for (const r of rows) if (r.coll === SETTINGS_COLL && isPlain(r.item) && typeof r.item.name === 'string' && !settings.has(r.item.name)) settings.set(r.item.name, r.item.value);
  const doc = {}, done = new Set();
  const listOf = k => rows.filter(r => r.coll === collOf.get(k)).map(r => r.item);
  for (const k of keys) {
    if (typeof k !== 'string' || done.has(k)) continue;
    if (lists.has(k) && collOf.has(k)) put(doc, k, listOf(k));
    else if (STATE_OWN.includes(k) && has(m, k)) put(doc, k, m[k]);
    else if (settings.has(k)) put(doc, k, settings.get(k));
    else continue;
    done.add(k);
  }
  if (!hasKeys) for (const [k, c] of collOf) if (!done.has(k) && rows.some(r => r.coll === c)) { put(doc, k, listOf(k)); done.add(k); }
  for (const [k, v] of settings) if (!done.has(k)) put(doc, k, v);
  return doc;
}

/** A document -> { meta, rows: [{ coll, key, item }] }, rows in list order, list by list. */
export function splitDoc(shape, doc, owner) {
  if (shape === 'state') return splitState(doc, owner);
  const lists = SHAPES[shape];
  if (!lists) throw new Error('records: no shape ' + shape);
  if (!isPlain(doc) || META_RESERVED.some(k => has(doc, k))) return { meta: { '~whole': doc }, rows: [] };
  const prefix = shape === 'training' ? owner + '/' : '';
  const names = new Set(lists.map(l => l[0]));
  const meta = {};
  const missing = [];
  const rows = [];
  for (const [prop, coll, kind] of lists) {
    if (!has(doc, prop)) { missing.push(prop); continue; }
    const v = doc[prop];
    if (!splittable(kind, v)) { put(meta, prop, v); continue; }
    if (kind === 'list') {
      const keys = rowKeys(v, prefix);
      v.forEach((item, i) => rows.push({ coll, key: keys[i], item }));
    } else {
      for (const [k, item] of Object.entries(v)) rows.push({ coll, key: k, item });
    }
  }
  for (const [k, v] of Object.entries(doc)) if (!names.has(k)) put(meta, k, v);
  if (missing.length) meta['~missing'] = missing;
  return { meta, rows };
}

/** meta and rows (sorted by pos within each collection) -> the document. `owner` is not needed:
 *  the rows carry their items. Lists first, in shape order, then the rest of meta in its order. */
export function joinDoc(shape, meta, rows, owner) {
  if (shape === 'state') return joinState(meta, rows);
  const lists = SHAPES[shape];
  if (!lists) throw new Error('records: no shape ' + shape);
  if (isPlain(meta) && has(meta, '~whole')) return meta['~whole'];
  const m = isPlain(meta) ? meta : {};
  const missing = new Set(Array.isArray(m['~missing']) ? m['~missing'] : []);
  const doc = {};
  for (const [prop, coll, kind] of lists) {
    if (missing.has(prop)) continue;
    if (has(m, prop)) { put(doc, prop, m[prop]); continue; }
    const mine = rows.filter(r => r.coll === coll);
    put(doc, prop, kind === 'list' ? mine.map(r => r.item) : mine.reduce((o, r) => put(o, r.key, r.item), {}));
  }
  for (const [k, v] of Object.entries(m)) if (k !== '~missing' && !has(doc, k)) put(doc, k, v);
  return doc;
}
