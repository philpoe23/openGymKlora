// Where the API keeps its records: plain files under DATA_DIR (STORAGE=json, the default), or a
// PocketBase database (STORAGE=pocketbase, Klora's choice).
//
// Both look the same to the rest of the API: documents under a key shaped like the file the
// JSON storage keeps ('db.json', 'state-<uid>.json', 'photos/<uid>/index.json'), read and written
// synchronously, plus binary blobs (progress photos). The synchronous reads are why PocketBase is
// used as a write-through store: every record is loaded into memory at start-up, a read is
// answered from there, and every write goes to PocketBase straight away, in order, retried until
// it lands. `idle()` resolves once everything written so far is in PocketBase; the server holds
// each response until then (see the request handler), so a client is never told "saved" before
// the database has it. Only one API process may use a PocketBase at a time.
//
// With PocketBase that is everything the API keeps: the records, the instance's keys (session
// secret, push keys) and the coach's files as documents, progress photos and custom exercise
// media as files. In PocketBase the records are rows a person can browse in its dashboard.
//
// Typed collections (records.js, RECORD_COLLECTIONS): push_subscriptions and invites (db.json's
// `subs` and `invites`, one row each), bookings, programs, forms, exercise_videos and
// exercise_howtos (bookings.json, programs.json, forms.json and videos.json split into one row per
// item), and training plus training_notes, training_assignments, training_messages,
// training_goals and form_responses (each training-<uid>.json split the same way). Their columns
// are the record: real types (date, select, number, json, a `user`/`client` relation to users),
// read back by decodeItem. Whatever a column cannot hold exactly goes to the row's `extra` json,
// which wins on read, so nothing is lost. A split document's own fields (the parts that are not
// one of its lists, e.g. forms.json's `seeded`) are its meta: a `meta:<document>` row in
// `documents` for the four library files, the `training` row (key = uid) for a coaching record.
// `pos` keeps each list's order.
//
// Each user's workout state (state-<uid>.json, records.js STATE_COLLECTIONS) is split the same
// way, exactly: workouts, routines, custom_exercises, bodyweight and measurements one row per
// item, workout_settings one row per other top-level property, and its workout_state row (key =
// uid) the meta (_rev, _wid, _wids, _ts and the top-level key order). Each of those rows also
// keeps its item's exact JSON in `raw`, read back when it agrees with the columns, so the
// document reads back as the very text written (the sync compares JSON text). When they disagree
// (a row edited in the dashboard), the columns win and the row is logged as changed outside the
// API. A sync push writes only the rows it changed, the meta row last.
//
// The other collections keep the whole record as text in `raw` (and as json in `data`, for
// browsing): only users (the API reads `raw`; the other columns are copies), photo_albums, and
// documents for everything else (keys, coach files, the migration marker, the meta rows).
// `users` is a PocketBase auth collection (record id = user id): a user's secrets (the old
// password hash, reset and e-mail codes) go to hidden fields, never to `data`.
//
// A database from before the typed collections (blob rows in push_subscriptions, invites,
// training, and documents rows for the four library files) is converted once at start-up
// (convertRecords): a `pre_records_*.zip` backup, copy, read back, compare, and only then the
// source is deleted. A database from before the workout state was typed (workout_state blob rows)
// is converted the same way right after (convertWorkouts): a `pre_workouts_*.zip` backup, the
// blob collection renamed to workout_state_pre_workouts, copy, read back, compare as text, and
// only then the source is deleted. Edit rows only with the API stopped: it reads PocketBase once, at start-up,
// and its next write of a record replaces that row.
//
// Optional read-only direct access from the apps (sub-project 4, `direct`, from PB_DIRECT_URL): at
// every start, after the collections are in place and before anything is loaded, the rules step
// sets each collection's five API rules to pb-rules.js's table (on) or to null (off), and hides
// users' `raw`/`data` while on; it PATCHes only a collection that differs, reusing the bodies the
// collections loop fetched, so an untouched database that stays off gets no extra request.
// `store.directToken(uid)` (on only) impersonates the user for an hour-long read-only token, and a
// users row written with a new `sv` ("sign out everywhere", a new password, an admin reset) carries
// a fresh random `tokenKey`, which ends every PocketBase token of that account.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { atomicWrite } from './durable.js';
import { rulesFor, NO_RULES, RULE_KEYS, HIDDEN_WHEN_DIRECT, staffIdsOf } from './pb-rules.js';
import { RECORD_COLLECTIONS, STATE_COLLECTIONS, REFS_USERS, encodeItem, decodeItem, decodeExact, hasRaw, schemaOf, SHAPES, shapeOf, splitDoc, joinDoc, metaCollOf, metaKeyOf, positions } from './records.js';

const KEY_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
function checkKey(key) {
  if (typeof key !== 'string' || !KEY_RE.test(key) || key.split('/').some(p => p === '..')) throw new Error('bad storage key: ' + String(key).slice(0, 80));
  return key;
}

/* ---------------------------------------------------------------- files (STORAGE=json) */

