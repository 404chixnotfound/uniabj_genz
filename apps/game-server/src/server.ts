/** HTTP + WebSocket server. Authoritative: clients send inputs, the server decides what happened. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocket, WebSocketServer } from 'ws';
import type { World } from '../../../packages/shared/src/world.ts';
import {
  LIMITS, PROTOCOL_VERSION, parseClientMessage, type ErrorCode, type ErrorMessage, type WelcomeMessage,
} from '../../../packages/shared/src/protocol.ts';
import type { PlayerState } from '../../../packages/game-core/src/movement.ts';
import { KeyedLimiter, TokenBucket } from './rate-limit.ts';
import { RoomManager, sanitizeName } from './room.ts';
import type { SessionCodec } from './session.ts';
import type { Store } from './store.ts';

const OPEN = 1;
/** Protocol violations tolerated per connection before it is closed. */
export const MAX_STRIKES = 10;

export interface ServerOptions {
  world: World;
  /** Identifies the world in saved player data. */
  worldId: string;
  store: Store;
  sessions: SessionCodec;
  port?: number;
  host?: string;
  /** Built single-file client served at `/`. */
  htmlPath?: string;
  maxPlayersPerRoom?: number;
  maxRooms?: number;
  maxConnections?: number;
  maxAccounts?: number;
  /** New guest accounts allowed per IP address: a burst, then this many per minute. */
  guestBurst?: number;
  guestPerMinute?: number;
  graceMs?: number;
  helloTimeoutMs?: number;
  sweepMs?: number;
  autosaveMs?: number;
  tickHz?: number;
  snapshotHz?: number;
  /** Extra browser origins allowed to open a WebSocket or create a guest. Same-host origins are always allowed. */
  allowedOrigins?: string[];
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export interface GameServer {
  port: number;
  rooms: RoomManager;
  /** Abruptly drops every connection, like a network failure. For tests and chaos checks. */
  dropConnections(): void;
  /** Stops the server after saving every player. Does not close the store. */
  close(): Promise<void>;
}

interface Conn {
  ws: WebSocket;
  bucket: TokenBucket;
  alive: boolean;
  strikes: number;
  accountId: string | null;
  roomId: string | null;
  playerId: number | null;
  helloTimer: ReturnType<typeof setTimeout> | null;
}

export async function startGameServer(options: ServerOptions): Promise<GameServer> {
  const { store, sessions, worldId } = options;
  const tickHz = options.tickHz ?? 60;
  const snapshotHz = options.snapshotHz ?? 20;
  const helloTimeoutMs = options.helloTimeoutMs ?? 5000;
  const maxConnections = options.maxConnections ?? 200;
  const maxAccounts = options.maxAccounts ?? 10_000;
  const log = options.log ?? (() => {});
  const guestLimiter = new KeyedLimiter(options.guestBurst ?? 5, (options.guestPerMinute ?? 5) / 60);

  /** Saving must never crash the server: a failed save is logged and retried at the next opportunity. */
  const save = (entries: readonly { accountId: string; state: PlayerState }[]) => {
    try {
      store.saveStates(worldId, entries, Date.now());
    } catch (error) {
      log('save_failed', { count: entries.length, error: error instanceof Error ? error.message : 'unknown' });
    }
  };
  const touch = (accountId: string) => {
    try {
      store.touch(accountId, Date.now());
    } catch (error) {
      log('touch_failed', { error: error instanceof Error ? error.message : 'unknown' });
    }
  };
  const rooms = new RoomManager(options.world, {
    maxRooms: options.maxRooms ?? 20,
    maxPlayersPerRoom: options.maxPlayersPerRoom ?? 16,
    graceMs: options.graceMs ?? 30_000,
    onRemove: (accountId, state) => save([{ accountId, state }]),
  });
  const conns = new Set<Conn>();
  const byAccount = new Map<string, Conn>();
  /** Once shutdown starts, everything has been saved: late socket events must not touch the store. */
  let closing = false;

  const sendText = (conn: Conn, text: string) => {
    if (conn.ws.readyState !== OPEN) return;
    if (conn.ws.bufferedAmount > 1_000_000) {
      conn.ws.terminate(); // Client is not keeping up.
      return;
    }
    conn.ws.send(text);
  };
  const fail = (conn: Conn, code: ErrorCode, message: string) => {
    const error: ErrorMessage = { t: 'error', code, message };
    sendText(conn, JSON.stringify(error));
    conn.ws.close(1008, code);
  };
  const strike = (conn: Conn, code: ErrorCode, message: string) => {
    conn.strikes++;
    if (conn.strikes >= MAX_STRIKES) return fail(conn, 'kicked', 'Too many violations.');
    const error: ErrorMessage = { t: 'error', code, message };
    sendText(conn, JSON.stringify(error));
  };

  const originAllowed = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin;
    if (origin === undefined) return true; // Not a browser.
    if (options.allowedOrigins?.includes(origin)) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

  const headers = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'cache-control': 'no-store',
  };
  const json = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...headers, ...extra, 'content-type': 'application/json' }).end(JSON.stringify(body));
  };

  const serveHttp = async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0];

    if (path === '/api/guest') {
      req.resume(); // No body is expected; discard anything sent.
      if (req.method !== 'POST') return void res.writeHead(405, { ...headers, allow: 'POST' }).end();
      if (!originAllowed(req)) return void res.writeHead(403, headers).end();
      const now = Date.now();
      if (!guestLimiter.take(req.socket.remoteAddress ?? 'unknown', now)) {
        return json(res, 429, { error: 'Too many new accounts from this address. Try again later.' }, { 'retry-after': '60' });
      }
      if (store.countAccounts() >= maxAccounts) return json(res, 503, { error: 'Registrations are closed.' });
      const { account } = store.createGuest(now);
      const { token, expiresAt } = sessions.issue(account.id, now);
      log('guest_created');
      return json(res, 201, { session: token, expiresAt });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, allow: 'GET, HEAD' }).end();
      return;
    }
    if (path === '/' || path === '/index.html') {
      try {
        const body = await readFile(options.htmlPath ?? '');
        res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(503, { ...headers, 'content-type': 'text/plain' }).end('Client build not found. Run: npm run build');
      }
      return;
    }
    if (path === '/healthz') return json(res, 200, { ok: true, rooms: rooms.roomCount, players: rooms.playerCount });
    res.writeHead(404, headers).end();
  };

  const http = createServer((req, res) => {
    serveHttp(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.maxMessageBytes, perMessageDeflate: false });

  http.on('upgrade', (req, socket, head) => {
    const reject = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      return reject('400 Bad Request');
    }
    if (pathname !== '/ws') return reject('404 Not Found');
    if (!originAllowed(req)) return reject('403 Forbidden');
    if (conns.size >= maxConnections) return reject('503 Service Unavailable');
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  function onConnection(ws: WebSocket) {
    const conn: Conn = {
      ws, bucket: new TokenBucket(60, 40), alive: true, strikes: 0,
      accountId: null, roomId: null, playerId: null, helloTimer: null,
    };
    conns.add(conn);
    conn.helloTimer = setTimeout(() => fail(conn, 'timeout', 'No hello received.'), helloTimeoutMs);

    ws.on('pong', () => {
      conn.alive = true;
    });
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, isBinary) => {
      if (isBinary) return fail(conn, 'bad_message', 'Binary frames are not supported.');
      if (!conn.bucket.take(Date.now())) return strike(conn, 'rate_limited', 'Too many messages.');
      const parsed = parseClientMessage(data.toString('utf8'));
      if (!parsed.ok) return strike(conn, 'bad_message', parsed.reason);
      const msg = parsed.value;

      if (msg.t === 'hello') {
        if (conn.accountId !== null) return strike(conn, 'bad_message', 'Already joined.');
        if (msg.v !== PROTOCOL_VERSION) return fail(conn, 'bad_version', `Protocol version ${PROTOCOL_VERSION} required.`);
        const now = Date.now();
        const accountId = sessions.verify(msg.session, now);
        const account = accountId === null ? null : store.getAccount(accountId);
        if (accountId === null || account === null || account.status !== 'active') {
          return fail(conn, 'unauthorized', 'Session is not valid. Start a new one.');
        }

        // Resolve the display name: a valid requested name updates the profile.
        let name = store.getDisplayName(accountId) ?? 'Guest';
        const requested = sanitizeName(msg.name);
        if (requested !== null && requested !== name) {
          store.setDisplayName(accountId, requested, now);
          name = requested;
        }

        // One live connection per account. Same room: the player is resumed in place.
        // Different room: the old player is removed (and saved) first, so the saved position is current.
        const previous = byAccount.get(accountId);
        if (previous && previous !== conn) {
          if (previous.roomId !== null && previous.roomId !== msg.room) rooms.get(previous.roomId)?.removeAccount(accountId);
          byAccount.set(accountId, conn);
          fail(previous, 'replaced', 'This account was opened somewhere else.');
        }

        const joined = rooms.join(msg.room, accountId, name, store.loadState(accountId, worldId));
        if (!joined.ok) {
          if (byAccount.get(accountId) === conn) byAccount.delete(accountId);
          return fail(conn, joined.code, joined.code === 'room_full' ? 'Room is full.' : 'Too many rooms.');
        }
        if (conn.helloTimer) clearTimeout(conn.helloTimer);
        conn.helloTimer = null;
        conn.accountId = accountId;
        conn.roomId = joined.room.id;
        conn.playerId = joined.id;
        byAccount.set(accountId, conn);
        touch(accountId);
        const you = joined.room.snapshotPlayer(joined.id);
        if (!you) return fail(conn, 'bad_message', 'Join failed.');
        const welcome: WelcomeMessage = {
          t: 'welcome', v: PROTOCOL_VERSION, id: joined.id, room: joined.room.id, resumed: joined.resumed,
          restored: joined.restored, tickHz, snapshotHz, you, players: joined.room.snapshotPlayers(),
        };
        sendText(conn, JSON.stringify(welcome));
        log('join', { room: joined.room.id, id: joined.id, resumed: joined.resumed, restored: joined.restored });
        return;
      }

      if (conn.roomId === null || conn.playerId === null) return strike(conn, 'not_joined', 'Send hello first.');
      const result = rooms.get(conn.roomId)?.handleInputs(conn.playerId, msg.inputs);
      if (!result || !result.ok) strike(conn, 'bad_message', result && !result.ok ? result.reason : 'Room not found.');
    });
    ws.on('close', () => {
      if (conn.helloTimer) clearTimeout(conn.helloTimer);
      conns.delete(conn);
      if (closing) return;
      if (conn.accountId === null || conn.roomId === null || conn.playerId === null) return;
      // A newer connection may already own this account (session takeover).
      if (byAccount.get(conn.accountId) !== conn) return;
      byAccount.delete(conn.accountId);
      const left = rooms.get(conn.roomId)?.detach(conn.playerId, Date.now());
      if (left) {
        save([left]);
        touch(left.accountId);
      }
      log('leave', { room: conn.roomId, id: conn.playerId });
    });
  }

  let last = performance.now();
  let sinceSnapshot = 0;
  const simTimer = setInterval(() => {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    rooms.advance(dt);
    sinceSnapshot += dt;
    if (sinceSnapshot + 1e-9 < 1 / snapshotHz) return;
    sinceSnapshot = 0;
    const cache = new Map<string, string>();
    for (const conn of conns) {
      if (conn.roomId === null || conn.playerId === null) continue;
      const room = rooms.get(conn.roomId);
      if (!room) continue;
      let players = cache.get(room.id);
      if (players === undefined) {
        players = JSON.stringify(room.snapshotPlayers());
        cache.set(room.id, players);
      }
      sendText(conn, `{"t":"snap","tick":${room.tick},"ack":${room.ack(conn.playerId)},"players":${players}}`);
    }
  }, Math.round(1000 / tickHz));

  const sweepTimer = setInterval(() => rooms.sweep(Date.now()), options.sweepMs ?? 1000);
  // Periodic save bounds what a crash can lose.
  const autosaveTimer = setInterval(() => save(rooms.entries()), options.autosaveMs ?? 30_000);
  const heartbeat = setInterval(() => {
    for (const conn of conns) {
      if (!conn.alive) {
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      conn.ws.ping();
    }
  }, 10_000);

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve);
  });
  const address = http.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    port,
    rooms,
    dropConnections() {
      for (const conn of conns) conn.ws.terminate();
    },
    close() {
      closing = true;
      clearInterval(simTimer);
      clearInterval(sweepTimer);
      clearInterval(autosaveTimer);
      clearInterval(heartbeat);
      save(rooms.entries());
      for (const conn of conns) {
        if (conn.helloTimer) clearTimeout(conn.helloTimer);
        conn.ws.terminate();
      }
      wss.close();
      return new Promise<void>((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      });
    },
  };
}
