/* google.js: an ID token is accepted only when Google signed it, for this app, unexpired, with a
   verified e-mail; the key cache refetches on rotation but not for every forged kid. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createKeyStore, verifyIdToken, GoogleTokenError } from '../google.js';
import { publicKey, privateKey, sign } from './google-keys.mjs';

const AUD = 'web-client.apps.googleusercontent.com';
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const now = Math.floor(Date.now() / 1000);
const good = (over = {}) => ({ iss: 'https://accounts.google.com', aud: AUD, sub: '1234', email: 'Sam@Example.com', email_verified: true, name: 'Sam Lee', iat: now - 10, exp: now + 3600, ...over });

function fakeFetch(keys = [jwk]) {
  const calls = { n: 0 };
  const f = async () => { calls.n++; return { ok: true, headers: new Headers({ 'cache-control': 'public, max-age=1000' }), json: async () => ({ keys }) }; };
  return { f, calls };
}
const reject = async (p, reason) => {
  await assert.rejects(p, e => e instanceof GoogleTokenError && e.reason === reason, reason);
};

test('a good token gives its claims, e-mail folded', async () => {
  const { f } = fakeFetch();
  const keys = createKeyStore({ fetchImpl: f });
  assert.deepEqual(await verifyIdToken(sign(good()), { audiences: [AUD], keys }), { sub: '1234', email: 'sam@example.com', name: 'Sam Lee', givenName: '', familyName: '', picture: '' });
  assert.equal((await verifyIdToken(sign(good({ given_name: ' Sam ', family_name: 'Lee' })), { audiences: [AUD], keys })).givenName, 'Sam');
});

test('wrong audience, issuer, expiry, unverified e-mail, bad signature and alg are refused', async () => {
  const keys = createKeyStore({ fetchImpl: fakeFetch().f });
  const o = { audiences: [AUD], keys };
  await reject(verifyIdToken(sign(good({ aud: 'someone-else' })), o), 'bad-audience');
  await reject(verifyIdToken(sign(good({ iss: 'evil.example' })), o), 'bad-issuer');
  await reject(verifyIdToken(sign(good({ exp: now - 3600 })), o), 'expired');
  await reject(verifyIdToken(sign(good({ email_verified: false })), o), 'email-unverified');
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await reject(verifyIdToken(sign(good(), { key: other }), o), 'bad-signature');
  await reject(verifyIdToken(sign(good(), { alg: 'none' }), o), 'bad-alg');
  await reject(verifyIdToken('not.a.jwt', o), 'malformed');
  await reject(verifyIdToken(sign(good()), { audiences: [], keys }), 'not-configured');
});

test('keys are cached; an unknown kid refetches at most once a minute', async () => {
  const { f, calls } = fakeFetch();
  let t = 1_000_000;
  const keys = createKeyStore({ fetchImpl: f, now: () => t });
  assert.ok(await keys.get('k1'));
  assert.ok(await keys.get('k1'));
  assert.equal(calls.n, 1);
  assert.equal(await keys.get('forged'), null);
  assert.equal(calls.n, 2, 'one refetch for a kid it has not seen (Google rotated)');
  assert.equal(await keys.get('forged2'), null);
  assert.equal(calls.n, 2, 'but not another within the minute');
  t += 1001 * 1000;
  assert.ok(await keys.get('k1'));
  assert.equal(calls.n, 3, 'refetched after max-age');
});
