/** Guest session kept on this device. The server issues it and is the only judge of whether it is valid. */
import { SESSION_PATTERN } from '../../../packages/shared/src/protocol.ts';

const KEY = 'genz.account.v1';
/** Ask for a fresh session when the current one is this close to expiry. */
const RENEW_BEFORE_MS = 60_000;

interface Stored {
  session: string;
  expiresAt: number;
}

export interface Account {
  /** The current session, creating a guest account if needed. Null when the server cannot be reached. */
  get(): Promise<string | null>;
  /** Forget the session, for example after the server rejected it. */
  reset(): void;
}

function isStored(value: unknown): value is Stored {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.session === 'string' && SESSION_PATTERN.test(v.session) && typeof v.expiresAt === 'number';
}

export function createAccount(): Account {
  // Kept in memory too, so a browser that blocks storage still works within one page visit.
  let memory: Stored | null = null;
  let pending: Promise<string | null> | null = null;

  const read = (): Stored | null => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
      if (isStored(saved)) return saved;
    } catch {
      // Storage unavailable or corrupt.
    }
    return memory;
  };
  const write = (stored: Stored) => {
    memory = stored;
    try {
      localStorage.setItem(KEY, JSON.stringify(stored));
    } catch {
      // Falls back to memory.
    }
  };

  const create = async (): Promise<string | null> => {
    try {
      const response = await fetch('/api/guest', { method: 'POST' });
      if (!response.ok) return null;
      const body: unknown = await response.json();
      if (!isStored({ session: (body as Record<string, unknown>)?.session, expiresAt: (body as Record<string, unknown>)?.expiresAt })) return null;
      const stored = body as Stored;
      write({ session: stored.session, expiresAt: stored.expiresAt });
      return stored.session;
    } catch {
      return null;
    }
  };

  return {
    get() {
      const current = read();
      if (current && current.expiresAt - Date.now() > RENEW_BEFORE_MS) return Promise.resolve(current.session);
      pending ??= create().finally(() => {
        pending = null;
      });
      return pending;
    },
    reset() {
      memory = null;
      try {
        localStorage.removeItem(KEY);
      } catch {
        // Nothing to clear.
      }
    },
  };
}
