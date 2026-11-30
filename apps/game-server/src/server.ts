/** HTTP + WebSocket server. Authoritative: clients send inputs, the server decides what happened. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocket, WebSocketServer } from 'ws';
import type { World } from '../../../packages/shared/src/world.ts';
import {
  LIMITS, PROTOCOL_VERSION, parseClientMessage, type ErrorCode, type ErrorMessage, type WelcomeMessage,
} from '../../../packages/shared/src/protocol.ts';
import { TokenBucket } from './rate-limit.ts';
import { RoomManager } from './room.ts';

const OPEN = 1;
/** Protocol violations tolerated per connection before it is closed. */
export const MAX_STRIKES = 10;

export interface ServerOptions {
  world: World;
  port?: number;
  host?: string;
  /** Built single-file client served at `/`. */
  htmlPath?: string;
  maxPlayersPerRoom?: number;
  maxRooms?: number;
  maxConnections?: number;
  graceMs?: number;
  helloTimeoutMs?: number;
  sweepMs?: number;
  tickHz?: number;
  snapshotHz?: number;
  /** Extra browser origins allowed to open a WebSocket. Same-host origins are always allowed. */
  allowedOrigins?: string[];
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export interface GameServer {
  port: number;
  rooms: RoomManager;
  /** Abruptly drops every connection, like a network failure. For tests and chaos checks. */
  dropConnections(): void;
  close(): Promise<void>;
}

interface Conn {
  ws: WebSocket;
  bucket: TokenBucket;
  alive: boolean;
  strikes: number;
  roomId: string | null;
  playerId: number | null;
  helloTimer: ReturnType<typeof setTimeout> | null;
}

const key = (roomId: string, playerId: number) => `${roomId}/${playerId}`;

export async function startGameServer(options: ServerOptions): Promise<GameServer> {
  const tickHz = options.tickHz ?? 60;
  const snapshotHz = options.snapshotHz ?? 20;
  const helloTimeoutMs = options.helloTimeoutMs ?? 5000;
  const maxConnections = options.maxConnections ?? 200;
  const log = options.log ?? (() => {});
  const rooms = new RoomManager(options.world, {
    maxRooms: options.maxRooms ?? 20,
    maxPlayersPerRoom: options.maxPlayersPerRoom ?? 16,
    graceMs: options.graceMs ?? 30_000,
  });
  const conns = new Set<Conn>();
  const byPlayer = new Map<string, Conn>();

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

  const serveHttp = async (req: IncomingMessage, res: ServerResponse) => {
    const headers = {
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'cache-control': 'no-store',
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, allow: 'GET, HEAD' }).end();
      return;
    }
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/' || path === '/index.html') {
      try {
        const body = await readFile(options.htmlPath ?? '');
        res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(503, { ...headers, 'content-type': 'text/plain' }).end('Client build not found. Run: npm run build');
      }
      return;
    }
    if (path === '/healthz') {
      res.writeHead(200, { ...headers, 'content-type': 'application/json' })
        .end(JSON.stringify({ ok: true, rooms: rooms.roomCount, players: rooms.playerCount }));
      return;
    }
    res.writeHead(404, headers).end();
  };

  const http = createServer((req, res) => {
    serveHttp(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.maxMessageBytes, perMessageDeflate: false });

  const originAllowed = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin;
    if (origin === undefined) return true; // Not a browser. Real auth arrives with accounts.
    if (options.allowedOrigins?.includes(origin)) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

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
      ws, bucket: new TokenBucket(60, 40), alive: true, strikes: 0, roomId: null, playerId: null, helloTimer: null,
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
        if (conn.playerId !== null) return strike(conn, 'bad_message', 'Already joined.');
        if (msg.v !== PROTOCOL_VERSION) return fail(conn, 'bad_version', `Protocol version ${PROTOCOL_VERSION} required.`);
        const joined = rooms.join(msg.room, msg.name, msg.token);
        if (!joined.ok) {
          return fail(conn, joined.code, joined.code === 'room_full' ? 'Room is full.' : 'Too many rooms.');
        }
        if (conn.helloTimer) clearTimeout(conn.helloTimer);
        conn.helloTimer = null;
        conn.roomId = joined.room.id;
        conn.playerId = joined.id;
        const k = key(joined.room.id, joined.id);
        const previous = byPlayer.get(k);
        byPlayer.set(k, conn);
        if (previous && previous !== conn) fail(previous, 'replaced', 'This session was opened somewhere else.');
        const you = joined.room.snapshotPlayer(joined.id);
        if (!you) return fail(conn, 'bad_message', 'Join failed.');
        const welcome: WelcomeMessage = {
          t: 'welcome', v: PROTOCOL_VERSION, id: joined.id, token: joined.token, room: joined.room.id,
          resumed: joined.resumed, tickHz, snapshotHz, you, players: joined.room.snapshotPlayers(),
        };
        sendText(conn, JSON.stringify(welcome));
        log('join', { room: joined.room.id, id: joined.id, resumed: joined.resumed });
        return;
      }

      if (conn.roomId === null || conn.playerId === null) return strike(conn, 'not_joined', 'Send hello first.');
      const room = rooms.get(conn.roomId);
      const result = room?.handleInputs(conn.playerId, msg.inputs);
      if (!result || !result.ok) strike(conn, 'bad_message', result && !result.ok ? result.reason : 'Room not found.');
    });
    ws.on('close', () => {
      if (conn.helloTimer) clearTimeout(conn.helloTimer);
      conns.delete(conn);
      if (conn.roomId === null || conn.playerId === null) return;
      const k = key(conn.roomId, conn.playerId);
      // A newer connection may already own this player (session takeover).
      if (byPlayer.get(k) !== conn) return;
      byPlayer.delete(k);
      rooms.get(conn.roomId)?.detach(conn.playerId, Date.now());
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
      clearInterval(simTimer);
      clearInterval(sweepTimer);
      clearInterval(heartbeat);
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