export function createFileStorage(dir) {
  const full = key => path.join(dir, ...checkKey(key).split('/'));
  const parent = file => fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return {
    kind: 'json',
    dir,
    /** The document's text, or null when there is none. Throws when it exists but cannot be read. */
    read(key) {
      try { return fs.readFileSync(full(key), 'utf8'); }
      catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    write(key, text) { const f = full(key); parent(f); atomicWrite(f, text, 0o600); },
    append(key, line) { const f = full(key); parent(f); fs.appendFileSync(f, line + '\n'); },
    remove(key) { try { fs.unlinkSync(full(key)); } catch { /* none kept */ } },
    removePrefix(prefix) { fs.rmSync(full(prefix.replace(/\/$/, '')), { recursive: true, force: true }); },
    /** Changes whenever the document does: what a cache of the parsed document compares. */
    version(key) {
      try { const st = fs.statSync(full(key)); return st.mtimeMs + ':' + st.size; } catch { return null; }
    },
    /** Keys of documents directly under `dir` (no '/'), or in one sub-folder ('photos/x/'). */
    keys(prefix = '') {
      const slash = prefix.lastIndexOf('/');
      const sub = slash < 0 ? '' : prefix.slice(0, slash + 1);
      let names = [];
      try { names = fs.readdirSync(sub ? full(sub.slice(0, -1)) : dir, { withFileTypes: true }); } catch { return []; }
      return names.filter(d => d.isFile()).map(d => sub + d.name).filter(k => k.startsWith(prefix) && !k.endsWith('.tmp'));
    },
    /** Sub-folder names under `prefix` ('photos/'). */
    folders(prefix) {
      try { return fs.readdirSync(full(prefix.replace(/\/$/, '')), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); }
      catch { return []; }
    },
    putBlob(key, buf) { const f = full(key); parent(f); atomicWrite(f, buf, 0o600); },
    async blob(key) {
      const f = full(key);
      let st; try { st = fs.statSync(f); } catch { return null; }
      return { size: st.size, path: f, stream: () => fs.createReadStream(f) };
    },
    removeBlob(key) { try { fs.unlinkSync(full(key)); } catch { /* already gone */ } },
    idle: () => Promise.resolve(),
    /** Whether writes are getting through: a probe file under DATA_DIR. */
    health() {
      const probe = path.join(dir, '.health-' + process.pid);
      try { fs.writeFileSync(probe, ''); return { ok: true }; }
      catch (e) { return { ok: false, error: 'cannot write to ' + dir + ': ' + e.message }; }
      finally { try { fs.unlinkSync(probe); } catch { /* never got created */ } }
    },
    close() {}
  };
}

/* ---------------------------------------------------------------- PocketBase */

// Checked on the real PocketBase v0.40.6 (docs/superpowers/specs/2026-12-14-pocketbase-auth-design.md,
// appendix): an auth record may have no e-mail (`emailOptional`), and auth-with-password on a
// collection whose authRule is null needs the superuser token (`authAsGuest` false). Both are
// options of createPocketBaseStorage, so a test can play a PocketBase that behaves otherwise.
const NO_EMAIL = '@no-email.invalid';

// db.json, one collection per list: [field in db.json, collection, the field that names a row].
const DB_PARTS = [
  ['users', 'users', 'id'],
  ['subs', 'push_subscriptions', 'endpoint'],
  ['invites', 'invites', 'code']
];
// Collections of the passkey sign-in, deleted at start-up (spec section 1).
const RETIRED = ['credentials', 'device_links'];
const str = (v, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '');
// The readable copies of a row's record, per collection. `data` stays the record itself.
// A user's e-mail, `legacyPw` and `secrets` are filled in by payloadOf; their fields come from usersSchema.
// The typed record collections (records.js) have real columns instead, and no `raw`/`data`.
const COLUMNS = {
  users: d => ({ name: str(d.name, 40), admin: d.admin === true, disabled: d.disabled === true, googleId: str(d.google) }),
  audit_log: d => ({ ts: +d.ts || 0, event: str(d.ev), user: str(d.uid), ok: d.ok !== false })
};
const COLUMN_TYPES = {
  users: { name: 'text', admin: 'bool', disabled: 'bool', googleId: 'text' },
  audit_log: { ts: 'number', event: 'text', user: 'text', ok: 'bool' }
};
const typed = name => Object.prototype.hasOwnProperty.call(RECORD_COLLECTIONS, name) || Object.prototype.hasOwnProperty.call(STATE_COLLECTIONS, name);
// The typed collections the split documents keep their rows in: per collection, its instance
// document (null for the coaching record's and the workout state's, grouped by the `<uid>/` key prefix).
const SPLIT_DOC_OF = new Map([
  ...['bookings.json', 'programs.json', 'forms.json', 'videos.json'].flatMap(d => SHAPES[shapeOf(d).shape].map(l => [l[1], d])),
  ['training', null], ...SHAPES.training.map(l => [l[1], null]),
  ...Object.keys(STATE_COLLECTIONS).map(c => [c, null])
]);
// A per-user row of a split document -> { docKey, owner, meta } (meta: it is the document's meta row).
// Its owner is the key before the first `/`, never the `user` column (blank once the account is gone).
const STATE_LISTS = new Set(SHAPES.state.map(l => l[1]));
function userDocOf(coll, rowKey) {
  const state = Object.prototype.hasOwnProperty.call(STATE_COLLECTIONS, coll);
  const meta = coll === (state ? 'workout_state' : 'training');
  // A list or settings row of a workout state needs the `<uid>/` prefix (hand-made rows are left out).
  if (!meta && state && !rowKey.includes('/')) return null;
  const owner = meta ? rowKey : rowKey.split('/')[0];
  return { docKey: state ? `state-${owner}.json` : `training-${owner}.json`, owner, meta };
}
// A user row: the secrets go to hidden fields, never to `raw`/`data` (spec section 1).
function splitUser(d) {
  const { pw, pwReset, pwMail, ...rest } = d || {};
  const pub = { ...rest };
  if (pw) { const { h, ...meta } = pw; pub.pw = meta; }
  const secrets = {};
  if (pwReset) secrets.pwReset = pwReset;
  if (pwMail) secrets.pwMail = pwMail;
  return { pub, legacyPw: pw && typeof pw.h === 'string' ? pw.h : '', secrets: Object.keys(secrets).length ? secrets : null };
}
function joinUser(pub, legacyPw, secrets) {
  const u = { ...pub };
  if (legacyPw) u.pw = { ...(u.pw || {}), h: legacyPw };
  if (secrets?.pwReset) u.pwReset = secrets.pwReset;
  if (secrets?.pwMail) u.pwMail = secrets.pwMail;
  return u;
}
// Key order inside `pw` must survive the round trip ({h, set} as server.js writes it), so `h` goes first again.
function orderPw(u) { if (u.pw && 'h' in u.pw) { const { h, ...m } = u.pw; u.pw = { h, ...m }; } return u; }
// Whole documents, one row each, and where their keys come from. The split documents (bookings,
// the libraries, videos, coaching records: records.js shapeOf) are rows of the typed collections.
// (state-<uid>.json, once a `workout_state` blob row, is typed rows since sub-project 3.)
const DOCS = [
  ['photo_albums', /^photos\/([A-Za-z0-9_-]+)\/index\.json$/, k => `photos/${k}/index.json`]
];
// `users` first: the typed collections' relations need its id.
export const COLLECTIONS = ['users', ...Object.keys(RECORD_COLLECTIONS), ...Object.keys(STATE_COLLECTIONS), 'photo_albums', 'documents', 'audit_log', 'files'];
const JSON_MAX = 16 * 1024 * 1024;   // a workout document is capped at 5 MB on the way in
// Room for any custom exercise video MEDIA_VIDEO_MAX_MB is likely to allow (40 MB by default).
const FILE_MAX = 256 * 1024 * 1024;

function docTarget(key) {
  for (const [coll, re] of DOCS) { const m = re.exec(key); if (m) return [coll, m[1]]; }
  return ['documents', key];
}
function docKeyOf(coll, rowKey) {
  const d = DOCS.find(x => x[0] === coll);
  return d ? d[2](rowKey) : rowKey;
}
const USERS_INDEXES = [
  'CREATE UNIQUE INDEX idx_users_auth_key ON users (`key`)',
  // A Google account signs in to one user only; most users have none (spec section 1).
  "CREATE UNIQUE INDEX idx_users_auth_google ON users (`googleId`) WHERE `googleId` != ''"
];
// The column a single-column unique index is on, whatever it is named: what the start-up check compares.
const uniqueOn = sql => (/^\s*CREATE\s+UNIQUE\s+INDEX\b[^(]*\(\s*`?(\w+)`?\s*\)/i.exec(sql) || [])[1] || null;
// A plain (non-unique) index's name: those are compared by name.
const plainIndexName = sql => (/^\s*CREATE\s+INDEX\s+`?(\w+)`?/i.exec(sql) || [])[1] || null;
function usersSchema({ emailOptional = true } = {}) {
  const fields = [
    { name: 'id', type: 'text', primaryKey: true, system: true, required: true, pattern: '^[A-Za-z0-9_-]+$', min: 15, max: 32, autogeneratePattern: '[a-z0-9]{15}' },
    { name: 'email', type: 'email', system: true, required: !emailOptional },
    { name: 'key', type: 'text', required: true, max: 4000 },
    ...Object.entries(COLUMN_TYPES.users).map(([name, type]) => ({ name, type, ...(name === 'name' ? { max: 40 } : {}) })),
    { name: 'legacyPw', type: 'text', hidden: true, max: 1000 },
    { name: 'secrets', type: 'json', hidden: true, maxSize: 65536 },
    { name: 'pos', type: 'number' }, { name: 'raw', type: 'text', max: JSON_MAX }, { name: 'data', type: 'json', maxSize: JSON_MAX },
    { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
  ];
  // Made without API rules: only a superuser (the API, and you in the dashboard) reads or writes. The
  // rules step at start-up opens reads when direct access is on (pb-rules.js); nobody signs in by password.
  // Index names are global in SQLite: the base `users` from before (idx_users_key) may still exist
  // under another name while it is converted, so the auth collection's indexes have names of their own.
  return { name: 'users', type: 'auth', fields, indexes: USERS_INDEXES.slice(),
    listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null, authRule: null,
    passwordAuth: { enabled: true, identityFields: ['email'] }, oauth2: { enabled: false }, otp: { enabled: false }, mfa: { enabled: false },
    // The API signs in on its users' behalf from one address: PocketBase's "new sign-in" e-mail would only be noise.
    authAlert: { enabled: false } };
}
function schemaFor(name, opts) {
  if (name === 'users') return usersSchema(opts);
  if (typed(name)) return schemaOf(name, { usersId: opts.usersId });
  const fields = [{ name: 'key', type: 'text', required: true, max: 4000 }];
  if (name === 'files') {
    fields.push({ name: 'mime', type: 'text', max: 100 }, { name: 'size', type: 'number' },
      { name: 'file', type: 'file', maxSelect: 1, maxSize: FILE_MAX, protected: true });
  } else {
    for (const [n, type] of Object.entries(COLUMN_TYPES[name] || {})) fields.push({ name: n, type });
    // `raw` is the record exactly as the API wrote it, which is what it reads back: PocketBase
    // sorts the keys of a json field, and the sync merge compares records as JSON text. `data` is
    // the same record for browsing in the dashboard.
    fields.push({ name: 'pos', type: 'number' }, { name: 'raw', type: 'text', max: JSON_MAX }, { name: 'data', type: 'json', maxSize: JSON_MAX });
  }
  fields.push({ name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
    { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true });
  // Made without API rules (only a superuser reads or writes); the rules step sets them (pb-rules.js).
  return { name, type: 'base', fields, indexes: [`CREATE UNIQUE INDEX idx_${name}_key ON ${name} (\`key\`)`] };
}

class PbError extends Error {
  constructor(status, message, transient, data = null) { super(message); this.status = status; this.transient = transient; this.data = data; }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// How long a PocketBase token handed to an app lasts (directToken): an app asks again each hour.
const DIRECT_TTL_S = 3600;
// An address for a log line: enough to recognise it, not enough to read it (e-mails are private).
const maskEmail = e => { const [u, d = ''] = String(e || '').split('@'); return (u ? u[0] + '***' : '') + (d ? '@' + d.replace(/^[^.]*/, m => (m ? m[0] + '***' : '')) : ''); };
const quote = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";

/**
 * A PocketBase storage, loaded and ready. `url` is where PocketBase listens (http://pocketbase:8090),
 * `email`/`password` a superuser's. Waits up to `waitMs` for PocketBase to come up.
 */
export async function createPocketBaseStorage({ url, email, password, waitMs = 60000, log = console, fetchImpl = fetch, backupCron = '0 3 * * *', emailOptional = true, authAsGuest = false, direct = null } = {}) {
  if (!url || !email || !password) throw new Error('STORAGE=pocketbase needs POCKETBASE_URL, PB_ADMIN_EMAIL and PB_ADMIN_PASSWORD');
  const base = url.replace(/\/+$/, '');
  let token = null;

  async function raw(method, p, { body, form, guest = false } = {}) {
    let res;
    try {
      res = await fetchImpl(base + p, {
        method,
        headers: { ...(token && !guest ? { Authorization: token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: form || (body !== undefined ? JSON.stringify(body) : undefined)
      });
    } catch (e) { throw new PbError(0, 'PocketBase unreachable: ' + (e.cause?.code || e.message), true); }
    return res;
  }
  async function auth() {
    token = null;
    const res = await raw('POST', '/api/collections/_superusers/auth-with-password', { body: { identity: email, password } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.token) throw new PbError(res.status, 'PocketBase superuser sign-in failed (' + res.status + '): check PB_ADMIN_EMAIL and PB_ADMIN_PASSWORD', res.status >= 500 || res.status === 429);
    token = j.token;
  }
  /** → parsed JSON, or null on 404 (when `nullOn404`). Throws PbError. */
  async function call(method, p, opts = {}) {
    let res = await raw(method, p, opts);
    // An expired or revoked superuser token is not a 401 everywhere: PocketBase treats the caller
    // as a guest, and the records routes (superuser-only, no API rules) answer that with a 403.
    if (res.status === 401 || res.status === 403) { await auth(); res = await raw(method, p, opts); }
    if (res.status === 404 && opts.nullOn404) return null;
    if (res.status === 204) return {};
    const text = await res.text();
    let j = null; try { j = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
    if (!res.ok) {
      const detail = j?.data && Object.keys(j.data).length ? ' ' + JSON.stringify(j.data).slice(0, 300) : '';
      throw new PbError(res.status, `PocketBase ${method} ${p.split('?')[0]}: ${res.status} ${j?.message || text.slice(0, 200)}${detail}`, res.status >= 500 || res.status === 429, j?.data || null);
    }
    return j;
  }

  // Up: PocketBase may still be starting next to us.
  const until = Date.now() + waitMs;
  for (;;) {
    try { await auth(); break; }
    catch (e) {
      if (!e.transient || Date.now() > until) throw e;
      await sleep(1000);
    }
  }

  // PocketBase hands a json field back with its keys sorted, so a row is compared in that form:
  // otherwise the first save after every start rewrites each row (5000 of them for the audit log).
  const sigOf = payload => JSON.stringify(sortKeys(payload));
  // A user's payload carries the split (secrets to hidden fields), and an e-mail: a placeholder
  // when PocketBase insists on one and the account has none.
  // A typed record's payload is its columns plus `extra` (records.js); a relation is filled only for
  // an account db.json holds (`unknown`: ids PocketBase refused as missing, see apply).
  const payloadOf = (coll, rowKey, data, pos, raw = JSON.stringify(data), ctx = {}) => {
    if (typed(coll)) {
      const { unknown, ...rest } = ctx;
      const userKnown = id => dbRows.users.has(id) && !(unknown && unknown.has(id));
      const e = encodeItem(coll, data, { userKnown, key: rowKey, ...rest });
      // A workout state row also carries its item's exact text (records.js decodeExact).
      return { key: rowKey, pos, ...e.columns, ...(hasRaw(coll) ? { raw } : {}), extra: e.extra };
    }
    if (coll !== 'users') return { key: rowKey, pos, raw, data, ...(COLUMNS[coll] ? COLUMNS[coll](data || {}) : {}) };
    const { pub, legacyPw, secrets } = splitUser(data);
    const email = str(data?.email, 300) || (emailOptional ? '' : rowKey + NO_EMAIL);
    return { key: rowKey, pos, raw: JSON.stringify(pub), data: pub, email, legacyPw, secrets, ...COLUMNS.users(data || {}) };
  };
  // A row's record as the API wrote it: `raw`, or, for a row without one, its `data`.
  const rawOf = r => (typeof r.raw === 'string' && r.raw ? r.raw : JSON.stringify(r.data));
  // A user row back together: `raw` plus the hidden fields. `raw` holds the e-mail the API wrote
  // (or none); the e-mail column is only a copy, which may be empty or the placeholder (see sendUser).
  const userOf = r => orderPw(joinUser(JSON.parse(rawOf(r)) || {}, r.legacyPw, r.secrets));
  // PocketBase validates the e-mail column (format, unique). A user it refuses there is still
  // saved, with the column empty (or the placeholder): db.json, and `raw`, keep the address.
  async function sendUser(rowKey, payload, send) {
    try { return await send(payload); }
    catch (e) {
      const noEmail = emailOptional ? '' : rowKey + NO_EMAIL;
      if (e.status !== 400 || !e.data?.email || payload.email === noEmail) throw e;
      log.error?.(`pocketbase: PocketBase refused the e-mail of user ${rowKey} (${maskEmail(payload.email)}: ${e.data.email.code || e.data.email.message || 'invalid'}); saved without it. Sign-in by password needs it: fix the address.`);
      return send({ ...payload, email: noEmail });
    }
  }

  const shaped = (c, name) => c.fields?.some(f => f.name === 'key') && c.fields.some(f => f.name === (name === 'files' ? 'file' : 'data'));
  const hasField = (c, name) => !!c?.fields?.some(f => f.name === name);
  const ours = (c, name) => (typed(name)
    ? c.type === 'base' && hasField(c, 'key') && hasField(c, 'extra')
    : (name === 'users' ? c.type === 'auth' : c.type === 'base') && shaped(c, name));
  // The shape the previous release kept these records in: the whole record in `raw`/`data`.
  const blobShaped = c => c?.type === 'base' && hasField(c, 'key') && hasField(c, 'data') && !hasField(c, 'extra');
  // usersId: set once `users` is in place (the typed collections' relations point at it).
  const schemaOpts = { emailOptional, usersId: null };
  const PRE_AUTH = 'users_pre_auth';

  // Every row of a collection, a page at a time, in the order the API keeps them.
  // Every row of `coll`, in `sort` order ('pos,key' or 'key'). PocketBase is asked for them by
  // `id`, its primary key, and the order is made here: asked for `pos,key`, it sorts the whole
  // table again for every page of 500, which on 42,000 workout rows (2.3 MB documents) took 60 s
  // of a 71 s start-up; by id, 4 s (Task 8 of the workouts plan, v0.40.6). `key` is compared as
  // UTF-8 bytes, as SQLite's BINARY collation does.
  async function rowsOf(coll, sort = 'pos,key') {
    const out = [];
    for (let page = 1; ; page++) {
      const j = await call('GET', `/api/collections/${coll}/records?perPage=500&page=${page}&skipTotal=1&sort=id`);
      out.push(...(j.items || []));
      if ((j.items || []).length < 500) break;
    }
    const byPos = sort === 'pos,key';
    const keyOf = new Map(out.map(r => [r, Buffer.from(String(r.key ?? ''), 'utf8')]));
    return out.sort((a, b) => (byPos ? (Number(a.pos) || 0) - (Number(b.pos) || 0) : 0) || Buffer.compare(keyOf.get(a), keyOf.get(b)));
  }
  /** The row of `coll` whose key is `rowKey`, or null. */
  async function rowByKey(coll, rowKey) {
    const j = await call('GET', `/api/collections/${coll}/records?perPage=1&skipTotal=1&filter=${encodeURIComponent('key=' + quote(rowKey))}`);
    return j.items?.[0] || null;
  }

  // Spec section 1: PocketBase cannot change a collection's type, so a base `users` (the previous
  // release) is renamed aside, an auth `users` is made, every row is copied with record id = user id,
  // the copy is read back and compared, and only then is the old one deleted. Each step can be re-run:
  // a start that stopped anywhere picks up from the renamed source, which is never changed.
  async function convertUsers() {
    const cur = await call('GET', '/api/collections/users', { nullOn404: true });
    if (cur && cur.type === 'base' && shaped(cur, 'users')) {
      await call('PATCH', '/api/collections/users', { body: { name: PRE_AUTH } });
      log.log?.(`pocketbase: users renamed to ${PRE_AUTH} for the move to an auth collection`);
    }
    const old = await call('GET', `/api/collections/${PRE_AUTH}`, { nullOn404: true });
    if (!old) return;
    if (old.type !== 'base' || !shaped(old, 'users')) throw new Error(`pocketbase: a collection named ${PRE_AUTH} exists and is not the old users collection: rename or remove it in the dashboard`);
    const target = await call('GET', '/api/collections/users', { nullOn404: true });
    if (!target) { await call('POST', '/api/collections', { body: usersSchema(schemaOpts) }); log.log?.('pocketbase: created collection users (auth)'); }
    else if (!ours(target, 'users')) throw new Error(`pocketbase: a collection named users already exists and is not one of ours (type ${target.type}), while ${PRE_AUTH} waits to be moved: rename or remove it in the dashboard`);
    const source = await rowsOf(PRE_AUTH);
    const userIn = r => JSON.parse(rawOf(r)) || {};
    for (const r of source) {
      const at = `/api/collections/users/records/${encodeURIComponent(r.key)}`;
      const payload = payloadOf('users', r.key, userIn(r), r.pos);
      try {
        const exists = await call('GET', at, { nullOn404: true });
        await sendUser(r.key, payload, async p => {
          if (exists) return call('PATCH', at, { body: p });
          // PocketBase requires a password: a random one nobody knows, as for any new user.
          const pw = crypto.randomBytes(48).toString('base64url');
          return call('POST', '/api/collections/users/records', { body: { ...p, id: r.key, password: pw, passwordConfirm: pw } });
        });
      } catch (e) {
        // Unreachable or failing: a restart tries again, as the other steps do. Refused: a person has to look.
        if (e.transient) throw e;
        throw new Error(`pocketbase: user ${r.key} could not be copied into the auth users collection (${e.message}). Nothing was deleted: ${PRE_AUTH} keeps every account. Fix that row and restart; do not start the previous release (see release notes)`);
      }
    }
    // Read back: the joined user (raw + hidden fields) must be the source's, under the user's id.
    // The e-mail column is not compared: `raw` holds the address, the column may have been left empty.
    const copied = new Map((await rowsOf('users')).map(r => [r.key, r]));
    for (const r of source) {
      const c = copied.get(r.key);
      if (!c || c.id !== r.key || JSON.stringify(sortKeys(userOf(c))) !== JSON.stringify(sortKeys(userIn(r)))) {
        throw new Error(`pocketbase: users did not copy over for ${r.key}; nothing deleted, restart to try again`);
      }
    }
    await call('DELETE', `/api/collections/${PRE_AUTH}`);
    log.log?.(`pocketbase: users is now an auth collection (${source.length} accounts moved)`);
  }

  // Spec section 4: the previous release kept these records whole, one blob row each (`raw`/`data`).
  // They are copied into the typed collections, read back and compared, and only then is the source
  // deleted. Runs once `users` is in place (the relations need it) and before anything is loaded.
  // Each step can be re-run: a start that stopped anywhere picks up from the source, which is never
  // changed. A transient error stops the start as it is (a restart resumes); anything else stops it
  // with a line saying what to look at.
  const OLD_DOCS = ['bookings.json', 'programs.json', 'forms.json', 'videos.json'];
  async function ensureTyped(name) {
    const have = await call('GET', `/api/collections/${name}`, { nullOn404: true });
    if (!have) { await call('POST', '/api/collections', { body: schemaFor(name, schemaOpts) }); log.log?.(`pocketbase: created collection ${name}`); }
    else if (!ours(have, name)) throw new Error(`pocketbase: a collection named ${name} already exists and is not one of ours (type ${have.type}): rename or remove it in the dashboard`);
  }
  const OLD_COLLS = ['push_subscriptions', 'invites', 'training'];
  async function convertRecords() {
    const collsToConvert = [];
    for (const name of OLD_COLLS) {
      const have = await call('GET', `/api/collections/${name}`, { nullOn404: true });
      if (blobShaped(have) || await call('GET', `/api/collections/${name}_pre_records`, { nullOn404: true })) collsToConvert.push(name);
    }
    const docRowsToConvert = [];
    if (await call('GET', '/api/collections/documents', { nullOn404: true })) {
      for (const key of OLD_DOCS) { const r = await rowByKey('documents', key); if (r) docRowsToConvert.push(r); }
    }
    if (!collsToConvert.length && !docRowsToConvert.length) return;
    await backupOnce();
    // The codec fills a relation only for an account PocketBase has.
    const known = new Set((await rowsOf('users')).map(r => r.key));
    const conv = { userKnown: id => known.has(id) };
    for (const name of collsToConvert) await convertColl(name, conv);
    for (const r of docRowsToConvert) await convertDoc(r, conv);
  }
  // Part A: a collection whose name stays. The blob one is renamed to <name>_pre_records (as users
  // was to users_pre_auth), the typed one made, every row copied and read back, then the source goes.
  async function convertColl(name, conv) {
    const pre = name + '_pre_records';
    const have = await call('GET', `/api/collections/${name}`, { nullOn404: true });
    if (blobShaped(have)) {
      await call('PATCH', `/api/collections/${name}`, { body: { name: pre } });
      log.log?.(`pocketbase: ${name} renamed to ${pre} for the move to typed rows`);
    }
    const old = await call('GET', `/api/collections/${pre}`, { nullOn404: true });
    if (!old) return;
    if (!blobShaped(old)) throw new Error(`pocketbase: a collection named ${pre} exists and is not the old ${name} collection: rename or remove it in the dashboard`);
    const lists = name === 'training' ? SHAPES.training.map(l => l[1]) : [];
    for (const c of [name, ...lists]) await ensureTyped(c);
    const source = (await rowsOf(pre)).map(r => {
      try { return { key: r.key, pos: r.pos, rec: JSON.parse(rawOf(r)) }; }
      catch { throw new Error(`pocketbase: ${pre}/${r.key} is not valid JSON and cannot be moved into typed rows; nothing was deleted. Look at that row in the dashboard.`); }
    });
    const notCopied = where => new Error(`pocketbase: ${name} did not copy over (${where}); nothing deleted, restart to try again`);
    if (name !== 'training') {
      const ids = new Map((await rowsOf(name)).map(r => [r.key, r.id]));
      for (const s of source) await putRow(name, ids, s.key, typedBody(name, s.key, s.rec, s.pos, conv), pre);
      const keep = new Set(source.map(s => s.key));
      for (const [k, id] of ids) if (!keep.has(k)) await delRow(name, id);
      // Read back: the same records, in the same order.
      const back = await rowsOf(name);
      const i = source.findIndex((s, j) => !back[j] || back[j].key !== s.key || !same(decodeItem(name, back[j]), s.rec));
      if (i >= 0) throw notCopied(`${name}/${source[i].key}`);
      if (back.length !== source.length) throw notCopied(`${name}/${back[source.length].key}`);
    } else {
      // Each source row is one client's coaching record, keyed by the client's id: split into rows.
      const ids = {};
      for (const c of [name, ...lists]) ids[c] = new Map((await rowsOf(c)).map(r => [r.key, r.id]));
      const splits = new Map();
      for (const s of source) {
        const uid = s.key;
        const { meta, rows } = splitDoc('training', s.rec, uid);
        splits.set(uid, rows);
        for (const c of lists) {
          const mine = rows.filter(r => r.coll === c);
          for (const [i, r] of mine.entries()) await putRow(c, ids[c], r.key, typedBody(c, r.key, r.item, i, conv, { owner: uid }), pre);
          // Rows of this client that are not in its record (a copy that stopped part-way, then changed).
          const keep = new Set(mine.map(r => r.key));
          for (const [k, id] of ids[c]) if (k.startsWith(uid + '/') && !keep.has(k)) { await delRow(c, id); ids[c].delete(k); }
        }
        await putRow(name, ids[name], uid, typedBody(name, uid, meta, 0, conv, { owner: uid }), pre);
      }
      // Read back: per client, its rows joined with its meta are its record.
      const metas = new Map((await rowsOf(name)).map(r => [r.key, decodeItem(name, r)]));
      const rowsBack = new Map();
      for (const c of lists) for (const r of await rowsOf(c)) {
        const uid = r.key.split('/')[0];
        if (!rowsBack.has(uid)) rowsBack.set(uid, []);
        rowsBack.get(uid).push({ coll: c, key: r.key, item: decodeItem(c, r) });
      }
      for (const s of source) {
        const got = rowsBack.get(s.key) || [];
        const byKey = new Map(got.map(r => [r.coll + '\0' + r.key, r]));
        const bad = splits.get(s.key).find(r => { const b = byKey.get(r.coll + '\0' + r.key); return !b || !same(b.item, r.item); });
        if (bad) throw notCopied(`${bad.coll}/${bad.key}`);
        if (!metas.has(s.key) || !same(joinDoc('training', metas.get(s.key), got), s.rec)) throw notCopied(`training/${s.key}`);
      }
    }
    await call('DELETE', `/api/collections/${pre}`);
    log.log?.(`pocketbase: ${name} is now typed (${source.length} records)`);
  }
  // Step 0: a whole-database backup before the first change, once (any <prefix>*.zip counts:
  // pre_records_ for #2's conversion, pre_workouts_ for the workouts').
  // Not having one does not stop the conversion: nothing is deleted before its copy is checked.
  async function backupOnce(prefix = 'pre_records_', what = 'the records') {
    try {
      const list = await call('GET', '/api/backups');
      if ((Array.isArray(list) ? list : []).some(b => String(b?.key || '').startsWith(prefix))) return;
      const name = prefix + new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15) + '.zip';
      await call('POST', '/api/backups', { body: { name } });
      log.log?.(`pocketbase: made backup ${name} before converting ${what}`);
    } catch (e) {
      log.warn?.(`pocketbase: could not make a backup before converting ${what} (${e.message}); going on: nothing is deleted before it is checked`);
    }
  }
  const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
  const typedBody = (coll, key, item, pos, conv, ctx = {}) => {
    const e = encodeItem(coll, item, { userKnown: conv.userKnown, key, ...ctx });
    return { key, pos, ...e.columns, ...(hasRaw(coll) ? { raw: JSON.stringify(item) } : {}), extra: e.extra };
  };
  // Upsert by key; `have` (key -> record id) is kept up to date. A row PocketBase refuses stops it, named.
  async function putRow(coll, have, key, body, from) {
    try {
      const id = have.get(key);
      if (id) await call('PATCH', `/api/collections/${coll}/records/${id}`, { body });
      else have.set(key, (await call('POST', `/api/collections/${coll}/records`, { body })).id);
    } catch (e) {
      if (e.transient) throw e;
      throw new Error(`pocketbase: ${coll}/${key} could not be copied from ${from} (${e.message}); nothing was deleted. Fix that record and restart`);
    }
  }
  const delRow = (coll, id) => call('DELETE', `/api/collections/${coll}/records/${id}`, { nullOn404: true });
  // Part B: one of the four documents. Its meta row is written last, once its rows have read back
  // right, so a meta row means the rows are complete: either this conversion got that far, or this
  // release wrote the document since (writeShaped). Either way the old row is no longer the
  // truth and is deleted without being copied again. Rows without a meta row are a copy that
  // stopped part-way: copied again from the source.
  async function convertDoc(src, conv) {
    const key = src.key;
    const { shape } = shapeOf(key);
    const colls = SHAPES[shape].map(l => l[1]);
    for (const c of colls) await ensureTyped(c);
    const metaKey = metaKeyOf(shape, key);
    const joinTyped = async meta => {
      const rows = [];
      for (const c of colls) for (const r of await rowsOf(c)) rows.push({ coll: c, key: r.key, item: decodeItem(c, r), pos: r.pos });
      return { rows, doc: joinDoc(shape, meta, rows) };
    };
    let doc;
    try { doc = JSON.parse(rawOf(src)); } catch { doc = undefined; }
    const metaRow = await rowByKey('documents', metaKey);
    if (metaRow) {
      let metaIn;
      try { metaIn = JSON.parse(rawOf(metaRow)); }
      catch (e) { throw new Error(`pocketbase: documents/${metaKey} is not valid JSON (${e.message}); nothing was deleted. Fix or delete that row in the dashboard, then restart`); }
      const done = doc !== undefined && same((await joinTyped(metaIn)).doc, doc);
      await delRow('documents', src.id);
      log.log?.(done
        ? `pocketbase: ${key} moved into ${colls.join(', ')} (finished; the old row is deleted)`
        : `pocketbase: ${key} in documents is older than its typed rows (written since by this release); the old row is deleted`);
      return;
    }
    if (doc === undefined) throw new Error(`pocketbase: ${key} in documents is not valid JSON and cannot be moved into typed rows; nothing was deleted. Look at that row in the dashboard.`);
    const { meta, rows } = splitDoc(shape, doc, null);
    for (const c of colls) {
      const have = new Map((await rowsOf(c)).map(r => [r.key, r.id]));
      const mine = rows.filter(r => r.coll === c);
      const keep = new Set(mine.map(r => r.key));
      for (const [i, r] of mine.entries()) await putRow(c, have, r.key, typedBody(c, r.key, r.item, i, conv), key);
      for (const [k, id] of have) if (!keep.has(k)) await delRow(c, id);
    }
    // Read back: every row, then the whole document.
    const back = await joinTyped(meta);
    const backOf = new Map(back.rows.map(x => [x.coll + '\0' + x.key, x]));
    const bad = rows.find(r => { const b = backOf.get(r.coll + '\0' + r.key); return !b || !same(b.item, r.item); });
    if (bad || !same(back.doc, doc)) throw new Error(`pocketbase: ${key} did not copy over (${bad ? bad.coll + '/' + bad.key : 'documents/' + metaKey}); nothing deleted, restart to try again`);
    await putRow('documents', new Map(), metaKey, payloadOf('documents', metaKey, meta, 0), key);
    const metaBack = await rowByKey('documents', metaKey);
    if (!metaBack || !same(JSON.parse(rawOf(metaBack)), meta)) {
      if (metaBack) await delRow('documents', metaBack.id);
      throw new Error(`pocketbase: ${key} did not copy over (documents/${metaKey}); nothing deleted, restart to try again`);
    }
    await delRow('documents', src.id);
    log.log?.(`pocketbase: ${key} moved into ${colls.join(', ')} (${rows.length} records)`);
  }

  // Sub-project 3, spec section 6: the previous release kept each user's workout state whole, one
  // blob row of workout_state (key = uid). The blob collection is renamed to
  // workout_state_pre_workouts, every document is split into the seven typed collections, read back
  // and compared with its source **as text**, and only when every user matches is the source
  // deleted. Each step can be re-run: the source is never changed, a rename already done is
  // skipped, rows already as they should be are not sent again, a match deletes the source.
  const PRE_WORKOUTS = 'workout_state_pre_workouts';
  const STATE_COLLS = Object.keys(STATE_COLLECTIONS);
  async function convertWorkouts() {
    const have = await call('GET', '/api/collections/workout_state', { nullOn404: true });
    const pre = await call('GET', `/api/collections/${PRE_WORKOUTS}`, { nullOn404: true });
    if (!blobShaped(have) && !pre) return;
    // Both: a conversion stopped after the rename, and something (#2's release, after the typed
    // workout_state was removed by hand) made the old kind again. Which one holds the profiles to
    // keep is a person's call; renaming over it would fail anyway (review B, M-2).
    if (blobShaped(have) && pre) throw new Error(`pocketbase: workout_state (the old kind) and ${PRE_WORKOUTS} both exist: a conversion stopped part-way and workout_state was made again since. Nothing was changed. Keep the one with the profiles you want, rename or remove the other in the dashboard, then restart (or restore the pre_workouts_*.zip backup)`);
    await backupOnce('pre_workouts_', 'the workouts');
    if (blobShaped(have)) {
      await call('PATCH', '/api/collections/workout_state', { body: { name: PRE_WORKOUTS } });
      log.log?.(`pocketbase: workout_state renamed to ${PRE_WORKOUTS} for the move to typed rows`);
    }
    const old = await call('GET', `/api/collections/${PRE_WORKOUTS}`, { nullOn404: true });
    if (!old) return;
    if (!blobShaped(old)) throw new Error(`pocketbase: a collection named ${PRE_WORKOUTS} exists and is not the old workout_state collection: rename or remove it in the dashboard`);
    for (const c of STATE_COLLS) await ensureTyped(c);
    // Each source row is one user's document, made canonical (whitespace from a hand edit does not count).
    const source = (await rowsOf(PRE_WORKOUTS)).map(r => {
      try { return { uid: r.key, text: JSON.stringify(JSON.parse(rawOf(r))) }; }
      catch { throw new Error(`pocketbase: ${PRE_WORKOUTS}/${r.key} is not valid JSON and cannot be moved into typed rows; nothing was deleted. Look at that row in the dashboard.`); }
    });
    const known = new Set((await rowsOf('users')).map(r => r.key));
    const conv = { userKnown: id => known.has(id) };
    const existing = {}, idMaps = {};
    for (const c of STATE_COLLS) {
      existing[c] = new Map((await rowsOf(c)).map(r => [r.key, r]));
      idMaps[c] = new Map([...existing[c]].map(([k, r]) => [k, r.id]));
    }
    const splits = new Map();
    let total = 0, done = 0;
    for (const s of source) { const sp = splitDoc('state', JSON.parse(s.text), s.uid); splits.set(s.uid, sp); total += sp.rows.length + 1; }
    // A row whose stored columns, `raw` and `pos` already are what would be sent is skipped: a
    // restart after a copy cut off part-way sends only what is missing.
    const asStored = (body, r) => sigOf(Object.fromEntries(Object.keys(body).map(f => [f, r[f] ?? null])));
    const put = async (c, key, item, pos, uid) => {
      const body = typedBody(c, key, item, pos, conv, { owner: uid });
      const r = existing[c].get(key);
      if (!r || asStored(body, r) !== asStored(body, body)) await putRow(c, idMaps[c], key, body, PRE_WORKOUTS);
      if (++done % 1000 === 0) log.log?.(`pocketbase: workout_state: ${done} of ${total} rows copied`);
    };
    for (const s of source) {
      const { meta, rows } = splits.get(s.uid);
      const at = new Map();
      for (const r of rows) {
        const pos = STATE_LISTS.has(r.coll) ? (at.get(r.coll) ?? 0) : 0;
        if (STATE_LISTS.has(r.coll)) at.set(r.coll, pos + 1);
        await put(r.coll, r.key, r.item, pos, s.uid);
      }
      // Rows of this user that are not in its document (a copy that stopped part-way, then changed).
      const keep = new Set(rows.map(r => r.coll + '\0' + r.key));
      for (const c of STATE_COLLS) {
        if (c === 'workout_state') continue;
        for (const [k, id] of idMaps[c]) if (k.startsWith(s.uid + '/') && !keep.has(c + '\0' + k)) { await delRow(c, id); idMaps[c].delete(k); }
      }
      // The meta row last, as the API writes it.
      await put('workout_state', s.uid, meta, 0, s.uid);
    }
    // Read back every row, joined per user as the API loads it, and compare as strings.
    const back = new Map();
    for (const c of STATE_COLLS) for (const r of await rowsOf(c)) {
      const at = userDocOf(c, r.key);
      if (!at) continue;
      if (!back.has(at.owner)) back.set(at.owner, { meta: undefined, rows: [] });
      const g = back.get(at.owner);
      const { item } = decodeExact(c, r);
      if (at.meta) g.meta = item; else g.rows.push({ coll: c, key: r.key, item });
    }
    let rowsN = 0;
    for (const s of source) {
      const g = back.get(s.uid) || { meta: undefined, rows: [] };
      const sp = splits.get(s.uid);
      if (JSON.stringify(joinDoc('state', g.meta === undefined ? {} : g.meta, g.rows, s.uid)) !== s.text) {
        const byKey = new Map(g.rows.map(r => [r.coll + '\0' + r.key, r]));
        const want = new Set(sp.rows.map(r => r.coll + '\0' + r.key));
        const bad = sp.rows.find(r => { const b = byKey.get(r.coll + '\0' + r.key); return !b || JSON.stringify(b.item) !== JSON.stringify(r.item); })
          || g.rows.find(r => !want.has(r.coll + '\0' + r.key));
        throw new Error(`pocketbase: workout_state did not copy over (${s.uid}, first difference at ${bad ? bad.coll + '/' + bad.key : 'workout_state/' + s.uid}); nothing deleted, restart to try again`);
      }
      rowsN += sp.rows.length + 1;
    }
    await call('DELETE', `/api/collections/${PRE_WORKOUTS}`);
    log.log?.(`pocketbase: workout_state is now typed (${source.length} profiles, ${rowsN} rows)`);
  }

  // Each collection's body as PocketBase last answered it (the GET below, or the POST or PATCH that
  // changed it): what the API rules step compares, so it sends no request of its own when nothing differs.
  const seen = new Map();
  for (const name of COLLECTIONS) {
    let have = await call('GET', `/api/collections/${name}`, { nullOn404: true });
    // Ours from before sign-in moved to PocketBase: a base collection, which cannot change type,
    // or a move that stopped part-way (the source waits as users_pre_auth).
    if (name === 'users' && ((have?.type === 'base' && shaped(have, name)) || await call('GET', `/api/collections/${PRE_AUTH}`, { nullOn404: true }))) {
      await convertUsers();
      have = await call('GET', `/api/collections/${name}`, { nullOn404: true });
    }
    if (have && !ours(have, name)) {
      // A fresh PocketBase ships a `users` collection of its own (type auth, for app sign-ins),
      // which takes no rows of ours. Replaced while it is empty; anything else is left to a person.
      const rows = await call('GET', `/api/collections/${name}/records?perPage=1&skipTotal=1&fields=id`);
      if (name === 'users' && have.type === 'auth' && !rows.items?.length) {
        await call('DELETE', `/api/collections/${name}`);
        log.log?.('pocketbase: replaced the stock users collection');
        have = null;
      } else throw new Error(`pocketbase: a collection named ${name} already exists and is not one of ours (type ${have.type}): rename or remove it in the dashboard`);
    }
    if (!have) { seen.set(name, await call('POST', '/api/collections', { body: schemaFor(name, schemaOpts) })); log.log?.(`pocketbase: created collection ${name}`); }
    else {
      seen.set(name, have);
      // A field added since the collection was made (`raw`): added to it, nothing else changed.
      const want = schemaFor(name, schemaOpts).fields.filter(f => !have.fields.some(h => h.name === f.name));
      // And the file size cap, raised when exercise videos moved in.
      const fileField = have.fields.find(f => f.name === 'file' && f.type === 'file');
      const grow = fileField && (fileField.maxSize || 0) < FILE_MAX;
      // And a unique index added since (users: googleId), matched by its column, not its name;
      // a plain index (bookings: start, client) by its name.
      const haveIdx = have.indexes || [];
      const wantIdx = (schemaFor(name, schemaOpts).indexes || []).filter(sql => (uniqueOn(sql)
        ? !haveIdx.some(h => uniqueOn(h) === uniqueOn(sql))
        : !haveIdx.some(h => plainIndexName(h) && plainIndexName(h) === plainIndexName(sql))));
      // And the sign-in alert e-mail, off (an auth users collection made before it was turned off).
      const alertOn = name === 'users' && have.authAlert?.enabled !== false;
      if (want.length || grow || wantIdx.length || alertOn) {
        const fields = have.fields.map(f => (f === fileField && grow ? { ...f, maxSize: FILE_MAX } : f));
        seen.set(name, await call('PATCH', `/api/collections/${name}`, { body: { fields: [...fields, ...want], ...(wantIdx.length ? { indexes: [...haveIdx, ...wantIdx] } : {}),
          ...(alertOn ? { authAlert: { ...(have.authAlert || {}), enabled: false } } : {}) } }));
        log.log?.(`pocketbase: updated the ${name} collection (${[...want.map(f => 'added ' + f.name), ...(grow ? ['larger files'] : []), ...wantIdx.map(i => (uniqueOn(i) ? 'unique ' + uniqueOn(i) : 'index ' + plainIndexName(i))), ...(alertOn ? ['sign-in alert e-mail off'] : [])].join(', ')})`);
      }
    }
    if (name === 'users') {
      schemaOpts.usersId = (await call('GET', '/api/collections/users')).id;
      try { await convertRecords(); }
      catch (e) {
        if (String(e.message).startsWith('pocketbase:')) throw e;
        throw new Error(`pocketbase: converting the records to typed tables stopped (${e.message}); nothing that was not copied and checked has been deleted, and a restart resumes the conversion`);
      }
      try { await convertWorkouts(); }
      catch (e) {
        if (String(e.message).startsWith('pocketbase:')) throw e;
        throw new Error(`pocketbase: converting the workouts to typed tables stopped (${e.message}); nothing that was not copied and checked has been deleted, and a restart resumes the conversion`);
      }
    }
  }
  // Passkey public keys and device-link hashes: nothing reads them any more.
  for (const name of RETIRED) {
    const have = await call('GET', `/api/collections/${name}`, { nullOn404: true });
    if (have && have.fields?.some(f => f.name === 'key')) { await call('DELETE', `/api/collections/${name}`); log.log?.(`pocketbase: removed the ${name} collection (passkeys are gone)`); }
  }
  // Sub-project 4: the API rules (pb-rules.js), every start. On: the table's read rules, and the
  // users fields apps must not see hidden. Off: every rule null and those fields shown, which is
  // what every database had before; a database already so sends nothing here (it compares the
  // bodies the loop above fetched). A rule set by hand in the dashboard is put back either way.
  let ruled = 0;
  for (const name of COLLECTIONS) {
    let have = seen.get(name);
    if (!Array.isArray(have?.fields)) have = await call('GET', `/api/collections/${name}`);
    const want = direct ? rulesFor(name, direct) : NO_RULES;
    const toggled = HIDDEN_WHEN_DIRECT[name] || [];
    const hideNow = n => !!direct && toggled.includes(n);
    const fieldsOff = toggled.some(n => { const f = have.fields.find(x => x.name === n); return f && !!f.hidden !== hideNow(n); });
    const rulesOff = RULE_KEYS.some(k => (have[k] ?? null) !== want[k]);
    if (!rulesOff && !fieldsOff) continue;
    // Exactly the five rules (users: authRule and manageRule are never sent), and for `users` the
    // full field list with only those flags changed.
    const body = { ...want, ...(fieldsOff ? { fields: have.fields.map(f => (toggled.includes(f.name) ? { ...f, hidden: hideNow(f.name) } : f)) } : {}) };
    try { await call('PATCH', `/api/collections/${name}`, { body }); }
    catch (e) {
      // Unreachable or busy: as is (a restart tries again). A 400 is PocketBase refusing a rule
      // (validation_invalid_rule: a column renamed in a later release); anything else is named as
      // what it is, not as a refusal.
      if (e.transient || !(e instanceof PbError)) throw e;
      if (e.status === 400) throw new Error(`pocketbase: PocketBase refused the API rules of ${name} (${e.message})`);
      throw new Error(`pocketbase: the API rules of ${name} could not be set (${e.message})`);
    }
    ruled++;
  }
  if (ruled) log.log?.(direct ? `pocketbase: direct access is on: API rules set on ${ruled} collections` : `pocketbase: direct access is off: API rules cleared on ${ruled} collections`);
  // Nightly backups of the whole database, kept for a week, unless set otherwise in the dashboard.
  try {
    const s = await call('GET', '/api/settings');
    const patch = {};
    if (backupCron && !s?.backups?.cron) patch.backups = { ...s.backups, cron: backupCron, cronMaxKeep: 7 };
    if (s?.meta?.appName === 'Acme') patch.meta = { ...s.meta, appName: 'Klora' };
    if (Object.keys(patch).length) await call('PATCH', '/api/settings', { body: patch });
  } catch (e) { log.warn?.('pocketbase: could not set up backups: ' + e.message); }

  /* --- the in-memory copy --- */
  const ids = new Map();      // coll \0 rowKey -> PocketBase record id
  const sigs = new Map();     // coll \0 rowKey -> JSON of the row as PocketBase last had it
  const docs = new Map();     // document key -> { text, ver }
  const dbRows = Object.fromEntries(DB_PARTS.map(([f]) => [f, new Map()]));   // field -> rowKey -> item JSON
  let dbExtra = {};           // anything else db.json holds
  let dbText = null;          // the assembled db.json, until the next write
  let dbVer = 0;
  const auditRows = new Map(); // id -> line
  let auditVer = 0;
  const blobs = new Map();    // key -> { id, filename, size, mime, pending?: Buffer }
  let ver = 0;
  const rk = (coll, key) => coll + '\0' + key;
  const docRows = new Map();  // split document key -> Set of coll \0 rowKey: its list rows (not its meta row)
  const posOf = new Map();    // coll \0 rowKey -> the row's pos, for the split documents' rows
  // coll \0 rowKey -> the item's JSON text as last written or loaded: workout state rows (hasRaw)
  // only, and not a row changed outside the API. What writeShaped's fast path compares.
  const rawAt = new Map();
  // user id -> the session version (`sv`) last loaded or queued for that account: an `sv` change
  // rotates the account's PocketBase tokenKey while direct access is on (upsertRow).
  const svAt = new Map();

  const listAll = coll => rowsOf(coll, coll === 'files' ? 'key' : 'pos,key');
  // A typed row's sig at load. Its payload is encoded again with the users known now, so a relation
  // stored blank (the account was not there yet) would look filled and an unchanged rewrite would
  // never send it: when a relation column differs from what PocketBase holds, no sig is kept, so
  // the next write of the row sends it and fills the column.
  const RELATION_COLS = Object.fromEntries([...Object.entries(RECORD_COLLECTIONS), ...Object.entries(STATE_COLLECTIONS)].map(([c, d]) => [c, d.cols.filter(x => x.kind === 'relation').map(x => x.col)]));
  function loadSig(coll, r, payload) {
    const k = rk(coll, r.key);
    if (RELATION_COLS[coll].some(col => (payload[col] ?? '') !== (r[col] ?? ''))) sigs.delete(k);
    else sigs.set(k, sigOf(payload));
  }
  for (const [field, coll] of DB_PARTS) {
    for (const r of await listAll(coll)) {
      ids.set(rk(coll, r.key), r.id);
      if (coll === 'users') {
        const u = userOf(r);
        svAt.set(r.key, Number(u.sv) || 0);
        sigs.set(rk(coll, r.key), sigOf(payloadOf(coll, r.key, u, r.pos)));
        dbRows[field].set(r.key, JSON.stringify(u));
        continue;
      }
      // Typed: the record from its columns (the users are in by now, so relations re-encode alike).
      const item = decodeItem(coll, r);
      loadSig(coll, r, payloadOf(coll, r.key, item, r.pos));
      dbRows[field].set(r.key, JSON.stringify(item));
    }
  }
  // The split documents (spec section 3): their rows, grouped by document. An instance document
  // is the whole of its collections; a coaching record is the rows whose key starts with `<uid>/`
  // (never the `user` column: it is blank once the account is gone) and its `training` row, which
  // is its meta. An instance document's meta is the `documents` row `meta:<docKey>`.
  const split = new Map();    // docKey -> { shape, owner, meta, rows: [{ coll, key, item }], rks: Set }
  const groupOf = docKey => {
    if (!split.has(docKey)) split.set(docKey, { ...shapeOf(docKey), meta: undefined, rows: [], rks: new Set() });
    return split.get(docKey);
  };
  // A workout state row is read with decodeExact: a row changed outside the API (its `raw` no
  // longer agrees with its columns) is read from its columns, logged, and keeps no sig, so the
  // API's next write of that document rewrites it, `raw` included.
  let outside = 0;
  for (const [coll, instanceDoc] of SPLIT_DOC_OF) {
    for (const r of await listAll(coll)) {
      const k = rk(coll, r.key);
      ids.set(k, r.id);
      const at = instanceDoc ? { docKey: instanceDoc, owner: null, meta: false } : userDocOf(coll, r.key);
      const exact = hasRaw(coll) ? decodeExact(coll, r) : { item: decodeItem(coll, r), outside: false };
      const item = exact.item;
      const owner = at?.owner;
      loadSig(coll, r, payloadOf(coll, r.key, item, r.pos, undefined, owner ? { owner } : undefined));
      if (!at || !shapeOf(at.docKey)) { log.warn?.(`pocketbase: ${coll} row ${r.key} belongs to no ${hasRaw(coll) ? 'workout state' : 'coaching record'} (its key must be <uid>/<id>), left out`); continue; }
      if (exact.outside) {
        sigs.delete(k);
        if (++outside <= 20) log.warn?.(`pocketbase: ${coll}/${r.key} was changed outside the API; its columns are used`);
      } else if (hasRaw(coll) && !(owner && RELATION_COLS[coll].some(c => !r[c]))) rawAt.set(k, JSON.stringify(item));
      const g = groupOf(at.docKey);
      if (at.meta) { g.meta = item; continue; }
      g.rows.push({ coll, key: r.key, item });
      g.rks.add(k);
      posOf.set(k, r.pos);
    }
  }
  if (outside > 20) log.warn?.(`pocketbase: ${outside} rows in all were changed outside the API (the first 20 are named above); their columns are used`);
  for (const coll of [...DOCS.map(d => d[0]), 'documents']) {
    for (const r of await listAll(coll)) {
      ids.set(rk(coll, r.key), r.id);
      sigs.set(rk(coll, r.key), sigOf(payloadOf(coll, r.key, r.data, 0, rawOf(r))));
      if (coll === 'documents' && r.key === 'db.extra') { dbExtra = JSON.parse(rawOf(r)) || {}; continue; }
      if (coll === 'documents' && r.key.startsWith('meta:') && shapeOf(r.key.slice(5))) { groupOf(r.key.slice(5)).meta = JSON.parse(rawOf(r)); continue; }
      // (A split document's blob row from before the split is read as it is, unless rows of it exist.)
      docs.set(docKeyOf(coll, r.key), { text: rawOf(r), ver: ++ver });
    }
  }
  // A document with rows but no meta (stopped between its writes) joins with an empty one.
  for (const [docKey, g] of split) {
    docs.set(docKey, { text: JSON.stringify(joinDoc(g.shape, g.meta === undefined ? {} : g.meta, g.rows, g.owner)), ver: ++ver });
    docRows.set(docKey, g.rks);
  }
  for (const r of await listAll('audit_log')) {
    ids.set(rk('audit_log', r.key), r.id);
    sigs.set(rk('audit_log', r.key), sigOf(payloadOf('audit_log', r.key, r.data, r.pos, rawOf(r))));
    auditRows.set(r.key, rawOf(r));
  }
  for (const r of await listAll('files')) {
    ids.set(rk('files', r.key), r.id);
    blobs.set(r.key, { id: r.id, filename: r.file, size: r.size, mime: r.mime });
  }

  /* --- the write queue --- */
  const queue = new Map();    // coll \0 rowKey -> op; a newer write of the same row replaces the older
  let running = false;
  let failing = null;         // the error while PocketBase is not taking writes
  let rejected = 0;           // writes PocketBase refused outright (logged)
  let waiters = [];
  let inflight = null;        // the row being sent right now

  function enqueue(coll, rowKey, op) {
    const k = rk(coll, rowKey);
    // A row pointing at a user goes to the back each time it is queued, while a user row keeps the
    // place of its first write: the row then always reaches PocketBase after its account.
    // A tokenKey rotation still waiting is kept by the write that replaces it (same row, newer data).
    const rotate = !!(op.rotate || queue.get(k)?.rotate);
    if (REFS_USERS.has(coll)) queue.delete(k);
    queue.set(k, { coll, rowKey, ...op, ...(rotate && !op.del ? { rotate } : {}) });
    if (!running) pump();
  }
  function upsertRow(coll, rowKey, data, pos = 0, raw, ctx) {
    const payload = payloadOf(coll, rowKey, data, pos, raw, ctx);
    const sig = sigOf(payload);
    if (sigs.get(rk(coll, rowKey)) === sig && !queue.has(rk(coll, rowKey))) return;
    // Spec section 4: `sv` is the API's "sign out everywhere" (bumped also by a new password and an
    // admin reset). While direct access is on, an `sv` change of a known account rotates its
    // PocketBase tokenKey in this same queued write, which ends every PocketBase token handed out
    // for it, in order with the change and surviving an outage. The key is random and never read
    // back (PocketBase hides it), so it is not part of the payload or its sig: an unchanged row
    // still sends nothing. Off, no tokenKey is ever sent. The key is 25 random bytes as hex (50
    // characters): PocketBase's tokenKey field holds 30 to 60 and refuses the whole row otherwise.
    let rotate = false;
    if (coll === 'users') {
      const sv = Number(data?.sv) || 0;
      rotate = !!direct && svAt.has(rowKey) && svAt.get(rowKey) !== sv;
      svAt.set(rowKey, sv);
    }
    // The record and its context: a relation PocketBase refuses is encoded again without it (apply).
    enqueue(coll, rowKey, { payload, sig, item: data, pos, ctx, ...(rotate ? { rotate } : {}) });
  }
  function deleteRow(coll, rowKey) {
    // Never in PocketBase and not on its way: dropping the queued write is enough. A create that
    // is being sent right now will land, so it needs the delete after it.
    rawAt.delete(rk(coll, rowKey));
    if (!ids.has(rk(coll, rowKey)) && !sigs.has(rk(coll, rowKey)) && inflight !== rk(coll, rowKey)) { queue.delete(rk(coll, rowKey)); return; }
    enqueue(coll, rowKey, { del: true });
  }

  async function findId(coll, rowKey) {
    const j = await call('GET', `/api/collections/${coll}/records?perPage=1&skipTotal=1&fields=id&filter=${encodeURIComponent('key=' + quote(rowKey))}`);
    return j.items?.[0]?.id || null;
  }
  async function apply(op) {
    const { coll, rowKey } = op;
    const k = rk(coll, rowKey);
    let id = ids.get(k);
    if (op.del) {
      id = id || await findId(coll, rowKey);
      if (id) await call('DELETE', `/api/collections/${coll}/records/${id}`, { nullOn404: true });
      ids.delete(k); sigs.delete(k);
      return;
    }
    if (coll === 'users') await sendUser(rowKey, op.payload, p => write(op, op.rotate ? { ...p, tokenKey: crypto.randomBytes(25).toString('hex') } : p));
    else if (typed(coll)) { sigs.set(k, await writeTyped(op)); return; }
    else await write(op, op.payload);
    if (!op.blob) sigs.set(k, op.sig);
  }
  // Spec section 2, "unknown users": a relation to an account PocketBase does not have (its own row
  // did not land) is refused with validation_missing_rel_records. The row is encoded again with that
  // id treated as unknown (it goes to `extra`) and sent again, so nothing is dropped. The sig is the
  // one actually sent: a later write, once the account is there, fills the column.
  const relLogged = new Set();
  async function writeTyped(op) {
    let payload = op.payload, sig = op.sig;
    const unknown = new Set(op.ctx?.unknown || []);
    for (;;) {
      try {
        await write(op, payload);
        // Sent without its user link: the item's text alone must not let a later push skip the
        // row, or the link stays blank until a restart (review B, M-4). The next push encodes it
        // again, and sends it once the account is known.
        if (hasRaw(op.coll) && op.ctx?.owner && RELATION_COLS[op.coll].some(c => !payload[c])) rawAt.delete(rk(op.coll, op.rowKey));
        return sig;
      }
      catch (e) {
        const col = e instanceof PbError && e.status === 400 && e.data
          ? Object.keys(e.data).find(c => e.data[c]?.code === 'validation_missing_rel_records' && typeof payload[c] === 'string' && payload[c] && !unknown.has(payload[c]))
          : null;
        if (!col) throw e;
        const id = payload[col];
        unknown.add(id);
        if (!relLogged.has(op.coll + '\0' + id)) {
          relLogged.add(op.coll + '\0' + id);
          log.error?.(`pocketbase: ${op.coll}/${op.rowKey} points at user ${id}, who is not in PocketBase: saved without the link (the id is kept in extra)`);
        }
        payload = payloadOf(op.coll, op.rowKey, op.item, op.pos, undefined, { ...(op.ctx || {}), unknown });
        sig = sigOf(payload);
      }
    }
  }
  async function write(op, payload) {
    const { coll, rowKey } = op;
    const k = rk(coll, rowKey);
    const id = ids.get(k);
    const send = async (method, p) => {
      if (!op.blob) return call(method, p, { body: payload });
      const form = new FormData();
      form.append('key', rowKey);
      form.append('mime', op.mime || '');
      form.append('size', String(op.blob.length));
      form.append('file', new Blob([op.blob], { type: op.mime || 'application/octet-stream' }), op.filename);
      return call(method, p, { form });
    };
    let rec = null;
    if (id) rec = await send('PATCH', `/api/collections/${coll}/records/${id}`).catch(e => { if (e.status === 404) return null; throw e; });
    if (!rec) {
      // A user record is created under the user's id, with a random password nobody knows
      // (PocketBase requires one; the real one is set later through userPasswordSet).
      // (A new record has a fresh tokenKey of its own: a rotation is not sent with it.)
      const body = coll === 'users' ? (() => { const { tokenKey, ...p } = payload; const pw = crypto.randomBytes(48).toString('base64url'); return { ...p, id: rowKey, password: pw, passwordConfirm: pw }; })() : null;
      try { rec = body ? await call('POST', `/api/collections/${coll}/records`, { body }) : await send('POST', `/api/collections/${coll}/records`); }
      catch (e) {
        // Already there under another id (written by an earlier run that stopped mid-way).
        if (e.status !== 400) throw e;
        const found = await findId(coll, rowKey);
        if (!found) throw e;
        rec = await send('PATCH', `/api/collections/${coll}/records/${found}`);
      }
    }
    ids.set(k, rec.id);
    if (op.blob) {
      const b = blobs.get(rowKey);
      if (b && b.pending === op.blob) { b.id = rec.id; b.filename = rec.file; delete b.pending; }
    }
  }
  async function pump() {
    running = true;
    let backoff = 0;
    while (queue.size) {
      const [k, op] = queue.entries().next().value;
      inflight = k;
      try {
        await apply(op);
        if (queue.get(k) === op) queue.delete(k);
        inflight = null;
        if (failing) log.log?.('pocketbase: writes are getting through again');
        failing = null; backoff = 0;
      } catch (e) {
        inflight = null;
        if (e instanceof PbError && !e.transient) {
          rejected++;
          if (op.coll === 'users') log.error?.(`pocketbase: USER ${op.rowKey} WAS NOT SAVED: PocketBase refused the row, and the account will be missing after a restart: ${e.message}`);
          else log.error?.(`pocketbase: write of ${op.coll}/${op.rowKey} refused, dropped: ${e.message}`);
          // Not what PocketBase holds: the next write of that row must not be skipped (upsertExact).
          rawAt.delete(k);
          if (queue.get(k) === op) queue.delete(k);
          continue;
        }
        if (!failing) log.error?.('pocketbase: write failed, retrying: ' + e.message);
        failing = e.message;
        backoff = Math.min(Math.max(backoff * 2, 250), 10000);
        await sleep(backoff);
      }
    }
    running = false;
    const w = waiters; waiters = [];
    for (const r of w) r();
  }

  /* --- documents --- */
  // A split document (spec section 3): its lists become rows, each with a pos that changes only
  // when the row moves (records.js positions), the rows no longer there are deleted, and the meta
  // row is always written: it is how "the document exists" survives a restart.
  // One row of a split document. A workout state row (hasRaw) whose item text and pos are what was
  // last written or loaded, with a sig on record and nothing queued, is skipped before it is
  // encoded: a push that logs one workout on a 2,000-workout profile encodes a handful of rows.
  function upsertExact(coll, rowKey, item, pos, ctx) {
    const k = rk(coll, rowKey);
    if (!hasRaw(coll)) { if (coll !== 'training') posOf.set(k, pos); return upsertRow(coll, rowKey, item, pos, undefined, ctx); }
    const text = JSON.stringify(item);
    if (rawAt.get(k) === text && (posOf.get(k) ?? 0) === pos && sigs.has(k) && !queue.has(k)) return;
    if (coll !== 'workout_state') posOf.set(k, pos);
    rawAt.set(k, text);
    upsertRow(coll, rowKey, item, pos, text, ctx);
  }
  function writeShaped(docKey, text, { shape, owner }) {
    const { meta, rows } = splitDoc(shape, JSON.parse(text), owner);
    const ctx = owner ? { owner } : undefined;
    const prev = docRows.get(docKey) || new Set();
    const next = new Set();
    const byColl = new Map();
    for (const r of rows) { if (!byColl.has(r.coll)) byColl.set(r.coll, []); byColl.get(r.coll).push(r); }
    for (const [coll, list] of byColl) {
      // A workout state's settings rows are not a list: their order is the meta row's `~keys`.
      const listed = shape !== 'state' || STATE_LISTS.has(coll);
      const prevPos = new Map();
      if (listed) for (const k of prev) if (k.startsWith(coll + '\0') && posOf.has(k)) prevPos.set(k.slice(coll.length + 1), posOf.get(k));
      const pos = listed ? positions(prevPos, list.map(r => r.key)) : null;
      for (const r of list) {
        const k = rk(coll, r.key);
        const p = listed ? pos.get(r.key) : 0;
        next.add(k);
        upsertExact(coll, r.key, r.item, p, ctx);
      }
    }
    for (const k of prev) if (!next.has(k)) { const i = k.indexOf('\0'); posOf.delete(k); deleteRow(k.slice(0, i), k.slice(i + 1)); }
    // The meta row last: every row of the document points at its user, so the queue sends them in
    // the order queued, and a restart never sees a revision whose rows have not landed.
    if (shape === 'training' || shape === 'state') upsertExact(metaCollOf(shape), metaKeyOf(shape, docKey, owner), meta, 0, ctx);
    else {
      upsertRow('documents', metaKeyOf(shape, docKey), meta);
      // Its blob row from before the split, if one is still there: this write replaces it.
      if (ids.has(rk('documents', docKey))) deleteRow('documents', docKey);
    }
    docRows.set(docKey, next);
    docs.set(docKey, { text, ver: ++ver });
  }
  function removeShaped(docKey, { shape, owner }) {
    for (const k of docRows.get(docKey) || []) { const i = k.indexOf('\0'); posOf.delete(k); deleteRow(k.slice(0, i), k.slice(i + 1)); }
    docRows.delete(docKey);
    if (shape === 'training' || shape === 'state') deleteRow(metaCollOf(shape), metaKeyOf(shape, docKey, owner));
    else { deleteRow('documents', metaKeyOf(shape, docKey)); deleteRow('documents', docKey); }
  }
  function writeDb(text) {
    const db = JSON.parse(text);
    if (!db || typeof db !== 'object' || Array.isArray(db)) throw new Error('db.json must be an object');
    const extra = {};
    for (const [k, v] of Object.entries(db)) if (!DB_PARTS.some(p => p[0] === k)) extra[k] = v;
    for (const [field, coll, keyField] of DB_PARTS) {
      const next = new Map();
      const list = Array.isArray(db[field]) ? db[field] : [];
      list.forEach(item => {
        if (!item || typeof item !== 'object') return;
        let key = String(item[keyField] ?? '') || 'h-' + crypto.createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0, 32);
        // The key column holds 4000 characters: a longer one (a push endpoint) is named by its hash.
        if (key.length > 4000) key = 'h-' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
        next.set(key, JSON.stringify(item));
      });
      let pos = 0;
      for (const [key, json] of next) upsertRow(coll, key, JSON.parse(json), pos++, json);
      for (const key of dbRows[field].keys()) if (!next.has(key)) deleteRow(coll, key);
      dbRows[field] = next;
    }
    if (JSON.stringify(extra) !== JSON.stringify(dbExtra)) { dbExtra = extra; upsertRow('documents', 'db.extra', extra); }
    dbText = text; dbVer = ++ver;
  }
  function readDb() {
    if (dbText != null) return dbText;
    const empty = DB_PARTS.every(([f]) => dbRows[f].size === 0) && !Object.keys(dbExtra).length;
    if (empty) return null;
    const out = { ...dbExtra };
    for (const [field] of DB_PARTS) out[field] = [...dbRows[field].values()].map(j => JSON.parse(j));
    dbText = JSON.stringify(out); dbVer = dbVer || ++ver;
    return dbText;
  }
  const auditText = () => (auditRows.size ? [...auditRows.values()].join('\n') + '\n' : null);
  function writeAudit(text) {
    const next = new Map();
    for (const line of String(text).split('\n')) {
      if (!line) continue;
      try { const r = JSON.parse(line); if (r && r.id != null) next.set(String(r.id), JSON.stringify(r)); } catch { /* torn line */ }
    }
    for (const [id, line] of next) if (auditRows.get(id) !== line) upsertRow('audit_log', id, JSON.parse(line), +id || 0, line);
    for (const id of auditRows.keys()) if (!next.has(id)) deleteRow('audit_log', id);
    auditRows.clear(); for (const [id, l] of next) auditRows.set(id, l);
    auditVer = ++ver;
  }

  const uncheckable = new Set();   // users whose empty e-mail column was already logged (userPasswordCheck)
  const store = {
    kind: 'pocketbase',
    // Direct access on (PB_DIRECT_URL): where the apps reach PocketBase. Absent when off.
    ...(direct ? {
      direct: { url: direct.url },
      /**
       * A PocketBase token for user `uid`'s own record (spec section 3): a superuser impersonate,
       * one hour, not refreshable, read-only by the API rules. → { token, expires (epoch ms) }.
       * A row still queued (a fresh sign-up) is waited for first. Throws a transient PbError while
       * PocketBase is unreachable, failing or rate-limiting, and when it has no record for `uid`.
       */
      async directToken(uid) {
        // Waits for this account's row only, and not while PocketBase is refusing writes: an app
        // asking during an outage gets busy at once instead of a request held open until it ends.
        const k = rk('users', uid), giveUp = Date.now() + 10000;
        while (queue.has(k) || inflight === k) {
          if (failing || Date.now() > giveUp) throw new PbError(503, 'pocketbase: the users record of ' + uid + ' is not written yet', true);
          await sleep(50);
        }
        const j = await call('POST', '/api/collections/users/impersonate/' + encodeURIComponent(uid), { body: { duration: DIRECT_TTL_S }, nullOn404: true });
        if (!j?.token) throw new PbError(404, 'pocketbase: no users record for ' + uid + ' yet', true);
        return { token: j.token, expires: Date.now() + DIRECT_TTL_S * 1000 };
      }
    } : {}),
    read(key) {
      checkKey(key);
      if (key === 'db.json') return readDb();
      if (key === 'audit.log') return auditText();
      return docs.get(key)?.text ?? null;
    },
    write(key, text) {
      checkKey(key);
      if (key === 'db.json') return writeDb(String(text));
      if (key === 'audit.log') return writeAudit(text);
      const shaped = shapeOf(key);
      if (shaped) return writeShaped(key, String(text), shaped);
      const data = JSON.parse(String(text));     // documents are JSON; anything else is a bug
      const [coll, rowKey] = docTarget(key);
      docs.set(key, { text: String(text), ver: ++ver });
      upsertRow(coll, rowKey, data, 0, String(text));
    },
    append(key, line) {
      if (key !== 'audit.log') { const cur = store.read(key); return store.write(key, (cur || '') + line + '\n'); }
      let r; try { r = JSON.parse(line); } catch { return; }
      if (!r || r.id == null) return;
      auditRows.set(String(r.id), JSON.stringify(r));
      auditVer = ++ver;
      upsertRow('audit_log', String(r.id), r, +r.id || 0);
    },
    remove(key) {
      checkKey(key);
      if (key === 'db.json') return writeDb('{}');
      if (key === 'audit.log') return writeAudit('');
      if (!docs.has(key)) return;
      docs.delete(key); ver++;
      const shaped = shapeOf(key);
      if (shaped) return removeShaped(key, shaped);
      const [coll, rowKey] = docTarget(key);
      deleteRow(coll, rowKey);
    },
    removePrefix(prefix) {
      prefix = prefix.replace(/\/?$/, '/');     // a folder, as for the files: 'photos/u1' is not 'photos/u10/'
      for (const k of [...docs.keys()]) if (k.startsWith(prefix)) store.remove(k);
      for (const k of [...blobs.keys()]) if (k.startsWith(prefix)) store.removeBlob(k);
    },
    version(key) {
      if (key === 'db.json') return readDb() == null ? null : String(dbVer);
      if (key === 'audit.log') return auditRows.size ? String(auditVer) : null;
      const d = docs.get(key);
      return d ? String(d.ver) : null;
    },
    keys(prefix = '') {
      const out = [...docs.keys()].filter(k => k.startsWith(prefix));
      if ('db.json'.startsWith(prefix) && readDb() != null) out.push('db.json');
      if ('audit.log'.startsWith(prefix) && auditRows.size) out.push('audit.log');
      return out;
    },
    folders(prefix) {
      const out = new Set();
      for (const k of [...docs.keys(), ...blobs.keys()]) if (k.startsWith(prefix)) { const rest = k.slice(prefix.length); if (rest.includes('/')) out.add(rest.split('/')[0]); }
      return [...out];
    },
    blobKeys(prefix = '') { return [...blobs.keys()].filter(k => k.startsWith(prefix)); },
    /** The size of a stored blob without fetching it, or null. */
    blobSize(key) { return blobs.get(key)?.size ?? null; },
    putBlob(key, buf, mime) {
      checkKey(key);
      const b = Buffer.from(buf);
      const prev = blobs.get(key);
      blobs.set(key, { ...(prev || {}), size: b.length, mime, pending: b });
      enqueue('files', key, { blob: b, mime, filename: key.split('/').pop() });
    },
    async blob(key) {
      const b = blobs.get(key);
      if (!b) return null;
      if (b.pending) { const buf = b.pending; return { size: buf.length, mime: b.mime, stream: () => Readable.from([buf]) }; }
      const { token: fileToken } = await call('POST', '/api/files/token');
      const res = await raw('GET', `/api/files/files/${b.id}/${encodeURIComponent(b.filename)}?token=${encodeURIComponent(fileToken)}`);
      if (!res.ok || !res.body) { await res.body?.cancel?.(); return null; }
      const body = res.body;
      return { size: b.size, mime: b.mime, stream: () => Readable.fromWeb(body) };
    },
    removeBlob(key) {
      if (!blobs.has(key)) return;
      blobs.delete(key);
      deleteRow('files', key);
    },
    /** Resolves when every write so far is in PocketBase. */
    idle() {
      if (!running && !queue.size) return Promise.resolve();
      return new Promise(r => waiters.push(r));
    },
    health() {
      if (failing) return { ok: false, error: failing, pending: queue.size };
      return { ok: true, pending: queue.size, rejected };
    },
    /**
     * Whether `pw` is the password PocketBase holds for user `id` (signed in by `email`). A wrong
     * password, or one that signs in someone else, is false. Throws a transient PbError while
     * PocketBase is unreachable, failing (5xx) or rate-limiting (429).
     */
    async userPasswordCheck(id, email, pw) {
      // An e-mail change not yet written: PocketBase would be asked by the old address.
      if (queue.has(rk('users', id)) || inflight === rk('users', id)) await store.idle();
      const p = '/api/collections/users/auth-with-password';
      const attempt = async identity => {
        const opts = { body: { identity, password: pw }, guest: authAsGuest };
        let res = await raw('POST', p, opts);
        // As in call(): an expired superuser token makes PocketBase treat us as a guest (403).
        if (!authAsGuest && (res.status === 401 || res.status === 403)) { await res.body?.cancel?.(); await auth(); res = await raw('POST', p, opts); }
        if (res.status === 400) { await res.body?.cancel?.(); return null; }
        if (!res.ok) { await res.body?.cancel?.(); throw new PbError(res.status, 'PocketBase password check: ' + res.status, res.status >= 500 || res.status === 429); }
        const j = await res.json().catch(() => ({}));
        return j?.record?.id === id;
      };
      const ok = await attempt(email);
      if (ok !== null) return ok;
      // Not found by that address: the e-mail column may not hold it (PocketBase refused an address
      // the account changed to, see sendUser). Then the record is asked by what its column holds
      // (the placeholder included). An empty column cannot be signed in by at all: a wrong
      // password, logged, until the address is fixed or the password reset (which goes back to a
      // scrypt hash, see userPasswordSet).
      const rec = await call('GET', `/api/collections/users/records/${encodeURIComponent(id)}?fields=id,email`, { nullOn404: true });
      if (!rec || rec.email === email) return false;
      if (rec.email) return (await attempt(rec.email)) === true;
      if (!uncheckable.has(id)) {
        uncheckable.add(id);
        log.error?.(`pocketbase: user ${id}'s password is in PocketBase, but its e-mail column is empty (PocketBase refused the address): the password cannot be checked. Fix the address, or reset the password.`);
      }
      return false;
    },
    /**
     * Sets user `id`'s password in PocketBase, once every queued write (the user's row) has landed.
     * With `email`, only when the record's e-mail column holds that address (case aside): the
     * password is checked by it later, and a column PocketBase left empty would lock the account
     * out. Throws on failure; the caller keeps the scrypt hash.
     */
    async userPasswordSet(id, pw, email) {
      await store.idle();
      const at = `/api/collections/users/records/${encodeURIComponent(id)}`;
      if (email) {
        const rec = await call('GET', at + '?fields=id,email');
        if (String(rec?.email || '').toLowerCase() !== String(email).toLowerCase()) {
          throw new Error(`the e-mail column of user ${id} does not hold the account's address (${rec?.email ? 'another one' : 'empty'}; PocketBase refused it): the password stays a scrypt hash until the address is fixed`);
        }
      }
      uncheckable.delete(id);
      await call('PATCH', at, { body: { password: pw, passwordConfirm: pw } });
    },
    close() { /* nothing held open */ }
  };
  return store;
}

/* ---------------------------------------------------------------- moving the files in */

// Everything the JSON storage keeps under DATA_DIR moves: the records, the session secret and the
// push keys, the coach's settings and job records, progress photos and custom exercise media.
// The keys and the coach's files are documents under their own keys ('_keys/…', 'coach…'); the
// coach's provider sign-ins under /coach-auth stay files, because the provider programs the
// coach runs read them from disk.
const MOVED_DOC = /^(db\.json|audit\.log|state-[A-Za-z0-9_-]+\.json|training-[A-Za-z0-9_-]+\.json|programs\.json|videos\.json|bookings\.json|forms\.json|coach\.json|coach-auth-[A-Za-z0-9_-]+\.json)$/;
const MIGRATED = '_klora/migrated.json';
export const SECRET_KEY = '_keys/secret.json';
export const VAPID_KEY = '_keys/vapid.json';
const MEDIA_FILE = /^[0-9a-f]{64}\.(jpg|png|webp|gif|mp4|mov|webm)$/;
const MIME_OF = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };
export const mimeOfName = name => MIME_OF[String(name).split('.').pop()] || 'application/octet-stream';

/**
 * What the files hold that the database should: [docs, blobs]. A doc is { key, text: () => the
 * text to store under that key }, a blob { key, path }. `key` is where it lands in PocketBase.
 */
export function movableKeys(files) {
  const dir = files.dir;
  const docs = files.keys('').filter(k => MOVED_DOC.test(k)).map(k => ({ key: k, text: () => files.read(k) }));
  const blobs = [];
  const plain = (key, file, wrap) => {
    const f = path.join(dir, ...file.split('/'));
    if (fs.existsSync(f)) docs.push({ key, text: () => wrap(fs.readFileSync(f, 'utf8')) });
  };
  plain(SECRET_KEY, 'secret', t => { const v = t.trim(); if (!v) throw new Error('empty'); return JSON.stringify({ value: v }); });
  plain(VAPID_KEY, 'vapid.json', t => JSON.stringify({ value: JSON.parse(t) }));
  for (const k of files.keys('coach/')) if (/^coach\/[A-Za-z0-9_-]+\.json$/.test(k)) docs.push({ key: k, text: () => files.read(k) });
  for (const uid of files.folders('photos/')) {
    for (const k of files.keys(`photos/${uid}/`)) {
      if (k.endsWith('/index.json')) docs.push({ key: k, text: () => files.read(k) });
      else if (/\.(jpg|png|webp)$/.test(k)) blobs.push({ key: k, path: path.join(dir, ...k.split('/')) });
    }
  }
  for (const uid of files.folders('uploads/')) {
    if (!/^[A-Za-z0-9_-]+$/.test(uid)) continue;
    const udir = path.join(dir, 'uploads', uid);
    let names = [];
    try { names = fs.readdirSync(udir); } catch { continue; }
    for (const n of names) {
      if (MEDIA_FILE.test(n) && fs.statSync(path.join(udir, n)).size) blobs.push({ key: `uploads/${uid}/${n}`, path: path.join(udir, n) });
    }
    plain(`uploads/${uid}/gc.json`, `uploads/${uid}/.gc.json`, t => JSON.stringify(JSON.parse(t)));
  }
  return [docs, blobs];
}

/**
 * Copies `files` into `pb` once: on the first start against an empty PocketBase. Afterwards
 * `MIGRATED` says so and the files are never read again (they stay, untouched, as a snapshot).
 * `reopen` makes a fresh storage on the same database: the copy is checked against what
 * PocketBase actually holds, not against this process's memory. Throws if anything differs,
 * so the server does not start on a half-moved database.
 */
export async function migrateFiles(files, pb, { reopen, log = console } = {}) {
  if (pb.read(MIGRATED)) return null;
  const [docs, blobs] = movableKeys(files);
  const docsIn = new Map();
  for (const { key: k, text: get } of docs) {
    let text;
    try { text = get(); JSON.parse(k === 'audit.log' ? '0' : text); }
    catch (e) {
      if (k === 'db.json' || k === SECRET_KEY) throw new Error(`${k === 'db.json' ? 'db.json' : 'secret'} cannot be read, so it cannot be moved to PocketBase: restore it from a backup first (${e.message})`);
      log.warn?.(`pocketbase: ${k} cannot be read, left out of the move: ${e.message}`); continue;
    }
    if (text == null) continue;
    pb.write(k, text);
    docsIn.set(k, text);
  }
  const blobsIn = new Map();
  for (const { key: k, path: f } of blobs) {
    let buf;
    try { buf = fs.readFileSync(f); } catch (e) { log.warn?.(`pocketbase: ${k} cannot be read, left out of the move: ${e.message}`); continue; }
    pb.putBlob(k, buf, mimeOfName(k));
    blobsIn.set(k, buf.length);
    // One at a time: a video is tens of MB, and the queue holds each until it has landed.
    if (buf.length > 4 * 1024 * 1024) await pb.idle();
  }
  await pb.idle();
  if (!pb.health().ok) throw new Error('pocketbase: the move did not finish: ' + pb.health().error);

  // Read it all back from PocketBase itself.
  const check = reopen ? await reopen() : pb;
  const canon = (k, t) => {
    if (k === 'audit.log') {
      // As writeAudit keeps it: one row per id (the last line wins), torn lines dropped.
      const byId = new Map();
      for (const l of String(t || '').split('\n')) { try { const r = JSON.parse(l); if (r && r.id != null) byId.set(String(r.id), JSON.stringify(sortKeys(r))); } catch { /* torn line */ } }
      return [...byId.values()].sort().join('\n');
    }
    const v = JSON.parse(t);
    // Read back from rows, db.json always has every list (an older file may lack one). An older
    // file's passkey lists (creds, deviceLinks) are not rows: they ride in db.extra, and the server drops them on load.
    if (k === 'db.json') for (const [f] of DB_PARTS) if (!Array.isArray(v[f])) v[f] = [];
    return JSON.stringify(sortKeys(v));
  };
  const bad = [];
  for (const [k, text] of docsIn) {
    const got = check.read(k);
    if (got == null || canon(k, got) !== canon(k, text)) bad.push(k);
  }
  for (const [k, size] of blobsIn) {
    const b = await check.blob(k);
    if (!b || b.size !== size) bad.push(k);
    else b.stream().resume();
  }
  if (bad.length) throw new Error('pocketbase: the move did not check out for ' + bad.slice(0, 10).join(', ') + (bad.length > 10 ? ` and ${bad.length - 10} more` : '') + '. Nothing was deleted; the files are still in DATA_DIR.');
  const photos = [...blobsIn.keys()].filter(k => k.startsWith('photos/')).length;
  const summary = { at: new Date().toISOString(), documents: docsIn.size, photos, media: blobsIn.size - photos };
  pb.write(MIGRATED, JSON.stringify(summary));
  await pb.idle();
  log.log?.(`pocketbase: moved ${docsIn.size} documents, ${photos} photos and ${summary.media} exercise media files from DATA_DIR. The files there are left as they were, as a snapshot.`);
  return summary;
}
// db.json written back from rows comes out with the same content but its own key order.
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  return v;
}

/** The storage STORAGE asks for, ready to use. */
export async function openStorage({ dataDir, env = process.env, log = console, fetchImpl } = {}) {
  const files = createFileStorage(dataDir);
  const kind = String(env.STORAGE || 'json').toLowerCase();
  // Optional read-only direct access from the apps (sub-project 4): the address they use to reach
  // PocketBase. Unset or empty: off, as before.
  const directUrl = String(env.PB_DIRECT_URL ?? '').trim();
  if (kind === 'json') {
    if (directUrl) log.warn?.('storage: PB_DIRECT_URL is ignored: direct access needs STORAGE=pocketbase');
    return files;
  }
  if (kind !== 'pocketbase') throw new Error(`STORAGE=${kind}: use json or pocketbase`);
  if (directUrl && !/^https?:\/\/[^/\s]/i.test(directUrl)) throw new Error('PB_DIRECT_URL must start with http:// or https:// (it is the address the apps use to reach PocketBase)');
  if (/^http:\/\//i.test(directUrl) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(directUrl)) log.warn?.('storage: PB_DIRECT_URL is plain http: tokens and data cross the network unencrypted; use https:// unless this stays on a private network');
  const direct = directUrl ? { url: directUrl.replace(/\/+$/, ''), staffIds: staffIdsOf(env.ADMIN_UIDS, log) } : null;
  const opts = {
    url: env.POCKETBASE_URL || 'http://pocketbase:8090',
    email: env.PB_ADMIN_EMAIL,
    password: env.PB_ADMIN_PASSWORD,
    waitMs: +(env.POCKETBASE_WAIT_MS || 60000) || 60000,
    backupCron: env.PB_BACKUP_CRON ?? '0 3 * * *',
    direct,
    log,
    ...(fetchImpl ? { fetchImpl } : {})
  };
  const pb = await createPocketBaseStorage(opts);
  await migrateFiles(files, pb, { reopen: () => createPocketBaseStorage({ ...opts, backupCron: '' }), log });
  return pb;
}
