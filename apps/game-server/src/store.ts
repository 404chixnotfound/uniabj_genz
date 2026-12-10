/** Persistence contract. The SQLite store implements it today; a PostgreSQL store can replace it later. */
export interface SavedState {
  x: number;
  y: number;
  z: number;
  facing: number;
}

export interface AccountRecord {
  id: string;
  status: 'active' | 'suspended';
  createdAt: number;
}

export interface Store {
  /** Creates an account and its profile together. */
  createGuest(nowMs: number): { account: AccountRecord; displayName: string };
  getAccount(id: string): AccountRecord | null;
  getDisplayName(id: string): string | null;
  setDisplayName(id: string, name: string, nowMs: number): void;
  touch(id: string, nowMs: number): void;
  loadState(id: string, worldId: string): SavedState | null;
  saveStates(worldId: string, entries: readonly { accountId: string; state: SavedState }[], nowMs: number): void;
  countAccounts(): number;
  /** Deletes guest accounts (and their data) not seen since the cutoff. Returns how many. */
  purgeInactiveGuests(cutoffMs: number): number;
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
  close(): void;
}
