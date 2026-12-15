/* An in-process stand-in for PocketBase (v0.40), just the part storage.js talks to.
 *
 * Shapes and status codes were checked against a real v0.40.6: a records call without a valid
 * superuser token answers 403 "Only superusers can perform this action." (not 401), the
 * collection, settings and file-token routes answer 401; sorting on a field the collection does
 * not have is a 400; a fresh install already has a `users` collection, of type auth; a json
 * field is handed back with its object keys sorted, recursively.
 *
 *   const pb = await startFakePocketBase();
 *   pb.url, pb.email, pb.password
 *   pb.rows('users')             -> the records, in insertion order
 *   pb.fault({ count, status, when })  -> the next `count` requests matching `when` answer `status`
 *   pb.down(true)                -> every connection is dropped (fetch throws), until down(false)
 *   pb.expireTokens()            -> every token handed out so far stops working
 *   pb.requests                  -> [{ method, path }] seen so far
 *   pb.passwordOf(coll, id)      -> the plain password last set on an auth-collection record (test only)
 *   pb.backups()                 -> the names of the backups made through POST /api/backups
 *   pb.tamper(coll, fn)          -> fn(row) changes each row of `coll` after a create or update is
 *                                   stored, as if PocketBase altered it (tamper(coll, null) stops it)
 *   pb.impersonations()          -> [{ coll, id, duration }] of every impersonate call answered 200,
 *                                   in order (duration undefined when the body had none)
 *   pb.tokenKeyOf(coll, id)      -> the stored `tokenKey` of an auth record (null when none)
 *
 * POST /api/collections/<c>/impersonate/<id> {duration?} on an auth collection, superuser only
 * (anyone else 403 "The authorized record is not allowed to perform this action."), a missing
 * record or a non-auth collection 404, answers 200 { token: 'imp_<id>_…', record } with the record
 * as a non-superuser sees it. An auth record made through the API gets a random 50-character
 * `tokenKey`; a superuser PATCH with `tokenKey` replaces it (30 to 60 characters, else 400, as the
 * binary's field), a new password renews it; no answer ever carries it. Checked
 * against v0.40.6 (docs/superpowers/specs/2026-12-14-pocketbase-direct-access-design.md, appendix).
 *
 * Auth collections (type 'auth') get the system fields, take a client `id` that fits the id
 * field's pattern/min/max, need password + passwordConfirm, hash the password (never returned),
 * hide `hidden` fields from everyone but a superuser, and answer auth-with-password.
 * Unique indexes on one column are enforced (a `WHERE col != ''` one skips empty values), and an
 * index name already used by another collection is refused (SQLite index names are global). A
 * collection renamed by PATCH {name} keeps its index names; the indexes move to the new table.
 * Non-unique `CREATE INDEX` names count as taken too.
 *
 * Field types as v0.40.6 stores them (spec 2026-12-14-pocketbase-records-design.md, appendix):
 *   text      longer than `max` (5000 when `max` is 0 or missing) is 400 validation_max_text_constraint
 *   date      `YYYY-MM-DD[ T]HH:MM:SS(.fff)Z` is stored as `YYYY-MM-DD HH:MM:SS.fffZ`; anything else,
 *             'yesterday' included, is stored as '' without an error
 *   select    '' or one of `values`, else 400 validation_invalid_value
 *   any       a lone UTF-16 surrogate in any string of a record body (a value or an object key, at
 *             any depth) is 400 "Something went wrong while processing your request." for the
 *             whole request (pocketbase-records final review, M-1)
 *   relation  (maxSelect 1) a plain id string; a non-empty id the target collection lacks is 400
 *             validation_missing_rel_records. Deleting a record deletes rows pointing at it through a
 *             `cascadeDelete` relation, empties optional non-cascading ones, and is refused (400) when a
 *             `required` non-cascading relation points at it.
 * POST /api/backups {name} (name `[a-z0-9_-]+.zip`) makes a backup, GET /api/backups lists them;
 * both need the superuser token. Options:
 *   emailOptional (default true)  an empty e-mail is accepted, as on the real binary
 *   authAsGuest   (default false) auth-with-password on a collection with a null authRule works
 *                                 without a superuser token (real: guest 403, superuser 200)
 */
