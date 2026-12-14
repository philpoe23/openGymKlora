/* The stable per-profile pseudonym a payload carries instead of the uid: never the uid, never
 * reversible, the same across jobs. Keyed on the instance secret so two instances never mint
 * the same handle for the same uid. Node-only — the phone mints its own random handle. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA = process.env.DATA_DIR || '/data';

export const HANDLE_LENGTH = 16;

// The instance secret, handed over by server.js once it has it (it may live in PocketBase rather
// than DATA/secret, see storage.js). Until then, and in tests that use the coach on its own, the
// file is read.
let injected = null;
export function useSecret(s) { injected = s || null; }
export const instanceSecret = () => injected || fs.readFileSync(path.join(DATA, 'secret'), 'utf8').trim();

export function handleFor(uid) {
  const secret = instanceSecret();
  return crypto.createHmac('sha256', secret).update('coach-handle:' + uid).digest('base64url').slice(0, HANDLE_LENGTH);
}
