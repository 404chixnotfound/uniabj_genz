import { fileURLToPath } from 'node:url';
import { parseWorld } from '../../../packages/shared/src/world.ts';
import content from '../../web/content/world.dev.json' with { type: 'json' };
import { startGameServer } from './server.ts';

const envNumber = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
};

const host = process.env.HOST || '127.0.0.1';
const server = await startGameServer({
  world: parseWorld(content),
  host,
  port: envNumber('PORT', 8080),
  maxPlayersPerRoom: envNumber('MAX_PLAYERS_PER_ROOM', 16),
  htmlPath: fileURLToPath(new URL('../../../dist/index.html', import.meta.url)),
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  // Structured, secret-free logs. Session tokens are never logged.
  log: (event, data) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...data })),
});
console.log(`GEN Z server: http://${host}:${server.port}  (no accounts or TLS yet: do not expose publicly)`);

const stop = () => void server.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
