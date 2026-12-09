import { createHash, createHmac, randomBytes } from 'node:crypto';

/** A new opaque refresh token: 32 random bytes, base64url. Only its hash is stored. */
export function newToken() {
  return randomBytes(32).toString('base64url');
}

export function hashToken(raw: string) {
  return createHash('sha256').update(raw).digest('hex');
}

// #region successorOf
/**
 * The grace strategy's successor is derived from its parent with a server key, so the server can hand the same
 * successor to a second request for the same parent without storing any token in plaintext.
 */
export function successorOf(parentRaw: string, key: string) {
  return createHmac('sha256', key).update(parentRaw).digest('base64url');
}
// #endregion successorOf
