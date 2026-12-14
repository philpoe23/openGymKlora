/* Where a password is checked (spec: docs/superpowers/specs/2026-12-14-pocketbase-auth-design.md, section 2).
 *
 * user.pw is { h, set } while the password is a scrypt hash (password.js) and { pb: true, set } once
 * PocketBase holds it. The routes in server.js keep hashing with scrypt and installing a new
 * user.pw synchronously, exactly as before; afterSet() then moves it to PocketBase in the
 * background and edits that same object in place, the way a rehash does, so a check running
 * alongside is not voided. With STORAGE=json nothing moves: this is plain scrypt. */
import crypto from 'node:crypto';
import { verifyPassword, passwordLength, MAX_LENGTH, BusyError } from './password.js';

export function createPasswords({ store, save, log = console }) {
  const local = store?.kind !== 'pocketbase' || typeof store.userPasswordSet !== 'function';
  const chains = new Map();   // user id -> the promise of its last queued PocketBase write
  const running = new Set();
  const warned = new Set();   // users whose last failure was already logged
  const checkWarned = new Set();   // check failures already logged, until a check is answered again

  // One account's writes, one after another: an older password must never land after a newer one.
  function queue(uid, job) {
    const p = (chains.get(uid) || Promise.resolve()).then(job).then(() => { warned.delete(uid); }, e => {
      if (warned.has(uid)) return;
      warned.add(uid);
      log.error?.(`passwords: PocketBase write for ${uid} failed: ${e.message}`);
    });
    chains.set(uid, p);
    running.add(p);
    p.finally(() => { running.delete(p); if (chains.get(uid) === p) chains.delete(uid); });
  }

  const tooLong = pw => passwordLength(pw) > MAX_LENGTH;

  return {
    kind: local ? 'local' : 'pocketbase',
    async verify(user, rec, pw) {
      if (!rec || tooLong(pw)) return false;
      if (typeof rec.h === 'string') {
        const ok = await verifyPassword(pw, rec.h);
        if (ok && !local) this.afterSet(user, rec, pw);
        return ok;
      }
      if (local || rec.pb !== true || !user.email) return false;
      // Unreachable, 5xx or 429 is busy. So is anything else (the superuser sign-in refused, a
      // 404 from a wrong URL): a sign-in must never answer 500 for a PocketBase configuration
      // problem, and it is not a wrong password either. That one is logged, once per message,
      // until a check gets an answer again: a fault that comes back after a fix is logged anew.
      let ok;
      try { ok = await store.userPasswordCheck(user.id, user.email, pw); }
      catch (e) {
        if (!e.transient && !checkWarned.has(e.message)) {
          checkWarned.add(e.message);
          log.error?.(`passwords: PocketBase cannot check passwords: ${e.message}. Sign-ins answer "busy" until this is fixed.`);
        }
        throw new BusyError('PocketBase could not check the password');
      }
      checkWarned.clear();
      return ok;
    },
    afterSet(user, rec, pw) {
      if (local || !rec || typeof rec.h !== 'string' || !user.email) return;
      queue(user.id, async () => {
        if (user.pw !== rec || typeof rec.h !== 'string') return;   // replaced or reset while queued: do not write a stale password
        // With the address: PocketBase checks the password by it, so the move only happens once the
        // record's e-mail column holds it. Refused (left empty by PocketBase): the hash stays, and
        // scrypt keeps checking it; the failure is logged once (queue).
        await store.userPasswordSet(user.id, pw, user.email);
        if (user.pw === rec && typeof rec.h === 'string') { delete rec.h; rec.pb = true; save(); }
      });
    },
    scramble(user) {
      if (local) return;
      queue(user.id, () => store.userPasswordSet(user.id, crypto.randomBytes(48).toString('base64url')));
    },
    async idle() { while (running.size) await Promise.allSettled([...running]); }
  };
}
