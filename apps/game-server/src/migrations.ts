import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Append only. Never edit a migration that has shipped: add a new one.
 * These tables are the GAME domain only. Marketplace data lives elsewhere and is never joined to it by default.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'accounts_profiles_player_state',
    sql: `
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('guest')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX accounts_last_seen ON accounts (last_seen_at);
      CREATE TABLE profiles (
        account_id TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
        display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 16),
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE player_state (
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        world_id TEXT NOT NULL,
        x REAL NOT NULL,
        y REAL NOT NULL,
        z REAL NOT NULL,
        facing REAL NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, world_id)
      ) STRICT;
      CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
    `,
  },
];

export function latestVersion(): number {
  return MIGRATIONS[MIGRATIONS.length - 1]!.version;
}

export function migrate(db: DatabaseSync, nowMs = Date.now()): number[] {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT',
  );
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null } | undefined;
  const current = row?.v ?? 0;
  if (current > latestVersion()) {
    throw new Error(`Database schema version ${current} is newer than this server supports (${latestVersion()}). Upgrade the server.`);
  }
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, nowMs);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    applied.push(m.version);
  }
  return applied;
}
