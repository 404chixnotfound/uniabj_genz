/** Signed session tokens: `v1.<accountId>.<expiresAtSeconds>.<hmac>`. Verified in constant time. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Store } from './store.ts';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MIN_SECRET_LENGTH = 32;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface SessionCodec {
  issue(accountId: string, nowMs: number): { token: string; expiresAt: number };
  /** Returns the account id, or null for anything malformed, forged or expired. */
  verify(token: string, nowMs: number): string | null;
}

export function createSessionCodec(secret: string): SessionCodec {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error(`Session secret must be at least ${MIN_SECRET_LENGTH} characters.`);
  const sign = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');
  return {
    issue(accountId, nowMs) {
      const expiresAt = nowMs + SESSION_TTL_MS;
      const payload = `v1.${accountId}.${Math.floor(expiresAt / 1000)}`;
      return { token: `${payload}.${sign(payload)}`, expiresAt };
    },
    verify(token, nowMs) {
      const parts = token.split('.');
      if (parts.length !== 4 || parts[0] !== 'v1') return null;
      const [version, id, expires, signature] = parts as [string, string, string, string];
      if (!UUID.test(id) || !/^\d{1,12}$/.test(expires)) return null;
      const expected = Buffer.from(sign(`${version}.${id}.${expires}`));
      const given = Buffer.from(signature);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      return Number(expires) * 1000 > nowMs ? id : null;
    },
  };
}

/**
 * Production must supply GENZ_SESSION_SECRET. In development a random secret is generated once and kept in the
 * development database so sessions survive restarts.
 */
export function resolveSecret(
  fromEnv: string | undefined,
  store: Store,
  production: boolean,
): { secret: string; source: 'env' | 'dev-database' } {
  if (fromEnv) {
    if (fromEnv.length < MIN_SECRET_LENGTH) throw new Error(`GENZ_SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
    return { secret: fromEnv, source: 'env' };
  }
  if (production) throw new Error('GENZ_SESSION_SECRET is required when NODE_ENV=production.');
  let secret = store.getMeta('dev_session_secret');
  if (!secret) {
    secret = randomBytes(32).toString('hex');
    store.setMeta('dev_session_secret', secret);
  }
  return { secret, source: 'dev-database' };
}
