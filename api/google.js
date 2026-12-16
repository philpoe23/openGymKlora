/* Google Sign-In for the client app: checking the ID token the app gets from Google.
 *
 * The app signs in with Google on the phone and sends the ID token (a JWT, RS256) to
 * POST /api/login/google. Checked here with node:crypto against Google's published keys, no
 * dependency: the signature, the issuer, the audience (one of GOOGLE_CLIENT_IDS — the web/server
 * client id the Android app passes as serverClientId, and the iOS client id), the expiry, and a
 * verified e-mail. The keys are fetched from Google and cached for as long as Google says.
 */
import crypto from 'node:crypto';

export const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const SKEW_S = 300;   // clock difference tolerated between this server and Google

export class GoogleTokenError extends Error {
  constructor(reason) { super('google token rejected: ' + reason); this.reason = reason; }
}

const b64json = s => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

/** A key cache over `fetchImpl`, refreshed when Google's max-age runs out or a kid is unknown. */
export function createKeyStore({ fetchImpl = globalThis.fetch, url = JWKS_URL, now = Date.now } = {}) {
  let keys = new Map(), until = 0, inflight = null;
  async function refresh() {
    const r = await fetchImpl(url);
    if (!r.ok) throw new GoogleTokenError('keys-unavailable');
    const body = await r.json();
    const m = /max-age=(\d+)/.exec(r.headers?.get?.('cache-control') || '');
    keys = new Map((body.keys || []).filter(k => k.kid && k.kty === 'RSA').map(k => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })]));
    until = now() + (m ? Math.min(+m[1], 86400) : 3600) * 1000;
  }
  let lastMiss = -Infinity;
  return {
    async get(kid) {
      const fresh = now() < until;
      if (fresh && keys.has(kid)) return keys.get(kid);
      // An unknown kid refetches (Google rotates keys) at most once a minute: a forged kid must
      // not turn every request into a request to Google.
      if (fresh) { if (now() - lastMiss < 60000) return null; lastMiss = now(); }
      inflight ||= refresh().finally(() => { inflight = null; });
      await inflight;
      return keys.get(kid) || null;
    }
  };
}

/**
 * The checked claims of `idToken`: `{ sub, email, name, givenName, familyName, picture }`. Throws GoogleTokenError.
 * @param {string} idToken
 * @param {{ audiences: string[], keys: { get(kid: string): Promise<crypto.KeyObject|null> }, now?: () => number }} opts
 */
export async function verifyIdToken(idToken, { audiences, keys, now = Date.now }) {
  if (!audiences?.length) throw new GoogleTokenError('not-configured');
  const parts = typeof idToken === 'string' ? idToken.split('.') : [];
  if (parts.length !== 3) throw new GoogleTokenError('malformed');
  let header, claims;
  try { header = b64json(parts[0]); claims = b64json(parts[1]); } catch { throw new GoogleTokenError('malformed'); }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new GoogleTokenError('bad-alg');
  const key = await keys.get(header.kid);
  if (!key) throw new GoogleTokenError('unknown-key');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new GoogleTokenError('bad-signature');
  const t = Math.floor(now() / 1000);
  if (!ISSUERS.has(claims.iss)) throw new GoogleTokenError('bad-issuer');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some(a => audiences.includes(a))) throw new GoogleTokenError('bad-audience');
  if (typeof claims.exp !== 'number' || claims.exp + SKEW_S < t) throw new GoogleTokenError('expired');
  if (typeof claims.iat === 'number' && claims.iat - SKEW_S > t) throw new GoogleTokenError('not-yet-valid');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new GoogleTokenError('no-subject');
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  if (typeof claims.email !== 'string' || !verified) throw new GoogleTokenError('email-unverified');
  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    name: typeof claims.name === 'string' ? claims.name.trim() : '',
    givenName: typeof claims.given_name === 'string' ? claims.given_name.trim() : '',
    familyName: typeof claims.family_name === 'string' ? claims.family_name.trim() : '',
    picture: typeof claims.picture === 'string' ? claims.picture : ''
  };
}
