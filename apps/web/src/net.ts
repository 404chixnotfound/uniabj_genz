/** Browser WebSocket client: join, resume after drops, and stop retrying when it is pointless. */
import {
  PROTOCOL_VERSION, TOKEN_PATTERN, parseServerMessage, type ErrorCode, type InputCmd, type SnapMessage, type WelcomeMessage,
} from '../../../packages/shared/src/protocol.ts';

export type NetStatus = 'connecting' | 'online' | 'reconnecting' | 'solo' | 'closed';

export interface NetHandlers {
  onWelcome(message: WelcomeMessage): void;
  onSnapshot(message: SnapMessage): void;
  onStatus(status: NetStatus, detail: string): void;
}

export interface Net {
  send(inputs: InputCmd[]): void;
  close(): void;
}

const SESSION_KEY = 'genz.session.v1';
const RETRY_DELAYS_MS = [300, 1000, 2000, 4000, 8000];
const ATTEMPT_TIMEOUT_MS = 4000;
/** Without ever connecting, give up after this many attempts and play alone. */
const SOLO_AFTER_ATTEMPTS = 3;
/** Errors after which reconnecting would not help. */
const FATAL: ReadonlySet<ErrorCode> = new Set(['room_full', 'too_many_rooms', 'bad_version', 'kicked', 'replaced']);

function loadToken(room: string): string | null {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null');
    if (typeof saved === 'object' && saved !== null) {
      const { room: savedRoom, token } = saved as Record<string, unknown>;
      if (savedRoom === room && typeof token === 'string' && TOKEN_PATTERN.test(token)) return token;
    }
  } catch {
    // Storage unavailable: join as a new player.
  }
  return null;
}

function saveToken(room: string, token: string): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ room, token }));
  } catch {
    // Resuming after a reload will not work; everything else does.
  }
}

export function createNet(url: string, room: string, name: string | null, handlers: NetHandlers): Net {
  let socket: WebSocket | null = null;
  let attempts = 0;
  let everConnected = false;
  let fatal = false;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const retry = () => {
    attempts++;
    if (!everConnected && attempts >= SOLO_AFTER_ATTEMPTS) {
      handlers.onStatus('solo', 'No game server found. Playing alone.');
      return;
    }
    handlers.onStatus('reconnecting', `Reconnecting (attempt ${attempts})…`);
    const delay = RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)]!;
    retryTimer = setTimeout(connect, delay);
  };

  const connect = () => {
    if (stopped) return;
    handlers.onStatus(everConnected ? 'reconnecting' : 'connecting', everConnected ? 'Reconnecting…' : 'Connecting…');
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      retry();
      return;
    }
    socket = ws;
    const stuck = setTimeout(() => ws.close(), ATTEMPT_TIMEOUT_MS);
    ws.onopen = () => {
      clearTimeout(stuck);
      ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, room, name, token: loadToken(room) }));
    };
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      const parsed = parseServerMessage(event.data);
      if (!parsed.ok) return;
      const msg = parsed.value;
      if (msg.t === 'welcome') {
        everConnected = true;
        attempts = 0;
        saveToken(room, msg.token);
        handlers.onWelcome(msg);
        handlers.onStatus('online', msg.resumed ? 'Reconnected.' : 'Connected.');
      } else if (msg.t === 'snap') {
        handlers.onSnapshot(msg);
      } else if (FATAL.has(msg.code)) {
        fatal = true;
        handlers.onStatus('closed', msg.message);
      }
    };
    ws.onclose = () => {
      clearTimeout(stuck);
      if (socket === ws) socket = null;
      if (!stopped && !fatal) retry();
    };
  };
  connect();

  return {
    send(inputs) {
      if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: 'input', inputs }));
    },
    close() {
      stopped = true;
      clearTimeout(retryTimer);
      socket?.close();
    },
  };
}