import http from 'node:http';
import crypto from 'node:crypto';

const rid = () => Array.from(crypto.randomBytes(15), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
const now = () => new Date().toISOString().replace('T', ' ');

function stockUsers() {
  return {
    id: '_pb_users_auth_', name: 'users', type: 'auth', system: false,
    fields: ['id:text', 'password:password', 'tokenKey:text', 'email:email', 'emailVisibility:bool', 'verified:bool', 'name:text', 'avatar:file', 'created:autodate', 'updated:autodate']
      .map(s => { const [name, type] = s.split(':'); return { name, type }; }),
    indexes: []
  };
}

// A json field comes back with its object keys sorted, at every depth (PocketBase re-encodes it from a Go map).
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  return v;
}

/** `key='it\'s'` -> it's. The only filter storage.js sends. */
function parseFilter(f) {
  const m = /^\s*(\w+)\s*=\s*'((?:[^'\\]|\\.)*)'\s*$/.exec(f);
  if (!m) return null;
  return [m[1], m[2].replace(/\\(.)/g, '$1')];
}

/** A single-column unique index -> [column, partial (WHERE `col` != '')], else null. */
function uniqueIndex(sql) {
  const m = /^\s*CREATE\s+UNIQUE\s+INDEX\s+`?\w+`?\s+ON\s+`?\w+`?\s*\(\s*`?(\w+)`?\s*\)\s*(?:WHERE\s+`?(\w+)`?\s*!=\s*''\s*)?$/i.exec(sql);
  return m ? [m[1], m[2] === m[1]] : null;
}
const indexName = sql => (/INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?`?(\w+)`?/i.exec(sql) || [])[1] || null;

// No lone UTF-16 surrogate in any string, object keys included, at any depth.
const wellFormed = v => (typeof v === 'string' ? v.isWellFormed()
  : Array.isArray(v) ? v.every(wellFormed)
  : v && typeof v === 'object' && !Buffer.isBuffer(v.buf) ? Object.entries(v).every(([k, x]) => k.isWellFormed() && wellFormed(x)) : true);
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

