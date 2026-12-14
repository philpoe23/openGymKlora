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

/** An empty column whose property the record leaves out. */
export const ABSENT = Symbol('absent');

// Object keys sorted at every depth: how PocketBase hands a json field back.
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  return v;
}
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const RESERVED = ['~absent', '~whole'];
const MAX_DATE = 253402300800000;   // 10000-01-01: past it toISOString() stops being YYYY-MM-DD…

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
  // '' is left to `extra`: not worth finding out whether a json column keeps it apart from empty.
  json: { enc: v => (v === null || v === undefined || v === '' ? undefined : v), dec: j => j },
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
    if (enc === undefined || isBlank(c, enc) || !same(k.dec(enc), v)) { extra[p] = v; continue; }
    columns[c.col] = enc;
  }
  for (const p of Object.keys(item)) if (!claimed.has(p)) extra[p] = item[p];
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
    if (extra && has(extra, propOf(c)) && propOf(c) !== '~absent') { out[propOf(c)] = extra[propOf(c)]; continue; }
    const s = row[c.col];
    if (isBlank(c, s)) { if (c.empty !== ABSENT) out[propOf(c)] = c.empty; continue; }
    out[propOf(c)] = KINDS[c.kind].dec(s);
  }
  if (extra) {
    for (const p of Array.isArray(extra['~absent']) ? extra['~absent'] : []) delete out[p];
    for (const [p, v] of Object.entries(extra)) if (p !== '~absent') out[p] = v;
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
