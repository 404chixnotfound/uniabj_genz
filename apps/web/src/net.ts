/** Browser WebSocket client: join, resume after drops, and stop retrying when it is pointless. */
import {
  PROTOCOL_VERSION, parseServerMessage, type ErrorCode, type InputCmd, type SnapMessage, type WelcomeMessage,
} from '../../../packages/shared/src/protocol.ts';
import type { Account } from './account.ts';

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

const RETRY_DELAYS_MS = [300, 1000, 2000, 4000, 8000];
const ATTEMPT_TIMEOUT_MS = 4000;
/** Without ever connecting, give up after this many attempts and play alone. */
const SOLO_AFTER_ATTEMPTS = 3;
/** A rejected session is replaced once; rejected again means signing in is not working. */
const MAX_UNAUTHORIZED = 2;
/** Errors after which reconnecting would not help. */
const FATAL: ReadonlySet<ErrorCode> = new Set(['room_full', 'too_many_rooms', 'bad_version', 'kicked', 'replaced']);

export function createNet(url: string, room: string, name: string | null, account: Account, handlers: NetHandlers): Net {
  let socket: WebSocket | null = null;
  let attempts = 0;
  let everConnected = false;
  let fatal = false;
  let stopped = false;
  let unauthorized = 0;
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
    void account.get().then((session) => {
      if (stopped) return;
      if (session === null) return retry(); // No server to create an account with.
      open(session);
    });
  };

  const open = (session: string) => {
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
      ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, room, name, session }));
    };
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      const parsed = parseServerMessage(event.data);
      if (!parsed.ok) return;
      const msg = parsed.value;
      if (msg.t === 'welcome') {
        everConnected = true;
        attempts = 0;
        unauthorized = 0;
        handlers.onWelcome(msg);
        handlers.onStatus('online', msg.resumed ? 'Reconnected.' : 'Connected.');
      } else if (msg.t === 'snap') {
        handlers.onSnapshot(msg);
      } else if (msg.code === 'unauthorized') {
        account.reset(); // The next attempt gets a fresh guest account.
        if (++unauthorized >= MAX_UNAUTHORIZED) {
          fatal = true;
          handlers.onStatus('closed', 'Could not sign in. Reload the page to try again.');
        }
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
