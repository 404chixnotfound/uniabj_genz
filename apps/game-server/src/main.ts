import { fileURLToPath } from 'node:url';
import { parseWorld } from '../../../packages/shared/src/world.ts';
import content from '../../web/content/world.dev.json' with { type: 'json' };
import { startGameServer } from './server.ts';
import { createSessionCodec, resolveSecret } from './session.ts';
import { openSqliteStore } from './sqlite-store.ts';

const envNumber = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
};
const log = (event: string, data?: Record<string, unknown>) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...data })); // Never log session tokens.

const production = process.env.NODE_ENV === 'production';
const host = process.env.HOST || '127.0.0.1';
const databasePath = process.env.DATABASE_PATH || fileURLToPath(new URL('../../../data/genz.sqlite', import.meta.url));
const store = openSqliteStore(databasePath);
const { secret, source } = resolveSecret(process.env.GENZ_SESSION_SECRET, store, production);
if (source === 'dev-database') {
  console.warn('Using a development session secret stored in the database. Set GENZ_SESSION_SECRET for anything else.');
}
const retentionDays = envNumber('GUEST_RETENTION_DAYS', 180);
const purged = store.purgeInactiveGuests(Date.now() - retentionDays * 86_400_000);
if (purged > 0) log('guests_purged', { count: purged, retentionDays });

const server = await startGameServer({
  world: parseWorld(content),
  worldId: 'dev-fixture',
  store,
  sessions: createSessionCodec(secret),
  host,
  port: envNumber('PORT', 8080),
  maxPlayersPerRoom: envNumber('MAX_PLAYERS_PER_ROOM', 16),
  htmlPath: fileURLToPath(new URL('../../../dist/index.html', import.meta.url)),
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  log,
});
console.log(`GEN Z server: http://${host}:${server.port}  (guest accounts only, no TLS: do not expose publicly)`);
console.log(`Database: ${databasePath}`);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void server.close().then(() => {
    store.close();
    process.exit(0);
  });
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
