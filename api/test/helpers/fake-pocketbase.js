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

export async function startFakePocketBase({ email = 'admin@example.com', password = 'pw-123456', withStockUsers = true } = {}) {
  const colls = new Map();          // name -> { schema, rows: Map id -> record, files: Map id -> { name, buf, type } }
  if (withStockUsers) colls.set('users', { schema: stockUsers(), rows: new Map(), files: new Map() });
  const tokens = new Set();
  const fileTokens = new Set();
  const faults = [];
  const requests = [];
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
      default: return v;
    }
  }
  function blank(f) {
    return { number: 0, bool: false, json: null, text: '', file: '' }[f.type] ?? '';
  }

  /** Fills `rec` from `input` (a plain object; files as { name, buf, type }). Returns an error or null. */
  function assign(c, rec, input, creating) {
    for (const f of c.schema.fields) {
      if (['id', 'created', 'updated'].includes(f.name) || f.type === 'autodate') continue;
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
    if (c.schema.indexes?.some(i => /UNIQUE/i.test(i) && /`key`/.test(i))) {
      for (const other of c.rows.values()) if (other.id !== rec.id && other.key === rec.key) return { key: { code: 'validation_not_unique', message: 'Value must be unique.' } };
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
        items = items.slice((page - 1) * perPage, page * perPage).map(r => structuredClone(r));
        const fields = url.searchParams.get('fields');
        if (fields) {
          const want = fields.split(',').map(s => s.trim());
          items = items.map(r => Object.fromEntries(want.filter(k => k in r).map(k => [k, r[k]])));
        }
        const skip = url.searchParams.get('skipTotal');
        return send(res, 200, { items, page, perPage, totalItems: skip ? -1 : total, totalPages: skip ? -1 : Math.ceil(total / perPage) });
      }
      if (method === 'POST' && !id) {
        if (c.schema.type === 'auth') return err(res, 400, 'Failed to create record.', { password: { code: 'validation_required', message: 'Cannot be blank.' } });
        const rec = { collectionId: 'pbc_' + c.schema.name, collectionName: c.schema.name, id: rid(), created: now(), updated: now() };
        const bad = assign(c, rec, body, true);
        if (bad) { c.files.delete(rec.id); return err(res, 400, 'Failed to create record.', bad); }
        c.rows.set(rec.id, rec);
        return send(res, 200, rec);
      }
      const rec = id && c.rows.get(id);
      if (!rec) return err(res, 404, "The requested resource wasn't found.");
      if (method === 'GET') return send(res, 200, rec);
      if (method === 'PATCH') {
        const next = { ...rec, updated: now() };
        const oldFile = c.files.get(id);
        const bad = assign(c, next, body, false);
        if (bad) { if (oldFile) c.files.set(id, oldFile); return err(res, 400, 'Failed to update record.', bad); }
        c.rows.set(id, next);
        return send(res, 200, next);
      }
      if (method === 'DELETE') { c.rows.delete(id); c.files.delete(id); return send(res, 204); }
      return err(res, 405, 'Method not allowed.');
    }

    if ((m = /^\/api\/collections(?:\/([^/]+))?$/.exec(p))) {
      if (!authed) return err(res, 401, 'The request requires valid record authorization token.');
      const name = m[1];
      if (method === 'GET' && name) { const c = colls.get(name); return c ? send(res, 200, c.schema) : err(res, 404, "The requested resource wasn't found."); }
      if (method === 'POST' && !name) {
        if (!body.name || colls.has(body.name)) return err(res, 400, 'An error occurred while validating the submitted data.', { name: { code: 'validation_collection_name_exists', message: 'Collection name must be unique (case insensitive).' } });
        const schema = { id: 'pbc_' + body.name, type: 'base', system: false, ...structuredClone(body), fields: [{ name: 'id', type: 'text', primaryKey: true, system: true }, ...structuredClone(body.fields || [])] };
        colls.set(body.name, { schema, rows: new Map(), files: new Map() });
        return send(res, 200, schema);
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
    collection: name => colls.get(name)?.schema || null,
    rows: name => [...(colls.get(name)?.rows.values() || [])].map(r => structuredClone(r)),
    fileBytes: (name, id) => colls.get(name)?.files.get(id)?.buf || null,
    /** Next `count` requests matching `when` answer `status` ('drop' destroys the connection). Default: record writes. */
    fault({ count = 1, status = 500, message, when = r => r.method !== 'GET' && r.path.includes('/records') } = {}) {
      faults.push({ count, status, message, when });
    },
    clearFaults() { faults.length = 0; },
    down(v = true) { isDown = v; },
    expireTokens() { tokens.clear(); },
    close() { server.closeAllConnections?.(); return new Promise(r => server.close(() => r())); }
  };
}
