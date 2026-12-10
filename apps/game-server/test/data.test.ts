import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, latestVersion, migrate } from '../src/migrations.ts';
import { openSqliteStore } from '../src/sqlite-store.ts';
import { SESSION_TTL_MS, createSessionCodec, resolveSecret } from '../src/session.ts';
import { KeyedLimiter } from '../src/rate-limit.ts';

const SECRET = 'a'.repeat(32);
const withTempDb = async (fn: (path: string) => void | Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'genz-db-'));
  try {
    await fn(join(dir, 'nested', 'test.sqlite'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('migrations: fresh database reaches the latest version, and rerunning is a no-op', () => {
  const db = new DatabaseSync(':memory:');
  assert.deepEqual(migrate(db), MIGRATIONS.map((m) => m.version));
  assert.deepEqual(migrate(db), []);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
  for (const t of ['accounts', 'profiles', 'player_state', 'meta', 'schema_migrations']) assert.ok(tables.includes(t), t);
});
test('migrations: refuses a database from a newer server', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(latestVersion() + 1, 'future', 0);
  assert.throws(() => migrate(db), /newer than this server/);
});
test('migrations: a failing migration rolls back completely', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE accounts (id TEXT)'); // Collides with migration 1.
  assert.throws(() => migrate(db));
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
  assert.ok(!tables.includes('profiles'), 'partial migration must not remain');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n, 0);
});

test('store: guests get unique ids and default names; data is keyed per world', () => {
  const store = openSqliteStore(':memory:');
  const a = store.createGuest(1000);
  const b = store.createGuest(1000);
  assert.notEqual(a.account.id, b.account.id);
  assert.match(a.displayName, /^Guest-[0-9a-f]{4}$/);
  assert.equal(store.getDisplayName(a.account.id), a.displayName);
  assert.equal(store.countAccounts(), 2);
  assert.equal(store.getAccount('nope'), null);
  store.saveStates('w1', [{ accountId: a.account.id, state: { x: 1, y: 2, z: 3, facing: 0.5 } }], 5);
  assert.deepEqual(store.loadState(a.account.id, 'w1'), { x: 1, y: 2, z: 3, facing: 0.5 });
  assert.equal(store.loadState(a.account.id, 'w2'), null);
  assert.equal(store.loadState(b.account.id, 'w1'), null);
  store.saveStates('w1', [{ accountId: a.account.id, state: { x: 9, y: 0, z: 9, facing: 0 } }], 6);
  assert.equal(store.loadState(a.account.id, 'w1')!.x, 9);
  store.close();
});
test('store: SQL in values is stored literally and the schema is untouched', () => {
  const store = openSqliteStore(':memory:');
  const { account } = store.createGuest(1);
  const evil = "x'); DROP TABLE accounts;--";
  store.setDisplayName(account.id, evil.slice(0, 16), 2);
  assert.equal(store.getDisplayName(account.id), evil.slice(0, 16));
  assert.equal(store.getAccount(account.id)?.id, account.id);
  assert.equal(store.getAccount(`' OR '1'='1`), null);
  store.close();
});
test('store: constraints reject empty or overlong names and orphan rows', () => {
  const store = openSqliteStore(':memory:');
  const { account } = store.createGuest(1);
  assert.throws(() => store.setDisplayName(account.id, '', 2));
  assert.throws(() => store.setDisplayName(account.id, 'x'.repeat(17), 2));
  assert.throws(() => store.saveStates('w', [{ accountId: 'ghost', state: { x: 0, y: 0, z: 0, facing: 0 } }], 1));
  store.close();
});
test('store: purge removes only stale guests and cascades their data', () => {
  const store = openSqliteStore(':memory:');
  const old = store.createGuest(100).account.id;
  const fresh = store.createGuest(100).account.id;
  store.saveStates('w', [{ accountId: old, state: { x: 1, y: 0, z: 1, facing: 0 } }], 100);
  store.touch(fresh, 5000);
  assert.equal(store.purgeInactiveGuests(1000), 1);
  assert.equal(store.getAccount(old), null);
  assert.equal(store.getDisplayName(old), null);
  assert.equal(store.loadState(old, 'w'), null);
  assert.ok(store.getAccount(fresh));
  store.close();
});
test('store: data survives closing and reopening the database file', () =>
  withTempDb((path) => {
    const first = openSqliteStore(path);
    const { account } = first.createGuest(1);
    first.setDisplayName(account.id, 'Ada', 2);
    first.saveStates('w', [{ accountId: account.id, state: { x: 4, y: 0, z: 5, facing: 1 } }], 3);
    first.setMeta('k', 'v');
    first.close();
    const second = openSqliteStore(path);
    assert.equal(second.getDisplayName(account.id), 'Ada');
    assert.deepEqual(second.loadState(account.id, 'w'), { x: 4, y: 0, z: 5, facing: 1 });
    assert.equal(second.getMeta('k'), 'v');
    second.close();
  }));

const id = '123e4567-e89b-42d3-a456-426614174000';
test('sessions: round trip, and every kind of tampering is refused', () => {
  const codec = createSessionCodec(SECRET);
  const { token, expiresAt } = codec.issue(id, 1_000_000);
  assert.equal(codec.verify(token, 1_000_001), id);
  const [v, a, exp, sig] = token.split('.') as [string, string, string, string];
  const other = '223e4567-e89b-42d3-a456-426614174000';
  for (const forged of [
    `${v}.${other}.${exp}.${sig}`, // Someone else's account.
    `${v}.${a}.${Number(exp) + 999999}.${sig}`, // Extended expiry.
    `${v}.${a}.${exp}.${sig.slice(0, -1)}A`, // Altered signature.
    `${v}.${a}.${exp}.${sig.slice(0, 10)}`, // Truncated signature.
    `v2.${a}.${exp}.${sig}`, `${v}.${a}.${exp}`, `${token}.extra`, '', 'garbage', '...', `${v}.not-a-uuid.${exp}.${sig}`,
  ]) assert.equal(codec.verify(forged, 1_000_001), null, forged);
  assert.equal(createSessionCodec('b'.repeat(32)).verify(token, 1_000_001), null, 'different secret');
  assert.equal(codec.verify(token, expiresAt + 1000), null, 'expired');
  assert.ok(expiresAt - 1_000_000 === SESSION_TTL_MS);
});
test('sessions: short secrets are refused', () => {
  assert.throws(() => createSessionCodec('short'));
});
test('secret: production requires one; development generates and reuses one', () => {
  const store = openSqliteStore(':memory:');
  assert.throws(() => resolveSecret(undefined, store, true), /required/);
  assert.throws(() => resolveSecret('short', store, false), /at least/);
  assert.deepEqual(resolveSecret(SECRET, store, true), { secret: SECRET, source: 'env' });
  const first = resolveSecret(undefined, store, false);
  assert.equal(first.source, 'dev-database');
  assert.equal(resolveSecret(undefined, store, false).secret, first.secret);
  store.close();
});
test('keyed limiter separates keys and bounds memory', () => {
  const l = new KeyedLimiter(2, 0, 3);
  assert.deepEqual([l.take('a', 0), l.take('a', 0), l.take('a', 0), l.take('b', 0)], [true, true, false, true]);
  l.take('c', 0);
  l.take('d', 0); // Exceeds maxKeys: table is reset rather than growing.
  assert.equal(l.take('a', 0), true);
});