export async function startFakePocketBase({ email = 'admin@example.com', password = 'pw-123456', withStockUsers = true, emailOptional = true, authAsGuest = false } = {}) {
  const colls = new Map();          // name -> { schema, rows: Map id -> record, files: Map id -> { name, buf, type } }
  const passwords = new Map();      // coll + '\0' + id -> { hash, plain }
  if (withStockUsers) colls.set('users', { schema: stockUsers(), rows: new Map(), files: new Map() });
  const tokens = new Set();
  const fileTokens = new Set();
  const faults = [];
  const requests = [];
  const backups = [];               // { key, size, modified }
  const impersonations = [];        // { coll, id, duration }
  const tampers = new Map();        // collection name -> fn(row), applied after a create or update
  let isDown = false;
  let settings = {
    meta: { appName: 'Acme', appURL: 'http://localhost:8090', senderName: 'Support', senderAddress: 'support@example.com', hideControls: false },
    backups: { cron: '', cronMaxKeep: 3, s3: { enabled: false } }
  };

  const send = (res, status, body, type = 'application/json') => {
    if (status === 204) { res.writeHead(204); return res.end(); }
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    res.writeHead(status, { 'content-type': type, 'content-length': buf.length });
    res.end(buf);
  };
  const err = (res, status, message, data = {}) => send(res, status, { data, message, status });

  function fieldValue(f, v) {
    if (v === undefined) return undefined;
    switch (f.type) {
      case 'number': { const n = typeof v === 'number' ? v : +v; return Number.isFinite(n) ? n : 0; }
      case 'bool': return v === true || v === 'true' || v === '1';
      case 'json': if (typeof v === 'string') { try { return sortKeys(JSON.parse(v)); } catch { return v; } } return sortKeys(v);
      case 'text': return v == null ? '' : String(v);
      case 'date': {
        const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(typeof v === 'string' ? v : '');
        return m ? `${m[1]} ${m[2]}.${(m[3] || '').padEnd(3, '0').slice(0, 3)}Z` : '';
      }
      case 'select': case 'relation': return v == null ? '' : String(v);
      default: return v;
    }
  }
  function blank(f) {
    return { number: 0, bool: false, json: null, text: '', file: '', date: '', select: '', relation: '' }[f.type] ?? '';
  }
  const byId = id => [...colls.values()].find(o => o.schema.id === id) || null;

  /** Fills `rec` from `input` (a plain object; files as { name, buf, type }). Returns an error or null. */
  function assign(c, rec, input, creating) {
    for (const f of c.schema.fields) {
      if (['id', 'created', 'updated'].includes(f.name) || f.type === 'autodate' || f.type === 'password') continue;
      if (f.type === 'file') {
        const file = input[f.name];
        if (file && file.buf) {
          if (f.maxSize && file.buf.length > f.maxSize) return { [f.name]: { code: 'validation_file_size_limit', message: 'Failed to upload "' + f.name + '" - the maximum allowed file size is ' + f.maxSize + ' bytes.' } };
          const dot = file.name.lastIndexOf('.');
          const stem = (dot > 0 ? file.name.slice(0, dot) : file.name).replace(/[^\w-]/g, '_');
          const stored = `${stem}_${rid().slice(0, 10)}${dot > 0 ? file.name.slice(dot) : ''}`;
          c.files.set(rec.id, { name: stored, buf: file.buf, type: file.type || 'application/octet-stream' });
          rec[f.name] = stored;
        } else if (creating) rec[f.name] = '';
        continue;
      }
      const v = fieldValue(f, input[f.name]);
      if (v !== undefined) rec[f.name] = v;
      else if (creating) rec[f.name] = blank(f);
    }
    for (const f of c.schema.fields) {
      if (f.required && (rec[f.name] === '' || rec[f.name] == null)) return { [f.name]: { code: 'validation_required', message: 'Cannot be blank.' } };
    }
    for (const f of c.schema.fields) {
      if (f.name === 'id') continue;
      const v = rec[f.name];
      if (f.type === 'text' && String(v ?? '').length > (f.max || 5000)) return { [f.name]: { code: 'validation_max_text_constraint', message: `Must be no more than ${f.max || 5000} character(s).` } };
      if (f.type === 'select' && v !== '' && v != null && !(f.values || []).includes(v)) return { [f.name]: { code: 'validation_invalid_value', message: 'Invalid value ' + v + '.' } };
      if (f.type === 'relation' && v !== '' && v != null && !byId(f.collectionId)?.rows.has(v)) return { [f.name]: { code: 'validation_missing_rel_records', message: 'Failed to find all relation records with the provided ids.' } };
    }
    for (const [col, partial] of (c.schema.indexes || []).map(uniqueIndex).filter(Boolean)) {
      if (partial && rec[col] === '') continue;
      for (const other of c.rows.values()) if (other.id !== rec.id && other[col] === rec[col]) return { [col]: { code: 'validation_not_unique', message: 'Value must be unique.' } };
    }
    return null;
  }

  async function readBody(req) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const buf = Buffer.concat(chunks);
    const ct = req.headers['content-type'] || '';
    if (/multipart\/form-data/i.test(ct)) {
      const form = await new Request('http://fake/', { method: 'POST', headers: { 'content-type': ct }, body: buf }).formData();
      const out = {};
      for (const [k, v] of form) {
        out[k] = typeof v === 'string' ? v : { name: v.name, type: v.type, buf: Buffer.from(await v.arrayBuffer()) };
      }
      return out;
    }
    if (!buf.length) return {};
    return JSON.parse(buf.toString('utf8'));
  }

  const idOk = (c, id) => {
    const f = c.schema.fields.find(x => x.name === 'id') || {};
    if (typeof id !== 'string') return false;
    if (f.pattern && !new RegExp(f.pattern).test(id)) return false;
    return id.length >= (f.min || 15) && id.length <= (f.max || 15);
  };
  function authChecks(c, rec, body, creating) {
    const pw = body.password, pc = body.passwordConfirm;
    if (creating && !pw) return { password: { code: 'validation_required', message: 'Cannot be blank.' } };
    // The binary's tokenKey field: 30 to 60 characters (v0.40.6).
    if (body.tokenKey !== undefined && (typeof body.tokenKey !== 'string' || body.tokenKey.length < 30 || body.tokenKey.length > 60)) {
      return { tokenKey: { code: 'validation_length_out_of_range', message: 'The length must be between 30 and 60.' } };
    }
    if (pw !== undefined) {
      if (String(pw).length < 8) return { password: { code: 'validation_min_text_constraint', message: 'Must be at least 8 character(s).' } };
      if (pw !== pc) return { passwordConfirm: { code: 'validation_values_mismatch', message: "Values don't match." } };
    }
    if (!rec.email && !emailOptional) return { email: { code: 'validation_required', message: 'Cannot be blank.' } };
    if (rec.email) for (const o of c.rows.values()) if (o.id !== rec.id && o.email === rec.email) return { email: { code: 'validation_not_unique', message: 'Value must be unique.' } };
    return null;
  }
  /** The first index name in `indexes` that a collection other than `self` already has. */
  const indexClash = (indexes, self) => {
    for (const sql of indexes || []) {
      const n = indexName(sql);
      for (const o of colls.values()) if (o !== self && (o.schema.indexes || []).some(i => indexName(i) === n)) return n;
    }
    return null;
  };
  /** Every row of any collection whose relation field points at record `id` of `c`: [{ o, f, row }]. */
  const referrers = (c, id) => {
    const out = [];
    for (const o of colls.values()) for (const f of o.schema.fields) {
      if (f.type !== 'relation' || f.collectionId !== c.schema.id) continue;
      for (const row of o.rows.values()) if (row[f.name] === id) out.push({ o, f, row });
    }
    return out;
  };
  /** Deletes record `id` of `c` the way v0.40.6 does: refused by a required non-cascading relation, else cascades or empties. */
  function deleteRecord(c, id) {
    const refs = referrers(c, id);
    if (refs.some(r => r.f.required && !r.f.cascadeDelete)) return 'Failed to delete record. Make sure that the record is not part of a required relation reference.';
    c.rows.delete(id); c.files.delete(id);
    for (const { o, f, row } of refs) {
      if (f.cascadeDelete) { if (o.rows.has(row.id)) { const bad = deleteRecord(o, row.id); if (bad) return bad; } }
      else if (o.rows.has(row.id)) row[f.name] = '';
    }
    return null;
  }
  const strip = (c, rec, superuser) => {
    const out = structuredClone(rec);
    for (const f of c.schema.fields) if (f.type === 'password' || f.name === 'tokenKey' || (f.hidden && !superuser)) delete out[f.name];
    return out;
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://fake');
    const p = url.pathname;
    const method = req.method;
    requests.push({ method, path: p + url.search });
    const authed = tokens.has(req.headers.authorization || '');
    let body;
    try { body = await readBody(req); } catch { return err(res, 400, 'Failed to load the submitted data due to invalid formatting.'); }

    for (let i = 0; i < faults.length; i++) {
      const f = faults[i];
      if (f.when({ method, path: p, search: url.search, body })) {
        if (--f.count <= 0) faults.splice(i, 1);
        if (f.status === 'drop') return req.socket.destroy();
        return err(res, f.status, f.message || 'Injected failure.');
      }
    }

    if (method === 'POST' && p === '/api/collections/_superusers/auth-with-password') {
      if (body.identity !== email || body.password !== password) return err(res, 400, 'Failed to authenticate.');
      const token = 'tok_' + rid();
      tokens.add(token);
      return send(res, 200, { token, record: { id: 'superuser1', email, collectionName: '_superusers' } });
    }

    let m;
    if ((m = /^\/api\/files\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(p)) && method === 'GET') {
      const c = colls.get(m[1]);
      const file = c?.files.get(m[2]);
      if (!file || file.name !== decodeURIComponent(m[3])) return err(res, 404, "The requested resource wasn't found.");
      const prot = c.schema.fields.some(f => f.type === 'file' && f.protected);
      if (prot && !fileTokens.has(url.searchParams.get('token') || '')) return err(res, 404, "The requested resource wasn't found.");
      return send(res, 200, file.buf, file.type);
    }

    if ((m = /^\/api\/collections\/([^/]+)\/auth-with-password$/.exec(p)) && method === 'POST' && m[1] !== '_superusers') {
      const c = colls.get(m[1]);
      if (!c || c.schema.type !== 'auth') return err(res, 404, 'Missing collection context.');
      if (!authAsGuest && !authed) return err(res, 403, 'Only superusers can perform this action.');
      const rec = [...c.rows.values()].find(r => r.email && r.email === String(body.identity || '').toLowerCase());
      const stored = rec && passwords.get(c.schema.name + '\0' + rec.id);
      if (!stored || stored.hash !== sha(body.password || '')) return err(res, 400, 'Failed to authenticate.');
      return send(res, 200, { token: 'utok_' + rid(), record: { ...strip(c, rec, false), collectionName: c.schema.name } });
    }

    if ((m = /^\/api\/collections\/([^/]+)\/impersonate\/([^/]+)$/.exec(p)) && method === 'POST') {
      if (!authed) return err(res, 403, 'The authorized record is not allowed to perform this action.');
      const c = colls.get(m[1]);
      if (!c || c.schema.type !== 'auth') return err(res, 404, "The requested resource wasn't found.");
      const id = decodeURIComponent(m[2]);
      const rec = c.rows.get(id);
      if (!rec) return err(res, 404, "The requested resource wasn't found.");
      impersonations.push({ coll: c.schema.name, id, duration: body.duration });
      return send(res, 200, { token: 'imp_' + id + '_' + rid(), record: strip(c, rec, false) });
    }

    if ((m = /^\/api\/collections\/([^/]+)\/records(?:\/([^/]+))?$/.exec(p))) {
      if (!authed) return err(res, 403, 'Only superusers can perform this action.');
      const c = colls.get(m[1]);
      if (!c) return err(res, 404, 'Missing collection context.');
      const id = m[2];
      if (method === 'GET' && !id) {
        const perPage = Math.min(Math.max(+url.searchParams.get('perPage') || 30, 1), 1000);
        const page = Math.max(+url.searchParams.get('page') || 1, 1);
        let items = [...c.rows.values()];
        const filter = url.searchParams.get('filter');
        if (filter) {
          const f = parseFilter(filter);
          if (!f) return err(res, 400, 'Invalid filter parameters.');
          items = items.filter(r => r[f[0]] === f[1]);
        }
        const sort = url.searchParams.get('sort');
        if (sort) {
          const keys = sort.split(',').map(s => s.trim()).filter(Boolean).map(s => (s[0] === '-' ? [s.slice(1), -1] : [s.replace(/^\+/, ''), 1]));
          const known = new Set(c.schema.fields.map(f => f.name));
          if (keys.some(([k]) => !known.has(k))) return err(res, 400, 'Something went wrong while processing your request.');
          items.sort((a, b) => {
            for (const [k, dir] of keys) { if (a[k] < b[k]) return -dir; if (a[k] > b[k]) return dir; }
            return 0;
          });
        }
        const total = items.length;
        items = items.slice((page - 1) * perPage, page * perPage).map(r => strip(c, r, true));
        const fields = url.searchParams.get('fields');
        if (fields) {
          const want = fields.split(',').map(s => s.trim());
          items = items.map(r => Object.fromEntries(want.filter(k => k in r).map(k => [k, r[k]])));
        }
        const skip = url.searchParams.get('skipTotal');
        return send(res, 200, { items, page, perPage, totalItems: skip ? -1 : total, totalPages: skip ? -1 : Math.ceil(total / perPage) });
      }
      if ((method === 'POST' || method === 'PATCH') && !wellFormed(body)) return err(res, 400, 'Something went wrong while processing your request.');
      if (method === 'POST' && !id) {
        const rec = { collectionId: 'pbc_' + c.schema.name, collectionName: c.schema.name, id: body.id !== undefined ? body.id : rid(), created: now(), updated: now() };
        if (body.id !== undefined && !idOk(c, body.id)) return err(res, 400, 'Failed to create record.', { id: { code: 'validation_invalid_format', message: 'Invalid value format.' } });
        if (c.rows.has(rec.id)) return err(res, 400, 'Failed to create record.', { id: { code: 'validation_pk_invalid', message: 'The record primary key is invalid or already exists.' } });
        const bad = assign(c, rec, body, true) || (c.schema.type === 'auth' ? authChecks(c, rec, body, true) : null);
        if (bad) { c.files.delete(rec.id); return err(res, 400, 'Failed to create record.', bad); }
        // As the binary does: every auth record has a random tokenKey (its tokens are signed with it).
        if (c.schema.type === 'auth' && !rec.tokenKey) rec.tokenKey = (rid() + rid() + rid() + rid()).slice(0, 50);
        c.rows.set(rec.id, rec);
        tampers.get(c.schema.name)?.(rec);
        if (c.schema.type === 'auth') passwords.set(c.schema.name + '\0' + rec.id, { hash: sha(body.password), plain: body.password });
        return send(res, 200, strip(c, rec, true));
      }
      const rec = id && c.rows.get(id);
      if (!rec) return err(res, 404, "The requested resource wasn't found.");
      if (method === 'GET') return send(res, 200, strip(c, rec, true));
      if (method === 'PATCH') {
        const next = { ...rec, updated: now() };
        const oldFile = c.files.get(id);
        const bad = assign(c, next, body, false) || (c.schema.type === 'auth' ? authChecks(c, next, body, false) : null);
        if (bad) { if (oldFile) c.files.set(id, oldFile); return err(res, 400, 'Failed to update record.', bad); }
        c.rows.set(id, next);
        tampers.get(c.schema.name)?.(next);
        if (c.schema.type === 'auth' && body.password !== undefined) {
          passwords.set(c.schema.name + '\0' + id, { hash: sha(body.password), plain: body.password });
          // As the binary does: a new password renews the tokenKey (unless one is given with it).
          if (body.tokenKey === undefined) next.tokenKey = (rid() + rid() + rid() + rid()).slice(0, 50);
        }
        return send(res, 200, strip(c, next, true));
      }
      if (method === 'DELETE') { const bad = deleteRecord(c, id); return bad ? err(res, 400, bad) : send(res, 204); }
      return err(res, 405, 'Method not allowed.');
    }

    if ((m = /^\/api\/collections(?:\/([^/]+))?$/.exec(p))) {
      if (!authed) return err(res, 401, 'The request requires valid record authorization token.');
      const name = m[1];
      if (method === 'GET' && name) { const c = colls.get(name); return c ? send(res, 200, c.schema) : err(res, 404, "The requested resource wasn't found."); }
      if (method === 'POST' && !name) {
        if (!body.name || colls.has(body.name)) return err(res, 400, 'An error occurred while validating the submitted data.', { name: { code: 'validation_collection_name_exists', message: 'Collection name must be unique (case insensitive).' } });
        const taken = indexClash(body.indexes, null);
        if (taken) return err(res, 400, 'An error occurred while validating the submitted data.', { indexes: { code: 'validation_existing_index_name', message: 'Index name ' + taken + ' is already used.' } });
        const sys = body.type === 'auth' ? ['password:password', 'tokenKey:text', 'email:email', 'emailVisibility:bool', 'verified:bool'] : [];
        const given = structuredClone(body.fields || []);
        const idField = given.find(f => f.name === 'id') || { name: 'id', type: 'text', primaryKey: true, system: true };
        const rest = given.filter(f => f.name !== 'id');
        for (const s of sys) { const [name, type] = s.split(':'); if (!rest.some(f => f.name === name)) rest.push({ name, type, system: true }); }
        const schema = { id: 'pbc_' + body.name, type: body.type || 'base', system: false, ...structuredClone(body), fields: [idField, ...rest] };
        colls.set(body.name, { schema, rows: new Map(), files: new Map() });
        return send(res, 200, schema);
      }
      if (method === 'PATCH' && name) {
        const c = colls.get(name);
        if (!c) return err(res, 404, "The requested resource wasn't found.");
        if (body.name && body.name !== name) {
          if (colls.has(body.name)) return err(res, 400, 'An error occurred while validating the submitted data.', { name: { code: 'validation_collection_name_exists', message: 'Collection name must be unique (case insensitive).' } });
          colls.delete(name); c.schema.name = body.name; c.schema.id = c.schema.id || 'pbc_' + body.name; colls.set(body.name, c);
          // The real binary rewrites each index onto the new table, quoted, and keeps its name.
          c.schema.indexes = (c.schema.indexes || []).map(sql => sql.replace(/^(\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+)`?(\w+)`?\s+ON\s+`?\w+`?\s*/i, (_, head, n) => `${head}\`${n}\` ON \`${body.name}\` `));
        }
        const taken = body.indexes && indexClash(body.indexes, c);
        if (taken) return err(res, 400, 'An error occurred while validating the submitted data.', { indexes: { code: 'validation_existing_index_name', message: 'Index name ' + taken + ' is already used.' } });
        if (body.fields) c.schema.fields = structuredClone(body.fields);
        for (const k of ['indexes', 'authRule', 'listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule', 'passwordAuth', 'authAlert']) if (k in body) c.schema[k] = structuredClone(body[k]);
        return send(res, 200, c.schema);
      }
      if (method === 'DELETE' && name) {
        const c = colls.get(name);
        if (!c) return err(res, 404, "The requested resource wasn't found.");
        if (c.schema.system) return err(res, 400, 'Failed to delete collection due to existing dependency.');
        colls.delete(name);
        return send(res, 204);
      }
      return err(res, 405, 'Method not allowed.');
    }

    if (p === '/api/backups') {
      if (!authed) return err(res, 401, 'The request requires valid record authorization token.');
      if (method === 'GET') return send(res, 200, backups.map(b => ({ ...b })));
      if (method === 'POST') {
        const name = typeof body.name === 'string' ? body.name : '';
        if (!/^[a-z0-9_-]+\.zip$/.test(name)) return err(res, 400, 'An error occurred while validating the submitted data.', { name: { code: 'validation_match_invalid', message: 'Must be in a valid format.' } });
        if (backups.some(b => b.key === name)) return err(res, 400, 'An error occurred while validating the submitted data.', { name: { code: 'validation_backup_name_exists', message: 'The backup file name is invalid or already exists.' } });
        backups.push({ key: name, size: 1024, modified: now() });
        return send(res, 204);
      }
    }
    if (p === '/api/settings') {
      if (!authed) return err(res, 401, 'The request requires valid record authorization token.');
      if (method === 'GET') return send(res, 200, settings);
      if (method === 'PATCH') { settings = { ...settings, ...body }; return send(res, 200, settings); }
    }
    if (p === '/api/files/token' && method === 'POST') {
      if (!authed) return err(res, 401, 'The request requires valid record authorization token.');
      const t = 'ft_' + rid(); fileTokens.add(t);
      return send(res, 200, { token: t });
    }
    return err(res, 404, "The requested resource wasn't found.");
  }

  const server = http.createServer((req, res) => {
    if (isDown) return req.socket.destroy();
    handle(req, res).catch(e => { try { err(res, 500, 'fake: ' + e.message); } catch { /* gone */ } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    url, email, password, requests, settings: () => settings,
    passwordOf: (coll, id) => passwords.get(coll + '\0' + id)?.plain ?? null,
    backups: () => backups.map(b => b.key),
    impersonations: () => impersonations.map(x => ({ ...x })),
    tokenKeyOf: (coll, id) => colls.get(coll)?.rows.get(id)?.tokenKey || null,
    collection: name => colls.get(name)?.schema || null,
    rows: name => [...(colls.get(name)?.rows.values() || [])].map(r => structuredClone(r)),
    fileBytes: (name, id) => colls.get(name)?.files.get(id)?.buf || null,
    /** Next `count` requests matching `when` answer `status` ('drop' destroys the connection). Default: record writes. */
    fault({ count = 1, status = 500, message, when = r => r.method !== 'GET' && r.path.includes('/records') } = {}) {
      faults.push({ count, status, message, when });
    },
    clearFaults() { faults.length = 0; },
    tamper(coll, fn) { if (fn) tampers.set(coll, fn); else tampers.delete(coll); },
    down(v = true) { isDown = v; },
    expireTokens() { tokens.clear(); },
    close() { server.closeAllConnections?.(); return new Promise(r => server.close(() => r())); }
  };
}
