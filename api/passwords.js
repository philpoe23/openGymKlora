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
      try { return await store.userPasswordCheck(user.id, user.email, pw); }
      catch (e) { if (e.transient) throw new BusyError('PocketBase could not check the password'); throw e; }
    },
    afterSet(user, rec, pw) {
      if (local || !rec || typeof rec.h !== 'string' || !user.email) return;
      queue(user.id, async () => {
        if (user.pw !== rec || typeof rec.h !== 'string') return;   // replaced or reset while queued: do not write a stale password
        await store.userPasswordSet(user.id, pw);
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
