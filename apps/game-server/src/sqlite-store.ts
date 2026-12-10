import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from './migrations.ts';
import type { AccountRecord, SavedState, Store } from './store.ts';

interface AccountRow {
  id: string;
  status: 'active' | 'suspended';
  created_at: number;
}

/** Every query is parameterised: values are never concatenated into SQL. */
export function openSqliteStore(path: string): Store {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 3000');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  migrate(db);

  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  const insertAccount = db.prepare("INSERT INTO accounts (id, kind, status, created_at, last_seen_at) VALUES (?, 'guest', 'active', ?, ?)");
  const insertProfile = db.prepare('INSERT INTO profiles (account_id, display_name, updated_at) VALUES (?, ?, ?)');
  const selectAccount = db.prepare('SELECT id, status, created_at FROM accounts WHERE id = ?');
  const selectName = db.prepare('SELECT display_name FROM profiles WHERE account_id = ?');
  const updateName = db.prepare('UPDATE profiles SET display_name = ?, updated_at = ? WHERE account_id = ?');
  const updateSeen = db.prepare('UPDATE accounts SET last_seen_at = ? WHERE id = ?');
  const selectState = db.prepare('SELECT x, y, z, facing FROM player_state WHERE account_id = ? AND world_id = ?');
  const upsertState = db.prepare(
    `INSERT INTO player_state (account_id, world_id, x, y, z, facing, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, world_id) DO UPDATE SET x = excluded.x, y = excluded.y, z = excluded.z,
       facing = excluded.facing, updated_at = excluded.updated_at`,
  );
  const countAccounts = db.prepare('SELECT COUNT(*) AS n FROM accounts');
  const purge = db.prepare("DELETE FROM accounts WHERE kind = 'guest' AND last_seen_at < ?");
  const selectMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const upsertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');

  const toAccount = (row: AccountRow): AccountRecord => ({ id: row.id, status: row.status, createdAt: row.created_at });

  return {
    createGuest(nowMs) {
      const id = randomUUID();
      const displayName = `Guest-${id.slice(0, 4)}`;
      tx(() => {
        insertAccount.run(id, nowMs, nowMs);
        insertProfile.run(id, displayName, nowMs);
      });
      return { account: { id, status: 'active', createdAt: nowMs }, displayName };
    },
    getAccount(id) {
      const row = selectAccount.get(id) as unknown as AccountRow | undefined;
      return row ? toAccount(row) : null;
    },
    getDisplayName(id) {
      const row = selectName.get(id) as { display_name: string } | undefined;
      return row ? row.display_name : null;
    },
    setDisplayName(id, name, nowMs) {
      updateName.run(name, nowMs, id);
    },
    touch(id, nowMs) {
      updateSeen.run(nowMs, id);
    },
    loadState(id, worldId) {
      const row = selectState.get(id, worldId) as unknown as SavedState | undefined;
      return row ? { x: row.x, y: row.y, z: row.z, facing: row.facing } : null;
    },
    saveStates(worldId, entries, nowMs) {
      if (entries.length === 0) return;
      tx(() => {
        for (const { accountId, state } of entries) {
          upsertState.run(accountId, worldId, state.x, state.y, state.z, state.facing, nowMs);
        }
      });
    },
    countAccounts() {
      return Number((countAccounts.get() as { n: number | bigint }).n);
    },
    purgeInactiveGuests(cutoffMs) {
      return Number(purge.run(cutoffMs).changes);
    },
    getMeta(key) {
      const row = selectMeta.get(key) as { value: string } | undefined;
      return row ? row.value : null;
    },
    setMeta(key, value) {
      upsertMeta.run(key, value);
    },
    close() {
      db.close();
    },
  };
}
