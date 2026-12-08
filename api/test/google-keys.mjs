/* A throwaway RSA key and an ID-token signer standing in for Google (google.test.js, server-klora-auth.test.js). */
import crypto from 'node:crypto';

export const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

export function sign(claims, { kid = 'k1', key = privateKey, alg = 'RS256' } = {}) {
  const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ alg, kid, typ: 'JWT' }) + '.' + enc(claims);
  return head + '.' + crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url');
}
